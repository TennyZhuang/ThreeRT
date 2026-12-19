// Local-space positionNode for the native hybrid pass. A single, tightly
// packed GPU result drives the visible surface, depth/normal pass and BLAS.
import * as T from "three/webgpu";
import { ComputePrograms } from "./hybrid-pipelines.ts";
import { InstanceVertices, instanceNormalWGSL, trianglesPerCopy } from "./hybrid-instance-vertices.ts";
import { drawInstances } from "./hybrid-attributes.ts";
import { morphView } from "./hybrid-morph-view.ts";
import { MeshPose, poseWords, skinningWGSL } from "./hybrid-pose.ts";
import { DeformationInputs, magnitude } from "./hybrid-deform-inputs.ts";
import { instanceIndex, modelWorldMatrix, positionLocal, storage, uniform as nodeUniform, varying, vec3, vec4, vertexIndex } from "three/tsl";
import { compileNodeMaterial, withPositionVaryings } from "./tsl.ts";
import { sourceGraph } from "./hybrid-source.ts";
import type { NodeMaterialFrame } from "./types.ts";
import type { BounceMaterials } from "./hybrid-bounce.ts";
import type { TSLVertex as Vertex } from "./tsl-placement.ts";

type Attribute = T.BufferAttribute | T.InterleavedBufferAttribute;
type Surface = T.MeshStandardNodeMaterial;
type Hit = ReturnType<BounceMaterials["reserve"]>;
type Draw = NonNullable<ReturnType<T.WebGPURenderer["getRenderObjectFunction"]>>;
type ReadStorage = (attribute: T.StorageBufferAttribute) => GPUBuffer;
type ImageBinding = { gpu: GPUTexture; sampler: GPUSampler; key: string; view: GPUTextureView };

function wrap(mode: T.Wrapping): GPUAddressMode {
  return mode === T.RepeatWrapping ? "repeat" : mode === T.MirroredRepeatWrapping ? "mirror-repeat" : "clamp-to-edge";
}

function samplerInfo(t: T.Texture): GPUSamplerDescriptor {
  const nearest = t.minFilter === T.NearestFilter || t.minFilter === T.NearestMipmapNearestFilter ||
    t.minFilter === T.NearestMipmapLinearFilter;
  const mip = t.minFilter === T.LinearMipmapLinearFilter || t.minFilter === T.NearestMipmapLinearFilter;
  return { addressModeU:wrap(t.wrapS), addressModeV:wrap(t.wrapT), minFilter: nearest ? "nearest" : "linear",
    magFilter: t.magFilter === T.NearestFilter ? "nearest" : "linear", mipmapFilter: mip ? "linear" : "nearest" };
}

export function placedVertex(o:T.Mesh, vertex:Vertex) {
  return o instanceof T.InstancedMesh || drawInstances(o) > 1 || !!vertex.attributes?.some(a=>a.instanced);
}

function invalidInput(g: T.BufferGeometry, channel: string, width: number, count: number) {
  const a = g.getAttribute(channel);
  return !a || a.count < count || a.itemSize < width || a instanceof T.StorageBufferAttribute ||
    a instanceof T.InstancedBufferAttribute;
}

export function deformationIssue(o: T.Mesh, m: T.Material, vertex: Vertex | null | undefined) {
  // In Three r187 positionNode runs after skinning, morphs and instancing.
  // positionLocal and positionGeometry can then be different inputs.
  if (!vertex) return (m as Surface).displacementMap ? "displacementMap" : "positionNode";
  if (o instanceof T.SkinnedMesh && !o.skeleton) return "position-stack";
  const instances = drawInstances(o);
  if (!Number.isSafeInteger(instances) || instances<1) return "position-instance";
  if (o instanceof T.InstancedMesh) {
    if (instances>o.instanceMatrix.count ||
        !(o.instanceMatrix.array instanceof Float32Array)) return "position-instance";
  } else if (placedVertex(o,vertex) && (o instanceof T.SkinnedMesh || o.morphTargetInfluences?.length)) {
    return "position-stack";
  }
  const count = o.geometry.getAttribute("position").count;
  const { inputs } = vertex;
  if ((inputs.normal && invalidInput(o.geometry, "normal", 3, count)) ||
      (inputs.uv && invalidInput(o.geometry, "uv", 2, count))) return "position-input";
}

