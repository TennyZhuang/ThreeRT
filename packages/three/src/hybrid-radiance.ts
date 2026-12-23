/// <reference types="@webgpu/types" />
import { record } from "./hybrid-counters.ts";
import type { HybridStats } from "./hybrid-options.ts";

// Volume textures end at 68. The vertex motion texture occupies 72.
export const radianceBinding = 71;
const cells = 1 << 18;
export const radianceBytes = cells * 64;
const threads = 64;

// This table belongs to a view. No staging buffers or host readback.
// The shader library supplies the same keying and quantization functions as
// the path tracer.
export class RadianceCache {
  private buffer?: GPUBuffer;
  private group?: GPUBindGroup;
  private valid = false;

  blocker(temporal: boolean, buffers: number, limits: GPUSupportedLimits): HybridStats["radianceCacheReason"] {
    if (!temporal) return "temporal-required";
    if (
      buffers >= limits.maxStorageBuffersPerShaderStage ||
      radianceBytes > limits.maxStorageBufferBindingSize ||
      radianceBytes > limits.maxBufferSize
    )
      return "storage-limit";
    return null;
  }

  bind(device: GPUDevice, trace: GPUBindGroupEntry[], pipeline: GPUComputePipeline, uniform: GPUBuffer) {
    this.buffer ??= device.createBuffer({
      label: "ThreeRT radiance cache",
      size: radianceBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const entry = { binding: radianceBinding, resource: { buffer: this.buffer } };
    trace.push(entry);
    this.group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      entry, { binding: 4, resource: { buffer: uniform } },
    ] });
  }

  invalidate() {
    this.valid = false;
  }

  begin(encoder: GPUCommandEncoder) {
    if (!this.valid) encoder.clearBuffer(this.buffer!);
    this.valid = true;
  }

  get bytes() {
    return this.buffer?.size ?? 0;
  }

  resolve(encoder: GPUCommandEncoder, pipeline: GPUComputePipeline) {
    const compute = encoder.beginComputePass();
    compute.setPipeline(pipeline);
    compute.setBindGroup(0, this.group!);
    compute.dispatchWorkgroups(cells / threads);
    compute.end();
  }

  dispose() {
    this.buffer?.destroy();
  }
}

