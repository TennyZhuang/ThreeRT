import type { HybridOptions, HybridStats } from "./hybrid-options.ts";

/** A scale is a ratio of lengths. The pixel ceiling is relative to this
 * view, never to the desktop or another render target. */
export function primarySize(w: number, h: number, scale: number, pixels?: number): [number, number] {
  if (pixels === undefined || Math.ceil(w * scale) * Math.ceil(h * scale) <= pixels)
    return [Math.ceil(w * scale), Math.ceil(h * scale)];
  const limit = Math.min(scale, Math.sqrt(pixels / (w * h)));
  const width = Math.max(1, Math.min(pixels, Math.floor(w * limit)));
  return [width, Math.max(1, Math.min(Math.floor(pixels / width), Math.floor(h * limit)))];
}

// Quantize changes to avoid reallocating history and native upscalers every
// frame. Require longer evidence for raising quality than for relieving load.
export class ViewBudget {
  private over = 0;
  private under = 0;
  private average = 0;
  private top = 1;
  private bottom = 0.5;
  private width = 0;
  private height = 0;
  level = 0;
  scale = 1;
  generation = 0;
  private readonly options: HybridOptions;
  private readonly ceiling: number;
  constructor(options: HybridOptions, ceiling: number) {
    this.options = options;
    this.ceiling = ceiling;
  }

  reset() {
    this.width = this.height = 0;
    this.changed();
  }

  private changed() {
    this.generation++;
    this.over = this.under = this.average = 0;
  }

  resize(w: number, h: number) {
    if (this.width !== w || this.height !== h) {
      this.width = w;
      this.height = h;
      this.changed();
      const cap = this.options.maxRenderPixels;
      this.top = this.scale = cap ? Math.min(this.ceiling, Math.sqrt(cap / (w * h))) : this.ceiling;
      this.bottom = Math.min(this.top, 0.5);
      this.level = 0;
    }
  }

  size() {
    return primarySize(this.width, this.height, this.scale, this.options.maxRenderPixels);
  }

  sample(ms: number, generation: number, adaptive: boolean) {
    const fps = this.options.targetFps;
    if (!fps || generation !== this.generation || !(ms > 0 && ms < 1000)) return;
    // Leave room for the final composite and application postprocessing.
    const budget = 920 / fps;
    this.average = this.average ? this.average * 0.6 + ms * 0.4 : ms;
    const load = this.average / budget;
    this.over = load > 1.05 ? this.over + 1 : 0;
    this.under = load < 0.79 ? this.under + 1 : 0;
    if (this.over >= 2) {
      if (this.scale > this.bottom) {
        const step = Math.floor(16 * this.scale / Math.sqrt(load)) / 16;
        this.scale = Math.max(this.bottom, step);
      } else if (adaptive && this.level < 2) this.level++;
      else return;
    } else if (this.under >= 5) {
      if (this.level) this.level--;
      else if (this.scale < this.top) this.scale = Math.min(this.top, this.scale + 1/16);
      else return;
    } else return;
    this.changed();
  }
}

// Sample one in six views. The query resolves on the GPU. Only two ticks
// are mapped and there is never more than one outstanding asynchronous read.
export class ViewTimer {
  private readonly queries: GPUQuerySet;
  private readonly resolve: GPUBuffer;
  private readonly read: GPUBuffer;
  private pending = false;
  private closed = false;
  private interval = 0;
  private time: number | null = null;
  private epoch = -1;
  private result?: { epoch: number; ms: number; adaptive: boolean };

  private readonly device: GPUDevice;
  private readonly period: number;
  constructor(device: GPUDevice, period: number) {
    this.device = device;
    this.period = period;
    this.queries = device.createQuerySet({ type: "timestamp", count: 2 });
    this.resolve = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    this.read = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  }

  update(plan: ViewBudget, stats: HybridStats) {
    if (this.result) {
      if (this.result.epoch === plan.generation) {
        this.time = this.result.ms;
        plan.sample(this.time, this.result.epoch, this.result.adaptive);
      }
      this.result = undefined;
    }
    if (this.closed || this.epoch !== plan.generation) this.time = null;
    stats.dynamicResolution = !this.closed;
    stats.viewGpuMs = this.time;
    stats.rayBudgetLevel = plan.level;
  }

  private mark(end: boolean) {
    const encoder = this.device.createCommandEncoder();
    const timestampWrites = end ? { querySet: this.queries, endOfPassWriteIndex: 1 } :
      { querySet: this.queries, beginningOfPassWriteIndex: 0 };
    encoder.beginComputePass({timestampWrites}).end();
    if (end) {
      encoder.resolveQuerySet(this.queries, 0, 2, this.resolve, 0);
      encoder.copyBufferToBuffer(this.resolve, 0, this.read, 0, 16);
    }
    this.device.queue.submit([encoder.finish()]);
  }

  begin(plan: ViewBudget) {
    if (this.closed || this.pending) return false;
    if (this.epoch !== plan.generation) {
      this.epoch = plan.generation;
      this.interval = 4; // skip compilation and cold lighting history
    }
    if (this.interval-- > 0) return false;
    this.interval = 5;
    this.mark(false);
    return true;
  }

  end(adaptive: boolean) {
    this.mark(true);
    this.pending = true;
    const epoch = this.epoch;
    this.read.mapAsync(GPUMapMode.READ).then(() => {
      if (this.closed) return;
      const ticks = new BigUint64Array(this.read.getMappedRange());
      const ms = Number(ticks[1]! - ticks[0]!) * this.period / 1e6;
      this.read.unmap();
      if (ms > 0 && ms < 1000) this.result = {epoch, ms, adaptive};
      this.pending = false;
    }, () => this.dispose());
  }

  dispose() {
    if (this.closed) return;
    this.closed = true;
    this.queries.destroy();
    this.resolve.destroy();
    this.read.destroy();
  }
}
