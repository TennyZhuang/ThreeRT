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
    if !STORE.with_borrow(|s| {
        s.trees
            .get(&id)
            .is_some_and(|t| t.geo.positions.as_ref() == data)
    }) {
        return false;
    }
    let Some(indices) = index.bytes(c) else {
        return false;
    };
    STORE.with_borrow(|s| {
        s.trees
            .get(&id)
            .is_some_and(|t| t.geo.index.as_ref() == indices)
    })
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

// A conservative occupancy map for repeated segment queries. Store one
// 64-cell X interval as a word. A clear word can reject empty space inside
// the root box before walking the BVH. Only face bounds populate the map,
// so clipping and quantization must merely be monotone on each axis.
const ROWS: usize = 32;
pub(super) struct Coverage {
    bits: Box<[u64]>,
    lo: V3,
    scale: V3,
}

impl Coverage {
    pub(super) fn reserve(
        n: usize,
        cost: &mut usize,
        budget: usize,
    ) -> Option<std::cell::OnceCell<Option<Self>>> {
        const BYTES: usize = ROWS * ROWS * size_of::<u64>();
        if !(32..=250_000).contains(&n) || budget - *cost < BYTES {
            return None;
        }
        // Account for the full allocation even though ordinary raycasts
        // never need to materialize it.
        *cost += BYTES;
        Some(std::cell::OnceCell::new())
    }

    fn new(tree: &Tree) -> Option<Self> {
        let root = tree.nodes[0].bounds;
        let lo = root.lo.map(f64::from);
        let scale = std::array::from_fn(|i| {
            let extent = root.hi[i] as f64 - lo[i];
            let cells = if i == 0 { 64 } else { ROWS };
            // Rounding a flat mesh outwards by one f32 ULP must not turn
            // every coplanar face into a full-depth slab.
            if extent > 4.0 * f32::EPSILON as f64 * (1.0 + lo[i].abs()) {
                cells as f64 / extent
            } else {
                0.
            }
        });
        let mut grid = Self {
            lo,
            scale,
            bits: vec![0; ROWS * ROWS].into_boxed_slice(),
        };
        let mut work = 0;
        for f in &tree.faces {
            let (mask, y, v, z, w) =
                grid.span(f.bounds.lo.map(f64::from), f.bounds.hi.map(f64::from));
            // Very large triangles make a dense grid expensive and unhelpful.
            work += (v - y + 1) * (w - z + 1);
            if work > tree.faces.len() * 32 {
                return None;
            }
            for row in z..=w {
                for column in y..=v {
                    grid.bits[row * ROWS + column] |= mask;
                }
            }
        }
        Some(grid)
    }

    #[inline]
    fn span(&self, lo: V3, hi: V3) -> (u64, usize, usize, usize, usize) {
        let index = |v: f64, i: usize| {
            (((v - self.lo[i]) * self.scale[i]) as usize).min(if i == 0 { 63 } else { ROWS - 1 })
        };
        let mask = (u64::MAX << index(lo[0], 0)) & (u64::MAX >> (63 - index(hi[0], 0)));
        (
            mask,
            index(lo[1], 1),
            index(hi[1], 1),
            index(lo[2], 2),
            index(hi[2], 2),
        )
    }

    #[inline]
    fn overlaps(&self, seg: &Segment) -> bool {
        let (mask, y, v, z, w) = self.span(seg.lo, seg.hi);
        // A long sweep is cheaper to test against the hierarchy directly.
        if w - z + v - y > 8 {
            return true;
        }
        for row in z..=w {
            for column in y..=v {
                if self.bits[row * ROWS + column] & mask != 0 {
                    return true;
                }
            }
        }
        false
    }
}

impl Tree {
    fn coverage(&self) -> Option<&Coverage> {
        self.coverage
            .as_ref()?
            .get_or_init(|| Coverage::new(self))
            .as_ref()
    }
}

