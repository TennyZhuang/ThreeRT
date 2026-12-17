//! Mobile forward specialization. The guest retains the editable Three objects.
//! Rust keeps immutable packed geometry, an instance stream, frame uniforms and
//! pipelines compiled from TSL. A span returns ordinary native raster packets,
//! preserving TSL draw order and the host's WebGPU command submission boundaries.
use jsc::{Ctx, TypedArrayType as Kind, Value};
use std::{cell::RefCell, collections::HashMap};
use webgpu::raster as gpu;
use wgpu::util::DeviceExt;

const MAX_VERTICES: usize = 262144;
const MAX_INDICES: usize = 786432;
const MAX_GEOMETRY_BYTES: usize = 32 << 20;
const MAX_MESHES: usize = 8192;
const INSTANCES: usize = 4096;
const INPUT: usize = 28;
const VIEW: usize = 80;
const STRIDE: usize = 32;
const PACKET: usize = 12;

const SHADOW_BINDINGS: &str = "@group(0) @binding(1) var depthMap:texture_depth_2d;\n@group(0) @binding(2) var pcf:sampler_comparison;";
const SHADOW_SAMPLE: &str = r#"
    if(s.key.w>0. && all(s.shadow>=vec3<f32>(0.)) && all(s.shadow<=vec3<f32>(1.))) {
        strength = mix(1.,textureSampleCompareLevel(depthMap,pcf,s.shadow.xy,s.shadow.z),frame.bias.z);
    }
"#;
fn material(shadow: bool) -> String {
    let main = include_str!("forward.wgsl")
        .replace(
            "// SHADOW_BINDINGS",
            if shadow { SHADOW_BINDINGS } else { "" },
        )
        .replace("// SHADOW_SAMPLE", if shadow { SHADOW_SAMPLE } else { "" });
    [include_str!("materials.wgsl"), &main].concat()
}

#[derive(Clone, Copy)]
struct Mesh {
    vertex: u32,
    index: u32,
    count: u32,
    wide: bool,
    bytes: usize,
}

fn release(id: u32) {
    if id != 0 {
        gpu::release(id);
    }
}
impl Mesh {
    fn release(self) {
        release(self.vertex);
        release(self.index);
    }
}

fn floats(c: Ctx, v: Value, max: usize) -> Option<Vec<f32>> {
    if v.typed_kind(c) != Kind::Float32 {
        return None;
    }
    let bytes = v.bytes(c)?;
    if bytes.len() > max * 4 {
        return None;
    }
    let f: &[f32] = bytemuck::try_cast_slice(bytes).ok()?;
    f.iter().all(|x| x.is_finite()).then(|| f.to_vec())
}
struct Geometry {
    // xyz remains full precision. Unit normals use three signed normalized bytes,
    // and optional vertex colors use four sqrt-encoded normalized bytes.
    vertices: Vec<[u32; 5]>,
    indices: Vec<u8>,
    count: u32,
    wide: bool,
}
impl Geometry {
    fn from_arrays(c: Ctx, p: Value, n: Value, idx: Value, col: Option<(Value, u32)>) -> Option<Self> {
        let p = floats(c, p, 3 * MAX_VERTICES)?;
        let n = floats(c, n, p.len())?;
        if p.len() != n.len() || p.len() < 9 || p.len() % 3 != 0 {
            return None;
        }
        let vcount = p.len() / 3;
        let colors = match col {
            None => None,
            Some((cv, _)) if cv.is_nullish(c) => None,
            Some((cv, stride)) if (stride == 3 || stride == 4) => {
                let cf = floats(c, cv, vcount * stride as usize)?;
                if cf.len() != vcount * stride as usize {
                    return None;
                }
                Some((cf, stride as usize))
            }
            _ => return None,
        };
        let color_ref = colors.as_ref().map(|(v, s)| (v.as_slice(), *s));
        if idx.is_nullish(c) {
            Self::pack(&p, &n, &[], color_ref)
        } else {
            let kind = idx.typed_kind(c);
            let bytes = idx.bytes(c)?;
            if bytes.is_empty() {
                return None;
            }
            match kind {
                Kind::Uint16 if bytes.len() <= MAX_INDICES * 2 => {
                    let ids: &[u16] = bytemuck::try_cast_slice(bytes).ok()?;
                    let ids: Vec<_> = ids.iter().copied().map(u32::from).collect();
                    Self::pack(&p, &n, &ids, color_ref)
                }
                Kind::Uint32 if bytes.len() <= MAX_INDICES * 4 => {
                    let ids: &[u32] = bytemuck::try_cast_slice(bytes).ok()?;
                    Self::pack(&p, &n, ids, color_ref)
                }
                _ => None,
            }
        }
    }

