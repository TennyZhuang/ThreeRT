/// <reference types="@webgpu/types" />
import { regionFields, regionStart } from "./hybrid-relight.ts";
import { decodeNormal as decodeOctWGSL } from "./hybrid-guide.ts";
import { depthWGSL } from "./hybrid-depth.ts";

// Only incident diffuse irradiance is view independent. Never cache a
// shaded colour, visibility, surface albedo or a reflected radiance lobe.
// A hash collision loses a sample. Geometry validation prevents it from
// donating lighting to the wrong receiver.
export const probeCapacity = 65536;
export const probeStride = 32;
export const probeTTL = 36;
export const probeBytes = probeCapacity * (probeStride + 4);

export function irradianceWGSL() {
  return /* wgsl */ `
struct Params {
  worldFromClip: mat4x4f,
  unused: array<vec4f,${(regionStart-16)/4}>,
  ${regionFields}
}
struct Probe {
  position: vec3f, id: u32,
  normal: u32, rg: u32, bw: u32, frame: u32,
}
struct Point { position: vec3f, spacing: f32 }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var guide: texture_2d<u32>;
@group(0) @binding(2) var current: texture_2d<f32>;
@group(0) @binding(3) var filtered: texture_storage_2d<rgba16float,write>;
@group(0) @binding(4) var<storage,read_write> probes: array<Probe>;
@group(0) @binding(5) var<storage,read_write> claims: array<atomic<u32>>;

${decodeOctWGSL}
${depthWGSL}
fn surfaceAt(p: vec2u, guideValue: vec4u) -> Point {
  let size = vec2f(textureDimensions(guide));
  let uv = (vec2f(p)+0.5)/size;
  let world = worldFromDepth(params.worldFromClip,uv,bitcast<f32>(guideValue.x));
  // Select a power-of-two world grid about eight pixels across. Both
  // orthographic and perspective cameras use their actual pixel footprint.
  let width = length(params.worldFromClip[1].xyz)*16.0/(size.y*abs(world.w));
  let spacing = exp2(clamp(floor(log2(max(width,1e-7))+0.5),-22.0,24.0));
  return Point(world.xyz/world.w,spacing);
}
fn slot(cell: vec3i, spacing: f32, id: u32) -> u32 {
  let v = bitcast<vec3u>(cell)*vec3u(73856093u,19349663u,83492791u);
  var h = v.x ^ v.y ^ v.z ^ (id*2654435761u) ^ bitcast<u32>(spacing);
  h = (h ^ (h >> 16u))*2246822519u;
  return (h ^ (h >> 13u)) & ${probeCapacity-1}u;
}
fn changed(point: vec3f) -> bool {
  for (var i=0u; i<u32(params.relight.x); i++) {
    let r=params.regions[i];
    let d=point-r.xyz;
    if (dot(d,d)<=r.w*r.w) { return true; }
  }
  return false;
}
fn readProbe(cell: vec3i, point: Point, n: vec3f, id: u32) -> vec4f {
  let item = probes[slot(cell,point.spacing,id)];
  let elapsed = u32(params.relight.z)-item.frame;
  if (item.id!=id || elapsed>${probeTTL}u || elapsed==0u) { return vec4f(0); }
  let delta = (item.position-point.position)/point.spacing;
  let dist2 = dot(delta,delta);
  let other = decodeOct(unpack2x16snorm(item.normal));
  // Test both receiver planes. Opposite sides of one thin mesh, parallel
  // shelves and crease boundaries must not share their irradiance.
  let cosine = dot(n,other);
  if (dist2>=1.9 || cosine<0.955 ||
      max(abs(dot(delta,n)),abs(dot(delta,other)))>0.035 || changed(item.position)) {
    return vec4f(0);
  }
  let bw = unpack2x16float(item.bw);
  let spatial = 1.0-dist2/1.9;
  let trust = smoothstep(0.955,0.998,cosine)*spatial*spatial;
  let weight = trust * (1.0-f32(elapsed-1u)/${probeTTL}.0) * saturate(bw.y*0.25);
  return vec4f(unpack2x16float(item.rg),bw.x,1)*weight;
}
@compute @workgroup_size(8,8)
fn gather(@builtin(global_invocation_id) gid: vec3u) {
  let p=gid.xy;
  let size=textureDimensions(guide);
  if (any(p>=size)) { return; }
  let g=textureLoad(guide,p,0);
  if (g.z==0u) { return; }
  let age=g.w&255u;
  let seed=u32(params.relight.z);
  let publish=all((p & vec2u(3))==vec2u(seed&3u,(seed>>2u)&3u)) && age>=2u;
  // Temporal filtering already has independent samples at stable pixels.
  if (!publish && age>6u) { return; }
  let point=surfaceAt(p,g);
  if (changed(point.position)) { return; }
  let coords=point.position/point.spacing;
  let cell=vec3i(floor(coords));
  if (publish) {
    // Atomic ownership makes the result independent of workgroup order.
    // A single owner per slot will publish in the second dispatch.
    let pixel=p.x+p.y*size.x;
    atomicMax(&claims[slot(cell,point.spacing,g.z)],(min(age,15u)<<28u)|pixel);
  }
  if (age>6u) { return; }
  let n=decodeOct(unpack2x16snorm(g.y));
  let step=select(vec3i(-1),vec3i(1),fract(coords)>vec3f(0.5));
  // Interpolate along the two axes spanning the dominant tangent plane.
  let a=abs(n);
  let d1=select(vec3i(step.x,0,0),vec3i(0,step.y,0),a.x>=max(a.y,a.z));
  let d2=select(vec3i(0,0,step.z),vec3i(0,step.y,0),a.z>max(a.x,a.y));
  var value=readProbe(cell,point,n,g.z);
  value+=readProbe(cell+d1,point,n,g.z);
  value+=readProbe(cell+d2,point,n,g.z);
  value+=readProbe(cell+d1+d2,point,n,g.z);
  if (value.a<=0.01) { return; }
  let lit=textureLoad(current,p,0);
  var lo=lit.rgb;
  var hi=lit.rgb;
  for (var i=0; i<4; i++) {
    let d=array<vec2i,4>(vec2i(-2,0),vec2i(2,0),vec2i(0,-2),vec2i(0,2))[i];
    let q=clamp(vec2i(p)+d,vec2i(0),vec2i(size)-1);
    if (textureLoad(guide,q,0).z==g.z) {
      let tap=textureLoad(current,q,0).rgb;
      lo=min(lo,tap);
      hi=max(hi,tap);
    }
  }
  // Keep a genuinely unlit footprint black. Do not feed reconstruction
  // into previousDiffuse: only traced, independently filtered samples age.
  let pad=(hi-lo)*0.22+hi*0.08;
  let result=clamp(value.rgb/value.a,lo-pad,hi+pad);
  let weight=0.69*saturate(value.a*1.6)*(1.0-f32(age-1u)/6.0);
  textureStore(filtered,p,vec4f(mix(lit.rgb,result,weight),lit.a));
}

@compute @workgroup_size(64)
fn publish(@builtin(global_invocation_id) gid: vec3u) {
  let index=gid.x;
  let claim=atomicLoad(&claims[index]);
  if (claim==0u) {
    // Invisible probes inside a changed light volume also expire now.
    if (probes[index].id!=0u && changed(probes[index].position)) { probes[index].id=0u; }
    return;
  }
  let size=textureDimensions(guide);
  let pixel=claim&0x0fffffffu;
  let p=vec2u(pixel%size.x,pixel/size.x);
  let g=textureLoad(guide,p,0);
  let point=surfaceAt(p,g);
  let rgb=clamp(textureLoad(current,p,0).rgb,vec3f(0),vec3f(65504));
  let weight=f32(g.w&255u);
  probes[index]=Probe(point.position,g.z,g.y,pack2x16float(rgb.rg),
    pack2x16float(vec2f(rgb.b,weight)),u32(params.relight.z));
}
`;
}

