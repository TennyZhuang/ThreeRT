//! Retained visibility and draw order for the r187 standard drawing pipeline.
//! Each world belongs to one renderer. Only dirty slots carry local bounds
//! and matrices. Removing a mesh from the active set costs no native mutation.
use std::cmp::Ordering;

const HEADER: usize = 32;
const OUTPUT: usize = 3;
const ROW: usize = 28;
const LIMIT: usize = 65_536;
const SORT: u32 = 1;
const REVERSED: u32 = 2;
const TRANSPARENT: u32 = 1;
const CULL: u32 = 2;

#[derive(Clone, Copy, Default)]
struct Object {
    id: u64,
    flags: u32,
    group: f64,
    order: f64,
    sphere: [f64; 4],
    depth_point: [f64; 4],
}

fn index(x: f64) -> Option<usize> {
    (x >= 0. && x <= LIMIT as f64 && x.fract() == 0.).then_some(x as usize)
}

fn transform(m: &[f64], p: &[f64]) -> [f64; 4] {
    let [x, y, z] = [p[0], p[1], p[2]];
    std::array::from_fn(|i| m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12])
}

impl Object {
    fn read(row: &[f64]) -> Option<Self> {
        if row.iter().any(|x| !x.is_finite())
            || row[1] < 0.
            || row[1] > 9_007_199_254_740_991.
            || row[1].fract() != 0.
        {
            return None;
        }
        let flags = index(row[2])? as u32;
        if flags > 3 {
            return None;
        }
        let m = &row[12..];
        // Sort around geometry.boundingSphere.center, even on a skinned or
        // instanced object whose own cull sphere has a different center.
        let depth_point = transform(m, &row[5..8]);
        let mut sphere = [0.; 4];
        if flags & CULL != 0 {
            let p = if row[5..8] == row[8..11] {
                depth_point
            } else {
                transform(m, &row[8..11])
            };
            let w = 1. / p[3];
            let len = |i: usize| m[i] * m[i] + m[i + 1] * m[i + 1] + m[i + 2] * m[i + 2];
            let scale = len(0).max(len(4)).max(len(8)).sqrt();
            sphere = [p[0] * w, p[1] * w, p[2] * w, row[11] * scale];
        }
        Some(Self {
            id: row[1] as u64,
            flags,
            group: row[3],
            order: row[4],
            sphere,
            depth_point,
        })
    }
    #[inline]
    fn outside(&self, planes: &[f64]) -> bool {
        if self.flags & CULL == 0 {
            return false;
        }
        let [x, y, z, radius] = self.sphere;
        planes
            .chunks_exact(4)
            .any(|p| p[0] * x + p[1] * y + p[2] * z + p[3] < -radius)
    }
}

#[derive(Clone, Copy)]
struct Draw {
    slot: usize,
    ordinal: usize,
    transparent: bool,
    id: u64,
    group: f64,
    order: f64,
    depth: f64,
    sort_depth: f64,
}

impl Draw {
    #[inline]
    fn compare(&self, b: &Self) -> Ordering {
        // r187's WebGPU painter sorts by group, renderOrder, clip-space Z,
        // then object ID. Ordered ordinals preserve material-group ties.
        // partial_cmp treats +/-0 as equal, like JavaScript's comparator.
        self.transparent
            .cmp(&b.transparent)
            .then_with(|| self.group.partial_cmp(&b.group).unwrap())
            .then_with(|| self.order.partial_cmp(&b.order).unwrap())
            .then_with(|| self.sort_depth.partial_cmp(&b.sort_depth).unwrap())
            .then_with(|| self.id.cmp(&b.id))
            .then_with(|| self.ordinal.cmp(&b.ordinal))
    }
}

#[derive(Default)]
pub(crate) struct World {
    slots: Vec<Option<Object>>,
    draws: Vec<Draw>,
    // A static shot need not repeat culling and sorting. Exact slot order
    // matters even with unchanged bounds (visibility, layers, material
    // groups and child reordering). Cache only a fully validated result.
    previous_view: Option<[f64; HEADER - 2]>,
    previous_keys: Vec<f64>,
}

