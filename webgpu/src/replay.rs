//! One ordered, bounded command stream per page. Only owned data crosses the
//! thread boundary. The worker never enters the VM or borrows a typed array.
//! Present and operations that observe queue order join the CPU work, without
//! waiting for the GPU or letting the producer get a frame ahead.

use crate::canvas::Canvas;
use crate::res::Change;
use crate::{Gpu, State, Stats, SubmitMode, cmd, encode_writes, flush_inline, frame_encoder, gpu};
use std::{
    mem,
    sync::mpsc::{self, Receiver, SyncSender},
    thread::{self, JoinHandle},
    time::Instant,
};

#[derive(Default)]
pub(crate) struct Dispatcher {
    worker: Option<Worker>,
    unavailable: bool,
    pending: bool,
}

impl Dispatcher {
    pub(crate) fn pending(&self) -> bool {
        self.pending
    }

    fn ready(&mut self) -> bool {
        if self.worker.is_none() && !self.unavailable {
            self.worker = gpu::get().and_then(Worker::start);
            self.unavailable = self.worker.is_none();
        }
        self.worker.is_some()
    }

    fn failed(&mut self) {
        // An interrupted packet cannot safely be replayed twice. Report
        // the loss, join the thread and handle future submissions inline.
        self.unavailable = true;
        self.pending = false;
        self.worker = None;
        gpu::report(
            gpu::ErrKind::Internal,
            "WebGPU render worker stopped before completing queued work".into(),
        );
    }

    fn send(&mut self, job: Job) -> bool {
        if self
            .worker
            .as_ref()
            .is_some_and(|w| w.jobs.send(job).is_ok())
        {
            return true;
        }
        self.failed();
        false
    }
}

struct Worker {
    jobs: SyncSender<Job>,
    done: Receiver<Reply>,
    thread: Option<JoinHandle<()>>,
}

enum Job {
    Submit(Packet, Vec<Vec<u32>>),
    Flush(Packet, Vec<u32>),
    Snapshot,
    Resources(Vec<Change>),
    Stop,
}

/// Writes and already encoded native work (e.g. acceleration structure builds)
/// belong immediately before these command streams, not at the end of the frame.
struct Packet {
    changes: Vec<Change>,
    staging: Vec<u8>,
    ops: Vec<(u32, u64, u32, u32)>,
    frame: Option<wgpu::CommandEncoder>,
    finished: Vec<wgpu::CommandBuffer>,
    uploads: bool,
    clears: Vec<u32>,
}

impl Packet {
    fn take(st: &mut State) -> Self {
        let mut clears = Vec::new();
        for canvas in st.canvases.iter_mut().flatten() {
            if canvas.current != 0 && mem::take(&mut canvas.pending_clear) {
                clears.push(canvas.current);
            }
        }
        Self {
            changes: st.slab.changes(),
            staging: mem::take(&mut st.writes.staging),
            ops: mem::take(&mut st.writes.ops),
            frame: st.frame.take(),
            finished: mem::take(&mut st.finished),
            uploads: mem::take(&mut st.pending_uploads),
            clears,
        }
    }

    fn apply(self, st: &mut State, clears: &mut Vec<u32>) {
        st.slab.apply(self.changes);
        st.writes.staging = self.staging;
        st.writes.ops = self.ops;
        st.frame = self.frame;
        st.finished.extend(self.finished);
        st.pending_uploads |= self.uploads;
        clears.extend(self.clears);
    }
}

struct Reply {
    stats: Stats,
    clears: Vec<u32>,
}

