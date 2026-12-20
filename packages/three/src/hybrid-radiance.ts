/// <reference types="@webgpu/types" />
import { record } from "./hybrid-counters.ts";
import type { HybridStats } from "./hybrid-options.ts";

// Volume textures end at 68. The vertex motion texture occupies 72.
export const radianceBinding = 71;
const cells = 1 << 17;
const bytes = cells * 48; // IrradianceCell, rounded to vec4 alignment
const threads = 64;

// This table belongs to a view. No staging buffers or host readback.
// The shader library supplies the same keying, quantization and history
// functions as the path tracer. Hybrid stores only *indirect* irradiance / pi.
export class RadianceCache {
  private buffer?: GPUBuffer;
  private group?: GPUBindGroup;
  readonly library?: string;
  private readonly previous = new Float32Array(112);
  private environment?: { version: number } | null;
  private version = -1;
  private valid = false;

  constructor(library?: string) {
    this.library = library;
  }

  blocker(
    diffuse: number,
    temporal: boolean,
    buffers: number,
    limits: GPUSupportedLimits
  ): HybridStats["radianceCacheReason"] {
    if (!diffuse) return "no-diffuse";
    if (!temporal) return "temporal-required";
    if (!this.library) return "native-library";
    if (
      buffers >= limits.maxStorageBuffersPerShaderStage ||
      bytes > limits.maxStorageBufferBindingSize ||
      bytes > limits.maxBufferSize
    )
      return "storage-limit";
    return null;
  }

  bind(device: GPUDevice, trace: GPUBindGroupEntry[], pipeline: GPUComputePipeline) {
    this.buffer ??= device.createBuffer({
      label: "ThreeRT diffuse irradiance",
      size: bytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const entry = { binding: radianceBinding, resource: { buffer: this.buffer } };
    trace.push(entry);
    this.group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [entry] });
  }

  invalidate() {
    this.valid = false;
  }

  // Track the light uniforms, excluding sample phase, eye, bounce budgets and shader clock.
  // Tiny changes accumulate against the last reset, not the previous frame.
  lightingChanged(params: Float32Array, environment: { version: number } | null, listsChanged: boolean) {
    let changed =
      !this.valid || listsChanged || environment !== this.environment || this.version !== (environment?.version ?? -1);
    for (let i = 16; !changed && i < this.previous.length; i++) {
      if (i === 31 || (i >= 64 && i < 72) || i === 98) continue;
      const old = this.previous[i]!;
      changed = Math.abs(params[i]! - old) > 0.02 * Math.max(Math.abs(old), 0.1);
    }
    if (changed) {
      this.previous.set(params.subarray(0, this.previous.length));
      this.environment = environment;
      this.version = environment?.version ?? -1;
    }
    return changed;
  }