// Light leaving a surface towards the scene, in world-space cells. A ray that
// reaches a trusted cell needs no material, light or shadow ray at its hit.
// Only the resolve dispatch writes light and age. Claiming an empty cell
// during tracing is safe because every empty cell has zero confidence.
export const radianceWGSL = (counted = false) => /* wgsl */ `
struct RadianceCell {
  light: vec4f, // outgoing radiance, samples it has seen
  position: vec3f, age: u32,
  tag: atomic<u32>, count: atomic<u32>,
  r: atomic<u32>, g: atomic<u32>, b: atomic<u32>,
  recent: vec2u, // short mean of the samples and their usual deviation
}
@group(0) @binding(${radianceBinding}) var<storage,read_write> radianceCells: array<RadianceCell>;
const NO_CELL = 0xffffffffu;
const RADIANCE_CEILING = 64.0;
const CELL_SAMPLES = 2047u; // per frame, as many as the sums can hold
var<private> pathNoise: u32;
var<private> pathTrains: bool;
var<private> pathSpread: f32;

fn beginPath(cell: vec2u, ray: u32, spread: f32) {
  let frame = u32(params.radii.w);
  pathNoise = pcg(cell.x ^ pcg(cell.y ^ pcg(ray ^ (frame << 8u))));
  // Whole workgroups take turns, so shading stays coherent.
  let tile = cell / 8u;
  pathTrains = (pcg(tile.x ^ pcg(tile.y)) + frame) % 8u == 0u;
  pathSpread = spread;
}

// Fill cells beyond the first one as often as their light matters.
fn followsPath(throughput: vec3f) -> bool {
  let share = sqrt(max(throughput.r, max(throughput.g, throughput.b)));
  return f32(pathNoise >> 24u) < 256.0 * share;
}

// A cell spans a fixed part of the view, and more where few rays share it.
fn cellWidth(p: vec3f) -> f32 {
  let reach = select(1.0, distance(p, params.eye.xyz), params.eye.w != 0.0);
  let span = max(0.04, 16.0 * f32(stride) / f32(textureDimensions(depth).y));
  return max(span * reach * length(params.worldFromClip[1].xyz), max(params.settings.x * 4.0, 1e-6));
}

fn radianceSlot(p: vec3f, n: vec3f, level: i32, claim: bool) -> u32 {
  let voxel = radiance_voxel(p, n, level);
  let key = radiance_key(voxel, level, radiance_direction(n, true), true);
  for (var i = 0u; i < 4u; i++) {
    let slot = (key.x + i) & ${cells - 1}u;
    if (atomicLoad(&radianceCells[slot].tag) == key.y) { return slot; }
  }
  // Another ray can take a free cell first, for the same surface or for a
  // different one. The exchange can also fail for no reason.
  var i = 0u;
  for (var tries = 0u; claim && i < 4u && tries < 16u; tries++) {
    let slot = (key.x + i) & ${cells - 1}u;
    let owner = atomicCompareExchangeWeak(&radianceCells[slot].tag, 0u, key.y);
    if (owner.exchanged) { radianceCells[slot].position = (vec3f(voxel) + 0.5) * exp2(f32(level)); }
    if (owner.exchanged || owner.old_value == key.y) { return slot; }
    i += u32(owner.old_value != 0u);
  }
  return NO_CELL;
}

// A blurred lookup hides the grid, and a blurred level hides its rings. Blur
// back along the ray: it came through open space, not through a wall.
fn findCell(p: vec3f, n: vec3f, d: vec3f, claim: bool) -> u32 {
  let u = vec3f(vec3u(pathNoise, pathNoise >> 10u, pathNoise >> 20u) & vec3u(1023u)) / 1024.0;
  let level = i32(floor(log2(cellWidth(p)) + 0.3 * (u.z - 0.5)));
  if (claim) { return radianceSlot(p, n, level, true); }
  let frame = basis(n);
  var offset = frame * vec3f((u.xy - 0.5) * exp2(f32(level)), 0.0);
  if (dot(offset, d) > 0.0) { offset = -offset; }
  let slot = radianceSlot(p + offset, n, level, false);
  if (slot != NO_CELL && radianceCells[slot].light.w >= 4.0) { return slot; }
  return radianceSlot(p, n, level, false);
}
// The light of a cell, and one in w when there is enough of it.
fn hitLight(slot: u32) -> vec4f {
  if (slot == NO_CELL) { return vec4f(0); }
  let light = radianceCells[slot].light;
  return vec4f(light.rgb, f32(light.w >= 4.0));
}
fn countLookup(found: bool) {${counted ? `
  if (found) { ${record("cacheHits")} } else { ${record("cacheMisses")} }` : ""}
}
fn trainCell(slot: u32, value: vec3f) {
  if (slot == NO_CELL || !all(value >= vec3f(0)) || !all(value <= vec3f(65504))) { return; }${counted ? `
  ${record("cacheUpdates")}` : ""}
  if (atomicAdd(&radianceCells[slot].count, 1u) >= CELL_SAMPLES) { return; }
  let sample = radiance_fixed(min(value, vec3f(RADIANCE_CEILING)), RADIANCE_CEILING, vec3f(0.5));
  atomicAdd(&radianceCells[slot].r, sample.x);
  atomicAdd(&radianceCells[slot].g, sample.y);
  atomicAdd(&radianceCells[slot].b, sample.z);
}

@compute @workgroup_size(${threads})
fn resolveRadiance(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (atomicLoad(&radianceCells[i].tag) == 0u) { return; }
  let count = min(atomicExchange(&radianceCells[i].count, 0u), CELL_SAMPLES);
  var old = radianceCells[i].light;
  let age = localAge(radianceCells[i].position, 255u);
  if (age < 255u) { old.w = select(min(old.w, 8.0), 0.0, age <= 1u); }
  if (params.history.x > 0.0) { old.w = 0.0; }
  if (count == 0u) {
    let idle = radianceCells[i].age + 1u;
    radianceCells[i].age = idle;
    // Light that nobody renews is soon out of date. Rays shade there again.
    radianceCells[i].light = vec4f(old.rgb, old.w * 0.98);
    if (idle > 120u) {
      radianceCells[i].light = vec4f(0);
      radianceCells[i].age = 0u;
      atomicStore(&radianceCells[i].tag, 0u);
    }
    return;
  }
  let sum = vec3u(atomicExchange(&radianceCells[i].r, 0u), atomicExchange(&radianceCells[i].g, 0u),
                  atomicExchange(&radianceCells[i].b, 0u));
  let fresh = vec3f(sum) * ((RADIANCE_CEILING / 2097152.0) / f32(count));
  let samples = min(old.w + f32(count), 64.0);
  let slow = saturate(max(f32(count) / samples, 1.0 / 16.0));
  let quick = max(slow, min(f32(count) / 6.0, 1.0));
  // Nothing announces a new texture, a moving shadow or an animated colour.
  // Hold the long mean within the error of a short one, which follows them.
  let memory = vec4f(unpack2x16float(radianceCells[i].recent.x), unpack2x16float(radianceCells[i].recent.y));
  let away = abs(fresh - memory.rgb);
  let recent = mix(memory.rgb, fresh, quick);
  let spread = mix(memory.a, max(away.r, max(away.g, away.b)), quick);
  let light = clamp(mix(old.rgb, fresh, slow), recent - 0.5 * spread, recent + 0.5 * spread);
  radianceCells[i].recent = vec2u(pack2x16float(recent.rg), pack2x16float(vec2f(recent.b, spread)));
  radianceCells[i].light = vec4f(light, samples);
  radianceCells[i].age = 0u;
}
`;
