//! Arithmetic for the optional, digest-checked geometry hooks. Read each
//! input on every call. Animation can change a typed array without bumping
//! its BufferAttribute version. Never retain a JSC slice over a JSC call.

use super::{
    Ctx, Kind, MAX_FACES, MAX_SOURCE, Ray, STORE, V3, Value, dot, intersect, js_number, sub,
};
use std::time::Instant;

#[inline]
fn xyz(data: &[u8]) -> V3 {
    std::array::from_fn(|i| f32::from_ne_bytes(data[i * 4..i * 4 + 4].try_into().unwrap()) as f64)
}

fn positions(c: Ctx, view: Value) -> Option<usize> {
    if view.typed_kind(c) != Kind::Float32 {
        return None;
    }
    let n = view.bytes(c)?.len();
    (n >= 12 && n <= MAX_SOURCE && n % 12 == 0).then_some(n / 12)
}

// Match Box3.setFromBufferAttribute followed by BufferGeometry's second
// radius pass. total_cmp preserves Math.min/max signed-zero behavior.
fn sphere(data: &[u8]) -> Option<[f64; 4]> {
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for vertex in data.chunks_exact(12) {
        let p = xyz(vertex);
        for i in 0..3 {
            if !p[i].is_finite() {
                return None;
            }
            if p[i].total_cmp(&lo[i]).is_lt() {
                lo[i] = p[i];
            }
            if p[i].total_cmp(&hi[i]).is_gt() {
                hi[i] = p[i];
            }
        }
    }
    let center = std::array::from_fn(|i| (lo[i] + hi[i]) * 0.5);
    let mut r2 = 0.0_f64;
    for vertex in data.chunks_exact(12) {
        let d = sub(center, xyz(vertex));
        r2 = r2.max(dot(d, d));
    }
    Some([center[0], center[1], center[2], r2.sqrt()])
}

fn bounds(c: Ctx, args: &[Value]) -> Option<Value> {
    let &[position] = args else { return None };
    positions(c, position)?;
    let values = sphere(position.bytes(c)?)?;
    let bytes: [u8; 32] = std::array::from_fn(|i| values[i / 8].to_ne_bytes()[i % 8]);
    Some(c.typed_array(Kind::Float64, 4, &bytes))
}

const INSIDE: u8 = 0x80;
const PLANES: u8 = 0x3f;

// If both endpoints are beyond the same plane of the target's local
// box the segment cannot reach it. Use a generous guard band and keep
// uncertain contacts. This applies only to bounded, rigid segments.
fn outside([x, y, z]: V3, m: &[f64; 22]) -> u8 {
    let mut code = 0;
    for i in 0..3 {
        let a = m[i] * x;
        let b = m[i + 4] * y;
        let c = m[i + 8] * z;
        let d = m[i + 12];
        let value = a + b + c + d;
        let padding = 1e-6 * (1. + a.abs() + b.abs() + c.abs() + d.abs());
        if value < m[16 + i] - padding {
            code |= 1 << i;
        } else if value > m[19 + i] + padding {
            code |= 8 << i;
        }
    }
    code
}

// Endpoints are shared by many indexed edges. Classify them once per
// query, in exactly the same order of arithmetic as Vector3.applyMatrix4.
fn classify(data: &[u8], m: &[f64; 22], target: Option<&[f64; 22]>) -> Option<Vec<u8>> {
    let mut result = vec![0; data.len() / 12];
    for (code, vertex) in result.iter_mut().zip(data.chunks_exact(12)) {
        let [x, y, z] = xyz(vertex);
        let w = 1. / (m[3] * x + m[7] * y + m[11] * z + m[15]);
        let point: V3 =
            std::array::from_fn(|i| (m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12]) * w);
        if !point.iter().all(|v| v.is_finite()) {
            return None;
        }
        if (0..3).all(|i| m[16 + i] <= point[i] && point[i] <= m[19 + i]) {
            *code = INSIDE;
        }
        if let Some(t) = target {
            *code |= outside(point, t);
        }
    }
    Some(result)
}

