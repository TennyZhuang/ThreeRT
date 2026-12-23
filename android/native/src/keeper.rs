//! When a page's memory is worth tidying. A collection stops the page for 50 ms or more, so it waits for the end
//! of a load, where a page leaves most behind: archives it has unpacked, images it has uploaded, geometry it has
//! moved into other buffers. Ordinary play is left to the script engine.
use std::time::{Duration, Instant};

/// A reply smaller than this is a page's traffic, not a load.
const LOAD: usize = 256 << 10;
/// A load has ended once nothing has arrived for this long.
const QUIET: Duration = Duration::from_millis(1500);
/// Growth since the last time that makes it worth the pause.
const WORTH: u64 = 128 << 20;
/// Images are looked at again after this, for those which nobody has used in the meantime.
const IDLE: Duration = Duration::from_secs(6);
/// Android repeats that memory is short as long as it is.
const PATIENCE: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Task {
    Nothing,
    /// Mark idle images, or drop those marked before.
    Trim,
    /// Trim, and collect the script heap.
    Collect,
}

#[derive(Default)]
pub(crate) struct Keeper {
    arrived: Option<Instant>,
    trim: Option<Instant>,
    collected: Option<Instant>,
    held: u64,
}

impl Keeper {
    /// `bytes` were handed to the page.
    pub fn arrived(&mut self, bytes: usize, now: Instant) {
        if bytes >= LOAD {
            self.arrived = Some(now);
        }
    }

    /// Once per frame. `held` measures the memory of the process and is only asked after a load.
    pub fn due(&mut self, now: Instant, short: bool, held: impl FnOnce() -> u64) -> Task {
        let rested = self.collected.is_none_or(|t| now - t >= PATIENCE);
        if short && rested {
            return self.collect(now);
        }
        if self.arrived.is_some_and(|t| now - t >= QUIET) {
            self.arrived = None;
            if held() >= self.held + WORTH {
                return self.collect(now);
            }
        }
        if self.trim.is_some_and(|t| now >= t) {
            self.trim = None;
            return Task::Trim;
        }
        Task::Nothing
    }

    fn collect(&mut self, now: Instant) -> Task {
        self.arrived = None;
        self.collected = Some(now);
        self.trim = Some(now + IDLE);
        Task::Collect
    }

    /// What the process holds after a collection.
    pub fn settled(&mut self, held: u64) {
        self.held = held;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_once_a_load_has_ended_and_left_enough_behind() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut k = Keeper::default();
        k.arrived(1000, at(0));
        assert_eq!(k.due(at(9000), false, || panic!("small replies are no load")), Task::Nothing);
        k.arrived(LOAD, at(10_000));
        k.arrived(LOAD, at(11_000));
        assert_eq!(k.due(at(12_400), false, || panic!("still loading")), Task::Nothing);
        assert_eq!(k.due(at(12_500), false, || WORTH), Task::Collect);
        k.settled(100 << 20);
        // Images are marked with the collection and dropped once, some seconds later.
        assert_eq!(k.due(at(18_400), false, || 0), Task::Nothing);
        assert_eq!(k.due(at(18_500), false, || 0), Task::Trim);
        assert_eq!(k.due(at(60_000), false, || 0), Task::Nothing);
        k.arrived(LOAD, at(61_000));
        assert_eq!(k.due(at(63_000), false, || (100 << 20) + WORTH - 1), Task::Nothing);
        assert_eq!(k.due(at(64_000), false, || panic!("asked once per load")), Task::Nothing);
    }

    #[test]
    fn shortage_collects_at_once_but_not_every_frame() {
        let start = Instant::now();
        let mut k = Keeper::default();
        assert_eq!(k.due(start, true, || 0), Task::Collect);
        assert_eq!(k.due(start + Duration::from_secs(1), true, || 0), Task::Nothing);
        assert_eq!(k.due(start + PATIENCE, true, || 0), Task::Collect);
    }
}
