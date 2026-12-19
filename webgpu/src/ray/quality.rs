//! Optional maintenance of updateable triangle trees. All current positions
//! still reach the BLAS every frame. A late or missing measurement can only
//! delay a quality rebuild, never the geometry update itself.
use super::{BuildMode, Geometry, GeometryEntry, Mesh};
use std::collections::HashMap;
use std::sync::{
    Arc,
    atomic::{AtomicU8, Ordering},
};

const SAMPLE_INTERVAL: u32 = 64;
const UPDATES_PER_TRIANGLE: u64 = 64;
const DISTORTION_THRESHOLD: f64 = 0.2;
const PENDING: u8 = 0;
const READY: u8 = 1;
const FAILED: u8 = 2;
const BATCH: usize = 8;
const POINTS: usize = 8;
type Sample = [[f32; 3]; POINTS];
const BYTES: u64 = size_of::<Sample>() as u64;
type Entries = HashMap<Geometry, GeometryEntry>;
type Command = (Geometry, Mesh, BuildMode);

#[derive(Default)]
pub(super) struct History {
    updates: u32,
    last_sample: Option<u32>,
    reference: Option<Box<Sample>>,
    distorted: bool,
}

// Compare corresponding pair distances, allowing a single overall scale.
// Translation and rotation also leave this score unchanged. The residual
// estimates how far the original grouping has drifted.
fn distorted(a: &Sample, b: &Sample) -> bool {
    fn distance(points: &Sample, i: usize, j: usize) -> f64 {
        (0..3)
            .map(|k| (f64::from(points[i][k]) - f64::from(points[j][k])).powi(2))
            .sum::<f64>()
            .sqrt()
    }
    let (mut aa, mut ab, mut bb) = (0., 0., 0.);
    for i in 1..POINTS {
        for j in 0..i {
            let x = distance(a, i, j);
            let y = distance(b, i, j);
            aa += x * x;
            ab += x * y;
            bb += y * y;
        }
    }
    if aa == 0. || bb == 0. {
        return aa != bb;
    }
    // More than 20% relative RMS error after fitting a uniform scale.
    ab * ab < (1. - DISTORTION_THRESHOLD * DISTORTION_THRESHOLD) * aa * bb
}

impl History {
    fn accept(&mut self, sample: Sample) {
        // A mandatory build or retirement while the copy was in flight
        // resets last_sample. Never apply that result to the new tree.
        if self.last_sample.is_none() || !sample.iter().flatten().all(|x| x.is_finite()) {
            return;
        }
        if let Some(reference) = &self.reference {
            self.distorted = distorted(reference, &sample);
        } else {
            self.reference = Some(Box::new(sample));
        }
    }
}

#[derive(Default)]
struct Budget {
    // Save credit for infrequently animated large meshes across smaller frames.
    credit: u64,
    ceiling: u64,
}

impl Budget {
    fn spend(&mut self, updated: u64, largest: u64, request: Option<u64>) -> bool {
        let cost = |n| n * UPDATES_PER_TRIANGLE;
        self.ceiling = self.ceiling.max(cost(largest));
        self.credit = (self.credit + updated).min(self.ceiling);
        if let Some(n) = request
            && self.credit >= cost(n)
        {
            self.credit -= cost(n);
            return true;
        }
        false
    }
}

#[derive(Default)]
pub(super) struct Monitor {
    read: Option<wgpu::Buffer>,
    complete: Arc<AtomicU8>,
    pending: Vec<Geometry>,
    candidates: Vec<(u32, usize)>,
    budget: Budget,
}

// Only one readback can be in flight. A failed map retires the optional
// monitor and its samples. The scene still executes every BLAS command.
pub(super) fn collect(slot: &mut Option<Monitor>, entries: &mut Entries) {
    let Some(monitor) = slot else { return };
    match monitor.complete.load(Ordering::Acquire) {
        FAILED => {
            *slot = None;
            for entry in entries.values_mut() {
                entry.history = History::default();
            }
        }
        // A later scene must not inherit a pending sample or old credit.
        _ if entries.is_empty() => *monitor = Monitor::default(),
        READY if !monitor.pending.is_empty() => monitor.consume(entries),
        _ => {}
    }
}

