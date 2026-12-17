//! Integer-aligned Canvas drawImage. Optional 8-bit clip. No extra opacity or canvas
//! transform. A refusal leaves every destination byte untouched.
use tiny_skia::{Mask, PixmapMut, PixmapRef, Rect, Transform};

#[derive(Clone, Copy)]
struct Tap {
    lo: usize,
    hi: usize,
    f: f32,
}

fn tap(coord: f32, last: usize) -> Tap {
    let left = coord - 0.5;
    Tap {
        // Cast saturates to zero at the left/top edge of the source.
        lo: (left as usize).min(last),
        hi: ((left + 1.0) as usize).min(last),
        f: (coord + 0.5).fract(),
    }
}

// Keep the same tap order, unit conversion, premultiplied alpha and final
// rounding as tiny-skia's high-precision Pad pattern. Rounding horizontal
// intermediates to bytes would subtly change the final result.
#[inline]
fn filter(
    top: &[[u8; 4]],
    bottom: &[[u8; 4]],
    x: Tap,
    fy: f32,
    dst: [u8; 4],
    coverage: u8,
) -> [u8; 4] {
    const UNIT: f32 = 1.0 / 255.0;
    let (tl, tr) = (top[x.lo], top[x.hi]);
    let (bl, br) = (bottom[x.lo], bottom[x.hi]);
    let fx = x.f;
    let p = (1.0 - fx) * (1.0 - fy);
    let q = fx * (1.0 - fy);
    let r = (1.0 - fx) * fy;
    let s = fx * fy;
    let mut src: [f32; 4] = std::array::from_fn(|i| {
        p * (tl[i] as f32 * UNIT)
            + q * (tr[i] as f32 * UNIT)
            + r * (bl[i] as f32 * UNIT)
            + s * (br[i] as f32 * UNIT)
    });
    if coverage != 255 {
        // MaskU8 uses division, not the reciprocal used by the RGBA loader.
        let factor = f32::from(coverage) / 255.0;
        for channel in &mut src {
            *channel *= factor;
        }
    }
    std::array::from_fn(|i| {
        let out = (dst[i] as f32 * UNIT) * (1.0 - src[3]) + src[i];
        (out * 255.0).round_ties_even() as u8
    })
}

