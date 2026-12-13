//! Conservative segment/triangle rejection for count-only collision probes.
//! The original guest loop consumes every surviving segment, including
//! contacts close enough to a plane for roundoff or shared edges to matter.
use super::{Bounds, Ctx, Kind, STORE, Tree, V3, Value, dot, sub};

// Compare each typed view before fetching the next. A JSC call can
// relocate a backing buffer, so never hold a slice across a JS call.
fn validate(c: Ctx, args: &[Value]) -> bool {
    let &[handle, position, index, morph] = args else {
        return false;
    };
    let id = handle.to_u32(c);
    let data = morph.bytes(c);
    if !STORE.with_borrow(|s| {
        s.trees
            .get(&id)
            .is_some_and(|t| t.geo.morph.as_ref().map(|m| m.raw.as_ref()) == data.as_deref())
    }) {
        return false;
    }
    let Some(data) = position.bytes(c) else {
        return false;
    };
    if !STORE.with_borrow(|s| s.trees.get(&id).is_some_and(|t| t.geo.positions.as_ref() == data)) {
        return false;
    }
    let Some(indices) = index.bytes(c) else {
        return false;
    };
    STORE.with_borrow(|s| s.trees.get(&id).is_some_and(|t| t.geo.index.as_ref() == indices))
}

#[inline]
fn transform(m: &[f64], [x, y, z]: V3) -> V3 {
    let w = 1. / (m[3] * x + m[7] * y + m[11] * z + m[15]);
    std::array::from_fn(|i| (m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12]) * w)
}

#[inline]
fn cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

struct Segment {
    a: V3,
    b: V3,
    lo: V3,
    hi: V3,
    pad: f64,
}
impl Segment {
    fn new(m: &[f64], start: V3, end: V3) -> Self {
        let a = transform(m, start);
        let b = transform(m, end);
        let magnitude = (0..3)
            .map(|i| {
                (0..3)
                    .map(|j| m[i + j * 4].abs() * start[j].abs().max(end[j].abs()))
                    .sum::<f64>()
                    + m[i + 12].abs()
            })
            .fold(0., f64::max);
        let pad = 1e-7 * (1. + magnitude);
        let lo = std::array::from_fn(|i| a[i].min(b[i]) - pad);
        let hi = std::array::from_fn(|i| a[i].max(b[i]) + pad);
        Self { a, b, lo, hi, pad }
    }
    #[inline]
    fn overlaps(&self, bounds: Bounds) -> bool {
        (0..3).all(|i| self.lo[i] <= bounds.hi[i] as f64 && self.hi[i] >= bounds.lo[i] as f64)
    }
    // Separating axes: triangle normal then edge x segment on each side.
    fn triangle(&self, tri: [V3; 3]) -> bool {
        let gap = |n: V3| self.pad * (n[0].abs() + n[1].abs() + n[2].abs() + 1e-16);
        let normal = cross(sub(tri[1], tri[0]), sub(tri[2], tri[0]));
        let a = dot(normal, sub(self.a, tri[0]));
        let b = dot(normal, sub(self.b, tri[0]));
        let eps = gap(normal);
        if a.min(b) > eps || a.max(b) < -eps {
            return false;
        }
        let dir = sub(self.b, self.a);
        for i in 0..3 {
            let n = cross(dir, sub(tri[(i + 1) % 3], tri[i]));
            let a = dot(n, sub(self.a, tri[i]));
            let b = dot(n, sub(tri[(i + 2) % 3], tri[i]));
            let eps = gap(n);
            if a.min(a - b) > eps || a.max(a - b) < -eps {
                return false;
            }
        }
        true
    }
    fn may_hit(&self, tree: &Tree) -> bool {
        let mut node = 0;
        while node < tree.nodes.len() {
            let n = &tree.nodes[node];
            if !self.overlaps(n.bounds) {
                node = n.next as usize;
                continue;
            }
            if n.count != 0 {
                for face in &tree.faces[n.start as usize..(n.start + n.count) as usize] {
                    if self.overlaps(face.bounds)
                        && tree
                            .geo
                            .triangle(face.id as usize)
                            .is_none_or(|tri| self.triangle(tri))
                    {
                        return true;
                    }
                }
            }
            node += 1;
        }
        false
    }
}

