//! Throughput of real GPU draws without a presentation surface. Keep two
//! canvas draws in flight, including draws from startup and timer callbacks.
//! The queue orders writes to the same offscreen texture, with no readback.
use super::webgpu;
use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering},
};
use std::time::{Duration, Instant};

const IN_FLIGHT: u64 = 2;

#[derive(Default)]
pub(super) struct Throughput {
    completed: Arc<AtomicU64>,
    previous: Option<Instant>,
    intervals: Vec<u64>,
}

impl Throughput {
    pub(super) fn before_turn(&mut self) {
        self.previous.get_or_insert_with(Instant::now);
        let submitted = self.intervals.len() as u64;
        if submitted < IN_FLIGHT {
            return;
        }
        // Polling also delivers queue-completion callbacks. Bound each wait
        // so a newer submission need not drain before the oldest slot is free.
        let device = webgpu::device();
        webgpu::poll();
        while submitted - self.completed.load(Ordering::Acquire) >= IN_FLIGHT {
            match device.poll(wgpu::PollType::Wait {
                submission_index: None,
                timeout: Some(Duration::from_millis(1)),
            }) {
                Err(wgpu::PollError::Timeout) => continue,
                Ok(_) => break,
                Err(error) => panic!("offscreen GPU wait failed: {error:?}"),
            }
        }
    }

    pub(super) fn submitted(&mut self) {
        let completed = self.completed.clone();
        webgpu::queue().on_submitted_work_done(move || {
            completed.fetch_add(1, Ordering::Release);
        });
        let now = Instant::now();
        let previous = self.previous.replace(now).expect("began the canvas turn");
        self.intervals.push((now - previous).as_micros() as u64);
    }

    pub(super) fn finish(self) {
        webgpu::wait_idle();
        let drain = self.previous.map_or(0, |last| last.elapsed().as_micros());
        eprintln!("[offscreen] in_flight={IN_FLIGHT} drain_us={drain}");
        eprintln!("[offscreen-us] {:?}", self.intervals);
    }
}
