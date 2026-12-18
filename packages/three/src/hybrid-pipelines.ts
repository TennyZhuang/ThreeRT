/// <reference types="@webgpu/types" />

export type PipelineSource = "render" | "compileAsync" | "cache";
type Entry = "main" | "resolve" | "reproject" | "accumulate" | "indirectLight" | "resolveIrradiance";
type Source = () => string | { code: string; traceLayout?: GPUPipelineLayout; radianceCache?: boolean };
type Batch = Partial<Record<Entry,GPUComputePipeline>> & { main: GPUComputePipeline };
type Job = { key: string; promise: Promise<void>; result?: Batch };
const labels: Record<Entry, string> = {
  main: "visibility",
  resolve: "visibility resolve",
  reproject: "reproject",
  accumulate: "accumulate",
  indirectLight: "indirect light",
  resolveIrradiance: "irradiance resolve",
};

// A transient effect or alternate view can disappear and reappear. Keep a
// small set of recent variants in addition to a pending explicit compile.
// Switching between cached variants must still replace the bind groups.
export class VisibilityPipelines {
  private readonly device: GPUDevice;
  private readonly entries: Entry[] = ["main"];
  private active?: { key: string; batch: Batch };
  private next?: Job;
  private deferred?: {key:string; failed:boolean};
  private pendingView?: {key:string; first:number; since:number};
  private readonly recent = new Map<string,Batch>();

  constructor(device: GPUDevice, resolve: boolean, temporal?: {accumulateLighting: boolean}) {
    this.device = device;
    if (resolve) this.entries.push("resolve");
    if (temporal) this.entries.push("reproject");
    if (temporal?.accumulateLighting) this.entries.push("accumulate");
  }

  private descriptors(source: ReturnType<Source>) {
    const { code, traceLayout, radianceCache } = typeof source === "string" ? { code: source } : source;
    const module = this.device.createShaderModule({label:"ThreeRT visibility",code});
    // Queue the expensive indirect entry last. Resolve and the temporal
    // passes keep their own inferred layouts in either variant.
    const entries = this.entries.slice();
    if (radianceCache) entries.push("resolveIrradiance");
    if (traceLayout) entries.push("indirectLight");
    return entries.map((entryPoint): GPUComputePipelineDescriptor => ({
      label: "ThreeRT " + labels[entryPoint],
      layout: traceLayout && (entryPoint === "main" || entryPoint === "indirectLight") ? traceLayout : "auto",
      compute: { module, entryPoint },
    }));
  }

  private batch(descriptors: GPUComputePipelineDescriptor[], pipelines: GPUComputePipeline[]) {
    return Object.fromEntries(descriptors.map((d, i) => [d.compute.entryPoint!, pipelines[i]])) as Batch;
  }

  async compileAsync(key: string, code: Source) {
    this.pendingView = undefined;
    if (this.active?.key === key || this.recent.has(key)) return;
    if (this.next?.key === key) return this.next.promise;
    if (this.deferred?.failed && this.deferred.key === key) this.deferred = undefined;
    const descriptors = this.descriptors(code());
    const promise = Promise.all(descriptors.map(async descriptor => this.device.createComputePipelineAsync
      ? this.device.createComputePipelineAsync(descriptor) : this.device.createComputePipeline(descriptor)));
    const job: Job = { key, promise:promise.then(pipelines => {
      // An intervening draw, disposal or newer compile request wins.
      if (this.next === job) job.result = this.batch(descriptors, pipelines);
    }).catch(error => {
      if (this.next === job) this.next = undefined;
      throw error;
    }) };
    this.next = job;
    return job.promise;
  }

  private remember(key:string, batch:Batch) {
    this.recent.set(key,batch);
    if (this.recent.size>3) this.recent.delete(this.recent.keys().next().value!);
  }