const packNormal = /* wgsl */ `
fn packed(v: vec3f) -> u32 {
  let n = v * inverseSqrt(max(dot(v,v),1e-28));
  let u = vec3u(round((clamp(n,vec3f(-1),vec3f(1))+1.0)*511.0));
  return u.x | (u.y << 10u) | (u.z << 20u);
}
`;
const inputs = (slots:number) => /* wgsl */ `
${packNormal}
struct Source { posU: vec4f, normalV: vec4f }
struct VertIn { p: vec3f, n: vec3f, uv: vec2f, time: f32, id: u32, restP: vec3f, restN: vec3f, displacementAxis: vec3f, copy: u32 }
struct Motion { params: array<vec4f,${slots}>, clock: f32, count: u32, copies: u32, capacity: u32 }
@group(0) @binding(0) var<storage,read> source: array<Source>;
@group(0) @binding(1) var<storage,read_write> result: array<f32>;
@group(0) @binding(2) var<uniform> motion: Motion;
`;
type VertexLayout = ReturnType<typeof vertexLayout>;
function positionShader(v: Vertex, layoutInfo: VertexLayout) {
  const {restP,restN,extras,placed,width,targets,morphP,morphN,skin,words,relative,baseColor,morphC,alpha,tint} = layoutInfo;
  const maps = v.textures?.map((_,k) => `
@group(0) @binding(${3+2*k}) var vertexMap${k}: texture_2d<f32>;
@group(0) @binding(${4+2*k}) var vertexSampler${k}: sampler;
`).join("") ?? "";
  const input = inputs(layoutInfo.slots);
  const layout = extras.length ? input.replace("normalV: vec4f", "normalV: vec4f, extra: array<vec4f,"+extras.length+">") : input;
  const poseBinding = 3+2*(v.textures?.length ?? 0);
  const placement = placed ? /* wgsl */ `
struct Placement { matrix: mat4x4f, ${width ? "extra: array<vec4f,"+width+">" : ""} }
@group(0) @binding(${poseBinding}) var<storage,read> placement: array<Placement>;
${instanceNormalWGSL}
` : words ? /* wgsl */ `
@group(0) @binding(${poseBinding}) var<storage,read> pose: array<vec4f>;
fn poseMatrix(i: u32) -> mat4x4f { return mat4x4f(pose[i],pose[i+1u],pose[i+2u],pose[i+3u]); }
` : "";
  return layout + maps + placement + v.helpers + /* wgsl */ `
fn position(i: VertIn) -> vec3f {
  var p = i.p;
${v.code}
  return p;
}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= motion.count*motion.copies) { return; }
  let k = ${placed ? "id.x % motion.count" : "id.x"};
  let copy = ${placed ? "id.x / motion.count" : "0u"};
  let a = source[k];
  let uv = vec2f(a.posU.w, 1.0 - a.normalV.w);
  let restP = ${restP >= 0 ? "a.extra["+restP+"].xyz" : "a.posU.xyz"};
  let restN = ${restN >= 0 ? "a.extra["+restN+"].xyz" : "a.normalV.xyz"};
  var local = a.posU.xyz;
  var authored = a.normalV.xyz;
  ${morphC >= 0 ? `let original = ${baseColor < 0 ? "vec4f(1)" : "a.extra["+baseColor+"]"}${
    tint >= 0 ? " * placement[copy].extra["+tint+"]" : ""};
  var color = original;` : ""}
  ${targets ? `for (var i=0u; i<${targets}u; i++) {
    let w = ${placed ? "placement[copy].extra["+(width-Math.ceil(targets/4))+"u+i/4u][i%4u]" : "pose[i/4u][i%4u]"};
    local += w*(source[k].extra[${morphP}u+i].xyz${relative ? "" : " - a.posU.xyz"});
    ${morphN >= 0 ? `authored += w*(source[k].extra[${morphN}u+i].xyz${relative ? "" : " - a.normalV.xyz"});` : ""}
    ${morphC >= 0 ? `color += w*(source[k].extra[${morphC}u+i]${relative ? "" : " - original"});` : ""}
  }` : ""}
  ${skin >= 0 ? skinningWGSL(skin,targets) : ""}
  let axis = authored * inverseSqrt(max(dot(authored,authored),1e-20));
  ${placed ? `let m = placement[copy].matrix;
  let current = (m * vec4f(local,1)).xyz;
  let normal = placedNormal(m,authored);
  let displacement = (m * vec4f(axis,0)).xyz;` : `let current = local;
  let normal = authored;
  let displacement = axis;`}
  let p = position(VertIn(current,normal,uv,motion.clock,k,restP,restN,displacement,copy));
  ${layoutInfo.track ? `// Each invocation owns both records for one vertex. Save its
  // displacement before overwriting the previous pose in place.
  let previous = ${layoutInfo.resultWidth}u * motion.capacity + 3u*id.x;
  result[previous] = result[3u*id.x] - p.x;
  result[previous+1u] = result[3u*id.x+1u] - p.y;
  result[previous+2u] = result[3u*id.x+2u] - p.z;` : ""}
  result[3u*id.x] = p.x;
  result[3u*id.x+1u] = p.y;
  result[3u*id.x+2u] = p.z;
  ${placed || words ? `let total = motion.capacity;
  // Positions retain their native float3 stride. Reuse the same output
  // for authored normals and, when present, linear RGBA vertex colors.
  result[3u*total + id.x] = bitcast<f32>(packed(normal) | 0x40000000u);` : ""}
  ${morphC >= 0 ? `let at = 4u*(total+id.x);
  result[at] = color.r;
  result[at+1u] = color.g;
  result[at+2u] = color.b;
  result[at+3u] = ${alpha ? "color.a" : "original.a"};` : ""}
}
`;
}