pub(super) fn source_over(
    dst: &mut PixmapMut<'_>,
    src: PixmapRef<'_>,
    rect: Rect,
    transform: Transform,
    smoothing: bool,
    clip: Option<&Mask>,
) -> bool {
    // Leave tiled targets, fractional bounds and skew to the path
    // rasterizer. Pixmap constructors have validated sizes and byte lengths.
    if dst.width().max(dst.height()) >= 8192
        || rect.width() < 32.0
        || rect.height() < 16.0
        || [rect.left(), rect.top(), rect.right(), rect.bottom()]
            .iter()
            .any(|v| v.fract() != 0.0 || *v < 0.0)
        || rect.right() > dst.width() as f32
        || rect.bottom() > dst.height() as f32
        || clip.is_some_and(|mask| mask.width() != dst.width() || mask.height() != dst.height())
        || transform.has_skew()
        || !transform.is_valid()
    {
        return false;
    }
    let Some(m) = transform.invert() else {
        return false;
    };
    // Check actual pixel centers. After inverting a scale, the nominal right
    // edge of a full-size copy can round just beyond the source extent.
    if !m.is_finite()
        || m.sx <= 0.0
        || m.sy <= 0.0
        || (rect.left() + 0.5) * m.sx + m.tx < 0.0
        || (rect.top() + 0.5) * m.sy + m.ty < 0.0
        || (rect.right() - 0.5) * m.sx + m.tx > src.width() as f32
        || (rect.bottom() - 0.5) * m.sy + m.ty > src.height() as f32
    {
        return false;
    }

    let (x, y) = (rect.left() as usize, rect.top() as usize);
    let (w, h) = (rect.width() as usize, rect.height() as usize);
    let stride = dst.width() as usize;
    let (iw, ih) = (src.width() as usize, src.height() as usize);
    let (src, _) = src.data().as_chunks::<4>();
    let (dest, _) = dst.data_mut().as_chunks_mut::<4>();
    if !m.has_scale() {
        if clip.is_some() || m.tx.fract() != 0.0 || m.ty.fract() != 0.0 {
            return false;
        }
        let (u, v) = ((x as f32 + m.tx) as usize, (y as f32 + m.ty) as usize);
        if u + w > iw || v + h > ih {
            return false;
        }
        // Check the entire source region before overwriting even one row.
        for j in 0..h {
            let i = (v + j) * iw + u;
            if !src[i..i + w].iter().all(|px| px[3] == 255) {
                return false;
            }
        }
        for j in 0..h {
            let a = (v + j) * iw + u;
            let b = (y + j) * stride + x;
            dest[b..b + w].copy_from_slice(&src[a..a + w]);
        }
        return true;
    }
    if !smoothing {
        return false;
    }

    // Precompute the horizontal sample locations once, then stream rows.
    let taps: Vec<_> = (x..x + w)
        .map(|i| tap((i as f32 + 0.5) * m.sx + m.tx, iw - 1))
        .collect();
    for j in y..y + h {
        let row = tap((j as f32 + 0.5) * m.sy + m.ty, ih - 1);
        let top = &src[row.lo * iw..][..iw];
        let bottom = &src[row.hi * iw..][..iw];
        let out = &mut dest[j * stride + x..][..w];
        if let Some(mask) = clip {
            let coverage = &mask.data()[j * stride + x..][..w];
            for ((p, &col), &alpha) in out.iter_mut().zip(&taps).zip(coverage) {
                if alpha != 0 {
                    *p = filter(top, bottom, col, row.f, *p, alpha);
                }
            }
        } else {
            for (p, &col) in out.iter_mut().zip(&taps) {
                *p = filter(top, bottom, col, row.f, *p, 255);
            }
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use tiny_skia::{FilterQuality, Paint, Pattern, PixmapMut, PixmapRef, SpreadMode};

    fn random(seed: &mut u32) -> u32 {
        *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        *seed
    }
    fn pixels(w: usize, h: usize, seed: &mut u32, opaque: bool) -> Vec<u8> {
        let mut v = vec![];
        for _ in 0..w * h {
            let [r, g, b, a] = random(seed).to_le_bytes();
            let a = if opaque { 255 } else { a };
            v.extend_from_slice(&[r.min(a), g.min(a), b.min(a), a]);
        }
        v
    }
    #[test]
    fn matches_pattern() {
        let mut seed = 71523;
        for i in 0..640 {
            let iw = 1 + random(&mut seed) as usize % 198;
            let ih = 1 + random(&mut seed) as usize % 101;
            let w = 32 + random(&mut seed) as usize % 143;
            let h = 16 + random(&mut seed) as usize % 109;
            let (x, y) = (i % 5, i % 11);
            let rect = Rect::from_xywh(x as f32, y as f32, w as f32, h as f32).unwrap();
            let (stride, rows) = (w + x + 1, h + y + 2);
            let (u, v) = if i < 320 {
                (iw as f64 * 0.05, ih as f64 * 0.1)
            } else {
                (0., 0.)
            };
            let (cw, ch) = (iw as f64 - 2. * u, ih as f64 - 2. * v);
            let (kx, ky) = (w as f64 / cw, h as f64 / ch);
            let tr = Transform::from_row(
                kx as f32,
                0.,
                0.,
                ky as f32,
                (x as f64 - u * kx) as f32,
                (y as f64 - v * ky) as f32,
            );
            let src = pixels(iw, ih, &mut seed, i % 2 == 0);
            let mut dest = pixels(stride, rows, &mut seed, i % 3 == 0);
            let mask = (i % 4 >= 2).then(|| {
                let mut mask = Mask::new(stride as u32, rows as u32).unwrap();
                for (i, a) in mask.data_mut().iter_mut().enumerate() {
                    *a = match i % 5 {
                        0 => 0,
                        1 => 255,
                        _ => random(&mut seed) as u8,
                    };
                }
                mask
            });
            let mut reference = dest.clone();
            let pm = PixmapRef::from_bytes(&src, iw as u32, ih as u32).unwrap();
            let paint = Paint {
                shader: Pattern::new(pm, SpreadMode::Pad, FilterQuality::Bilinear, 1., tr),
                anti_alias: true,
                ..Default::default()
            };
            let mut dst =
                PixmapMut::from_bytes(&mut reference, stride as u32, rows as u32).unwrap();
            dst.fill_rect(rect, &paint, Transform::identity(), mask.as_ref());
            let mut out = PixmapMut::from_bytes(&mut dest, stride as u32, rows as u32).unwrap();
            assert!(source_over(&mut out, pm, rect, tr, true, mask.as_ref()));
            if let Some(k) = dest.iter().zip(&reference).position(|(a, b)| a != b) {
                panic!(
                    "case {i} {iw}x{ih} -> {w}x{h} at {k}: {} vs {}",
                    dest[k], reference[k]
                );
            }
        }
    }
    #[test]
    fn cropped_copy_and_fallback_are_atomic() {
        let mut src = pixels(73, 42, &mut 1, true);
        let rect = Rect::from_xywh(3., 1., 64., 32.).unwrap();
        let tr = Transform::from_translate(-2., -4.);
        let base = pixels(80, 39, &mut 4, false);
        let mut out = base.clone();
        let mut dst = PixmapMut::from_bytes(&mut out, 80, 39).unwrap();
        let pm = PixmapRef::from_bytes(&src, 73, 42).unwrap();
        assert!(source_over(&mut dst, pm, rect, tr, false, None));
        let mut expected = base.clone();
        for y in 0..32 {
            let i = ((1 + y) * 80 + 3) * 4;
            let j = ((5 + y) * 73 + 5) * 4;
            expected[i..][..64 * 4].copy_from_slice(&src[j..][..64 * 4]);
        }
        assert_eq!(out, expected);

        src[(36 * 73 + 68) * 4..][..4].fill(0);
        let pm = PixmapRef::from_bytes(&src, 73, 42).unwrap();
        let mut out = base.clone();
        let clip = Mask::new(81, 39).unwrap();
        let mut dst = PixmapMut::from_bytes(&mut out, 80, 39).unwrap();
        assert!(!source_over(
            &mut dst,
            pm,
            rect,
            Transform::from_scale(2., 2.),
            true,
            Some(&clip)
        ));
        assert_eq!(out, base);
        for (r, m) in [
            (rect, tr), // a transparent pixel at the very end
            (rect, Transform::from_translate(-2.25, -4.)),
            (rect, Transform::from_scale(1.2, 1.2)),
            (rect, Transform::from_skew(0., 0.5)),
            (rect, Transform::from_scale(0., 1.)),
            (Rect::from_xywh(3.5, 1., 64., 32.).unwrap(), tr),
            (Rect::from_xywh(-1., 1., 64., 32.).unwrap(), tr),
            (Rect::from_xywh(4., 1., 77., 32.).unwrap(), tr),
        ] {
            let mut dst = PixmapMut::from_bytes(&mut out, 80, 39).unwrap();
            assert!(!source_over(&mut dst, pm, r, m, false, None));
            assert_eq!(out, base);
        }
    }
}