fn candidates<const N: usize>(
    index: &[u8],
    codes: &[u8],
    read: impl Fn([u8; N]) -> usize,
) -> Option<Vec<u32>> {
    let limit = index.len() / (3 * N);
    if limit == 0 || limit > MAX_FACES || index.len() != limit * 3 * N {
        return None;
    }
    let mut out = Vec::new();
    let mut last = None;
    for (face, tri) in index.chunks_exact(3 * N).enumerate() {
        let at = |j: usize| {
            codes
                .get(read(tri[j * N..j * N + N].try_into().unwrap()))
                .copied()
        };
        let (a, b, c) = (at(0)?, at(1)?, at(2)?);
        if (a | b | c) & INSIDE == 0 {
            continue;
        }
        let offset = 3 * face as u32;
        last = Some(offset);
        let keep = |p: u8, q: u8| (p | q) & INSIDE != 0 && (p & q & PLANES) == 0;
        if keep(a, b) || keep(b, c) {
            out.push(offset);
        }
    }
    // Preserve the last guest ray and the last pair of scratch vectors.
    for offset in last.into_iter().chain(Some(3 * (limit - 1) as u32)) {
        if out.last().copied() != Some(offset) {
            out.push(offset);
        }
    }
    Some(out)
}

pub(super) fn layout(c: Ctx, view: Value) -> Option<[f64; 22]> {
    if view.typed_kind(c) != Kind::Float64 {
        return None;
    }
    let bytes: &[u8; 22 * 8] = (&*view.bytes(c)?).try_into().ok()?;
    let m: [f64; 22] =
        std::array::from_fn(|i| f64::from_ne_bytes(bytes[i * 8..i * 8 + 8].try_into().unwrap()));
    m.iter().all(|v| v.is_finite()).then_some(m)
}

fn endpoints(c: Ctx, args: &[Value]) -> Option<Value> {
    let [position, index, config, rest @ ..] = args else {
        return None;
    };
    let target = match rest {
        [] => None,
        [t] => Some(layout(c, *t)?),
        _ => return None,
    };
    let m = layout(c, *config)?;
    positions(c, *position)?;
    let inside = classify(position.bytes(c)?, &m, target.as_ref())?;
    let kind = index.typed_kind(c);
    let ids = index.bytes(c)?;
    let out = match kind {
        Kind::Uint16 => candidates(ids, &inside, |bytes| u16::from_ne_bytes(bytes) as usize)?,
        Kind::Uint32 => candidates(ids, &inside, |bytes| u32::from_ne_bytes(bytes) as usize)?,
        _ => return None,
    };
    // SAFETY: u32 is densely packed. JSC copies the initialized elements.
    let bytes = unsafe { std::slice::from_raw_parts(out.as_ptr().cast(), out.len() * 4) };
    Some(c.typed_array(Kind::Uint32, out.len(), bytes))
}

// Rodrigues rotation with a separate pivot and axis per vertex. Keep the
// guest's evaluation order, including pivot addition before the cross term.
// Trig is supplied by the caller to keep JSC's Math.sin/cos rounding.
#[inline]
fn rotate(v: V3, pivot: Option<V3>, axis: V3, cos: f64, sin: f64) -> V3 {
    let proj = dot(axis, v);
    std::array::from_fn(|i| {
        let (j, k) = ((i + 1) % 3, (i + 2) % 3);
        let x = match pivot {
            Some(p) => p[i] + v[i] * cos,
            None => v[i] * cos,
        };
        x + (axis[j] * v[k] - axis[k] * v[j]) * sin + axis[i] * proj * (1. - cos)
    })
}