impl World {
    /// Packet layout shared with android/runtime/project.ts. The first
    /// 32 doubles are count, change count, sort flags, capacity, the screen
    /// projection's Z row, and six normalized frustum planes. The live slot
    /// list shares its space with the ordered (ordinal, raw Z, slot) result.
    /// The tail contains 28 doubles per changed draw.
    pub(crate) fn project(&mut self, packet: &mut [f64]) -> Option<usize> {
        let (head, body) = packet.split_at_mut_checked(HEADER)?;
        let count = index(head[0])?;
        let changes = index(head[1])?;
        let mode = index(head[2])? as u32;
        let capacity = index(head[3])?;
        if mode > 3
            || count > capacity
            || changes > count
            || head[4..].iter().any(|x| !x.is_finite())
        {
            return None;
        }
        let (output, updates) = body.split_at_mut_checked(capacity * OUTPUT)?;
        if changes == 0
            && self.previous_view.as_ref().is_some_and(|v| *v == head[2..])
            && self.previous_keys == output[..count]
        {
            return Some(self.write(output));
        }
        self.previous_view = None;
        for row in updates.get(..changes * ROW)?.chunks_exact(ROW) {
            let slot = index(row[0])?;
            if slot >= LIMIT {
                return None;
            }
            let object = Object::read(row)?;
            if slot >= self.slots.len() {
                self.slots.resize(slot + 1, None)
            }
            self.slots[slot] = Some(object);
        }

        self.draws.clear();
        let proj = &head[4..8];
        let planes = &head[8..];
        for (ordinal, &key) in output[..count].iter().enumerate() {
            let slot = index(key)?;
            let obj = self.slots.get(slot)?.as_ref()?;
            if obj.outside(planes) {
                continue;
            }
            let [x, y, z, w] = obj.depth_point;
            let depth = proj[0] * x + proj[1] * y + proj[2] * z + proj[3] * w;
            if !depth.is_finite() {
                return None;
            }
            let transparent = obj.flags & TRANSPARENT != 0;
            let flip = transparent ^ (mode & REVERSED != 0);
            self.draws.push(Draw {
                slot,
                ordinal,
                depth,
                transparent,
                id: obj.id,
                group: obj.group,
                order: obj.order,
                sort_depth: if flip { -depth } else { depth },
            });
        }
        if mode & SORT != 0 {
            self.draws.sort_unstable_by(Draw::compare)
        }
        self.previous_keys.clear();
        self.previous_keys.extend_from_slice(&output[..count]);
        self.previous_view = Some(head[2..].try_into().ok()?);
        Some(self.write(output))
    }