// Rewrite the geometric normal in the existing hit table. Per-vertex
// shading normals stay authored, just as in Three's position-only override.
// Recompute tangent frames for all combinations of UV and vertex color.
const faceShader = (uv: boolean, wire: boolean, colors: boolean) => /* wgsl */ `
${packNormal}
struct Layout { faces: u32, start: u32, authored: u32, vertices: u32, slots: array<vec4u,2>, morphed: u32 }
@group(0) @binding(0) var<storage,read> positions: array<f32>;
@group(0) @binding(1) var<storage,read> indices: array<u32>;
@group(0) @binding(2) var<storage,read_write> normals: array<vec4u>;
@group(0) @binding(3) var<uniform> info: Layout;
${uv || wire || colors ? "@group(0) @binding(4) var<storage,read_write> corners: array<vec4u>;" : ""}
fn surfaceNormal(i: u32) -> u32 {
  return bitcast<u32>(positions[3u*info.vertices+i]) & 0x3fffffffu;
}
${colors ? `
fn vertexColor(i: u32) -> vec4f {
  let at = 4u*(info.vertices+i);
  return vec4f(positions[at],positions[at+1u],positions[at+2u],1.0-positions[at+3u]);
}
fn colorRecord(k: u32) -> vec4u {
  let a = vertexColor(indices[3u*k]);
  let b = vertexColor(indices[3u*k+1u]);
  let c = vertexColor(indices[3u*k+2u]);
  let rgb = max(max(a.rgb,b.rgb),c.rgb);
  let scale = max(1.0,max(rgb.r,max(rgb.g,rgb.b)));
  let factor = vec4f(vec3f(1.0/scale),1.0);
  return vec4u(pack4x8unorm(a*factor),pack4x8unorm(b*factor),pack4x8unorm(c*factor),bitcast<u32>(scale));
}` : ""}
fn vertex(k: u32) -> vec3f {
  return vec3f(positions[k*3u], positions[k*3u+1u], positions[k*3u+2u]);
}
${wire ? `
fn updateEdges(at: u32, b: vec3f, c: vec3f) {
  let scale = max(1e-20,max(length(b),length(c)));
  corners[at] = vec4u(pack2x16float(vec2f(b.x,c.x)/scale),pack2x16float(vec2f(b.y,c.y)/scale),
    pack2x16float(vec2f(b.z,c.z)/scale),(bitcast<u32>(scale) & ~7u) | (corners[at].w & 7u));
}` : ""}
${uv ? `
fn tangent(at: u32, b: vec3f, c: vec3f) {
  let q = corners[at];
  let st = unpack2x16float(q.x);
  let ab = unpack2x16float(q.y) - st;
  let ac = unpack2x16float(q.z) - st;
  let det = ab.x*ac.y - ab.y*ac.x;
  corners[at].w = packed((b*ac.y-c*ab.y)*sign(det)) | select(0u,0x40000000u,det<0.0);
}` : ""}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= info.faces) { return; }
  let a = vertex(indices[3u*k]);
  let b = vertex(indices[3u*k+1u]) - a;
  let c = vertex(indices[3u*k+2u]) - a;
  let face = packed(cross(b,c));
  let off = info.start + k;
  if (info.authored == 0u) { normals[off] = vec4u(face); }
  else if (info.authored == 2u) {
    normals[off] = vec4u(surfaceNormal(indices[3u*k]),surfaceNormal(indices[3u*k+1u]),
      surfaceNormal(indices[3u*k+2u]),face);
  } else { normals[off].w = face; }
  ${colors ? `let color = colorRecord(k);
  for (var i=2u; i<8u; i++) {
    if ((info.morphed & (1u<<i)) != 0u) {
      corners[info.slots[i/4u][i%4u]-1u+k*countOneBits(i)] = color;
    }
  }` : ""}
  ${uv ? `
  let base = info.slots[0];
  if (base.y != 0u) { tangent(base.y-1u+k, b, c); }
  if (base.w != 0u) { tangent(base.w+2u*k, b, c); }` : ""}
  ${wire ? `let edges = info.slots[1];
  if (edges.x != 0u) { updateEdges(edges.x-1u+k,b,c); }
  if (edges.y != 0u) {
    ${uv ? "tangent(edges.y-1u+2u*k,b,c);" : ""}
    updateEdges(edges.y+2u*k,b,c);
  }
  if (edges.z != 0u) { updateEdges(edges.z+2u*k,b,c); }
  if (edges.w != 0u) {
    ${uv ? "tangent(edges.w+3u*k,b,c);" : ""}
    updateEdges(edges.w+1u+3u*k,b,c);
  }` : ""}
}
`;

function dispatch(pass: GPUComputePassEncoder, pipeline: GPUComputePipeline, group: GPUBindGroup, count: number) {
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.dispatchWorkgroups(Math.ceil(count/64));
}

function bind(device: GPUDevice, pipeline: GPUComputePipeline, ...buffers: GPUBuffer[]) {
  return device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: buffers.map((buffer,binding) => ({ binding, resource: { buffer } })) });
}

const uniform = (device: GPUDevice, size: number) =>
  device.createBuffer({size,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});


class Deformed {
  refittable = false;
  readonly geometry = new T.BufferGeometry();
  readonly output: T.StorageBufferAttribute;
  private position?: T.Node<"vec3">;
  get node() {
    if (!this.position) {
      const result = storage(this.output,"float",this.output.count).toReadOnly();
      const offset = (this.instances ? instanceIndex.mul(this.count).add(vertexIndex) : vertexIndex).mul(3);
      this.position = vec3(result.element(offset), result.element(offset.add(1)), result.element(offset.add(2)));
    }
    return this.position;
  }
  readonly buffer: GPUBuffer;
  readonly count: number;
  readonly instances?: InstanceVertices;
  readonly pose?: MeshPose;
  readonly resultWidth: number;
  readonly track: boolean;
  enabled = 0;
  private sourceRevision = 0;
  // A pose edit can keep history only if the previous vertex positions
  // are available. Replacing the rest streams always invalidates it.
  get historyRevision() { return this.track ? this.sourceRevision : this.revision; }
  // The output attribute and its TSL readers stay valid as the active
  // prefix shrinks and grows. All plane offsets use the allocated size.
  readonly capacity: number;
  get total() { return this.count * (this.instances?.count ?? 1); }
  private readonly shape: Uint32Array;
  private source?: GPUBuffer;
  readonly motion: GPUBuffer;
  readonly data: Float32Array<ArrayBuffer>;
  readonly layout = new Uint32Array(16);
  images: ImageBinding[] = [];
  readonly views = new Map<T.Material,T.Material>();
  reader?: ReturnType<typeof motionReader>;
  varyingSource?: T.Node;
  frame = 0;
  revision = 0;
  changed = false;
  group?: GPUBindGroup;
  program?: GPUComputePipeline;
  indices?: GPUBuffer;
  faceInfo?: GPUBuffer;
  faceGroup?: { pipeline: GPUComputePipeline; buffers: GPUBuffer[]; group: GPUBindGroup };
  normal?: NonNullable<Hit["normal"]>;
  readonly corners: Hit["attr"][] = [];
  facesDirty = true;