fn weighted(c: Ctx, args: &[Value]) -> Option<()> {
    let &[
        dst,
        dst_normal,
        src,
        normal,
        pivots,
        axes,
        weights,
        scale,
        copy_zero,
    ] = args
    else {
        return None;
    };
    let count = positions(c, src)?;
    for view in [dst, normal, dst_normal, pivots, axes] {
        if positions(c, view)? != count {
            return None;
        }
    }
    let scale = js_number(c, scale);
    let copy_zero = copy_zero.to_u32(c) != 0;
    if !scale.is_finite()
        || weights.typed_kind(c) != Kind::Float32
        || weights.bytes(c)?.len() != count * 4
    {
        return None;
    }
    // JavaScript writes f32 results after rotating each position and
    // normal by the same weighted angle. Calculate the pair once in f64,
    // avoiding a second, expanded trig stream crossing the JS bridge.
    let mut p = src.bytes(c)?.to_vec();
    let mut n = normal.bytes(c)?.to_vec();
    let pivots = pivots.bytes(c)?.to_vec();
    let axes = axes.bytes(c)?.to_vec();
    let weights = weights.bytes(c)?;
    for (i, value) in weights.chunks_exact(4).enumerate() {
        let angle = f32::from_ne_bytes(value.try_into().ok()?) as f64 * scale;
        if !angle.is_finite() {
            return None;
        }
        if copy_zero && angle == 0. {
            continue;
        }
        let (sin, cos) = angle.sin_cos();
        let start = i * 12;
        let axis = xyz(&axes[start..]);
        let pivot = xyz(&pivots[start..]);
        let local = sub(xyz(&p[start..]), pivot);
        let point = rotate(local, Some(pivot), axis, cos, sin);
        let direction = rotate(xyz(&n[start..]), None, axis, cos, sin);
        for (output, result) in [(&mut p, point), (&mut n, direction)] {
            for (dst, x) in output[start..start + 12].chunks_exact_mut(4).zip(result) {
                dst.copy_from_slice(&(x as f32).to_ne_bytes());
            }
        }
    }
    dst.bytes(c)?.copy_from_slice(&p);
    dst_normal.bytes(c)?.copy_from_slice(&n);
    Some(())
}

// Match BufferGeometry.computeVertexNormals. Arithmetic on Vector3 is f64,
// but the intermediate accumulator is rounded to f32 after *every* face.
// Reuse the raycaster's stride, signed normalization and index validation.
fn normals(c: Ctx, args: &[Value]) -> Option<Value> {
    let &[position, index, stride, offset, normalized] = args else {
        return None;
    };
    let geo = super::Geometry::from_js(c, position, index, &[stride, offset, normalized])?;
    let faces = geo.face_count()?;
    let count = geo.positions.len() / geo.stride;
    if count > MAX_SOURCE / 12 {
        return None;
    }
    let mut out = vec![[0_f32; 3]; count];
    for face in 0..faces {
        let [a, b, c] = geo.triangle(face)?;
        let cb = sub(c, b);
        let ab = sub(a, b);
        let cross: V3 = std::array::from_fn(|i| {
            let (j, k) = ((i + 1) % 3, (i + 2) % 3);
            cb[j] * ab[k] - cb[k] * ab[j]
        });
        for k in 0..3 {
            let normal = out.get_mut(geo.vertex_id(3 * face + k)?)?;
            for i in 0..3 {
                normal[i] = if geo.step == 0 {
                    cross[i] as f32
                } else {
                    (normal[i] as f64 + cross[i]) as f32
                };
            }
        }
    }
    for normal in &mut out {
        let v = normal.map(f64::from);
        let length = dot(v, v).sqrt();
        if !length.is_finite() {
            return None;
        }
        let scale = if length == 0. { 1. } else { 1. / length };
        *normal = v.map(|x| (x * scale) as f32);
    }
    // SAFETY: [f32; 3] has no padding and JSC copies the initialized bytes.
    let bytes = unsafe { std::slice::from_raw_parts(out.as_ptr().cast(), count * 12) };
    Some(c.typed_array(Kind::Float32, count * 3, bytes))
}