  // Only continuous draws can present a raster frame and try again. Keep
  // at most one driver job in flight even if effects change every frame.
  defer(key:string, code:Source, draw?:number): "pipeline-compiling" | "pipeline-error" | null {
    if (!this.device.createComputePipelineAsync || this.active?.key === key ||
        this.recent.has(key) || (this.next?.key === key && this.next.result)) return null;
    if (this.deferred?.key === key && this.deferred.failed) return "pipeline-error";
    if (this.next) {
      if (!this.next.result) return "pipeline-compiling";
      this.remember(this.next.key,this.next.result);
      this.next = undefined;
    }
    // A loader may reveal successive materials on adjacent draws. Once
    // we have a usable pipeline, wait for two unchanged intervals, bounded
    // to four draws even if the graph keeps changing. Keep only a key:
    // code() closes over the live material tables for the current draw.
    if (draw !== undefined && (this.active || this.recent.size)) {
      const pending = this.pendingView ??= {key,first:draw,since:draw};
      if (pending.key !== key) { pending.key = key; pending.since = draw; }
      if (draw - pending.since < 2 && draw - pending.first < 4) return "pipeline-compiling";
    }
    const request = this.deferred = {key,failed:false};
    this.compileAsync(key,code).catch(error=>{
      if (this.deferred !== request) return;
      this.deferred.failed = true;
      console.error("ThreeRT background pipeline failed. Using raster for this variant.",error);
    });
    return "pipeline-compiling";
  }

  reuse() {
    if (!this.active) throw new Error("No active visibility pipeline");
    return {source:"cache" as const,batch:this.active.batch,switched:false};
  }

  use(key: string, code: Source): {source: PipelineSource; batch: Batch; switched: boolean} {
    if (this.active?.key === key) return this.reuse();
    const cached = this.recent.get(key);
    const ready = this.next?.key === key ? this.next.result : undefined;
    let batch = cached ?? ready;
    if (!batch) {
      const descriptors = this.descriptors(code());
      batch = this.batch(descriptors, descriptors.map(d => this.device.createComputePipeline(d)));
    }
    if (this.next?.key === key) this.next = undefined;
    if (cached) this.recent.delete(key);
    if (this.active) this.remember(this.active.key,this.active.batch);
    this.active = {key,batch};
    return {source:cached ? "cache" : ready ? "compileAsync" : "render",batch,switched:true};
  }

  dispose() {
    this.recent.clear();
    this.pendingView = undefined;
    this.deferred = undefined;
    this.active = undefined;
    this.next = undefined;
  }
}

// Shared by vertex and effect compute passes. A sync draw may race a
// prepare. Once its pipeline is installed, a late async result is ignored.
export class ComputePrograms {
  private readonly ready = new Map<string,GPUComputePipeline>();
  private readonly pending = new Map<string,Promise<void>>();

  private descriptor(device: GPUDevice, label: string, code: () => string): GPUComputePipelineDescriptor {
    const module=device.createShaderModule({label,code:code()});
    return {label,layout:"auto",compute:{module,entryPoint:"main"}};
  }

  compileAsync(device: GPUDevice, key: string, code: () => string) {
    if (this.ready.has(key)) return Promise.resolve();
    let job=this.pending.get(key);
    if (!job) {
      const descriptor=this.descriptor(device,key,code);
      const result=device.createComputePipelineAsync ? device.createComputePipelineAsync(descriptor)
        : Promise.resolve(device.createComputePipeline(descriptor));
      job=result.then(p=>{
        if (this.pending.get(key)===job && !this.ready.has(key)) this.ready.set(key,p);
      }).finally(()=>{if (this.pending.get(key)===job) this.pending.delete(key);});
      this.pending.set(key,job);
    }
    return job;
  }

  use(device: GPUDevice, key: string, code: () => string) {
    let pipeline=this.ready.get(key);
    if (!pipeline) {
      pipeline=device.createComputePipeline(this.descriptor(device,key,code));
      this.ready.set(key,pipeline);
    }
    return pipeline;
  }

  clear() {
    this.ready.clear();
    this.pending.clear();
  }
}