impl Monitor {
    fn consume(&mut self, entries: &mut Entries) {
        let read = self.read.as_ref().unwrap();
        if let Ok(bytes) = read.slice(..).get_mapped_range() {
            let (samples, _) = bytes.as_chunks::<{ size_of::<Sample>() }>();
            for (key, chunk) in self.pending.drain(..).zip(samples) {
                let Some(entry) = entries.get_mut(&key) else {
                    continue;
                };
                let mut sample = Sample::default();
                for (v, &word) in sample.iter_mut().flatten().zip(chunk.as_chunks::<4>().0) {
                    *v = f32::from_ne_bytes(word);
                }
                entry.history.accept(sample);
            }
        }
        read.unmap();
        self.pending.clear();
    }

    pub(super) fn plan(
        &mut self,
        entries: &mut Entries,
        commands: &mut [Command],
    ) -> (bool, usize) {
        let available = self.pending.is_empty();
        let mut request = None;
        let (mut updated, mut largest) = (0, 0);
        self.candidates.clear();
        for (i, (key, mesh, mode)) in commands.iter().enumerate() {
            if !key.deforming
                || !mesh
                    .positions
                    .usage()
                    .contains(wgpu::BufferUsages::COPY_SRC)
            {
                continue;
            }
            let history = &mut entries.get_mut(key).unwrap().history;
            if *mode == BuildMode::Build {
                *history = History::default();
            } else {
                history.updates = history.updates.saturating_add(1);
                let triangles: u64 = mesh
                    .parts
                    .iter()
                    .map(|(_, p)| u64::from(p.index_count.unwrap_or(p.vertex_count) / 3))
                    .sum();
                updated += triangles;
                largest = largest.max(triangles);
                if history.distorted && history.updates >= SAMPLE_INTERVAL {
                    request = request.max(Some((history.updates, i, triangles)));
                    continue;
                }
            }
            if available
                && history
                    .last_sample
                    .is_none_or(|n| history.updates - n >= SAMPLE_INTERVAL)
            {
                self.candidates
                    .push((history.updates - history.last_sample.unwrap_or(0), i));
            }
        }
        // At most one discretionary build per submission, oldest first.
        // Required builds above are never charged to this budget.
        let refreshed = self.budget.spend(updated, largest, request.map(|r| r.2));
        if refreshed {
            let (_, i, _) = request.unwrap();
            let (key, _, mode) = &mut commands[i];
            *mode = BuildMode::Build;
            entries.get_mut(key).unwrap().history = History::default();
            if available {
                self.candidates.push((u32::MAX, i));
            }
        }
        (refreshed, self.candidates.len().min(BATCH))
    }

