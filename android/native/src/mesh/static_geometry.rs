//! Pack one part of an indexed, rigid draw batch. Keep the first-use vertex
//! order of the JS path, including its f64 transform and final f32 rounding.
use super::{Ctx, Geometry, Kind, MAX_SOURCE, V3, Value, dot};

fn cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn bake(c: Ctx, args: &[Value]) -> Option<Value> {
    let &[p, n, index, matrix, base, ps, po, pn, ns, no, nn] = args else {
        return None;
    };
    if matrix.typed_kind(c) != Kind::Float64 || index.is_nullish(c) {
        return None;
    }
    let mut m = [0.; 19];
    let data = matrix.bytes(c)?;
    if !matches!(data.len(), 128 | 152) {
        return None;
    }
    let vector = data.len() == 152;
    for (v, bytes) in m.iter_mut().zip(data.chunks_exact(8)) {
        *v = f64::from_ne_bytes(bytes.try_into().ok()?);
        if !v.is_finite() {
            return None;
        }
    }
    if m[3] != 0. || m[7] != 0. || m[11] != 0. || m[15] != 1. {
        return None;
    }
    let columns: [V3; 3] = std::array::from_fn(|i| [m[4 * i], m[4 * i + 1], m[4 * i + 2]]);
    let [x, y, z] = columns;
    let [a, b, d] = [cross(y, z), cross(z, x), cross(x, y)];
    if dot(x, a) <= 0. {
        return None;
    }
    let base = base.to_u32(c);
    let pos = Geometry::from_js(c, p, index, &[ps, po, pn])?;
    let norm = Geometry::from_js(c, n, c.null(), &[ns, no, nn])?;
    let count = pos.face_count()? * 3;
    let vertices = pos.positions.len() / pos.stride;
    if vertices == 0
        || vertices != norm.positions.len() / norm.stride
        || norm.positions.len() % norm.stride != 0
        || (count + vertices * if vector { 9 } else { 6 }) * 4 > MAX_SOURCE
    {
        return None;
    }
    let mut remap = vec![u32::MAX; vertices];
    let mut words = Vec::<u8>::with_capacity((count + vertices * 6) * 4);
    let mut normals = Vec::with_capacity(vertices * 12);
    words.resize(count * 4, 0);
    let mut used = 0u32;
    for i in 0..count {
        let id = pos.vertex_id(i)?;
        let mapped = remap.get_mut(id)?;
        if *mapped == u32::MAX {
            let [px, py, pz] = pos.vertex(i, 0.)?;
            let [nx, ny, nz] = norm.vertex(id, 0.)?;
            let t: V3 = std::array::from_fn(|k| a[k] * nx + b[k] * ny + d[k] * nz);
            let scale = 1. / dot(t, t).sqrt();
            if !scale.is_finite() {
                return None;
            }
            for k in 0..3 {
                let coord = (x[k] * px + y[k] * py + z[k] * pz + m[12 + k]) as f32;
                if !coord.is_finite() {
                    return None;
                }
                words.extend_from_slice(&coord.to_ne_bytes());
                normals.extend_from_slice(&((t[k] * scale) as f32).to_ne_bytes());
            }
            *mapped = base.checked_add(used)?;
            used += 1;
        }
        words[4 * i..4 * i + 4].copy_from_slice(&mapped.to_ne_bytes());
    }
    words.extend_from_slice(&normals);
    if vector {
        let v = [m[16], m[17], m[18]].map(|v| (v as f32).to_ne_bytes());
        for _ in 0..used {
            words.extend_from_slice(v.as_flattened())
        }
    }
    Some(c.typed_array(Kind::Uint32, words.len() / 4, &words))
}

pub(super) fn install(c: Ctx, mesh: Value) {
    mesh.set(
        c,
        "bakeStatic",
        c.function(|c, _, args| Ok(bake(c, args).unwrap_or_else(|| c.null()))),
    );
}