struct Segment {
    a: V3,
    b: V3,
    lo: V3,
    hi: V3,
    pad: f64,
}
impl Segment {
    fn padding(m: &[f64], start: V3, end: V3) -> f64 {
        let magnitude = (0..3)
            .map(|i| {
                (0..3)
                    .map(|j| m[i + j * 4].abs() * start[j].abs().max(end[j].abs()))
                    .sum::<f64>()
                    + m[i + 12].abs()
            })
            .fold(0., f64::max);
        1e-7 * (1. + magnitude)
    }
    fn new(m: &[f64], start: V3, end: V3) -> Self {
        Self::padded(m, start, end, Self::padding(m, start, end))
    }
    #[inline]
    fn padded(m: &[f64], start: V3, end: V3, pad: f64) -> Self {
        Self::local(transform(m, start), transform(m, end), pad)
    }
    #[inline]
    fn local(a: V3, b: V3, pad: f64) -> Self {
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
        // The endpoint box can cover a whole subtree for a long diagonal.
        // Intersect its expanded slabs over [0,1] before visiting leaves.
        let inv = sub(self.b, self.a).map(f64::recip);
        let mut node = 0;
        while node < tree.nodes.len() {
            let n = &tree.nodes[node];
            if !self.overlaps(n.bounds) || !self.crosses(n.bounds, inv) {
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

    #[inline]
    fn crosses(&self, bounds: Bounds, inv: V3) -> bool {
        let (mut begin, mut end) = (0_f64, 1_f64);
        for (i, scale) in inv.into_iter().enumerate() {
            // The endpoint test already covers parallel and tiny directions.
            if !scale.is_finite() {
                continue;
            }
            let a = (bounds.lo[i] as f64 - self.a[i] - self.pad) * scale;
            let b = (bounds.hi[i] as f64 - self.a[i] + self.pad) * scale;
            begin = begin.max(a.min(b));
            end = end.min(a.max(b));
        }
        begin <= end
    }
}

impl Tree {
    // A handle owns an immutable byte snapshot. Without the manifest's
    // version guarantee, validate() compares all raw views on every reuse.
    pub(super) fn all_vertices(&self) -> Option<[V3; 2]> {
        *self.vertex_bounds.get_or_init(|| {
            let g = &self.geo;
            if g.morph.is_some() || g.stride == 0 {
                return None;
            }
            let mut lo = [f64::INFINITY; 3];
            let mut hi = [f64::NEG_INFINITY; 3];
            for record in g.positions.chunks_exact(g.stride) {
                let p = super::Geometry::components(record.get(g.offset..)?, g.kind, g.normalized)?;
                for i in 0..3 {
                    if !p[i].is_finite() {
                        return None;
                    }
                    lo[i] = lo[i].min(p[i]);
                    hi[i] = hi[i].max(p[i]);
                }
            }
            Some([lo, hi])
        })
    }
}

fn array(c: Ctx, out: &[u32]) -> Value {
    // SAFETY: all elements initialized, native endian, copied by JSC.
    let bytes = unsafe { std::slice::from_raw_parts(out.as_ptr().cast(), out.len() * 4) };
    c.typed_array(Kind::Uint32, out.len(), bytes)
}

fn affine_overlap(lo: V3, hi: V3, m: &[f64], dest_lo: &[f64], dest_hi: &[f64]) -> bool {
    (0..3).all(|i| {
        let mut min = m[12 + i];
        let mut max = min;
        let mut scale = min.abs();
        for j in 0..3 {
            let a = lo[j] * m[4 * j + i];
            let b = hi[j] * m[4 * j + i];
            min += a.min(b);
            max += a.max(b);
            scale += a.abs().max(b.abs());
        }
        let pad = 1e-7 * (1. + scale);
        !(min > dest_hi[i] + pad || max < dest_lo[i] - pad)
    })
}

fn identity(m: &[f64]) -> bool {
    m[..16]
        == [
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
        ]
}

fn world_overlap(bounds: Bounds, m: &[f64; 22]) -> bool {
    affine_overlap(
        bounds.lo.map(f64::from),
        bounds.hi.map(f64::from),
        m,
        &m[16..19],
        &m[19..22],
    )
}

// Read-only indexed triangle traversal. A face with any vertex in
// the query box survives. The guest's original guard still runs on
// candidates, including the last face to preserve its scratch vectors.
fn box_faces(c: Ctx, args: &[Value]) -> Option<Value> {
    let &[source, config] = args else { return None };
    let source = source.to_u32(c);
    let m = super::geometry::layout(c, config)?;
    if m[3] != 0. || m[7] != 0. || m[11] != 0. || m[15] != 1. {
        return None;
    }
    let out = STORE.with_borrow(|s| {
        let src = s.trees.get(&source)?;
        let mut out = Vec::new();
        let mut node = 0;
        while node < src.nodes.len() {
            let n = &src.nodes[node];
            if !world_overlap(n.bounds, &m) {
                node = n.next as usize;
                continue;
            }
            if n.count != 0 {
                for face in &src.faces[n.start as usize..(n.start + n.count) as usize] {
                    if !world_overlap(face.bounds, &m) {
                        continue;
                    }
                    let tri = src.geo.triangle(face.id as usize)?;
                    if tri.into_iter().any(|vertex| {
                        let p = transform(&m, vertex);
                        (0..3).all(|i| p[i] >= m[16 + i] && p[i] <= m[19 + i])
                    }) {
                        out.push(3 * face.id);
                    }
                }
            }
            node += 1;
        }
        out.push(3 * u32::try_from(src.faces.len().checked_sub(1)?).ok()?);
        out.sort_unstable();
        out.dedup();
        Some(out)
    })?;
    Some(array(c, &out))
}

// Boolean, non-recursive queries over a single standard Mesh can finish in
// one traversal. Match r187's world sphere, local box, face winding and far
// checks. The JS loop still sees the last ray and both final scratch vectors.
fn any_hit(tree: &Tree, a: V3, b: V3, inv: &[f64; 22], world: &[f64; 22]) -> Option<bool> {
    let seg = Segment::new(inv, a, b);
    if !seg.overlaps(tree.nodes[0].bounds)
        || tree.coverage().is_some_and(|grid| !grid.overlaps(&seg))
    {
        return Some(false);
    }
    let delta = sub(b, a);
    let far = dot(delta, delta).sqrt();
    let dir = delta.map(|x| x * far.recip());
    let center = sub([world[16], world[17], world[18]], a);
    let dist2 = dot(center, center);
    let radius2 = world[19] * world[19];
    if dist2 > radius2 {
        let along = dot(center, dir);
        let d2 = dist2 - along * along;
        if d2 > radius2 {
            return Some(false);
        }
        let half = (radius2 - d2).sqrt();
        if along + half < 0. {
            return Some(false);
        }
        let t = if along - half < 0. {
            along + half
        } else {
            along - half
        };
        let d: V3 = std::array::from_fn(|k| (a[k] + dir[k] * t) - a[k]);
        if dot(d, d) > far * far {
            return Some(false);
        }
    }
    let origin = seg.a;
    let local: V3 =
        std::array::from_fn(|k| inv[k] * dir[0] + inv[k + 4] * dir[1] + inv[k + 8] * dir[2]);
    let length = dot(local, local).sqrt();
    let scale = length.recip();
    // Limit BVH traversal to the transformed segment. Keep the original
    // world-distance test below for exact inclusivity at the endpoint.
    let limit = length * far + seg.pad;
    let ray = super::Ray::with_max_t(origin, local.map(|x| x * scale), limit)?;
    let (mut lo, mut hi) = (f64::NEG_INFINITY, f64::INFINITY);
    for i in 0..3 {
        let t = (inv[16 + i] - origin[i]) * ray.inv[i];
        let u = (inv[19 + i] - origin[i]) * ray.inv[i];
        if t.is_nan() || u.is_nan() {
            return None;
        }
        lo = lo.max(t.min(u));
        hi = hi.min(t.max(u));
    }
    if lo > hi || hi < 0. {
        return Some(false);
    }
    let mut node = 0;
    while node < tree.nodes.len() {
        let n = &tree.nodes[node];
        if !n.bounds.intersects(&ray) {
            node = n.next as usize;
            continue;
        }
        for f in &tree.faces[n.start as usize..(n.start + n.count) as usize] {
            if !f.bounds.intersects(&ray) {
                continue;
            }
            if let Some(p) =
                super::intersect_side(&ray, tree.geo.triangle(f.id as usize)?, world[20] as u8)
            {
                let d = sub(transform(world, p), a);
                if dot(d, d).sqrt() <= far {
                    return Some(true);
                }
            }
        }
        node += 1;
    }
    Some(false)
}

// Traverse the source BVH in the world-space probe bounds. An exact
// endpoint test still governs admission. Restore original source order
// before returning and replay final scratch variables even on misses.
fn faces(c: Ctx, args: &[Value]) -> Option<Value> {
    let [source, target, m, t, min_length, mask, rest @ ..] = args else {
        return None;
    };
    let (source, target, m, t, min_length, mask) = (*source, *target, *m, *t, *min_length, *mask);
    let world = match rest {
        [] => None,
        [values] => {
            let transform = super::geometry::layout(c, *values)?;
            if transform[19] < 0.
                || ![0., 1., 2.].contains(&transform[20])
                || !(0.0..=7.0).contains(&transform[21])
            {
                return None;
            }
            Some(transform)
        }
        _ => return None,
    };
    let min_length = super::js_number(c, min_length);
    let mask = mask.to_u32(c);
    if !min_length.is_finite() || min_length <= 0. || !(1..=7).contains(&mask) {
        return None;
    }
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
        // A publisher may have edited either the box or the raw vertices
        // since the last query. Reject stale bounds before pruning edges.
        // Include unreferenced vertices, as BufferGeometry.computeBoundingBox does.
        let [lo, hi] = dst.all_vertices()?;
        if !(0..3).all(|i| lo[i] >= t[16 + i] && hi[i] <= t[19 + i]) {
            return None;
        }
        let local = identity(&m);
        let overlaps = |bounds: Bounds| {
            if local {
                (0..3).all(|k| bounds.lo[k] as f64 <= m[k + 19] && bounds.hi[k] as f64 >= m[k + 16])
            } else {
                world_overlap(bounds, &m)
            }
        };
        let mut hits = 0u32;
        let mut last_hits = 0u32;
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
            if (!possible && !check_last) || !overlaps(n.bounds) {
                node = n.next as usize;
                continue;
            }
            if n.count == 0 {
                node += 1;
                continue;
            }
            for face in &src.faces[n.start as usize..(n.start + n.count) as usize] {
                if (!possible && last.is_some_and(|id| id >= face.id)) || !overlaps(face.bounds) {
                    continue;
                }
                let points = src
                    .geo
                    .triangle(face.id as usize)?
                    .map(|p| if local { p } else { transform(&m, p) });
                let accept = points.map(inside);
                let mut found = 0;
                let mut touched = false;
                for k in 0..3 {
                    let next = (k + 1) % 3;
                    if mask & (1 << k) == 0 || (!accept[k] && !accept[next]) {
                        continue;
                    }
                    let a = points[k];
                    let b = points[next];
                    let d = sub(a, b);
                    if dot(d, d).sqrt() < min_length {
                        continue;
                    }
                    touched = true;
                    if !possible {
                        continue;
                    }
                    if let Some(w) = &world {
                        let (a, b) = if (w[21] as u32) & (1 << k) != 0 {
                            (b, a)
                        } else {
                            (a, b)
                        };
                        found += u32::from(any_hit(dst, a, b, &t, w)?);
                    } else if Segment::new(&t, a, b).may_hit(dst) {
                        out.push(3 * face.id);
                        break;
                    }
                }
                hits += found;
                if touched && last.is_none_or(|id| face.id > id) {
                    last = Some(face.id);
                    last_hits = found;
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
        Some((out, hits - last_hits))
    })?;
    let result = array(c, &out.0);
    if out.1 > 0 {
        result.set(c, "counted", c.num(out.1 as f64));
    }
    Some(result)
}

// Copy the small list of indices before borrowing positions from JSC.
// The position stream can be much larger than the sample. Never clone it
// or assume the buffer is unchanged between calls.
fn endpoints(c: Ctx, input: Value, matrix: Value, layout: &[Value]) -> Option<Vec<V3>> {
    if matrix.typed_kind(c) != Kind::Float64 {
        return None;
    }
    let raw = matrix.bytes(c)?;
    if raw.len() != 128 {
        return None;
    }
    let m: [f64; 16] =
        std::array::from_fn(|i| f64::from_ne_bytes(raw[i * 8..i * 8 + 8].try_into().unwrap()));
    if !m.iter().all(|x| x.is_finite()) || m[3] != 0. || m[7] != 0. || m[11] != 0. || m[15] != 1. {
        return None;
    }
    if layout.is_empty() && input.typed_kind(c) == Kind::Float64 {
        let data = input.bytes(c)?;
        if data.is_empty() || data.len() > 4096 * 48 || data.len() % 48 != 0 {
            return None;
        }
        return Some(
            data.chunks_exact(24)
                .map(|p| {
                    let v = std::array::from_fn(|i| {
                        f64::from_ne_bytes(p[i * 8..i * 8 + 8].try_into().unwrap())
                    });
                    transform(&m, v)
                })
                .collect(),
        );
    }
    let &[position, stride, offset, normalized] = layout else {
        return None;
    };
    if input.typed_kind(c) != Kind::Uint32 {
        return None;
    }
    let kind = position.typed_kind(c);
    let width = match kind {
        Kind::Float32 => 4,
        Kind::Int16 | Kind::Uint16 => 2,
        Kind::Int8 | Kind::Uint8 => 1,
        _ => return None,
    };
    let stride = stride.to_u32(c) as usize;
    let offset = offset.to_u32(c) as usize;
    let normalized = normalized.to_u32(c) != 0;
    if !(3..=256).contains(&stride) || offset > stride - 3 {
        return None;
    }
    let indices = input.bytes(c)?;
    if indices.is_empty() || indices.len() > 4096 * 8 || indices.len() % 8 != 0 {
        return None;
    }
    let indices = indices.to_vec();
    let data = position.bytes(c)?;
    if data.len() % (stride * width) != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(indices.len() / 4);
    for bytes in indices.chunks_exact(4) {
        let index = u32::from_ne_bytes(bytes.try_into().ok()?) as usize;
        let start = index
            .checked_mul(stride)?
            .checked_add(offset)?
            .checked_mul(width)?;
        let v = super::Geometry::components(data.get(start..)?, kind, normalized)?;
        out.push(transform(&m, v));
    }
    Some(out)
}

// Each row of the target packet is a snapshot handle followed by the
// world-to-local transform. Return pair indices in original traversal order.
fn segments(c: Ctx, args: &[Value]) -> Option<Value> {
    let [rays, handles, threshold, matrix, layout @ ..] = args else {
        return None;
    };
    let threshold = super::js_number(c, *threshold);
    if !threshold.is_finite() || threshold < 0. {
        return None;
    }
    if handles.typed_kind(c) != Kind::Float64 {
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
    let points = endpoints(c, *rays, *matrix, layout)?;
    // Outside the combined endpoint box no target can contribute. Test
    // it once per target, before transforming hundreds of individual rays.
    // Non-finite packets must still replay the unmodified guest loop.
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for vertex in &points {
        for i in 0..3 {
            let x = vertex[i];
            if !x.is_finite() {
                return None;
            }
            lo[i] = lo[i].min(x);
            hi[i] = hi[i].max(x);
        }
    }
    let out = STORE.with_borrow(|s| {
        let mut trees = Vec::new();
        for (bit, row) in targets.iter().enumerate() {
            let tree = s.trees.get(&(row[0] as u32))?;
            let bounds = tree.nodes.first()?.bounds;
            if affine_overlap(
                lo,
                hi,
                &row[1..],
                &bounds.lo.map(f64::from),
                &bounds.hi.map(f64::from),
            ) {
                // The maximum absolute component over this packet bounds
                // the roundoff allowance for every individual endpoint.
                let pad = Segment::padding(&row[1..], lo, hi);
                let m = &row[1..];
                // Detect axis-aligned scale/translation once per target.
                let diagonal =
                    m[15] == 1. && [1, 2, 3, 4, 6, 7, 8, 9, 11].iter().all(|&i| m[i] == 0.);
                trees.push((tree, m, 1u32 << bit, pad, tree.coverage(), diagonal));
            }
        }
        let mut out = Vec::new();
        let mut last = None;
        for (i, pair) in points.chunks_exact(2).enumerate() {
            let a = pair[0];
            let b = pair[1];
            let d = sub(a, b);
            let length = dot(d, d).sqrt();
            if !length.is_finite() || (length == 0. && threshold == 0.) {
                // No caller-side zero guard. Replay the original normalization
                // and all its observable scratch writes.
                return None;
            }
            if length < threshold {
                continue;
            }
            last = Some(i as u32);
            // Each packet has <= 16 targets and <= 4096 segments. Keep
            // a candidate mask with each index, so JS can replay the
            // last ray without intersecting every disjoint object.
            let mut mask = 0;
            for &(tree, m, flag, pad, grid, diagonal) in &trees {
                let seg = if diagonal {
                    let map = |p: V3| std::array::from_fn(|i| p[i] * m[5 * i] + m[i + 12]);
                    Segment::local(map(a), map(b), pad)
                } else {
                    Segment::padded(m, a, b, pad)
                };
                if seg.overlaps(tree.nodes[0].bounds)
                    && grid.is_none_or(|g| g.overlaps(&seg))
                    && seg.may_hit(tree)
                {
                    mask |= flag;
                }
            }
            if mask != 0 {
                out.push(mask << 16 | i as u32);
            }
        }
        for offset in last.into_iter().chain(Some((points.len() / 2 - 1) as u32)) {
            if out.last().map(|word| word & 0xffff) != Some(offset) {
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
        "boxFaces",
        c.function(|c, _, a| Ok(box_faces(c, a).unwrap_or_else(|| c.null()))),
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
    let m = [
        -1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
    ];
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

#[test]
fn coverage_preserves_boundaries_and_expires_when_pose_bounds_expand() {
    use super::{MAX_BYTES, Morph, tests::triangles};
    let faces: Vec<_> = (0..96)
        .map(|i| {
            let x = (i % 12) as f32 * 4.;
            let y = (i / 12) as f32 * 4.;
            [[x, y, 0.], [x + 0.5, y, 0.], [x, y + 0.5, 0.]]
        })
        .collect();
    let mut src = triangles(&faces);
    src.morph = Some(Morph {
        raw: triangles(&vec![[[2., 0., 0.]; 3]; faces.len()]).positions,
        weight: 0.,
        relative: true,
    });
    let mut tree = Tree::build(src, MAX_BYTES).unwrap();
    let mut exercised = 0;
    for weight in [0., 0.5, 1., 0.] {
        tree.set_weight(weight).unwrap();
        let grid = tree.coverage().unwrap();
        for i in 0..faces.len() {
            for p in tree.geo.triangle(i).unwrap() {
                for delta in [0., 1e-9, 1.] {
                    let segment = Segment::local([p[0], p[1], delta], [p[0], p[1], -delta], 1e-7);
                    assert!(grid.overlaps(&segment));
                }
            }
        }
        for y in 0..64 {
            for x in 0..80 {
                let a = [x as f64 * 0.6, y as f64 * 0.5, -0.1];
                let b = [a[0] + 0.25, a[1] + 0.25, 0.1];
                let q = Segment::local(a, b, 1e-6);
                if !grid.overlaps(&q) {
                    exercised += 1;
                    assert!(!q.may_hit(&tree));
                }
            }
        }
    }
    assert!(exercised > 1000);
    let cost = Tree::build(triangles(&faces), MAX_BYTES).unwrap().cost;
    let tight = Tree::build(triangles(&faces), cost - 1).unwrap();
    assert!(tight.cost < cost && tight.coverage().is_none());
}
