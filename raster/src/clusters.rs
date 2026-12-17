//! Retain bounds for consecutive triangles of large static meshes.
//! Only indices cross the render boundary. No positions, normals, materials
//! or attribute bindings are rewritten. Small connected triangles can cover
//! an entire surface. Only reject blocks outside the viewing frustum.
use jsc::{Ctx, TypedArrayType as Kind, Value};

const GROUP: usize = 24 * 3;
const MAX_VERTICES: usize = 1_500_000;

struct Cluster {
    center: [f32; 3],
    radius: f32,
}

struct Clusters {
    blocks: Vec<Cluster>,
    vertices: usize,
    indices: Option<Vec<u32>>,
}

impl Clusters {
    fn build(points: &[[f32; 3]], indices: Option<Vec<u32>>) -> Option<Self> {
        let vertices = indices.as_ref().map_or(points.len(), Vec::len);
        if !(3..=MAX_VERTICES).contains(&vertices)
            || vertices % 3 != 0
            || points.len() > MAX_VERTICES
        {
            return None;
        }
        let mut blocks = Vec::with_capacity(vertices.div_ceil(GROUP));
        let mut scratch = [[0.; 3]; GROUP];
        for start in (0..vertices).step_by(GROUP) {
            let end = (start + GROUP).min(vertices);
            let chunk = if let Some(ids) = &indices {
                for (p, &id) in scratch.iter_mut().zip(&ids[start..end]) {
                    *p = *points.get(id as usize)?;
                }
                &scratch[..end - start]
            } else {
                &points[start..end]
            };
            let mut lo = chunk[0];
            let mut hi = lo;
            for xyz in chunk {
                for k in 0..3 {
                    if !(xyz[k].abs() <= 1e8) {
                        return None;
                    }
                    lo[k] = lo[k].min(xyz[k]);
                    hi[k] = hi[k].max(xyz[k]);
                }
            }
            let center = std::array::from_fn(|i| 0.5 * (lo[i] + hi[i]));
            let d = sub(hi, center);
            blocks.push(Cluster {
                center,
                radius: dot(d, d).sqrt(),
            });
        }
        Some(Self {
            blocks,
            vertices,
            indices,
        })
    }