  begin(encoder: GPUCommandEncoder, frames: number) {
    if (!this.valid || frames <= 1) encoder.clearBuffer(this.buffer!);
    this.valid = true;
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

export const radianceWGSL = /* wgsl */ `
// Only the resolve dispatch writes light and age. Claiming an empty cell
// during tracing is safe because every empty cell has zero confidence.
struct IrradianceCell {
  light: vec4f, // previous indirect irradiance / pi, effective sample count
  tag: atomic<u32>,
  age: u32,
  count: atomic<u32>,
  r: atomic<u32>, g: atomic<u32>, b: atomic<u32>,
  dark: u32,
}
@group(0) @binding(${radianceBinding}) var<storage,read_write> irradiance: array<IrradianceCell>;
const NO_CELL = 0xffffffffu;

fn irradianceSlot(world: vec4f, n: vec3f, id: u32) -> u32 {
  if (id == 0u) { return NO_CELL; }
  // Projected frustum height also works with an orthographic camera.
  let footprint = abs(world.w) * length(params.worldFromClip[1].xyz);
  let level = i32(floor(log2(max(0.04 * footprint, max(params.settings.x * 4.0, 1e-6)))));
  let key = radiance_key(radiance_voxel(world.xyz, n, level), level, radiance_direction(n, true), true);
  // Movement IDs survive a reordered draw list. Adjacent instances sharing
  // a voxel must never inherit each other's lighting.
  let address = key.x ^ pcg(id);
  let tag = (key.y ^ pcg(id ^ 0x9e3779b9u)) | 1u;
  var free = NO_CELL;
  for (var i = 0u; i < 4u; i++) {
    let slot = (address + i) & ${cells - 1}u;
    let checksum = atomicLoad(&irradiance[slot].tag);
    if (checksum == tag) { return slot; }
    if (checksum == 0u && free == NO_CELL) { free = slot; }
  }
  if (free != NO_CELL) {
    let claim = atomicCompareExchangeWeak(&irradiance[free].tag, 0u, tag);
    if (claim.exchanged || claim.old_value == tag) { return free; }
  }
  return NO_CELL;
}

fn trainIrradiance(slot: u32, value: vec3f) -> bool {
  if (slot == NO_CELL || !all(value >= vec3f(0)) || !all(value <= vec3f(6.01))) { return false; }
  // One estimate per receiver, before mixing with cache or temporal history.
  if (atomicAdd(&irradiance[slot].count, 1u) >= 255u) { return false; }
  let sample = radiance_fixed(value, 6.0, vec3f(0.5));
  atomicAdd(&irradiance[slot].r, sample.x);
  atomicAdd(&irradiance[slot].g, sample.y);
  atomicAdd(&irradiance[slot].b, sample.z);
  return true;
}

@compute @workgroup_size(${threads})
fn resolveIrradiance(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (atomicLoad(&irradiance[i].tag) == 0u) { return; }
  let count = min(atomicExchange(&irradiance[i].count, 0u), 255u);
  let age = irradiance[i].age;
  if (count == 0u) {
    if (age >= 4u) {
      irradiance[i].light = vec4f(0);
      irradiance[i].age = 0u;
      irradiance[i].dark = 0u;
      atomicStore(&irradiance[i].tag, 0u);
    } else {
      irradiance[i].age = age + 1u;
    }
    return;
  }
  let sum = vec3u(atomicExchange(&irradiance[i].r, 0u), atomicExchange(&irradiance[i].g, 0u),
                  atomicExchange(&irradiance[i].b, 0u));
  let fresh = vec3f(sum) * ((6.0 / 2097152.0) / f32(count));
  let old = irradiance[i].light;
  // Do not count empty frames as evidence. A single missed light is common.
  // More misses while still lit suspend reuse and force a fresh measurement.
  // Reset confidence on extinction so a newly lit cell warms up from scratch.
  let dark = select(0u, min(8u, irradiance[i].dark + count), all(sum == vec3u(0)));
  let changed = (dark == 8u && any(old.rgb > vec3f(0))) ||
                (irradiance[i].dark == 8u && dark == 0u && all(old.rgb == vec3f(0)));
  let update = radiance_history(select(old.w, 0.0, changed), count, 32.0, 32.0, f32(age));
  irradiance[i].light = vec4f(mix(old.rgb, fresh, update.y), update.x);
  irradiance[i].dark = dark;
  irradiance[i].age = 0u;
}
`;

export function irradianceTrace(adaptive: boolean, probe: boolean) {
  return {
    budget: /* wgsl */ `
    var slot = NO_CELL;
    if (traceDiffuse) {
      let row = movementAt(textureLoad(normals,pixel,0));
      slot = irradianceSlot(world, normal, u32(row.info.x));
    }
    let guide = ${adaptive ? "motion" : "textureLoad(velocity,pixel,0)"};
    var prior = vec4f(0);
    var age = 0u;
    if (slot != NO_CELL && guide.z >= 2.0 && length(guide.xy) < 12.0${adaptive ? " && (flags & FULL_DIFFUSE) == 0u" : ""}) {
      age = irradiance[slot].age;
      let light = irradiance[slot].light;
      if (age < 3u && (irradiance[slot].dark == 0u || all(light.rgb == vec3f(0)))) {
        prior = light;
      }
    }
    let trusted = prior.w >= 12.0;
    if (trusted) {
      // Keep the stratification of the original estimator on refresh frames.
      // Refresh two of every three columns. Shift each row independently
      // so sudden lighting changes have fresh neighbours in every tile.
      // Three phases avoid locking onto the four half-resolution subpixels.
      let diffuseCell = id.xy / u32(diffuseStride / stride);
      let refresh = (u32(params.radii.w) + diffuseCell.x + pcg(diffuseCell.y) % 3u) % 3u != 2u;
      counts.y = select(0u, counts.y, refresh || age >= 2u || guide.z < 3.0 || length(guide.xy) > 3.0);
    }
    ${
      probe
        ? `${record("cacheHits", "u32(trusted)")}
    ${record("cacheReuses", "u32(traceDiffuse && counts.y == 0u)")}
    ${record("cacheMisses", "u32(traceDiffuse && !trusted)")}`
        : ""
    }`,
    finish: /* wgsl */ `
    if (counts.y != 0u) {
      let trained = trainIrradiance(slot, radiance[0].rgb / PI);
      ${probe ? record("cacheUpdates", "u32(trained)") : ""}
    }
    // Let the first nonzero sample through at full strength.
    if (trusted && any(prior.rgb > vec3f(0))) {
      radiance[0] = vec4f(mix(prior.rgb * PI, radiance[0].rgb, select(0.5, 0.0, counts.y == 0u)), 1.0);
    }`,
  };
}