    fn write(&self, output: &mut [f64]) -> usize {
        for (draw, out) in self.draws.iter().zip(output.chunks_exact_mut(OUTPUT)) {
            out[0] = draw.ordinal as f64;
            out[1] = draw.depth;
            out[2] = draw.slot as f64;
        }
        self.draws.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn packet(n: usize) -> Vec<f64> {
        let mut p = vec![0.; HEADER + (OUTPUT + ROW) * n];
        p[0] = n as f64;
        p[1] = n as f64;
        p[2] = SORT as f64;
        p[3] = n as f64;
        p[6] = 1.;
        for i in 0..n {
            p[HEADER + i] = i as f64;
            let row = &mut p[HEADER + n * OUTPUT + i * ROW..];
            row[0] = i as f64;
            row[1] = i as f64;
            row[11] = 1.;
            row[12] = 1.;
            row[17] = 1.;
            row[22] = 1.;
            row[27] = 1.;
        }
        p
    }
    fn row(p: &mut [f64], i: usize) -> &mut [f64] {
        let start = HEADER + p[3] as usize * OUTPUT + i * ROW;
        &mut p[start..start + ROW]
    }
    fn order(p: &[f64], n: usize) -> Vec<usize> {
        p[HEADER..]
            .chunks_exact(OUTPUT)
            .take(n)
            .map(|r| r[2] as usize)
            .collect()
    }
    #[test]
    fn skinned_bounds_and_camera_reuse() {
        let mut scene = World::default();
        let mut p = packet(2);
        p[8] = 1.; // camera plane x>=0
        let mesh = row(&mut p, 0);
        mesh[2] = CULL as f64;
        mesh[8] = 1.;
        mesh[12] = -2.;
        mesh[17] = 5.;
        mesh[24] = -3.;
        mesh[7] = 4.;
        mesh[10] = -20.;
        mesh[26] = 11.;
        let other = row(&mut p, 1);
        other[2] = CULL as f64;
        other[24] = -1.01;
        assert_eq!(scene.project(&mut p), Some(1));
        assert_eq!(order(&p, 1), vec![0]); // tangent at x=-5, radius 5
        assert_eq!(p[HEADER + 1], 15.); // depth about geometry center, not skin center
        p[1] = 0.;
        p[11] = 2.;
        p[7] = -3.;
        p[HEADER] = 1.;
        p[HEADER + 1] = 0.;
        assert_eq!(scene.project(&mut p), Some(2));
        assert_eq!(order(&p, 2), vec![1, 0]);
        assert_eq!(p[HEADER + 1], -3.);
        // Drop an object from the live set, then send just its replacement.
        p[0] = 1.;
        p[1] = 1.;
        p[HEADER] = 0.;
        row(&mut p, 0)[24] = -9.;
        assert_eq!(scene.project(&mut p), Some(0));
    }
    #[test]
    fn painter_ties_groups_transmission_and_reversed_depth() {
        let mut scene = World::default();
        for reversed in [false, true] {
            let mut p = packet(8);
            p[2] = if reversed { 3. } else { 1. };
            for (i, z) in [4., -1., 2., -5., 3., 9., 2., 2.].into_iter().enumerate() {
                let r = row(&mut p, i);
                r[26] = z;
                if i >= 4 {
                    r[2] = TRANSPARENT as f64;
                }
            }
            row(&mut p, 2)[3] = -1.;
            row(&mut p, 3)[4] = 2.;
            row(&mut p, 6)[1] = 99.;
            row(&mut p, 7)[1] = 99.;
            assert_eq!(scene.project(&mut p), Some(8));
            let expected = if reversed {
                vec![2, 0, 1, 3, 6, 7, 4, 5]
            } else {
                vec![2, 1, 0, 3, 5, 4, 6, 7]
            };
            assert_eq!(order(&p, 8), expected);
            // Compile and user sort callbacks require the original traversal order.
            p[2] = 0.;
            p[1] = 0.;
            for i in 0..8 {
                p[HEADER + i] = (7 - i) as f64;
            }
            assert_eq!(scene.project(&mut p), Some(8));
            assert_eq!(order(&p, 8), (0..8).rev().collect::<Vec<_>>());
        }
    }
    #[test]
    fn cached_draws_track_view_flags_visibility_slot_order_and_updates() {
        let mut scene = World::default();
        let mut p = packet(3);
        for i in 0..3 {
            let r = row(&mut p, i);
            r[2] = CULL as f64;
            r[24] = i as f64;
            r[26] = 3. - i as f64;
        }
        assert_eq!(scene.project(&mut p), Some(3));
        assert_eq!(order(&p, 3), vec![2, 1, 0]);
        p[1] = 0.;
        for _ in 0..2 {
            p[HEADER..HEADER + 3].copy_from_slice(&[0., 1., 2.]);
            assert_eq!(scene.project(&mut p), Some(3));
            assert_eq!(order(&p, 3), vec![2, 1, 0]);
            assert_eq!(p[HEADER], 2.);
        }
        p[HEADER..HEADER + 3].copy_from_slice(&[2., 0., 1.]);
        assert_eq!(scene.project(&mut p), Some(3));
        assert_eq!(p[HEADER], 0.); // changed traversal ordinal
        p[0] = 2.;
        p[2] = 0.;
        p[HEADER..HEADER + 2].copy_from_slice(&[0., 2.]);
        assert_eq!(scene.project(&mut p), Some(2));
        assert_eq!(order(&p, 2), vec![0, 2]);
        p[8] = 1.;
        p[11] = -2.;
        p[HEADER..HEADER + 2].copy_from_slice(&[0., 2.]);
        assert_eq!(scene.project(&mut p), Some(1));
        assert_eq!(order(&p, 1), vec![2]);
        p[1] = 1.;
        row(&mut p, 0)[24] = 3.;
        p[HEADER..HEADER + 2].copy_from_slice(&[0., 2.]);
        assert_eq!(scene.project(&mut p), Some(2));
        assert_eq!(order(&p, 2), vec![0, 2]);
    }
    #[test]
    fn reject_malformed_buffers_and_unbound_slots() {
        let mut world = World::default();
        assert_eq!(world.project(&mut []), None);
        let mut p = packet(1);
        p[1] = 0.;
        assert_eq!(world.project(&mut p), None);
        for (at, val) in [
            (0, -1.),
            (1, 2.),
            (2, 4.),
            (3, 65537.),
            (4, f64::NAN),
            (HEADER, 1.1),
            (HEADER + OUTPUT + 11, f64::INFINITY),
        ] {
            let mut p = packet(1);
            p[at] = val;
            assert_eq!(world.project(&mut p), None);
        }
    }
}