    fn pack(p: &[f32], n: &[f32], ids: &[u32], colors: Option<(&[f32], usize)>) -> Option<Self> {
        // LOD indices address the source geometry, often retaining under a
        // tenth of its positions. Compact before packing normals or allocating
        // VRAM. Only reorder vertex records, never triangles or winding.
        let size = p.len() / 3;
        if let Some((c, stride)) = colors
            && c.len() != size * stride
        {
            return None;
        }
        let count = if ids.is_empty() { size } else { ids.len() };
        if count == 0 || !count.is_multiple_of(3) {
            return None;
        }
        let mut vertices = Vec::with_capacity(size.min(count));
        let mut remap = if ids.is_empty() {
            vec![]
        } else {
            vec![u32::MAX; size]
        };
        let mut indices = Vec::<u32>::with_capacity(ids.len());
        let qc = |v: f32| (v.clamp(0.0, 1.0).sqrt() * 255.0).round() as u8;
        for i in 0..count {
            let j = if ids.is_empty() { i } else { ids[i] as usize };
            if !ids.is_empty() {
                let v = remap.get_mut(j)?;
                if *v != u32::MAX {
                    indices.push(*v);
                    continue;
                }
                *v = vertices.len() as u32;
                indices.push(*v);
            }
            let p = &p[3 * j..3 * j + 3];
            let n = &n[3 * j..3 * j + 3];
            let norm = n[0] * n[0] + n[1] * n[1] + n[2] * n[2];
            if !norm.is_finite() || norm < 1.0e-16 {
                return None;
            }
            let s = 127.0 / norm.sqrt();
            let q = |v: f32| (v * s).round() as i8 as u8;
            let vc = if let Some((c, stride)) = colors {
                let rgb = &c[stride * j..stride * j + 3];
                u32::from_ne_bytes([qc(rgb[0]), qc(rgb[1]), qc(rgb[2]), 255])
            } else {
                u32::MAX
            };
            vertices.push([
                p[0].to_bits(),
                p[1].to_bits(),
                p[2].to_bits(),
                u32::from_ne_bytes([q(n[0]), q(n[1]), q(n[2]), 0]),
                vc,
            ]);
        }
        let wide = !indices.is_empty() && vertices.len() > u16::MAX as usize;
        let indices = if wide {
            bytemuck::cast_slice(&indices).to_vec()
        } else {
            let mut bytes = Vec::with_capacity(indices.len() * 2);
            for k in indices {
                bytes.extend_from_slice(&(k as u16).to_ne_bytes());
            }
            bytes
        };
        Some(Self {
            vertices,
            indices,
            count: count as u32,
            wide,
        })
    }
    fn bytes(&self) -> usize {
        self.vertices.len() * 20 + self.indices.len().next_multiple_of(4)
    }
    fn register(&self) -> Option<Mesh> {
        let device = &webgpu::device();
        let make = |label, usage, contents: &[u8]| {
            gpu::insert_buffer(
                device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                    label: Some(label),
                    usage,
                    contents,
                }),
            )
        };
        let vertex = make(
            "ThreeRT mesh",
            wgpu::BufferUsages::VERTEX,
            bytemuck::cast_slice(&self.vertices),
        );
        if vertex == 0 {
            return None;
        }
        let mut index = 0;
        if !self.indices.is_empty() {
            index = make("ThreeRT indices", wgpu::BufferUsages::INDEX, &self.indices);
            if index == 0 {
                release(vertex);
                return None;
            }
        }
        Some(Mesh {
            vertex,
            index,
            wide: self.wide,
            count: self.count,
            bytes: self.bytes(),
        })
    }
}