  readonly stride: number;
  constructor(device: GPUDevice, count: number, allocate: ReadStorage, stride: number, copies: number,
      {width,words,resultWidth,track,slots}: VertexLayout, trackBounds: boolean) {
    this.resultWidth = resultWidth;
    if (words) this.pose = new MeshPose(device,words);
    this.stride = stride;
    if (copies) this.instances = new InstanceVertices(device,copies,width,trackBounds);
    this.capacity = count*(copies || 1);
    this.count = count;
    // Storage vec3 has a 16-byte stride. Three scalars keep the 12-byte
    // Float32x3 layout consumed by the native acceleration structure.
    const floats = (resultWidth + (track ? 3 : 0))*this.capacity;
    this.output = new T.StorageBufferAttribute(floats, 1);
    this.buffer = allocate(this.output);
    this.track = track;
    this.data = new Float32Array(slots*4+4);
    this.motion = uniform(device,this.data.byteLength);
    this.shape = new Uint32Array(this.data.buffer, (slots*4+1)*4, 3);
    this.shape.set([count,copies||1,this.capacity]);
  }

  update(device: GPUDevice, g: T.BufferGeometry, pipeline: GPUComputePipeline, params: number[], clock: number,
      images: ImageBinding[], rest: ReturnType<DeformationInputs["rest"]>, vertex: Vertex, limit: number) {
    this.geometry.attributes = g.attributes;
    this.geometry.setIndex(g.index);
    const rebound = this.source !== rest.buffer;
    const copies = this.instances?.count ?? 1;
    const resized = this.shape[1] !== copies;
    const edited = resized || rebound || rest.changed === rest.frame;
    this.source = rest.buffer;
    if (edited || this.program !== pipeline) this.sourceRevision++;
    if (rebound || this.program !== pipeline || images.length !== this.images.length || images.some((v,i) => v !== this.images[i])) {
      this.program = pipeline;
      this.images = images;
      const entries: GPUBindGroupEntry[] = [this.source,this.buffer,this.motion].map((buffer,binding) =>
        ({binding,resource:{buffer}}));
      // An automatic pipeline layout omits the sampler on a texel-only
      // input. Keep subsequent bindings at their declared (sparse) indices.
      for (const [k,{view,sampler}] of images.entries()) {
        entries.push({binding:3+2*k,resource:view});
        if (vertex.inputs.samplerMask & (1 << k)) {
          entries.push({binding:4+2*k,resource:sampler});
        }
      }
      const pose = this.instances ?? this.pose;
      if (pose) entries.push({binding:3+2*images.length,resource:{buffer:pose.buffer}});
      this.group = device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries});
      this.changed = true;
    }
    // A new palette or morph weight alone leaves the dispatch uniforms intact.
    const clockOffset = this.data.length-4;
    const uniformChanged = resized || this.revision === 0 || this.data[clockOffset] !== Math.fround(clock) ||
      params.some((n,i) => this.data[i] !== Math.fround(n));
    this.changed ||= !!edited || uniformChanged;
    // When animation stops there is no dispatch. Never replay the last
    // nonzero offset, even though its bytes are still in the buffer.
    this.enabled = !resized && this.changed && this.revision > 0 ? 1 : 0;
    if (!this.changed) return 0;
    if (uniformChanged) {
      this.data.set(params);
      this.data[clockOffset] = clock;
      this.shape[1] = copies;
      device.queue.writeBuffer(this.motion,0,this.data);
    }
    // The final three words are unsigned counts. Only the preceding
    // floats (including the clock) are inputs to the vertex expression.
    this.refittable = limit > 0 && rest.magnitude <= limit && (this.instances?.magnitude ?? 0) <= limit &&
      magnitude(this.data,clockOffset+1) <= limit;
    this.revision++;
    this.facesDirty = true;
    return uniformChanged ? this.data.byteLength : 0;
  }

  register(hit: Hit) {
    // A visibility-only group can follow a shaded group on the same mesh.
    this.normal ??= hit.normal;
    // The face shader fills all four words for posed normals and for flat
    // faces. Only local vertex programs with CPU normals need the old xyz.
    if (hit.normal && hit.normal.geometry === this.geometry &&
        (this.resultWidth > 3 || !this.geometry.hasAttribute("normal"))) {
      this.facesDirty ||= hit.normal.dirty;
      hit.normal.deviceOnly = true;
    }
    const a=hit.attr;
    if (a?.textured || a?.wire || a?.morphed) this.corners[Number(a.textured)+2*Number(a.colored)+4*Number(a.wire)] = a;
  }

  clearViews() {
    for (const view of this.views.values()) view.dispatchEvent({ type: "dispose" });
    this.views.clear();
  }

  dispose() {
    this.clearViews();
    this.pose?.buffer.destroy();
    this.instances?.dispose();
    this.output.dispose();
    this.motion.destroy();
    this.faceInfo?.destroy();
  }
}

// Compile the same local offset Three applies before its optional
// positionNode. Keeping an explicit scale/bias avoids CPU image readback
// and honors the texture matrix, mip level and sampler state.
function displacement(map: T.Texture | null) {
  const m = new T.MeshStandardNodeMaterial({displacementMap:map});
  m.positionNode = positionLocal;
  const vertex = compileNodeMaterial(m,{hybrid:{}}).vertex;
  if (vertex) vertex.perObject = false;
  m.dispose();
  return { map, vertex };
}

function faceKey(uv:boolean, wire:boolean, colors:boolean) {
  return "ThreeRT deformed faces " + (Number(uv)+2*Number(wire)+4*Number(colors));
}