fn array(c: Ctx, out: &[u32]) -> Value {
    // SAFETY: all elements initialized, native endian, copied by JSC.
    let bytes = unsafe { std::slice::from_raw_parts(out.as_ptr().cast(), out.len() * 4) };
    c.typed_array(Kind::Uint32, out.len(), bytes)
}

fn world_overlap(bounds: Bounds, m: &[f64; 22]) -> bool {
    for i in 0..3 {
        let mut lo = m[i + 12];
        let mut hi = lo;
        let mut scale = lo.abs();
        for j in 0..3 {
            let a = bounds.lo[j] as f64 * m[i + j * 4];
            let b = bounds.hi[j] as f64 * m[i + j * 4];
            lo += a.min(b);
            hi += a.max(b);
            scale += a.abs().max(b.abs());
        }
        let pad = 1e-7 * (1. + scale);
        if lo > m[19 + i] + pad || hi < m[16 + i] - pad {
            return false;
        }
    }
    true
}

// Traverse the source BVH in the world-space probe bounds. An exact
// endpoint test still governs admission. Restore original source order
// before returning and replay final scratch variables even on misses.
fn faces(c: Ctx, args: &[Value]) -> Option<Value> {
    let &[source, target, m, t] = args else {
        return None;
    };
    let source = source.to_u32(c);
    let target = target.to_u32(c);
    let m = super::geometry::layout(c, m)?;
    let t = super::geometry::layout(c, t)?;
    if m[3] != 0. || m[7] != 0. || m[11] != 0. || m[15] != 1. {
        return None;
    }
    let out = STORE.with_borrow(|s| {
        let src = s.trees.get(&source)?;
        let dst = s.trees.get(&target)?;
        let inside = |v: V3| (0..3).all(|i| v[i] >= m[16 + i] && v[i] <= m[19 + i]);
        // Compose a source-local to target-local map. The oriented
        // bounds can skip whole subtrees, unless that subtree can
        // still supply the final ray to be replayed by the guest.
        let mut oriented = t;
        for i in 0..3 {
            for j in 0..4 {
                oriented[4 * j + i] = t[i] * m[4 * j]
                    + t[i + 4] * m[4 * j + 1]
                    + t[i + 8] * m[4 * j + 2]
                    + t[i + 12] * m[4 * j + 3];
            }
        }
        let mut out = Vec::new();
        let mut last = None;
        let mut node = 0;
        while node < src.nodes.len() {
            let n = &src.nodes[node];
            let check_last = n.count != 0 || last.is_none_or(|id| n.start > id);
            let possible = world_overlap(n.bounds, &oriented);
            if (!possible && !check_last) || !world_overlap(n.bounds, &m) {
                node = n.next as usize;
                continue;
            }
            if n.count == 0 {
                node += 1;
                continue;
            }
            for face in &src.faces[n.start as usize..(n.start + n.count) as usize] {
                if (!possible && last.is_some_and(|id| id >= face.id)) || !world_overlap(face.bounds, &m) {
                    continue;
                }
                let points = src.geo.triangle(face.id as usize)?.map(|p| transform(&m, p));
                let accept = points.map(inside);
                for k in 0..2 {
                    if !accept[k] && !accept[k + 1] {
                        continue;
                    }
                    let a = points[k];
                    let b = points[k + 1];
                    let d = sub(a, b);
                    if dot(d, d).sqrt() < 1e-7 {
                        continue;
                    }
                    last = Some(last.map_or(face.id, |v: u32| v.max(face.id)));
                    if possible && Segment::new(&t, a, b).may_hit(dst) {
                        out.push(3 * face.id);
                        break;
                    }
                }
            }
            node += 1;
        }
        if let Some(id) = last {
            out.push(3 * id);
        }
        out.push(3 * (src.faces.len() as u32 - 1));
        out.sort_unstable();
        out.dedup();
        Some(out)
    })?;
    Some(array(c, &out))
}

