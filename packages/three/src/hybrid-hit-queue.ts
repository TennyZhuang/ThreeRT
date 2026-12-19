/// <reference types="@webgpu/types" />
import { frameBytes, headerBytes, maxBinHits, rayBytes, shadeWidth } from "./hybrid-hit-queue-wgsl.ts";
import type { HybridStats } from "./hybrid-options.ts";
import type { HitBatch } from "./hybrid-pipelines.ts";

// Budget all six buffers for the worst case (every sample hits). A smaller
// queue changes only the tiling. It cannot change the sampling sequence.
const valueBytes = 16, orderBytes = 4, indirectBytes = 12;
const sampleBytes = rayBytes + valueBytes + orderBytes;
// Small tiles pay a full scan, five dispatches and an indirect argument
// copy each. Keep single-tile views and explicit comparisons available.
const minAutomaticTileRays = 1 << 17;

function matrixBytes(slots: number) {
  return 2 ** Math.ceil(Math.log2(Math.max(1, slots))) * frameBytes;
}

export function rayCapacity(
  limits: GPUSupportedLimits, budget: number, slots: number, width: number, height: number, samples: number
) {
  const binding = Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize);
  const frames = matrixBytes(slots);
  if (frames > binding || !width || !height || !samples) return 0;
  const fixed = frames + headerBytes + indirectBytes;
  const alignment = Math.max(limits.minUniformBufferOffsetAlignment, 16);
  const limit = Math.min(
    (budget - fixed) / (sampleBytes + valueBytes / samples),
    (binding - headerBytes) / rayBytes,
    limits.maxComputeWorkgroupsPerDimension * shadeWidth,
    maxBinHits
  );
  if (limit < samples) return 0;
  // Power-of-two tiers keep buffers stable when an instance table grows.
  // Bound the offset table for every view up to the presentation size,
  // including a smaller input chosen by a reconstruction provider.
  const tier = 2 ** Math.floor(Math.log2(limit));
  const all = width * height * samples;
  // A whole grid can fit between two tiers. It never needs padding or a
  // second uniform record, so avoid splitting it at that boundary.
  if (all > tier && all <= limit && fixed + all * sampleBytes + width * height * valueBytes + alignment <= budget)
    return all;
  for (let rays = tier; rays >= samples; rays /= 2) {
    const pixels = Math.floor(rays / samples);
    const rows = Math.floor(pixels / Math.min(width, pixels));
    const tiles = Math.ceil(width / pixels) * Math.ceil(height / rows) * alignment;
    const bytes = fixed + rays * sampleBytes + pixels * valueBytes + tiles;
    if (tiles <= limits.maxBufferSize && bytes <= budget) return rays;
  }
  return 0;
}

export function queueLayout(device: GPUDevice, scene: GPUBindGroupLayout) {
  const visibility = GPUShaderStage.COMPUTE;
  const entries: GPUBindGroupLayoutEntry[] = [0, 1, 2, 3].map(binding => ({
    binding, visibility, buffer: { type: "storage" },
  }));
  entries.push({ binding: 4, visibility, buffer: { type: "uniform", hasDynamicOffset: true } });
  return device.createPipelineLayout({ bindGroupLayouts: [scene, device.createBindGroupLayout({ entries })] });
}

export function planTiles(width: number, height: number, samples: number, maxRays: number) {
  // Bound samples by construction, including non-multiples of a workgroup.
  if (maxRays < samples || !samples || !width || !height) throw new RangeError("Invalid hit queue dimensions");
  const pixels = Math.floor(maxRays / samples);
  // Even tiles avoid allocating a nearly full queue for a thin final strip.
  const columns = Math.ceil(width / pixels);
  const w = Math.ceil(width / columns);
  const rows = Math.ceil(height / Math.floor(pixels / w));
  const h = Math.ceil(height / rows);
  return { w, h, capacity: w * h * samples, count: columns * rows };
}

type Storage = {
  queue: GPUBuffer;
  frames: GPUBuffer;
  values: GPUBuffer;
  order: GPUBuffer;
  tiles: GPUBuffer;
  indirect: GPUBuffer;
};

export class HitQueue {
  private readonly device: GPUDevice;
  private readonly samples: number;
  private readonly alignment: number;
  private readonly budget: number;
  private storage?: Storage;
  private pipeline?: GPUComputePipeline;
  private group?: GPUBindGroup;
  private width = 0;
  private height = 0;
  private bytes = 0;

  constructor(device: GPUDevice, samples: number, budgetMiB = 64) {
    this.device = device;
    this.samples = samples;
    this.budget = budgetMiB * 1024 * 1024;
    this.alignment = Math.max(device.limits.minUniformBufferOffsetAlignment, 16);
  }