function vertexLayout(o:T.Mesh, vertex:Vertex, pose:boolean, track:boolean) {
  const g = o.geometry;
  const extras = vertex.attributes?.filter(a=>!a.instanced).map(a=>a.source ?? g.getAttribute(a.name)) ?? [];
  const columns = vertex.attributes?.filter(a=>a.instanced).map(a=>a.source ?? g.getAttribute(a.name)) ?? [];
  // CPU-prepared poses need explicit rest streams. GPU poses begin with
  // the original attributes and keep them separate from the local result.
  const animated = o instanceof T.SkinnedMesh || g.morphAttributes.position?.length || g.morphAttributes.normal?.length;
  const placed = placedVertex(o,vertex);
  const original = (name: string, read: boolean) => {
    const a = g.getAttribute(name);
    return !pose && !placed && animated && a && read ? extras.push(a) - 1 : -1;
  };
  const restP = original("position", vertex.inputs.restPosition);
  const restN = original("normal", vertex.inputs.restNormal);
  const skin = pose && o instanceof T.SkinnedMesh ? extras.length : -1;
  if (skin >= 0) extras.push(g.getAttribute("skinIndex"),g.getAttribute("skinWeight"));
  const words = pose ? poseWords(o) : 0;
  const targets = pose ? o.morphTargetInfluences?.length ?? 0 :
    o instanceof T.InstancedMesh && o.morphTexture ? g.morphAttributes.position?.length ?? 0 : 0;
  const relative = !targets || g.morphTargetsRelative;
  const morphP = extras.length;
  if (targets) extras.push(...g.morphAttributes.position!);
  const morphN = targets && g.morphAttributes.normal ? extras.length : -1;
  if (morphN>=0) extras.push(...g.morphAttributes.normal!);
  const colors = targets ? g.morphAttributes.color : undefined;
  const alpha = colors?.[0]?.itemSize === 4;
  const baseColor = colors && g.hasAttribute("color") ? extras.push(g.getAttribute("color"))-1 : -1;
  // Three multiplies the base color by instanceColor BEFORE morphing.
  const tint = colors && o instanceof T.InstancedMesh && o.instanceColor ? columns.push(o.instanceColor)-1 : -1;
  const morphC = colors ? extras.length : -1;
  if (colors) extras.push(...colors);
  const width = columns.length+Math.ceil(targets/4);
  const slots = vertex.parameterSlots ?? 8;
  const variant = [vertex.name,slots,extras.length,restP,restN,track,placed ? width : -1,skin,targets,relative,morphN,baseColor,morphC,alpha,tint].join(":");
  const resultWidth = morphC >= 0 ? 8 : placed || pose ? 4 : 3;
  return {restP,restN,extras,columns,variant,placed,width,targets,morphP,morphN,morphC,baseColor,alpha,tint,
    skin,words,relative,resultWidth,track,slots};
}

// Three refreshes storage bindings when their attribute changes. Use the
// same TSL graph for identical layouts, binding the correct storage and
// motion gate immediately before each synchronous normal draw.
function motionReader(d: Deformed) {
  const result = storage(d.output,"float",d.output.count).toReadOnly();
  const enabled = nodeUniform(0);
  const offset = (d.instances ? instanceIndex.mul(d.count).add(vertexIndex) : vertexIndex).mul(3);
  const previous = offset.add(d.capacity*d.resultWidth);
  const local = vec3(result.element(previous),result.element(previous.add(1)),result.element(previous.add(2)));
  // Instance placement is already in the compute output. Rigid motion
  // comes from the instance row and must be applied only once.
  const delta = varying(modelWorldMatrix.mul(vec4(local.mul(enabled),0)).xyz);
  return {result,enabled,delta,frame:d.frame};
}

interface VertexBindings {
  material: T.Material;
  params: number[];
  images: ImageBinding[];
  clock: number;
}

export class DeformationPass {
  private readonly bindings = new Map<Vertex,VertexBindings>();
  private readonly motionReaders = new Map<string,ReturnType<typeof motionReader>>();
  private readonly inputs: DeformationInputs;
  private displacementMaps = new WeakMap<T.Material,ReturnType<typeof displacement>>();
  private entries = new Map<T.BufferGeometry, Map<object, Deformed>>();
  private readonly shadowKeys = new WeakMap<object,object>();
  private imageBindings = new WeakMap<T.Texture,ImageBinding>();
  private readonly texture: (t:T.Texture)=>GPUTexture;
  private readonly renderer: T.WebGPURenderer;
  private originals = new WeakMap<T.Material,T.Material>();
  private draws = new Map<T.Object3D, Deformed | Map<T.Material,Deformed>>();
  private live: Deformed[] = [];
  private readonly pipelines = new ComputePrograms();
  private readonly limits = new Map<string,number>();
  private readonly vertexInputLimit?: (shader: string)=>number;
  private readonly layouts = new WeakMap<T.BufferGeometry,WeakMap<Vertex,VertexLayout>>();
  private frame = 0;
  private readonly device: GPUDevice;
  private readonly allocate: ReadStorage;
  private readonly params: NodeMaterialFrame;
  bytes = 0;
  dispatched = 0;

  constructor(device: GPUDevice, renderer: T.WebGPURenderer, allocate: ReadStorage, texture: (t:T.Texture)=>GPUTexture,
      vertexInputLimit?: (shader: string)=>number) {
    this.vertexInputLimit = vertexInputLimit;
    this.inputs = new DeformationInputs(!!vertexInputLimit);
    this.renderer = renderer;
    this.texture = texture;
    this.device = device;
    this.allocate = allocate;
    this.params = { renderer, camera: null, scene: null, material: null, object: null, time: 0 };
  }

  begin(scene: T.Scene, camera: T.Camera, time: number) {
    for (const [key,view] of this.motionReaders) {
      if (view.frame !== this.frame) this.motionReaders.delete(key);
    }
    this.inputs.begin(++this.frame);
    this.bindings.clear();
    this.live.length = 0;
    this.bytes = this.dispatched = 0;
    this.params.scene = scene;
    this.params.camera = camera;
    this.params.time = time;
    this.draws.clear();
  }

  private shader(vertex: Vertex, layout: VertexLayout) {
    const code = positionShader(vertex,layout);
    // The native analysis covers the position expression and the fixed
    // instance transform. Other inputs need their own bounds first.
    if (this.vertexInputLimit && !layout.words && !layout.targets && !vertex.textures?.length && !vertex.helpers.trim())
      this.limits.set(layout.variant,this.vertexInputLimit(code));
    return code;
  }

