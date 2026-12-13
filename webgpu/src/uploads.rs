//! Three.js dynamic attributes frequently mark an entire array dirty. Small
//! per-page snapshots let us upload only the changed span without relying on
//! JS object identity, geometry-specific assumptions or hashes.
use std::{collections::HashMap, ops::Range};
use wgpu::BufferUsages as U;

const LIMIT: usize = 1024 * 1024;
const MAX_ENTRY: usize = 128 * 1024;
const MAX_COUNT: usize = 128;

#[derive(Default)]
pub(crate) struct History {
    bytes: usize,
    buffers: HashMap<u32, Box<[u8]>>,
}

impl History {
    /// Any GPU copy, clear, destruction or untracked partial write drops the
    /// snapshot. Storage, indirect, mappable and query buffers never enter it.
    pub fn forget(&mut self, id: u32) {
        if let Some(old) = self.buffers.remove(&id) {
            self.bytes -= old.len();
        }
    }

    pub fn update(&mut self, id: u32, usage: U, size: u64, dst: u64, src: &[u8]) -> Range<usize> {
        let full = 0..src.len();
        let readonly = U::VERTEX | U::INDEX | U::COPY_DST | U::COPY_SRC;
        if !usage.intersects(U::VERTEX | U::INDEX) || !readonly.contains(usage) {
            return full;
        }
        if dst != 0 || size != src.len() as u64 || !(256..=MAX_ENTRY).contains(&src.len()) {
            self.forget(id);
            return full;
        }
        if let Some(prior) = self.buffers.get_mut(&id) {
            if prior.len() == src.len() {
                let range = diff(prior, src);
                prior[range.clone()].copy_from_slice(&src[range.clone()]);
                return range;
            }
            self.forget(id);
        }
        if self.bytes + src.len() <= LIMIT && self.buffers.len() < MAX_COUNT {
            self.buffers.insert(id, src.into());
            self.bytes += src.len();
        }
        full
    }
}

/// Both ends are rounded out to a WebGPU copy boundary. Stop after finding the
/// first and last differences so sparse updates still cost at most one command.
fn diff(old: &[u8], src: &[u8]) -> Range<usize> {
    debug_assert_eq!(old.len(), src.len());
    debug_assert_eq!(src.len() % 4, 0);
    if old == src {
        return 0..0;
    }
    let mut start = 0;
    let mut end = src.len();
    while start + 64 <= end && old[start..start + 64] == src[start..start + 64] {
        start += 64;
    }
    while start + 4 <= end && old[start..start + 4] == src[start..start + 4] {
        start += 4;
    }
    while start + 64 <= end && old[end - 64..end] == src[end - 64..end] {
        end -= 64;
    }
    while start + 4 <= end && old[end - 4..end] == src[end - 4..end] {
        end -= 4;
    }
    start..end
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_attribute_writes_upload_only_the_exact_changed_span() {
        let mut cache = History::default();
        let usage = U::COPY_SRC | U::COPY_DST | U::VERTEX;
        let mut data = [7u8; 1024];
        assert_eq!(cache.update(1, usage, 1024, 0, &data), 0..1024);
        assert_eq!(cache.update(1, usage, 1024, 0, &data), 0..0);
        data[217] = 9;
        data[528] = 3;
        assert_eq!(cache.update(1, usage, 1024, 0, &data), 216..532);
        assert_eq!(cache.update(1, usage, 1024, 0, &data), 0..0);
        data[1023] = 1;
        assert_eq!(cache.update(1, usage, 1024, 0, &data), 1020..1024);
        assert_eq!(cache.update(1, usage, 1024, 124, &data[..16]), 0..16);
        assert_eq!(cache.update(1, usage, 1024, 0, &data), 0..1024);
        cache.forget(1);
        assert_eq!(cache.bytes, 0);
    }

    #[test]
    fn no_stale_gpu_writes_or_unbounded_memory() {
        let mut cache = History::default();
        let usage = U::COPY_DST | U::VERTEX;
        let data = vec![1; MAX_ENTRY];
        for u in [U::STORAGE, U::QUERY_RESOLVE, U::MAP_WRITE, U::INDIRECT] {
            for _ in 0..2 {
                assert_eq!(
                    cache.update(1, usage | u, MAX_ENTRY as u64, 0, &data),
                    0..MAX_ENTRY
                );
            }
        }
        assert_eq!(cache.bytes, 0);
        for id in 1..1000 {
            cache.update(id, usage, MAX_ENTRY as u64, 0, &data);
        }
        assert_eq!(cache.bytes, LIMIT);
        assert_eq!(cache.update(999, usage, MAX_ENTRY as u64, 0, &data), 0..MAX_ENTRY);
        cache.forget(1);
        cache.update(999, usage, MAX_ENTRY as u64, 0, &data);
        assert_eq!(cache.update(999, usage, MAX_ENTRY as u64, 0, &data), 0..0);
    }
}