    pub(super) fn encode(
        &mut self,
        device: &wgpu::Device,
        encoder: &mut wgpu::CommandEncoder,
        entries: &mut Entries,
        commands: &[Command],
    ) {
        if self.candidates.len() > BATCH {
            self.candidates
                .select_nth_unstable_by(BATCH, |x, y| y.cmp(x));
            self.candidates.truncate(BATCH);
        }
        let read = self.read.get_or_insert_with(|| {
            device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("Triangle deformation samples"),
                size: BYTES * BATCH as u64,
                usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            })
        });
        for &(_, i) in &self.candidates {
            let (key, mesh, _) = &commands[i];
            let history = &mut entries.get_mut(key).unwrap().history;
            history.last_sample = Some(history.updates);
            let start = BYTES * self.pending.len() as u64;
            self.pending.push(key.clone());
            // Fixed interior points of equal vertex-count intervals keep
            // correspondence across updates without depending on topology.
            for k in 0..POINTS as u64 {
                let v = (2 * k + 1) * u64::from(key.buffers[1]) / (2 * POINTS as u64);
                encoder.copy_buffer_to_buffer(&mesh.positions, 12 * v, read, start + 12 * k, 12);
            }
        }
        let state = self.complete.clone();
        state.store(PENDING, Ordering::Release);
        encoder.map_buffer_on_submit(read, wgpu::MapMode::Read, .., move |result| {
            state.store(
                if result.is_ok() { READY } else { FAILED },
                Ordering::Release,
            );
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_map_releases_pending_geometry_and_disables_maintenance() {
        let mut monitor = Monitor::default();
        let sections: Arc<[[u32; 3]]> = Arc::from([[0, 3, 0]]);
        monitor.pending.push(Geometry {
            buffers: [0; 7],
            deforming: true,
            sections: Some(Arc::clone(&sections)),
        });
        monitor.complete.store(FAILED, Ordering::Release);
        let mut slot = Some(monitor);
        collect(&mut slot, &mut Entries::new());
        assert!(slot.is_none());
        assert_eq!(Arc::strong_count(&sections), 1);
    }

    #[test]
    fn empty_scene_retires_in_flight_work_and_resets_credit() {
        let mut monitor = Monitor::default();
        monitor.budget.spend(32, 32, None);
        let old = monitor.complete.clone();
        let mut slot = Some(monitor);
        collect(&mut slot, &mut Entries::new());
        old.store(READY, Ordering::Release);
        let current = slot.unwrap();
        assert_eq!(current.complete.load(Ordering::Acquire), PENDING);
        assert_eq!(current.budget.credit, 0);
    }

    #[test]
    fn ignore_rigid_motion_and_uniform_scale_but_detect_regrouping() {
        let rest: Sample = std::array::from_fn(|i| [i as f32, (i % 3) as f32, 0.]);
        let mut pose = rest.map(|[x, y, _]| [8. - 2. * y, 2. * x, 12.]);
        assert!(!distorted(&rest, &pose));
        pose.swap(0, POINTS - 1);
        assert!(distorted(&rest, &pose));
        assert!(distorted(&rest, &Sample::default()));
        assert!(!distorted(&Sample::default(), &Sample::default()));
    }

    #[test]
    fn late_or_invalid_measurements_cannot_replace_a_reference() {
        let rest: Sample = std::array::from_fn(|i| [i as f32, 0., 0.]);
        let mut h = History::default();
        h.accept(rest);
        assert!(h.reference.is_none());
        h.last_sample = Some(0);
        h.accept(rest);
        let mut pose = rest;
        pose[0][1] = f32::NAN;
        h.accept(pose);
        assert!(!h.distorted);
        pose[0][1] = 50.;
        h.accept(pose);
        assert!(h.distorted);
        assert_eq!(h.reference.as_deref(), Some(&rest));
    }

    #[test]
    fn small_frames_do_not_starve_intermittent_large_updates() {
        let mut budget = Budget::default();
        for _ in 1..UPDATES_PER_TRIANGLE {
            assert!(!budget.spend(10_000, 10_000, Some(10_000)));
            assert!(!budget.spend(1, 1, None));
        }
        assert!(budget.spend(10_000, 10_000, Some(10_000)));
    }

    #[test]
    fn budget_charges_primitives_and_bounds_saved_credit() {
        let mut budget = Budget::default();
        for _ in 1..UPDATES_PER_TRIANGLE {
            assert!(!budget.spend(10_000, 10_000, Some(10_000)));
        }
        assert!(budget.spend(10_000, 10_000, Some(10_000)));
        assert!(!budget.spend(10_000, 10_000, Some(10_000)));
        assert!(budget.spend(10_000, 10_000, Some(100)));
        for _ in 0..UPDATES_PER_TRIANGLE * 2 {
            assert!(!budget.spend(10_000, 10_000, None));
        }
        assert!(budget.spend(10_000, 10_000, Some(10_000)));
        assert!(!budget.spend(10_000, 10_000, Some(10_000)));
    }
}