struct Program {
    id: u32,
    double_id: u32,
    layout: wgpu::BindGroupLayout,
    sampler: Option<wgpu::Sampler>,
}
impl Program {
    fn create(bgra: bool, shadow: bool) -> Option<Self> {
        use wgpu::*;
        let d = &webgpu::device();
        let code = material(shadow);
        let label = Some("ThreeRT mobile TSL");
        let cache = gpu::pipeline_cache();
        let format = if bgra {
            TextureFormat::Bgra8Unorm
        } else {
            TextureFormat::Rgba8Unorm
        };
        let mut entries = vec![BindGroupLayoutEntry {
            binding: 0,
            visibility: ShaderStages::VERTEX_FRAGMENT,
            ty: BindingType::Buffer {
                ty: BufferBindingType::Uniform,
                has_dynamic_offset: false,
                min_binding_size: BufferSize::new((VIEW * 4) as u64),
            },
            count: None,
        }];
        if shadow {
            entries.push(BindGroupLayoutEntry {
                binding: 1,
                visibility: ShaderStages::FRAGMENT,
                ty: BindingType::Texture {
                    sample_type: TextureSampleType::Depth,
                    view_dimension: TextureViewDimension::D2,
                    multisampled: false,
                },
                count: None,
            });
            entries.push(BindGroupLayoutEntry {
                binding: 2,
                visibility: ShaderStages::FRAGMENT,
                ty: BindingType::Sampler(SamplerBindingType::Comparison),
                count: None,
            });
        }
        let layout = d.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label,
            entries: &entries,
        });
        let pipe_layout = d.create_pipeline_layout(&PipelineLayoutDescriptor {
            label,
            bind_group_layouts: &[Some(&layout)],
            immediate_size: 0,
        });
        let ((pipe, double_pipe), error) = webgpu::gpu::capture(|| {
            let module = d.create_shader_module(ShaderModuleDescriptor {
                label,
                source: ShaderSource::Wgsl(code.into()),
            });
            let make = |cull_mode| {
                d.create_render_pipeline(&RenderPipelineDescriptor {
                    label,
                    layout: Some(&pipe_layout),
                    cache: cache.as_ref(),
                    vertex: VertexState {
                        module: &module,
                        entry_point: Some("vs"),
                        compilation_options: Default::default(),
                        buffers: &[
                            Some(VertexBufferLayout {
                                array_stride: 20,
                                step_mode: VertexStepMode::Vertex,
                                attributes: &vertex_attr_array![0=>Float32x3,1=>Snorm8x4,2=>Unorm8x4],
                            }),
                            Some(VertexBufferLayout {
                                array_stride: (STRIDE * 4) as u64,
                                step_mode: VertexStepMode::Instance,
                                attributes: &vertex_attr_array![3=>Float32x4,4=>Float32x4,5=>Float32x4,6=>Float32x4,
                                           7=>Float32x4,8=>Float32x4,9=>Float32x4,10=>Float32x4],
                            }),
                        ],
                    },
                    primitive: PrimitiveState {
                        cull_mode,
                        ..Default::default()
                    },
                    depth_stencil: Some(DepthStencilState {
                        format: TextureFormat::Depth24Plus,
                        depth_write_enabled: Some(true),
                        depth_compare: Some(CompareFunction::LessEqual),
                        stencil: Default::default(),
                        bias: Default::default(),
                    }),
                    multisample: Default::default(),
                    fragment: Some(FragmentState {
                        module: &module,
                        entry_point: Some("fs"),
                        compilation_options: Default::default(),
                        targets: &[Some(ColorTargetState {
                            format,
                            blend: None,
                            write_mask: ColorWrites::ALL,
                        })],
                    }),
                    multiview_mask: None,
                })
            };
            (make(Some(Face::Back)), make(None))
        });
        if let Some(reason) = error {
            eprintln!("ThreeRT mobile pipeline: {reason}");
            return None;
        }
        let id = gpu::insert_pipeline(pipe);
        if id == 0 {
            return None;
        }
        let double_id = gpu::insert_pipeline(double_pipe);
        if double_id == 0 {
            release(id);
            return None;
        }
        let sampler = shadow.then(|| {
            d.create_sampler(&SamplerDescriptor {
                label,
                compare: Some(CompareFunction::LessEqual),
                mag_filter: FilterMode::Linear,
                min_filter: FilterMode::Linear,
                ..Default::default()
            })
        });
        Some(Self {
            id,
            double_id,
            layout,
            sampler,
        })
    }
    fn bind(&self, uniform: u32, shadow: u32) -> Option<u32> {
        use wgpu::*;
        let buf = gpu::buffer(uniform)?;
        let mut entries = vec![BindGroupEntry {
            binding: 0,
            resource: buf.as_entire_binding(),
        }];
        let view;
        if let Some(ref pcf) = self.sampler {
            let tex = gpu::texture(shadow)?;
            if !matches!(
                tex.format(),
                TextureFormat::Depth24Plus
                    | TextureFormat::Depth32Float
                    | TextureFormat::Depth16Unorm
            ) || tex.dimension() != TextureDimension::D2
                || tex.depth_or_array_layers() != 1
                || tex.sample_count() != 1
                || !tex.usage().contains(TextureUsages::TEXTURE_BINDING)
            {
                return None;
            }
            view = tex.create_view(&TextureViewDescriptor::default());
            entries.push(BindGroupEntry {
                binding: 1,
                resource: BindingResource::TextureView(&view),
            });
            entries.push(BindGroupEntry {
                binding: 2,
                resource: BindingResource::Sampler(pcf),
            });
        }
        let d = &webgpu::device();
        let group = gpu::insert_bind_group(d.create_bind_group(&BindGroupDescriptor {
            label: Some("ThreeRT camera"),
            layout: &self.layout,
            entries: &entries,
        }));
        (group != 0).then_some(group)
    }
}