impl Worker {
    fn start(g: gpu::Handle) -> Option<Self> {
        let (jobs, rx) = mpsc::sync_channel(8);
        let (tx, done) = mpsc::channel();
        let thread = thread::Builder::new()
            .name("webgpu-render".into())
            .spawn(move || {
                let mut st = State::default();
                let mut clears = Vec::new();
                while let Ok(job) = rx.recv() {
                    let start = Instant::now();
                    let remaining = match job {
                        Job::Stop => break,
                        Job::Resources(changes) => {
                            st.slab.apply(changes);
                            continue;
                        }
                        Job::Submit(packet, streams) => {
                            packet.apply(&mut st, &mut clears);
                            encode(&mut st, g.as_ref(), &streams, &mut clears);
                            st.stats.replay_ns += start.elapsed().as_nanos() as u64;
                            continue;
                        }
                        Job::Flush(packet, release) => {
                            packet.apply(&mut st, &mut clears);
                            flush_inline(&mut st, g.as_ref(), false);
                            // Release direct swapchain references before the host can
                            // present or resize, even if the page never submits again.
                            for id in release {
                                st.slab.discard(id);
                            }
                            st.stats.replay_ns += start.elapsed().as_nanos() as u64;
                            mem::take(&mut clears)
                        }
                        Job::Snapshot => Vec::new(),
                    };
                    if tx
                        .send(Reply {
                            stats: mem::take(&mut st.stats),
                            clears: remaining,
                        })
                        .is_err()
                    {
                        break;
                    }
                }
            })
            .ok()?;
        Some(Self {
            jobs,
            done,
            thread: Some(thread),
        })
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.jobs.send(Job::Stop);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

pub(crate) fn submit(st: &mut State, g: &Gpu, streams: &mut Vec<Vec<u32>>) {
    // Upload deduplication needs immediate buffer-write feedback, and GPU
    // timestamp queries and page error scopes are local to their owner.
    if crate::submit_mode() == SubmitMode::Threaded
        && !st.tuned
        && st.timer.is_none()
        && !gpu::has_scope()
        && st.replay.ready()
    {
        let job = Job::Submit(Packet::take(st), mem::take(streams));
        if st.replay.send(job) {
            st.replay.pending = true;
            st.stats.async_submits += 1;
        }
    } else {
        if st.replay.pending {
            flush(st);
        }
        encode(st, g, streams, &mut Vec::new());
    }
}

fn join(st: &mut State, job: Job) -> Vec<u32> {
    let start = Instant::now();
    if !st.replay.send(job) {
        return Vec::new();
    }
    let Some(Reply { stats, clears }) = st.replay.worker.as_ref().and_then(|w| w.done.recv().ok())
    else {
        st.replay.failed();
        return Vec::new();
    };
    let wait = start.elapsed().as_nanos() as u64;
    st.stats.replay_wait_ns += wait;
    st.stats.submit_ns += wait;
    st.stats.replay_ns += stats.replay_ns;
    st.stats.replay_stage_ns += stats.write_ns;
    st.stats.replay_queue_ns += stats.submit_ns;
    st.stats.upload_bytes += stats.upload_bytes;
    st.stats.upload_ops += stats.upload_ops;
    st.stats.draws += stats.draws;
    st.stats.passes += stats.passes;
    st.stats.submits += stats.submits;
    #[cfg(feature = "native-raster")]
    st.stats.raster.add(stats.raster);
    clears
}

/// Inspect the counters without making an observable queue submission.
pub(crate) fn snapshot(st: &mut State) {
    if st.replay.pending {
        join(st, Job::Snapshot);
    }
}

/// An idle page can drop the whole scene without another submit. Let the
/// mirror release the corresponding handles after the host removes its views.
pub(crate) fn idle(st: &mut State) {
    if st.replay.worker.is_some() {
        let changes = st.slab.changes();
        if !changes.is_empty() {
            st.replay.send(Job::Resources(changes));
        }
    }
}

pub(crate) fn flush(st: &mut State) {
    let packet = Packet::take(st);
    let mut release = Vec::new();
    for c in st.canvases.iter().flatten() {
        if c.current != 0 && c.owned.as_ref().map(|o| o.0) != Some(c.current) {
            release.push(c.current);
            release.extend_from_slice(&c.direct_views);
        }
    }
    // A mid-frame flush can be followed by another use of the same texture.
    for &id in &release {
        st.slab.resend(id);
    }
    // Native encoding on the producer can also have used its own staging belt.
    if let Some(belt) = &mut st.writes.belt {
        belt.finish();
    }
    let clears = join(st, Job::Flush(packet, release));
    st.replay.pending = false;
    if !gpu::is_lost() {
        if let Some(belt) = &mut st.writes.belt {
            belt.recall();
        }
    }
    for c in st.canvases.iter_mut().flatten() {
        c.pending_clear = clears.contains(&c.current);
    }
}

struct CanvasHooks<'a> {
    canvases: &'a [Option<Canvas>],
    pending: &'a [u32],
    used: Vec<u32>,
    timer: Option<&'a mut crate::timing::Timer>,
    history: &'a mut crate::uploads::History,
}

impl cmd::Hooks for CanvasHooks<'_> {
    fn buffer_written(&mut self, id: u32) {
        self.history.forget(id);
    }