export class IrradianceProbes {
  private readonly samples: GPUBuffer;
  private readonly claims: GPUBuffer;
  private readonly gather: GPUComputePipeline;
  private readonly publish: GPUComputePipeline;
  private readonly bindings: [GPUBindGroup,GPUBindGroup][] = [];
  private width = 0;
  private height = 0;
  private reset = true;

  private readonly device: GPUDevice;
  constructor(device: GPUDevice) {
    this.device=device;
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    this.samples = device.createBuffer({ size: probeCapacity*probeStride, usage });
    this.claims = device.createBuffer({ size: probeCapacity*4, usage });
    const module = device.createShaderModule({ code: irradianceWGSL() });
    const compile = (entryPoint: string) => device.createComputePipeline({
      layout: "auto", compute: { module, entryPoint },
    });
    this.gather=compile("gather");
    this.publish=compile("publish");
  }

  bind(params: GPUBuffer, guides: GPUTexture[], source: GPUTexture, out: GPUTexture) {
    if (this.width===out.width && this.height===out.height && this.bindings.length) return;
    this.width=out.width;
    this.height=out.height;
    this.bindings.length=0;
    if (this.width*this.height > 0x10000000) return;
    for (const guide of guides) {
      const entries: GPUBindGroupEntry[] = [
        {binding:0,resource:{buffer:params}},
        {binding:1,resource:guide.createView()},
        {binding:2,resource:source.createView()},
        {binding:4,resource:{buffer:this.samples}},
        {binding:5,resource:{buffer:this.claims}},
      ];
      const publish=this.device.createBindGroup({layout:this.publish.getBindGroupLayout(0),entries});
      this.bindings.push([this.device.createBindGroup({layout:this.gather.getBindGroupLayout(0),
        entries:[...entries,{binding:3,resource:out.createView()}]}),publish]);
    }
  }

  invalidate() { this.reset = true; }

  encode(encoder: GPUCommandEncoder, parity:number) {
    const pair=this.bindings[parity];
    if (!pair) return;
    if (this.reset) encoder.clearBuffer(this.samples);
    this.reset=false;
    encoder.clearBuffer(this.claims);
    const pass=encoder.beginComputePass();
    pass.setPipeline(this.gather);
    pass.setBindGroup(0,pair[0]);
    pass.dispatchWorkgroups(Math.ceil(this.width/8),Math.ceil(this.height/8));
    pass.setPipeline(this.publish);
    pass.setBindGroup(0,pair[1]);
    pass.dispatchWorkgroups(probeCapacity/64);
    pass.end();
  }

  resize() { this.bindings.length=0; this.invalidate(); }
  dispose() { this.resize(); this.samples.destroy(); this.claims.destroy(); }
}