  // Preview only needs layouts and shader source. Avoid allocating
  // per-object buffers or advancing a skeleton, clock or user uniform.
  preview(programs: Map<string,()=>string>, o: T.Mesh, vertex: Vertex, hits: (Hit|undefined)[], pose=false, track=false) {
    const layout=vertexLayout(o,vertex,pose,track);
    const {variant}=layout;
    programs.set(variant,()=>this.shader(vertex,layout));
    if (hits.some(hit=>hit?.normal)) {
      const textured = hits.some(hit=>hit?.attr?.textured);
      const wire = hits.some(hit=>hit?.attr?.wire);
      const colors = hits.some(hit=>hit?.attr?.morphed);
      programs.set(faceKey(textured,wire,colors),()=>faceShader(textured,wire,colors));
    }
  }

  async compileAsync(programs: Map<string,()=>string>) {
    await Promise.all(Array.from(programs,([key,code])=>this.pipelines.compileAsync(this.device,key,code)));
  }

  private morphOnly?: Vertex;
  displacement(m: Surface, morph=false) {
    if (m.positionNode) return;
    if (!m.displacementMap) return morph ? this.morphOnly ??= displacement(null).vertex ?? undefined : undefined;
    let entry = this.displacementMaps.get(m);
    if (!entry || entry.map !== m.displacementMap) {
      try { entry = displacement(m.displacementMap); } catch { return; }
      this.displacementMaps.set(m,entry);
    }
    return entry.vertex;
  }

  private image(t: T.Texture) {
    const source = t.image as {width?: number; height?: number} | undefined;
    if (!source?.width || !source?.height) return;
    this.renderer.initTexture(t);
    const gpu = this.texture(t);
    if (!gpu || gpu.dimension !== "2d" || gpu.depthOrArrayLayers !== 1 || gpu.sampleCount !== 1 ||
        !(gpu.usage & GPUTextureUsage.TEXTURE_BINDING) || /sint|uint|stencil|depth/.test(gpu.format) ||
        (gpu.format.includes("32float") && !this.device.features.has("float32-filterable"))) return;
    const key = [t.version,t.source.version,t.wrapS,t.wrapT,t.magFilter,t.minFilter].join(",");
    let entry = this.imageBindings.get(t);
    if (!entry || entry.gpu !== gpu || entry.key !== key) {
      entry = { gpu, key, view: gpu.createView(), sampler: this.device.createSampler(samplerInfo(t)) };
      this.imageBindings.set(t,entry);
    }
    return entry;
  }

  // The graph declares whether it reads object-local uniforms. Resolve a
  // shared material's bindings once per view, but always evaluate object
  // callbacks separately. Pose, instance and attribute data stay per draw.
  private bind(o: T.Mesh, m: T.Material, vertex: Vertex, slots: number) {
    const shared = this.bindings.get(vertex);
    if (shared?.material === m) return shared;
    this.params.material = m;
    this.params.object = o;
    let params: number[];
    try { params = vertex.params(this.params); }
    catch { return; }
    if (params.length !== slots*4 || !params.every(Number.isFinite)) return;
    const images: ImageBinding[] = [];
    for (const texture of vertex.textures ?? []) {
      const entry = this.image(texture);
      if (!entry) return;
      images.push(entry);
    }
    const clock = vertex.inputs.time ? this.params.time : 0;
    const bindings = {material:m,params,images,clock};
    if (vertex.perObject === false) this.bindings.set(vertex,bindings);
    return bindings;
  }

  // A running TSL graph can change its output every frame without changing
  // the program or its input layout. Named attributes may still be replaced
  // directly on the geometry. Skin/morph layouts depend on the current pose.
  private layout(o: T.Mesh, vertex: Vertex, pose: boolean, track: boolean) {
    const g = o.geometry;
    if (pose || o instanceof T.SkinnedMesh || (o instanceof T.InstancedMesh && o.morphTexture) ||
        g.morphAttributes.position?.length || g.morphAttributes.normal?.length) {
      return vertexLayout(o,vertex,pose,track);
    }
    let entries = this.layouts.get(g);
    if (!entries) this.layouts.set(g,entries=new WeakMap());
    const prior = entries.get(vertex);
    if (prior && prior.track === track && prior.placed === placedVertex(o,vertex)) {
      let col = 0, extra = 0;
      const same = !vertex.attributes || vertex.attributes.every(a =>
        (a.source ?? g.getAttribute(a.name)) === (a.instanced ? prior.columns[col++] : prior.extras[extra++]));
      if (same && col === prior.columns.length && extra === prior.extras.length) return prior;
    }
    const layout = vertexLayout(o,vertex,false,track);
    entries.set(vertex,layout);
    return layout;
  }