// Each row of the target packet is a snapshot handle followed by the
// world-to-local transform. Return pair indices in original traversal order.
fn segments(c: Ctx, args: &[Value]) -> Option<Value> {
    let &[rays, handles] = args else {
        return None;
    };
    if rays.typed_kind(c) != Kind::Float64 || handles.typed_kind(c) != Kind::Float64 {
        return None;
    }
    let packet = handles.bytes(c)?;
    let count = packet.len() / (17 * 8);
    if count == 0 || count > 16 || packet.len() != count * 17 * 8 {
        return None;
    }
    let mut targets = Vec::new();
    for row in packet.chunks_exact(17 * 8) {
        let x: [f64; 17] =
            std::array::from_fn(|i| f64::from_ne_bytes(row[8 * i..8 * i + 8].try_into().unwrap()));
        if !x.iter().all(|v| v.is_finite()) {
            return None;
        }
        targets.push(x);
    }
    let data = rays.bytes(c)?;
    if data.is_empty() || data.len() > 4096 * 48 || data.len() % 48 != 0 {
        return None;
    }
    let out = STORE.with_borrow(|s| {
        let mut trees = Vec::new();
        for row in &targets {
            trees.push((s.trees.get(&(row[0] as u32))?, &row[1..]));
        }
        let mut out = Vec::new();
        let mut last = None;
        for (i, pair) in data.chunks_exact(48).enumerate() {
            let x: [f64; 6] =
                std::array::from_fn(|i| f64::from_ne_bytes(pair[8 * i..8 * i + 8].try_into().unwrap()));
            if !x.iter().all(|v| v.is_finite()) {
                return None;
            }
            let a = [x[0], x[1], x[2]];
            let b = [x[3], x[4], x[5]];
            let d = sub(a, b);
            if dot(d, d).sqrt() < 1e-7 {
                continue;
            }
            last = Some(i as u32);
            if trees.iter().any(|(tree, m)| Segment::new(m, a, b).may_hit(tree)) {
                out.push(i as u32);
            }
        }
        for offset in last.into_iter().chain(Some((data.len() / 48 - 1) as u32)) {
            if out.last().copied() != Some(offset) {
                out.push(offset);
            }
        }
        Some(out)
    })?;
    Some(array(c, &out))
}

pub(super) fn install(c: Ctx, mesh: Value) {
    mesh.set(
        c,
        "matches",
        c.function(|c, _, a| Ok(c.num(if validate(c, a) { 1. } else { 0. }))),
    );
    mesh.set(
        c,
        "probeFaces",
        c.function(|c, _, a| Ok(faces(c, a).unwrap_or_else(|| c.null()))),
    );
    mesh.set(
        c,
        "probeSegments",
        c.function(|c, _, a| Ok(segments(c, a).unwrap_or_else(|| c.null()))),
    );
}

#[test]
fn separating_axes_keep_edges_endpoints_and_near_coplanar_segments() {
    let m = [-1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.];
    for scale in [1e-6_f64, 1., 1e7] {
        let v = |x: f64, y: f64, z: f64| [scale * x, scale * y, scale * z];
        let [a, b, c] = [v(0., 0., 0.), v(1., 0., 0.), v(0., 1., 0.)];
        for tri in [[a, b, c], [c, b, a]] {
            let segment = |a, b| Segment::new(&m, a, b).triangle(tri);
            assert!(segment(v(0., 0., 1.), v(0., 0., 0.)));
            assert!(segment(v(-0.5, 0.5, -1.), v(-0.5, 0.5, 1.)));
            assert!(segment(v(-0.5, 0., 1e-12), v(-0.5, 0.5, 1e-12)));
            assert!(!segment(v(-0.9, 0.9, -1.), v(-0.9, 0.9, 1.)));
            assert!(!segment(v(0., 0., 1.), v(0., 0., 2.)));
        }
    }
}