  blocker(storage: number, slots: number, width: number, height: number, automatic = false) {
    const { limits } = this.device;
    if (!(storage + 4 <= limits.maxStorageBuffersPerShaderStage && limits.maxBindGroups >= 2 &&
        limits.maxUniformBuffersPerShaderStage >= 2 && limits.maxDynamicUniformBuffersPerPipelineLayout >= 1 &&
        matrixBytes(slots) <= Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize))) return "limits";
    const capacity = rayCapacity(limits, this.budget, slots, width, height, this.samples);
    if (!capacity || (automatic && capacity < minAutomaticTileRays && capacity < width * height * this.samples))
      return "budget";
    return null;
  }

  private prepare(pipeline: GPUComputePipeline, slots: number, width: number, height: number,
      { w, h, count, capacity }: ReturnType<typeof planTiles>) {
    const { device, alignment } = this;
    const matrices = matrixBytes(slots);
    const values = (capacity + w * h) * valueBytes;
    if (!this.storage || this.storage.frames.size < matrices || this.storage.values.size !== values ||
        this.width !== width || this.height !== height) {
      this.dispose();
      const buffer = (size: number, usage = GPUBufferUsage.STORAGE) => device.createBuffer({
        size, usage: usage | GPUBufferUsage.COPY_DST,
      });
      this.storage = {
        queue: buffer(headerBytes + capacity * rayBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC),
        frames: buffer(matrices),
        values: buffer(values),
        order: buffer(capacity * orderBytes),
        tiles: buffer(count * alignment, GPUBufferUsage.UNIFORM),
        indirect: buffer(indirectBytes, GPUBufferUsage.INDIRECT),
      };
      this.bytes = Object.values(this.storage).reduce((sum, b) => sum + b.size, 0);
      this.width = width;
      this.height = height;
      const data = new Uint32Array(count * alignment / 4);
      let offset = 0;
      for (let y = 0; y < height; y += h) {
        for (let x = 0; x < width; x += w) {
          data.set([x, y, Math.min(w, width - x), Math.min(h, height - y)], offset);
          offset += alignment / 4;
        }
      }
      device.queue.writeBuffer(this.storage.tiles, 0, data);
    }
    if (this.pipeline !== pipeline) {
      const { queue, frames, values, order, tiles } = this.storage;
      const entries: GPUBindGroupEntry[] = [queue, frames, values, order].map((buffer, binding) => ({
        binding, resource: { buffer },
      }));
      entries.push({ binding: 4, resource: { buffer: tiles, size: 16 } });
      this.group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(1), entries });
      this.pipeline = pipeline;
    }
    return this.storage;
  }

  encode(encoder: GPUCommandEncoder, batch: HitBatch, scene: GPUBindGroup, slots: number, stats: HybridStats) {
    const { rayWidth: width, rayHeight: height } = stats;
    const maxRays = rayCapacity(this.device.limits, this.budget, slots, width, height, this.samples);
    const plan = planTiles(width, height, this.samples, maxRays);
    const { queue, frames, values, indirect } = this.prepare(batch.traceHits, slots, width, height, plan);
    stats.materialBinBytes = this.bytes;
    stats.materialBinTiles = plan.count;
    // All tiles see the same TLAS. A single writer stores each instance's
    // transforms, and only a later dispatch reads them.
    encoder.clearBuffer(frames);
    const dispatch = (pipeline: GPUComputePipeline, offset: number, x?: number, y?: number) => {
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, scene);
      pass.setBindGroup(1, this.group!, [offset]);
      if (x === undefined) pass.dispatchWorkgroupsIndirect(indirect, 0);
      else pass.dispatchWorkgroups(x, y);
      pass.end();
    };
    const x = Math.ceil(plan.w / 8), y = Math.ceil(plan.h / 8);
    for (let i = 0; i < plan.count; i++) {
      const offset = i * this.alignment;
      encoder.clearBuffer(queue, 0, headerBytes);
      encoder.clearBuffer(values); // Misses and rejected directions have zero contribution.
      dispatch(batch.traceHits, offset, x, y);
      dispatch(batch.hitOffsets, offset, 1, 1);
      // Indirect arguments must not alias a writable storage binding.
      encoder.copyBufferToBuffer(queue, 0, indirect, 0, indirectBytes);
      dispatch(batch.groupHits, offset);
      dispatch(batch.shadeHits, offset);
      dispatch(batch.indirectLight, offset, x, y);
    }
  }

  dispose() {
    if (this.storage) for (const b of Object.values(this.storage)) b.destroy();
    this.storage = this.pipeline = this.group = undefined;
  }
}