// Count-only intersection batches. The caller has already run the normal
// mesh broad phase and supplies local rays, world origins and distance
// ranges. Verify live geometry once per batch, never across JS turns.
fn batch_count(c: Ctx, args: &[Value]) -> Option<u32> {
    const RECORD: usize = 11;
    let &[handle, position, index, layout] = args else {
        return None;
    };
    let start = Instant::now();
    let id = jsc::to_int32(js_number(c, handle)) as u32;
    if layout.typed_kind(c) != Kind::Float64
        || position.typed_kind(c) != Kind::Float32
        || index.typed_kind(c) != Kind::Uint16
    {
        return None;
    }
    let bytes = position.bytes(c)?;
    STORE.with_borrow(|s| {
        let geo = &s.trees.get(&id)?.geo;
        (geo.kind == Kind::Float32
            && geo.step == 2
            && geo.offset == 0
            && geo.stride == 12
            && !geo.normalized
            && geo.morph.is_none()
            && geo.positions.as_ref() == bytes)
            .then_some(())
    })?;
    let ids = index.bytes(c)?;
    STORE.with_borrow(|s| (s.trees.get(&id)?.geo.index.as_ref() == ids).then_some(()))?;
    let params = layout.bytes(c)?;
    let (words, tail) = params.as_chunks::<8>();
    if !tail.is_empty()
        || !(16 + RECORD..=16 + 32 * RECORD).contains(&words.len())
        || (words.len() - 16) % RECORD != 0
    {
        return None;
    }
    let m: [f64; 16] = std::array::from_fn(|i| f64::from_ne_bytes(words[i]));
    if !m.iter().all(|x| x.is_finite()) {
        return None;
    }
    STORE.with_borrow_mut(|s| {
        let tree = s.trees.get_mut(&id)?;
        let (mut count, mut candidates) = (0, 0);
        for record in words[16..].chunks_exact(RECORD) {
            let p: [f64; RECORD] = std::array::from_fn(|i| f64::from_ne_bytes(record[i]));
            let ray = Ray::new([p[0], p[1], p[2]], [p[3], p[4], p[5]])?;
            if !p[6..10].iter().all(|x| x.is_finite()) || p[10].is_nan() {
                return None;
            }
            let faces = tree.query(&ray);
            candidates += faces.len() as u64;
            for face in faces {
                let tri = tree.geo.triangle(face as usize)?;
                let Some([x, y, z]) = intersect(&ray, tri) else {
                    continue;
                };
                let w = 1. / (m[3] * x + m[7] * y + m[11] * z + m[15]);
                let world = std::array::from_fn(|i| {
                    (m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12]) * w
                });
                let delta = sub([p[6], p[7], p[8]], world);
                let distance = dot(delta, delta).sqrt();
                if !distance.is_finite() {
                    return None;
                }
                if distance >= p[9] && distance <= p[10] {
                    count += 1;
                }
            }
        }
        let rays = ((words.len() - 16) / RECORD) as u64;
        s.rays += rays;
        s.candidates += candidates;
        s.triangles += rays * tree.faces.len() as u64;
        s.query_ns += start.elapsed().as_nanos() as u64;
        Some(count)
    })
}

// Decode via the same stride/offset and normalization rules as CPU queries.
// Return a fresh buffer, never a view into application-owned storage.
fn unpack(c: Ctx, args: &[Value]) -> Option<Value> {
    let &[input, stride, offset, normalized] = args else {
        return None;
    };
    let data = super::Geometry::from_js(c, input, c.null(), &[stride, offset, normalized])?;
    let len = data.positions.len() / data.stride;
    if len == 0 || len > MAX_SOURCE / 12 || data.positions.len() % data.stride != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(len * 12);
    for i in 0..len {
        for v in data.vertex(i, 0.)? {
            out.extend_from_slice(&(v as f32).to_ne_bytes());
        }
    }
    Some(c.typed_array(Kind::Float32, len * 3, &out))
}

pub(super) fn install(c: Ctx, mesh: Value) {
    mesh.set(
        c,
        "unpackTriples",
        c.function(|c, _, a| Ok(unpack(c, a).unwrap_or_else(|| c.null()))),
    );
    mesh.set(
        c,
        "vertexNormals",
        c.function(|c, _, a| Ok(normals(c, a).unwrap_or_else(|| c.null()))),
    );
    mesh.set(
        c,
        "batchCount",
        c.function(|c, _, a| Ok(batch_count(c, a).map_or_else(|| c.null(), |x| c.num(x as f64)))),
    );
    mesh.set(
        c,
        "rotateTriples",
        c.function(|c, _, a| Ok(c.num(if weighted(c, a).is_some() { 1. } else { 0. }))),
    );
    mesh.set(
        c,
        "sphere",
        c.function(|c, _, a| Ok(bounds(c, a).unwrap_or_else(|| c.null()))),
    );
    mesh.set(
        c,
        "endpointFaces",
        c.function(|c, _, a| Ok(endpoints(c, a).unwrap_or_else(|| c.null()))),
    );
}