    fn profile(&mut self) -> Option<crate::timing::RenderProfile> {
        self.timer.as_ref()?.profile()
    }

    fn finish_profile(&mut self, pass: crate::timing::RenderProfile) {
        if let Some(timer) = self.timer.as_mut() {
            timer.finish_profile(pass);
        }
    }

    fn canvas_use(&mut self, texture: u32, load: bool) -> bool {
        let first = self.pending.contains(&texture)
            || self
                .canvases
                .iter()
                .flatten()
                .any(|c| c.current == texture && c.pending_clear);
        if first && !self.used.contains(&texture) {
            self.used.push(texture);
            return load;
        }
        false
    }
}

/// Both paths use one encoder and validation scope per WebGPU submit.
fn encode(st: &mut State, g: &Gpu, streams: &[Vec<u32>], pending: &mut Vec<u32>) {
    let mut writes = st.frame.take();
    if !st.writes.ops.is_empty() {
        encode_writes(st, g, frame_encoder(&mut writes, g));
    }
    if let Some(enc) = writes {
        st.finished.push(enc.finish());
    }
    // its command buffers in an encoder of their own: an invalid one is dropped (and its error
    // reported), so it cannot fail the frame's other command buffers in the batched submit
    let mut enc = g
        .device
        .create_command_encoder(&wgpu::CommandEncoderDescriptor { label: None });
    let scope = g.device.push_error_scope(wgpu::ErrorFilter::Validation);
    let State {
        slab,
        canvases,
        stats,
        finished,
        timer,
        history,
        ..
    } = st;
    let mut counts = cmd::Counts::default();
    let checkpoint = timer.as_ref().map_or(0, crate::timing::Timer::checkpoint);
    let mut hooks = CanvasHooks {
        canvases,
        pending,
        used: Vec::new(),
        timer: timer.as_mut(),
        history,
    };
    let mut decoded = Ok(());
    for words in streams {
        if let Err(e) = cmd::encode_into(&mut enc, slab, words, &mut hooks, &mut counts) {
            decoded = Err(e);
            break;
        }
    }
    let used = hooks.used;
    let cb = enc.finish();
    let invalid = pollster::block_on(scope.pop());
    if decoded.is_err() || invalid.is_some() {
        if let Some(timer) = timer {
            timer.rollback(checkpoint);
        }
    }
    match (decoded, invalid) {
        (Ok(()), None) => {
            // An invalid submit must not consume a canvas's first-use clear.
            if !used.is_empty() {
                pending.retain(|id| !used.contains(id));
                for c in canvases.iter_mut().flatten() {
                    if used.contains(&c.current) {
                        c.pending_clear = false;
                    }
                }
            }
            #[cfg(feature = "native-raster")]
            stats.raster.add(counts.raster);
            finished.push(cb);
        }
        (Err(e), _) => gpu::validation(format!("GPUQueue.submit: {e}")),
        (Ok(()), Some(e)) => crate::gpu::sink_wgpu(e),
    }
    stats.passes += counts.passes as u64;
    stats.draws += counts.draws as u64;
}