// Each input is [geometry, reserved, matrixWorld x16, color.rgb, lit,
// emissive.rgb, receive, roughness, metalness]. Pack the affine rows and
// inverse-transpose once per instance, including nonuniform scale and shear.
fn instance(input: &[f32]) -> Option<[f32; STRIDE]> {
    if input.len() != INPUT || !input.iter().all(|v| v.is_finite()) {
        return None;
    }
    let m = &input[2..18];
    if m[3] != 0. || m[7] != 0. || m[11] != 0. || m[15] != 1. {
        return None;
    }
    let mut out = [0.; STRIDE];
    for i in 0..3 {
        for j in 0..4 {
            out[4 * i + j] = m[4 * j + i];
        }
        let j = (i + 1) % 3;
        let k = (i + 2) % 3;
        out[12 + 4 * i] = m[4 + j] * m[8 + k] - m[8 + j] * m[4 + k];
        out[13 + 4 * i] = m[8 + j] * m[k] - m[j] * m[8 + k];
        out[14 + 4 * i] = m[j] * m[4 + k] - m[4 + j] * m[k];
    }
    let det = out[0] * out[12] + out[1] * out[13] + out[2] * out[14];
    if !det.is_finite() || det <= 0. {
        return None;
    }
    // A shared positive scalar cancels in normalize(). Keep cofactors near
    // unity even when the scene uses very small or very large units.
    let top = out[12..24].iter().fold(0.0f32, |a, x| a.max(x.abs()));
    let inv = top.recip();
    if !inv.is_finite() {
        return None;
    }
    for e in &mut out[12..24] {
        *e *= inv;
    }
    out[15] = input[26].clamp(0., 1.);
    out[19] = input[27].clamp(0., 1.);
    out[24..].copy_from_slice(&input[18..26]);
    Some(out)
}

#[derive(Default)]
struct Forward {
    meshes: HashMap<u32, Mesh>,
    bytes: usize,
    next: u32,
    programs: HashMap<(bool, bool), Program>,
    uniforms: u32,
    instances: u32,
    pipeline: u32,
    double_pipeline: u32,
    group: u32,
    shadow: u32,
    frame: Vec<f32>,
    stream: Vec<[f32; STRIDE]>,
    pending: Vec<(u32, bool, Mesh, [f32; STRIDE])>,
    position: usize,
    dirty: Option<(usize, usize)>,
    active: bool,
}