  add(o: T.Mesh, g: T.BufferGeometry, m: T.Material, vertex: Vertex, shadow = false, sections?: Uint32Array, owner:object=o, pose=false, track=false) {
    const count = g.getAttribute("position").count;
    const limits = this.device.limits as GPUSupportedLimits & { maxBlasGeometryCount?: number; maxBlasPrimitiveCount?: number };
    const max = Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize);
    const indices = g.index?.count ?? count;
    let layout=this.layout(o,vertex,pose,track);
    if (track && count*drawInstances(o)*(layout.resultWidth+3)*4 > max) {
      // Keep rendering, with conservative invalidation on every pose edit.
      track = false;
      layout = this.layout(o,vertex,pose,track);
    }
    const {extras,columns,width,variant,words,resultWidth}=layout;
    const copies = layout.placed ? drawInstances(o) : 0;
    const total = count * (copies || 1), corners = indices * (copies || 1);
    const stride = 8 + extras.length*4;
    const ranges = copies && trianglesPerCopy(indices, sections) ? 1 : copies * (sections ? sections.length / 3 : 1);
    if (ranges > (limits.maxBlasGeometryCount ?? 4096) || corners/3 > (limits.maxBlasPrimitiveCount ?? Infinity) ||
        count*stride*4 > max || corners*4 > max || total*resultWidth*4 > max || words*4 > max ||
        copies*(16+width*4)*4 > max ||
        Math.max(total, corners/3) > 64*limits.maxComputeWorkgroupsPerDimension) return;
    let group = this.entries.get(g);
    if (!group) this.entries.set(g, group = new Map());
    const source = vertex.perObject || copies || pose ? owner : m;
    let key: object = source;
    if (shadow) {
      key = this.shadowKeys.get(source) ?? {};
      this.shadowKeys.set(source,key);
    }
    let d = group.get(key);
    // Bindings and node builders depend on the storage attribute. Keep a
    // high-water mark per live draw instead of replacing them on every LOD
    // change. Growth is bounded by each buffer's device limit.
    const capacity = d?.instances?.capacity ?? 0;
    const maxCopies = copies ? Math.floor(max / (4 * Math.max(indices, 16+width*4, count*(resultWidth+(track ? 3 : 0))))) : 0;
    if (!d || d.count !== count || d.stride !== stride || d.track !== track || d.data.length !== layout.slots*4+4 ||
        capacity < copies || capacity > maxCopies ||
        (d.instances?.width ?? 0) !== (copies ? width : 0) || (d.pose?.words ?? 0) !== words || d.resultWidth !== resultWidth) {
      const reserve = copies > capacity ? Math.min(maxCopies, Math.max(copies, Math.ceil(capacity*1.5))) : copies;
      d?.dispose();
      group.set(key,d = new Deformed(this.device,count,this.allocate,stride,reserve,layout,!!this.vertexInputLimit));
    }
    if (d.frame !== this.frame) {
      const bindings = this.bind(o,m,vertex,layout.slots);
      if (!bindings) return;
      const {params,images,clock} = bindings;
      if (d.pose) {
        const bytes = d.pose.update(this.device,o);
        this.bytes += bytes;
        if (bytes) d.changed = true;
      }
      const instances = d.instances;
      if (instances) {
        const bytes = instances.update(this.device,o,g,columns,copies);
        this.bytes += bytes;
        if (bytes) d.changed = true;
      }
      const pipeline = this.pipelines.use(this.device,variant,() => this.shader(vertex,layout));
      const before = this.inputs.bytes;
      const rest = this.inputs.rest(this.device,g,extras);
      this.bytes += this.inputs.bytes-before +
        d.update(this.device,g,pipeline,params,clock,images,rest,vertex,this.limits.get(variant) ?? 0);
      d.frame = this.frame;
      // Staged normal graphs can stay offscreen for several draws. Keep
      // their shared reader live and drop references to expired buffers.
      if (d.reader && d.reader.frame !== this.frame) {
        d.reader.frame = this.frame;
        d.reader.result.value = d.output;
      }
      d.normal = undefined;
      d.corners.length = 0;
      this.live.push(d);
    }
    if (!shadow) {
      const varyingSource = vertex.writesVaryings ? (m as Surface).positionNode ?? undefined : undefined;
      if (d.varyingSource !== varyingSource) {
        d.clearViews();
        d.varyingSource = varyingSource;
      }
      if (Array.isArray(o.material)) {
        let views = this.draws.get(o);
        if (!(views instanceof Map)) this.draws.set(o,views=new Map());
        views.set(m,d);
      } else this.draws.set(o,d);
    }
    return d;
  }

  // Submit ahead of the BLAS build. The native bridge preserves GPU command
  // order on the same encoder and never maps the output back into JS.
  dispatch() {
    let encoder: GPUCommandEncoder | undefined;
    let pass: GPUComputePassEncoder | undefined;
    for (const d of this.live) {
      if (!d.changed) continue;
      encoder ??= this.device.createCommandEncoder();
      pass ??= encoder.beginComputePass();
      dispatch(pass,d.program!,d.group!,d.total);
      this.dispatched += d.total;
    }
    if (encoder && pass) {
      pass.end();
      this.device.queue.submit([encoder.finish()]);
      for (const d of this.live) d.changed = false;
    }
  }

  // Run after table growth / writes, before visibility. A global upload
  // may include a gap containing a live GPU-written triangle range.
  updateFaces(encoder: GPUCommandEncoder, hits: BounceMaterials) {
    const {device} = this;
    const original = this.bytes, before = this.inputs.bytes;
    let pass: GPUComputePassEncoder | undefined;
    for (const d of this.live) {
      if (!d.normal || !hits.normals.buffer) continue;
      const g = d.geometry, idx = d.instances?.index ?? g.index;
      const n = d.instances?.indexCount || g.index?.count || d.total;
      const corners = d.corners.length > 0;
      const textured = d.corners.some(a=>a?.textured), wire = d.corners.some(a=>a?.wire);
      const authored = !g.hasAttribute("normal") ? 0 : d.resultWidth > 3 ? 2 : 1;
      const layout = [n/3,d.normal.offset,authored,d.capacity];
      for (let i=0;i<8;i++) layout.push((d.corners[i]?.offset ?? -1)+1);
      const colors = d.corners.reduce((mask,a,i) => a?.morphed ? mask | (1 << i) : mask,0);
      layout.push(colors);
      const stream = this.inputs.faces(device,idx,idx?.count ?? d.capacity);
      if (stream.buffer !== d.indices || stream.changed === this.frame) {
        d.indices = stream.buffer;
        d.facesDirty = true;
      }
      if (!d.faceInfo || layout.some((v,i)=>d.layout[i]!==v)) {
        d.faceInfo ??= uniform(device,d.layout.byteLength);
        d.layout.set(layout);
        device.queue.writeBuffer(d.faceInfo,0,d.layout);
        this.bytes += d.layout.byteLength;
        d.facesDirty = true;
      }
      const cached = d.faceGroup;
      if (!d.facesDirty && cached?.buffers[2] === hits.normals.buffer &&
          (d.normal.deviceOnly || !hits.normals.uploaded) &&
          (!corners || (cached.buffers[4] === hits.corners.buffer && !hits.corners.uploaded))) continue;
      const pipeline = this.pipelines.use(device,faceKey(textured,wire,!!colors),
        () => faceShader(textured,wire,!!colors));
      const buffers = [d.buffer,d.indices,hits.normals.buffer,d.faceInfo];
      if (corners) buffers.push(hits.corners.buffer!);
      // Table growth and index replacement invalidate resource bindings.
      // Changes to offsets alone go through faceInfo.
      if (cached?.pipeline !== pipeline || cached.buffers.length !== buffers.length ||
          buffers.some((b,i)=>b!==cached.buffers[i])) {
        d.faceGroup = { pipeline, buffers, group: bind(device,pipeline,...buffers) };
      }
      pass ??= encoder.beginComputePass();
      dispatch(pass,pipeline,d.faceGroup!.group,n/3);
      d.facesDirty = false;
    }
    pass?.end();
    this.bytes += this.inputs.bytes-before;
    return this.bytes-original;
  }

  source(material: T.Material) {
    return this.originals.get(material) ?? material;
  }

  has(o: T.Object3D) { return this.draws.has(o); }

  private lookup(o: T.Object3D, material:T.Material) {
    const views = this.draws.get(o);
    return views instanceof Map ? views.get(this.source(material)) : views;
  }

  delta(o:T.Object3D, material:T.Material, retain = false) {
    const d = this.lookup(o,material);
    if (!d?.track) return;
    const key = [d.count,d.instances?.capacity ?? 0,d.resultWidth].join(":");
    let view = this.motionReaders.get(key);
    if (!view) this.motionReaders.set(key,view=motionReader(d));
    view.frame = this.frame;
    if (retain) d.reader = view;
    view.result.value = d.output;
    view.enabled.value = d.enabled;
    return view.delta;
  }

  // Only draws collected for the current view. Grouped materials and
  // morph views require their own object identity.
  forEachDraw(visit: (o:T.Mesh, buffer:T.StorageBufferAttribute)=>void) {
    for (const [o,d] of this.draws) {
      if (!(d instanceof Map) && o instanceof T.Mesh && !(o instanceof T.InstancedMesh && o.morphTexture))
        visit(o,d.output);
    }
  }

  // NodeManager caches customProgramCacheKey by material identity/version.
  // Each (material, buffer) needs a distinct identity even in a later frame.
  // Forward live properties (including TSL uniforms) without editing the
  // app's material, changing its version or cloning custom material classes.
  material(o: T.Object3D, source: T.Material, output: T.Material) {
    const d = this.lookup(o,source);
    if (d && ((source as Surface).positionNode || (source as Surface).displacementMap ||
        (o instanceof T.InstancedMesh && o.morphTexture))) {
      let view = d.views.get(output);
      if (!view) {
        // Preserve authored varying writes for both the camera and cutout
        // prepass while keeping their positions identical to the BLAS.
        const writer = d.varyingSource && sourceGraph(source,d.varyingSource);
        const node = writer ? withPositionVaryings(writer,d.node) : d.node;
        // EventDispatcher lazily stores an enumerable _listeners object.
        // Isolate dispose handlers from the original and other buffers.
        const listeners = {};
        // For a classic material Three's NodeLibrary copies enumerable
        // properties to a node material. Add positionNode to this view only.
        const classic = !("positionNode" in output);
        view = new Proxy(output, {
          ...(classic && {
            ownKeys(target: T.Material) { return [...Reflect.ownKeys(target),"positionNode"]; },
            getOwnPropertyDescriptor(target: T.Material, key: string | symbol) {
              if (key === "positionNode") return { enumerable:true, configurable:true, value:node };
              return Reflect.getOwnPropertyDescriptor(target,key);
            },
          }),
          get(target, key, receiver) {
            if (key === "positionNode") return node;
            if (key === "displacementMap") return null;
            if (classic && key === "customProgramCacheKey") return () => target.customProgramCacheKey()+":position:"+node.id;
            if (key === "_listeners") return listeners;
            return Reflect.get(target,key,receiver);
          },
        });
        d.views.set(output,view);
        this.originals.set(view,output);
      }
      return view;
    }
    return output;
  }

  draw(renderer: T.WebGPURenderer, args: Parameters<Draw>, output: T.Material, passId: string) {
    const [o,scene,camera,geometry,source,group,lights,clip] = args;
    output = this.material(o,source,output);
    if (o instanceof T.InstancedMesh && o.morphTexture) {
      const view = morphView(o,output);
      renderer.renderObject(view,scene,camera,view.geometry,output,group,lights,clip,passId);
    } else renderer.renderObject(o,scene,camera,geometry,output,group,lights,clip,passId);
  }

  end() {
    for (const [geometry,group] of this.entries) {
      for (const [material,d] of group) {
        if (d.frame === this.frame) continue;
        d.dispose();
        group.delete(material);
      }
      if (!group.size) this.entries.delete(geometry);
    }
    this.bindings.clear();
    this.params.object = this.params.material = null;
    this.params.camera = this.params.scene = null;
  }

  dispose() {
    for (const group of this.entries.values()) for (const d of group.values()) d.dispose();
    this.bindings.clear();
    this.motionReaders.clear();
    this.inputs.dispose();
    this.entries.clear();
    this.draws.clear();
    this.live.length = 0;
    this.pipelines.clear();
    this.limits.clear();
  }
}
