//! Center-split triangle trees for the three-mesh-bvh 0.10 packed ABI.
//! Keep partition order, padded bounds and relative child offsets byte-exact.
//! The JS implementation owns group selection, options, events and traversal.
use super::{Ctx, Geometry, Kind, MAX_FACES, Value};

type Box6 = [f32; 6];

// Three reports normalized attributes in JS numbers. Do the subtraction
// and conservative expansion in double precision before the f32 store.
fn triangle_bounds(c: Ctx, args: &[Value]) -> Option<Value> {
    let &[positions, index, stride, offset, norm, first, count] = args else {
        return None;
    };
    let geo = Geometry::from_js(c, positions, index, &[stride, offset, norm])?;
    let begin = first.to_u32(c) as usize;
    let n = count.to_u32(c) as usize;
    if n == 0 || begin.checked_add(n)? > geo.face_count()? {
        return None;
    }
    let mut result = Vec::with_capacity(n * 24);
    for face in begin..begin + n {
        let [a, b, d] = geo.triangle(face)?;
        for axis in 0..3 {
            let lo = a[axis].min(b[axis]).min(d[axis]);
            let hi = a[axis].max(b[axis]).max(d[axis]);
            let radius = (hi - lo) * 0.5;
            let center = (lo + radius) as f32;
            let padded = (radius + (lo.abs() + radius) * (f32::EPSILON as f64 * 0.5)) as f32;
            if !center.is_finite() || !padded.is_finite() {
                return None;
            }
            result.extend_from_slice(&center.to_ne_bytes());
            result.extend_from_slice(&padded.to_ne_bytes());
        }
    }
    Some(c.typed_array(Kind::Float32, n * 6, &result))
}

struct Primitive {
    bounds: Box6,
    source: usize,
}
struct Builder {
    max_depth: u32,
    leaf: usize,
    bytes: Vec<u8>,
}
impl Builder {
    fn append(&mut self, items: &mut [Primitive], start: usize, depth: u32) -> Option<()> {
        // Fall back before writing guest memory if the library needs to
        // issue a warning or a leaf cannot be represented by its 16-bit ABI.
        if depth >= self.max_depth || items.is_empty() {
            return None;
        }
        let mut min = [f32::INFINITY; 3];
        let mut max = [f32::NEG_INFINITY; 3];
        let mut lo = min;
        let mut hi = max;
        for p in items.iter() {
            for k in 0..3 {
                let x = p.bounds[2 * k];
                let r = p.bounds[2 * k + 1];
                if x - r < min[k] {
                    min[k] = x - r;
                }
                if x + r > max[k] {
                    max[k] = x + r;
                }
                if x < lo[k] {
                    lo[k] = x;
                }
                if x > hi[k] {
                    hi[k] = x;
                }
            }
        }
        let at = self.bytes.len();
        for x in min.into_iter().chain(max) {
            if !x.is_finite() {
                return None;
            }
            self.bytes.extend_from_slice(&x.to_ne_bytes());
        }
        let extent = |k: usize| f64::from(hi[k]) - f64::from(lo[k]);
        let mut axis = 0;
        for k in 1..3 {
            if extent(k) > extent(axis) {
                axis = k;
            }
        }
        let mut left = 0;
        if items.len() > self.leaf {
            let mid = (f64::from(lo[axis]) + f64::from(hi[axis])) / 2.;
            let mut right = items.len();
            // The library partitions in place with two cursors. Stable sort
            // would change raycast hit ordering for coincident triangles.
            while left < right {
                if f64::from(items[left].bounds[2 * axis]) < mid {
                    left += 1;
                } else if f64::from(items[right - 1].bounds[2 * axis]) >= mid {
                    right -= 1;
                } else {
                    items.swap(left, right - 1);
                    left += 1;
                    right -= 1;
                }
            }
        }
        if left == 0 || left == items.len() {
            self.bytes.extend_from_slice(&(start as u32).to_ne_bytes());
            self.bytes
                .extend_from_slice(&u16::try_from(items.len()).ok()?.to_ne_bytes());
            self.bytes.extend_from_slice(&u16::MAX.to_ne_bytes());
            return Some(());
        }
        self.bytes.extend_from_slice(&0u32.to_ne_bytes());
        self.bytes.extend_from_slice(&(axis as u32).to_ne_bytes());
        let (a, b) = items.split_at_mut(left);
        self.append(a, start, depth + 1)?;
        let relative = ((self.bytes.len() - at) / 32) as u32;
        self.bytes[at + 24..at + 28].copy_from_slice(&relative.to_ne_bytes());
        self.append(b, start + left, depth + 1)
    }
}

fn build(c: Ctx, args: &[Value]) -> Option<Value> {
    let &[bounds, index, first, count, origin, depth, leaf] = args else {
        return None;
    };
    if bounds.typed_kind(c) != Kind::Float32 {
        return None;
    }
    let width = match index.typed_kind(c) {
        Kind::Uint16 => 6,
        Kind::Uint32 => 12,
        _ => return None,
    };
    let start = first.to_u32(c) as usize;
    let len = count.to_u32(c) as usize;
    let offset = start.checked_sub(origin.to_u32(c) as usize)?;
    let max_depth = depth.to_u32(c);
    let leaf = leaf.to_u32(c) as usize;
    if len == 0
        || start.checked_add(len)? > MAX_FACES
        || !(1..=64).contains(&max_depth)
        || !(1..=65535).contains(&leaf)
    {
        return None;
    }
    let ib = start * width..(start + len) * width;
    let bb = offset * 24..(offset + len) * 24;
    let old = index.bytes(c)?.get(ib.clone())?.to_vec();
    let raw = bounds.bytes(c)?.get(bb.clone())?;
    let mut items = Vec::with_capacity(len);
    for (source, record) in raw.chunks_exact(24).enumerate() {
        let bounds: Box6 = std::array::from_fn(|k| {
            f32::from_ne_bytes(record[k * 4..k * 4 + 4].try_into().unwrap())
        });
        if !bounds
            .iter()
            .enumerate()
            .all(|(i, v)| v.is_finite() && (i % 2 == 0 || *v >= 0.))
        {
            return None;
        }
        items.push(Primitive { bounds, source });
    }
    let mut builder = Builder {
        max_depth,
        leaf,
        bytes: Vec::with_capacity(len.div_ceil(leaf) * 64),
    };
    builder.append(&mut items, start, 0)?;
    // Commit both permutations only after the whole tree passed validation.
    // No borrowed JSC slices may survive the next call into the engine.
    let dst = index.bytes(c)?.get_mut(ib)?;
    for (to, p) in dst.chunks_exact_mut(width).zip(&items) {
        let at = p.source * width;
        to.copy_from_slice(&old[at..at + width]);
    }
    let dst = bounds.bytes(c)?.get_mut(bb)?;
    for (to, p) in dst.chunks_exact_mut(24).zip(&items) {
        for (field, x) in to.chunks_exact_mut(4).zip(p.bounds) {
            field.copy_from_slice(&x.to_ne_bytes());
        }
    }
    Some(c.typed_array(Kind::Uint8, builder.bytes.len(), &builder.bytes))
}

pub(super) fn install(c: Ctx, mesh: Value) {
    mesh.set(
        c,
        "triangleBounds",
        c.function(|c, _, a| Ok(triangle_bounds(c, a).unwrap_or_else(|| c.null()))),
    );
    mesh.set(
        c,
        "centerTree",
        c.function(|c, _, a| Ok(build(c, a).unwrap_or_else(|| c.null()))),
    );
}