impl Forward {
    fn register(&mut self, g: Geometry) -> Option<u32> {
        if self.meshes.len() >= MAX_MESHES
            || self.bytes + g.bytes() > MAX_GEOMETRY_BYTES
            || self.next >= 16_777_215
        {
            return None;
        }
        let mesh = g.register()?;
        self.bytes += mesh.bytes;
        self.next += 1;
        self.meshes.insert(self.next, mesh);
        Some(self.next)
    }
    fn forget(&mut self, id: u32) -> Option<u32> {
        if self.active {
            return None;
        }
        let mesh = self.meshes.remove(&id)?;
        self.bytes -= mesh.bytes;
        mesh.release();
        Some(1)
    }
    fn buffer(size: usize, usage: wgpu::BufferUsages) -> u32 {
        gpu::insert_buffer(webgpu::device().create_buffer(&wgpu::BufferDescriptor {
            label: Some("ThreeRT forward stream"),
            size: size as u64,
            usage: usage | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        }))
    }
    fn begin(&mut self, frame: &[f32], bgra: bool, shadow: u32) -> Option<u32> {
        if self.active || frame.len() != VIEW || !frame.iter().all(|x| x.is_finite()) {
            return None;
        }
        if self.uniforms == 0 {
            self.uniforms = Self::buffer(VIEW * 4, wgpu::BufferUsages::UNIFORM)
        }
        if self.instances == 0 {
            self.instances = Self::buffer(INSTANCES * STRIDE * 4, wgpu::BufferUsages::VERTEX)
        }
        if self.uniforms == 0 || self.instances == 0 {
            return None;
        }
        let key = (bgra, shadow != 0);
        if let std::collections::hash_map::Entry::Vacant(entry) = self.programs.entry(key) {
            entry.insert(Program::create(bgra, shadow != 0)?);
        }
        let program = self.programs.get(&key)?;
        if self.pipeline != program.id || self.shadow != shadow {
            let group = program.bind(self.uniforms, shadow)?;
            release(self.group);
            self.pipeline = program.id;
            self.double_pipeline = program.double_id;
            self.group = group;
            self.shadow = shadow;
        }
        if self.frame != frame {
            if !gpu::upload(self.uniforms, 0, bytemuck::cast_slice(frame)) {
                return None;
            }
            self.frame.clear();
            self.frame.extend_from_slice(frame);
        }
        self.position = 0;
        self.dirty = None;
        self.active = true;
        Some(1)
    }
    fn prepare(&mut self, io: &mut [f32], n: usize) -> Option<u32> {
        if !self.active || n == 0 || n > INSTANCES - self.position || io.len() < n * INPUT {
            return None;
        }
        // The JS side can mutate the typed array and submit another span
        // even after failure. Validate into a reusable scratch buffer before
        // changing the retained stream, dirty range, or the caller's input.
        self.pending.clear();
        for input in io[..INPUT * n].chunks_exact(INPUT) {
            let id = input[0] as u32;
            let double_sided = match input[1] {
                0.0 => false,
                1.0 => true,
                _ => return None,
            };
            if id == 0 || input[0] != id as f32 {
                return None;
            }
            self.pending
                .push((id, double_sided, *self.meshes.get(&id)?, instance(input)?));
        }
        let mut w = 0;
        let mut previous = (0u32, false);
        for (i, &(id, double_sided, mesh, value)) in self.pending.iter().enumerate() {
            let which = self.position + i;
            if self.stream.get(which) != Some(&value) {
                if which == self.stream.len() {
                    self.stream.push(value);
                } else {
                    self.stream[which] = value;
                }
                self.dirty = Some((self.dirty.map_or(which, |r| r.0), which + 1));
            }
            // Preserve material boundaries by merging only consecutive meshes
            // in the same span. Each instance has its own shading parameters.
            if (id, double_sided) == previous {
                io[w - PACKET + 2] = f32::from_bits(io[w - PACKET + 2].to_bits() + 1);
            } else {
                let pipe = if double_sided && self.double_pipeline != 0 {
                    self.double_pipeline
                } else {
                    self.pipeline
                };
                let words = [
                    pipe,
                    mesh.count,
                    1,
                    0,
                    which as u32,
                    mesh.index,
                    mesh.wide as u32,
                    1,
                    2,
                    self.group,
                    mesh.vertex,
                    self.instances,
                ];
                io[w..w + PACKET].copy_from_slice(bytemuck::cast_slice(&words));
                w += PACKET;
                previous = (id, double_sided);
            }
        }
        self.position += n;
        Some(w as u32)
    }
    fn end(&mut self) -> Option<u32> {
        if !self.active {
            return None;
        }
        self.active = false;
        if let Some((start, end)) = self.dirty.take() {
            let data = bytemuck::cast_slice(&self.stream[start..end]);
            if !gpu::upload(self.instances, (start * STRIDE * 4) as u64, data) {
                self.stream.clear();
                return None;
            }
            return Some(1 + data.len() as u32);
        }
        Some(1)
    }
    fn dispose(&mut self) -> Option<u32> {
        if self.active {
            return None;
        }
        for &id in &[self.group, self.uniforms, self.instances] {
            release(id);
        }
        for (_, m) in self.meshes.drain() {
            m.release();
        }
        for (_, p) in self.programs.drain() {
            release(p.id);
            release(p.double_id);
        }
        let next = self.next;
        *self = Self {
            next,
            ..Default::default()
        };
        Some(1)
    }
    fn call(&mut self, c: Ctx, a: &[Value]) -> Option<u32> {
        if webgpu::gpu().is_none() || webgpu::gpu::is_lost() {
            return None;
        }
        let (cmd, args) = a.split_first()?;
        match (cmd.to_u32(c), args) {
            (1, [p, n, i]) => self.register(Geometry::from_arrays(c, *p, *n, *i, None)?),
            (1, [p, n, i, col, stride]) => {
                self.register(Geometry::from_arrays(c, *p, *n, *i, Some((*col, stride.to_u32(c))))?)
            }
            (2, [data, fmt, shadow]) => {
                let bgra = fmt.to_u32(c) == 1;
                let shadow = shadow.to_u32(c);
                let frame = floats(c, *data, VIEW)?;
                self.begin(&frame, bgra, shadow)
            }
            (3, [array, count]) => {
                let n = count.to_u32(c) as usize;
                if array.typed_kind(c) != Kind::Float32 {
                    return None;
                }
                // No JSC calls or retained pointers while the array is borrowed.
                let io = bytemuck::try_cast_slice_mut(array.bytes(c)?).ok()?;
                self.prepare(io, n)
            }
            (4, []) => self.end(),
            (5, [id]) => self.forget(id.to_u32(c)),
            (6, []) => self.dispose(),
            _ => None,
        }
    }
}
pub fn install(c: Ctx, native: Value) {
    native.set(
        c,
        "createForward",
        c.function(|c, _, _| {
            let state = RefCell::new(Forward::default());
            // The page's WebGPU slab owns all GPU handles. Renderer.dispose can
            // release them early. Never free IDs in a finalizer after a realm reset.
            Ok(c.function(move |c, _, args| {
                let value = state
                    .try_borrow_mut()
                    .ok()
                    .and_then(|mut s| s.call(c, args));
                Ok(c.num(value.unwrap_or(0) as f64))
            }))
        }),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    fn row(id: f32) -> [f32; INPUT] {
        let mut a = [0.; INPUT];
        a[0] = id;
        a[2] = 1.;
        a[7] = 1.;
        a[12] = 1.;
        a[17] = 1.;
        a[18] = 0.25;
        a[19] = 0.75;
        a[26] = 0.4;
        a[27] = 0.2;
        a
    }
    fn stream() -> Forward {
        let mut f = Forward {
            active: true,
            pipeline: 5,
            double_pipeline: 6,
            group: 7,
            instances: 8,
            ..Default::default()
        };
        for id in 1..=2 {
            f.meshes.insert(
                id,
                Mesh {
                    vertex: 11 * id,
                    index: if id == 2 { 9 } else { 0 },
                    count: 3 * id,
                    wide: id == 2,
                    bytes: 24,
                },
            );
        }
        f
    }
    #[test]
    fn sparse_lod_reindexes_without_reordering_triangles_or_reading_unused_normals() {
        let mut p = vec![0.; 3 * 100000];
        let mut n = vec![0.; p.len()];
        let ids = [80_000, 1, 99_999, 1, 12, 99_999];
        for &i in &ids {
            p[3 * i] = i as f32;
            n[3 * i + 1] = 1.;
        }
        let input = ids.map(|x| x as u32);
        let g = Geometry::pack(&p, &n, &input, None).unwrap();
        assert_eq!(g.vertices.len(), 4);
        assert_eq!(g.bytes(), 92);
        assert!(!g.wide);
        let emitted: Vec<u32> = g
            .indices
            .chunks_exact(2)
            .map(|b| {
                let i = u16::from_ne_bytes([b[0], b[1]]) as usize;
                f32::from_bits(g.vertices[i][0]) as u32
            })
            .collect();
        assert_eq!(emitted, input);
        assert!(Geometry::pack(&p, &n, &[1, 12, 100000], None).is_none());
        assert!(Geometry::pack(&p, &n, &[1, 12, 13], None).is_none());
        assert!(Geometry::pack(&p, &n, &[1, 12], None).is_none());
        let indices = (0..65538).collect::<Vec<_>>();
        n.fill(1.);
        let g = Geometry::pack(&p, &n, &indices, None).unwrap();
        assert!(g.wide);
        assert_eq!(
            g.indices.as_slice(),
            bytemuck::cast_slice::<u32, u8>(&indices)
        );
        assert_eq!(g.count, 65538);
        let nonindexed = Geometry::pack(&p[..9], &n[..9], &[], None).unwrap();
        assert_eq!(nonindexed.vertices.len(), 3);
        assert!(nonindexed.indices.is_empty());
        assert!(!nonindexed.wide);
    }
    #[test]
    fn affine_normals_are_inverse_transpose_and_exclude_translation() {
        let mut r = row(1.);
        // shear x by y followed by nonuniform scale and translation
        r[2] = 2.;
        r[6] = 2.;
        r[7] = 4.;
        r[12] = 0.5;
        r[14] = 19.;
        r[15] = -3.;
        r[16] = 7.;
        let v = instance(&r).unwrap();
        assert_eq!(
            &v[..12],
            &[2., 2., 0., 19., 0., 4., 0., -3., 0., 0., 0.5, 7.]
        );
        assert_eq!(
            &v[12..24],
            &[0.25, 0., 0., 0.4, -0.125, 0.125, 0., 0.2, 0., 0., 1., 0.]
        );
        assert_eq!(&v[24..], &r[18..26]);
        for (idx, value) in [
            (2, 0.),
            (2, -1.),
            (5, 1.),
            (9, 0.00001),
            (17, 0.),
            (21, f32::NAN),
            (12, f32::INFINITY),
        ] {
            let mut test = r;
            test[idx] = value;
            assert!(instance(&test).is_none());
        }
    }

    #[test]
    fn spans_merge_adjacent_instances_across_material_parameters_but_not_draw_order() {
        let mut f = stream();
        let mut data = [row(1.), row(1.), row(2.), row(1.)].concat();
        data[INPUT + 19] = 0.125;
        assert_eq!(f.prepare(&mut data, 4), Some((3 * PACKET) as u32));
        assert_eq!(f.dirty, Some((0, 4)));
        let words = bytemuck::cast_slice::<f32, u32>(&data[..3 * PACKET]);
        assert_eq!(
            words,
            &[
                5, 3, 2, 0, 0, 0, 0, 1, 2, 7, 11, 8, 5, 6, 1, 0, 2, 9, 1, 1, 2, 7, 22, 8, 5, 3, 1,
                0, 3, 0, 0, 1, 2, 7, 11, 8
            ]
        );
        assert_eq!(f.stream[1][25], 0.125);
        assert_eq!(f.prepare(&mut row(1.), 1), Some(12));
        assert_eq!(f.position, 5);
        f.position = 0;
        f.dirty = None;
        assert!(f.prepare(&mut row(1.), 1).is_some());
        assert_eq!(f.dirty, None);
        assert!(f.prepare(&mut row(1.), 1).is_some());
        assert_eq!(f.dirty, Some((1, 2)));
        assert!(f.prepare(&mut row(2.), 1).is_some());
        assert_eq!(f.dirty, Some((1, 2)));
    }

    #[test]
    fn invalid_spans_do_not_contaminate_following_frames() {
        let mut f = stream();
        for (idx, value) in [
            (0, 4.),
            (0, 1.25),
            (0, -1.),
            (0, f32::NAN),
            (2, -2.),
            (17, 0.),
            (19, f32::INFINITY),
        ] {
            let mut input = [row(1.), row(2.)].concat();
            input[INPUT + idx] = value;
            let before = input.clone();
            assert!(f.prepare(&mut input, 2).is_none());
            assert_eq!(f.position, 0);
            assert!(f.stream.is_empty());
            assert!(f.dirty.is_none());
            assert_eq!(
                bytemuck::cast_slice::<f32, u32>(&input),
                bytemuck::cast_slice::<f32, u32>(&before)
            );
        }
        assert!(f.prepare(&mut row(1.), 0).is_none());
        assert!(f.prepare(&mut row(1.), usize::MAX).is_none());
        assert!(f.prepare(&mut row(1.), 2).is_none());
        assert!(f.forget(1).is_none());
        assert!(f.dispose().is_none());
        assert!(f.prepare(&mut row(1.), 1).is_some());
        f.active = false;
        assert!(f.prepare(&mut row(1.), 1).is_none());
    }
}