    // Column-major object-to-clip transform. Bound each side plane in object
    // space, including nonuniform scales. Leave near/far clipping to the GPU.
    fn select(&self, data: &[f32; 16], dst: &mut [u32], front_to_back: bool) -> Option<usize> {
        if dst.len() < self.vertices || !data.iter().all(|v| v.is_finite()) {
            return None;
        }
        let row = |i: usize| [data[i], data[i + 4], data[i + 8]];
        let w = row(3);
        let plane = |i: usize, sign: f32| {
            let p = std::array::from_fn(|k| w[k] + sign * row(i)[k]);
            (p, data[15] + sign * data[12 + i], dot(p, p).sqrt())
        };
        let sides = [plane(0, 1.), plane(0, -1.), plane(1, 1.), plane(1, -1.)];
        let mut order = Vec::with_capacity(self.blocks.len());
        for (i, block) in self.blocks.iter().enumerate() {
            let depth = dot(w, block.center) + data[15];
            if sides
                .iter()
                .any(|&(n, b, r)| dot(n, block.center) + b < -r * block.radius - 1e-4)
            {
                continue;
            }
            order.push((depth, i));
        }
        // A merged mesh can contain many overlapping opaque facades. Let
        // hardware depth rejection run before the expensive material. Keep
        // ties in source order and never reorder the faces within a block.
        if front_to_back {
            order.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        }
        let mut count = 0;
        for (_, i) in order {
            let start = i * GROUP;
            let end = self.vertices.min(start + GROUP);
            let slice = &mut dst[count..count + end - start];
            if let Some(ids) = &self.indices {
                slice.copy_from_slice(&ids[start..end]);
            } else {
                for (out, index) in slice.iter_mut().zip(start..end) {
                    *out = index as u32;
                }
            }
            count += end - start;
        }
        Some(count)
    }
}
fn sub(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    std::array::from_fn(|i| a[i] - b[i])
}
fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn build(c: Ctx, values: &[Value]) -> Option<Clusters> {
    let (points, indices) = match values {
        [points] => (points, None),
        [points, index] => {
            let kind = index.typed_kind(c);
            let bytes = index.bytes(c)?;
            let ids = match kind {
                Kind::Uint16 if bytes.len() <= MAX_VERTICES * 2 => {
                    let src: &[u16] = bytemuck::try_cast_slice(bytes).ok()?;
                    src.iter().copied().map(u32::from).collect()
                }
                Kind::Uint32 if bytes.len() <= MAX_VERTICES * 4 => {
                    let src: &[u32] = bytemuck::try_cast_slice(bytes).ok()?;
                    src.to_vec()
                }
                _ => return None,
            };
            (points, Some(ids))
        }
        _ => return None,
    };
    if points.typed_kind(c) != Kind::Float32 {
        return None;
    }
    Clusters::build(bytemuck::try_cast_slice(points.bytes(c)?).ok()?, indices)
}
fn select(c: Ctx, args: &[Value], mesh: &Clusters) -> Option<usize> {
    let (view, indices, prioritize) = match args {
        [view, indices] => (view, indices, false),
        [view, indices, mode] => (view, indices, mode.to_u32(c) == 1),
        _ => return None,
    };
    if view.typed_kind(c) != Kind::Float32 || indices.typed_kind(c) != Kind::Uint32 {
        return None;
    }
    // JSC could relocate or alias views. Copy the small input before opening
    // the destination and keep no view across any call into JavaScript.
    let data = bytemuck::try_pod_read_unaligned::<[f32; 16]>(view.bytes(c)?).ok()?;
    mesh.select(
        &data,
        bytemuck::try_cast_slice_mut(indices.bytes(c)?).ok()?,
        prioritize,
    )
}
pub fn install(c: Ctx, raster: Value) {
    raster.set(
        c,
        "createClusters",
        c.function(|c, _, args| {
            let Some(mesh) = build(c, args) else {
                return Ok(c.undefined());
            };
            Ok(c.function(move |c, _, args| {
                let n = select(c, args, &mesh);
                Ok(c.num(n.map_or(-1., |n| n as f64)))
            }))
        }),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retains_source_order_across_rejected_and_partial_blocks() {
        let mut p = Vec::new();
        for x in [0., 10., 0.5] {
            for _ in 0..if x == 0.5 { 1 } else { GROUP / 3 } {
                p.extend([[x, 0., 0.], [x + 0.1, 0., 0.], [x, 0.1, 0.]]);
            }
        }
        let mesh = Clusters::build(&p, None).unwrap();
        let mut dst = vec![u32::MAX; p.len()];
        let mut m = [0.; 16];
        m[0] = 1.;
        m[5] = 1.;
        m[10] = 1.;
        m[15] = 1.;
        assert_eq!(mesh.select(&m, &mut dst, false), Some(GROUP + 3));
        assert_eq!(&dst[GROUP..GROUP + 4], &[144, 145, 146, u32::MAX]);
        m[12] = -10.;
        assert_eq!(mesh.select(&m, &mut dst, false), Some(GROUP));
        assert_eq!(dst[0], GROUP as u32);
        assert_eq!(mesh.select(&m, &mut dst[..2], false), None);
        m[3] = f32::NAN;
        assert_eq!(mesh.select(&m, &mut dst, false), None);
        assert!(Clusters::build(&p[..4], None).is_none());
        p[2][1] = f32::INFINITY;
        assert!(Clusters::build(&p, None).is_none());
    }

    #[test]
    fn dense_surface_keeps_every_in_frustum_triangle() {
        let mut points = Vec::new();
        for i in 0..512 {
            let x = i as f32 / 512.;
            let y = x + 1. / 512.;
            points.extend([
                [x, 0., 0.],
                [y, 0., 0.],
                [x, 1., 0.],
                [x, 1., 0.],
                [y, 0., 0.],
                [y, 1., 0.],
            ]);
        }
        let mesh = Clusters::build(&points, None).unwrap();
        let mut dst = vec![0; points.len()];
        let mut m = [0.; 16];
        m[0] = 1.;
        m[5] = 1.;
        m[10] = 1.;
        m[15] = 1.;
        assert_eq!(mesh.select(&m, &mut dst, false), Some(points.len()));
        assert!(dst.iter().enumerate().all(|(i, id)| *id as usize == i));
    }

    #[test]
    fn only_opaque_draws_opt_in_to_near_first_order() {
        let mut points = vec![[0., 0., 4.]; GROUP];
        points.extend(vec![[0., 0., 2.]; GROUP * 2]);
        let mesh = Clusters::build(&points, None).unwrap();
        let mut dst = vec![0; points.len()];
        let mut m = [0.; 16];
        m[11] = 1.;
        assert_eq!(mesh.select(&m, &mut dst, false), Some(3 * GROUP));
        assert_eq!(dst[0], 0);
        assert_eq!(mesh.select(&m, &mut dst, true), Some(3 * GROUP));
        assert_eq!(dst[0], GROUP as u32);
        assert_eq!(dst[GROUP], (GROUP * 2) as u32);
        assert_eq!(dst[GROUP * 2], 0);
    }
    #[test]
    fn indexed_clusters_retain_winding_and_shared_vertices() {
        let points = [
            [0., 0., 0.],
            [0., 1., 0.],
            [1., 0., 0.],
            [1., 1., 0.],
            [4., 0., 0.],
        ];
        let mut ids = vec![4; GROUP];
        ids.extend([2, 0, 1, 1, 3, 2]);
        let mesh = Clusters::build(&points, Some(ids.clone())).unwrap();
        let mut m = [0.; 16];
        m[0] = 1.;
        m[15] = 1.;
        let mut dst = vec![u32::MAX; ids.len()];
        assert_eq!(mesh.select(&m, &mut dst, false), Some(6));
        assert_eq!(&dst[..6], &ids[GROUP..]);
        assert_eq!(dst[6], u32::MAX);
        assert!(Clusters::build(&points, Some(vec![0, 1, 5])).is_none());
        assert!(Clusters::build(&points, Some(vec![0, 1])).is_none());
    }
}
