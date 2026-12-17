//! Optional bulk encoder for non-indexed, tightly packed float attributes.
//! The JavaScript encoders in hybrid-normals.ts and hybrid-surface.ts are the
//! reference. Keep their f64 arithmetic and round only at the same boundaries.
use jsc::{Ctx, TypedArrayType, Value};

// Bound scratch memory independently of the caller's storage buffer limits.
const MAX_TRIANGLES: usize = 1 << 18;

fn input(c: Ctx, arg: Value, len: Option<usize>) -> Option<Vec<f32>> {
    if !matches!(arg.typed_kind(c), TypedArrayType::Float32) {
        return None;
    }
    // JSC views expire at the next call into JSC. Finish copying one view
    // before inspecting another, even for aliases of the same ArrayBuffer.
    let bytes = arg.bytes(c)?;
    if bytes.is_empty()
        || bytes.len() > MAX_TRIANGLES * 36
        || len.is_some_and(|n| n * 4 != bytes.len())
    {
        return None;
    }
    let values: Vec<_> = bytes
        .chunks_exact(4)
        .map(|b| f32::from_ne_bytes([b[0], b[1], b[2], b[3]]))
        .collect();
    values.iter().all(|x| x.is_finite()).then_some(values)
}

pub(crate) fn encode(c: Ctx, args: &[Value]) -> Option<Vec<u8>> {
    let [p, normal, uv, color] = args else {
        return None;
    };
    let p = input(c, *p, None)?;
    if !p.len().is_multiple_of(9) {
        return None;
    }
    let count = p.len() / 9;
    let read = |a: Value, n| {
        if a.is_nullish(c) {
            Some(Vec::new())
        } else {
            input(c, a, n)
        }
    };
    let normal = read(*normal, Some(count * 9))?;
    let uv = read(*uv, Some(count * 6))?;
    let color = read(*color, Some(count * 9))?;
    // Leave Three's diagnostics for invalid UVs and unsupported layouts intact.
    if uv.iter().any(|v| v.abs() > 65504.0)
        || (!normal.is_empty() && (!uv.is_empty() || !color.is_empty()))
    {
        return None;
    }
    Some(pack(&p, &normal, &uv, &color))
}

fn xyz(p: &[f32]) -> [f64; 3] {
    [p[0] as f64, p[1] as f64, p[2] as f64]
}

fn direction([x, y, z]: [f64; 3], sign: f64) -> u32 {
    let len = (x * x + y * y + z * z).sqrt();
    let inv = if len == 0.0 { 1.0 } else { 1.0 / len };
    let bits = |t: f64| (511.0 * (t * inv * sign + 1.0)).round() as u32;
    bits(x) | (bits(y) << 10) | (bits(z) << 20)
}

// Three.DataUtils.toHalfFloat truncates the fraction, including subnormals.
fn half(x: f32) -> u32 {
    let bits = x.to_bits();
    let sign = (bits >> 16) & 0x8000;
    let exponent = ((bits >> 23) & 255) as i32 - 127;
    let m = bits & 0x7fffff;
    sign | match exponent {
        ..=-25 => 0,
        -24..=-15 => (m | 0x800000) >> (-exponent - 1),
        _ => (((exponent + 15) as u32) << 10) | (m >> 13),
    }
}

fn pack(p: &[f32], normal: &[f32], uv: &[f32], color: &[f32]) -> Vec<u8> {
    let records = if !uv.is_empty() && !color.is_empty() {
        2
    } else {
        1
    };
    let mut bytes = Vec::with_capacity(p.len() / 9 * 16 * records);
    let mut put = |word: u32| bytes.extend_from_slice(&word.to_ne_bytes());
    for (i, points) in p.chunks_exact(9).enumerate() {
        if !color.is_empty() {
            let rgb = &color[9 * i..9 * i + 9];
            let scale = rgb.iter().copied().fold(1.0_f32, f32::max);
            let gain = 255.0 / scale as f64;
            let byte = |v: f32| (v.max(0.0) as f64 * gain).round() as u32;
            for c in rgb.chunks_exact(3) {
                put(byte(c[0]) | (byte(c[1]) << 8) | (byte(c[2]) << 16));
            }
            put(scale.to_bits());
            if uv.is_empty() {
                continue;
            }
        }
        let a = xyz(points);
        let b = xyz(&points[3..]);
        let c = xyz(&points[6..]);
        let [x, y, z] = std::array::from_fn(|j| b[j] - a[j]);
        let [u, v, w] = std::array::from_fn(|j| c[j] - a[j]);
        if uv.is_empty() {
            let face = direction([y * w - z * v, z * u - x * w, x * v - y * u], 1.0);
            if normal.is_empty() {
                for _ in 0..3 {
                    put(face);
                }
            } else {
                for n in normal[9 * i..9 * i + 9].chunks_exact(3) {
                    put(direction(xyz(n), 1.0));
                }
            }
            put(face);
        } else {
            let st = &uv[6 * i..6 * i + 6];
            for pair in st.chunks_exact(2) {
                put(half(pair[0]) | (half(pair[1]) << 16));
            }
            let dy = st[3] as f64 - st[1] as f64;
            let dz = st[5] as f64 - st[1] as f64;
            let det = (st[2] as f64 - st[0] as f64) * dz - (st[4] as f64 - st[0] as f64) * dy;
            let sign = if det == 0.0 { 0.0 } else { det.signum() };
            let tangent = direction([x * dz - u * dy, y * dz - v * dy, z * dz - w * dy], sign);
            put(tangent | (u32::from(det < 0.0) << 30));
        }
    }
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    const TRI: [f32; 9] = [0., 0., 0., 1., 0., 0., 0., 1., 0.];

    fn words(data: Vec<u8>) -> Vec<u32> {
        data.chunks_exact(4)
            .map(|w| u32::from_ne_bytes(w.try_into().unwrap()))
            .collect()
    }

    #[test]
    fn half_matches_three_truncation() {
        assert_eq!(half(-0.0), 0x8000);
        assert_eq!(half(2f32.powi(-25)), 0);
        assert_eq!(half(2f32.powi(-24)), 1);
        assert_eq!(half(-2f32.powi(-15)), 0x8200);
        assert_eq!(half(2f32.powi(-14)), 0x0400);
        assert_eq!(half(1.0 + 0.75 / 1024.), 0x3c00);
        assert_eq!(half(-65504.), 0xfbff);
    }

    #[test]
    fn face_and_zero_normals() {
        let z = 511 | (511 << 10) | (1022 << 20);
        let zero = 511 | (511 << 10) | (511 << 20);
        assert_eq!(words(pack(&TRI, &[], &[], &[])), [z; 4]);
        assert_eq!(words(pack(&TRI, &[0.; 9], &[], &[])), [zero, zero, zero, z]);
        assert_eq!(words(pack(&[0.; 9], &[], &[], &[])), [zero; 4]);
    }

    #[test]
    fn tint_precedes_mirrored_uv_record() {
        let uv = [0., 0., -1., 0., 0., 1.];
        let color = [2., 1., -1., 0., 0., 1., 0., 0., 0.];
        let tangent = (511 << 10) | (511 << 20) | (1 << 30);
        let packed = words(pack(&TRI, &[], &uv, &color));
        assert_eq!(
            packed,
            [
                0x80ff,
                0x800000,
                0,
                2f32.to_bits(),
                0,
                0xbc00,
                0x3c000000,
                tangent
            ]
        );
    }
}
