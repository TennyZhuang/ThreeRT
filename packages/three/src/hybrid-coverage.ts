/// <reference types="@webgpu/types" />
// Missing half-rate receivers are identified by their spatial filter, before
// any colour history can hide them. Reuse the original ray pipelines with
// full-size outputs. The GPU packs work independently of scene or material.
export const repairBinding = 69;

export const coverageWGSL = /* wgsl */ `
struct CoverageList {
  groupsX: atomic<u32>, groupsY: atomic<u32>, count: atomic<u32>,
  pixels: array<u32>,
}
@group(0) @binding(${repairBinding}) var<storage,read_write> coverageList: CoverageList;

fn requestCoverage(p: vec2i, size: vec2u) {
  let index = atomicAdd(&coverageList.count,1u);
  if (index >= arrayLength(&coverageList.pixels)) { return; }
  coverageList.pixels[index] = u32(p.y)*size.x+u32(p.x);
  // One 8x8 workgroup per 64 requests. Keep both dimensions below
  // the WebGPU limit even for more than 4 million misses in a frame.
  if ((index & 63u)==0u) {
    let group = index / 64u;
    atomicMax(&coverageList.groupsX,min(group+1u,256u));
    atomicMax(&coverageList.groupsY,group/256u+1u);
  }
}

fn coverageIndex(id: vec3u) -> u32 {
  let group = id.x/8u + 256u*(id.y/8u);
  return group*64u + id.x%8u + (id.y%8u)*8u;
}
`;

export function coverageStart(output: string, mixed = false) {
  return /* wgsl */ `
  // The queue is cleared before tracing and filled only by the resolve.
  // Mixed grids have full-sized scratch and cannot infer repair from extent.
  let repair = ${mixed ? "atomicLoad(&coverageList.count) != 0u" : `all(textureDimensions(${output})==size) && any(size>vec2u(1u))`};
  var id = thread;
  if (repair) {
    let index = coverageIndex(thread);
    if (index >= min(atomicLoad(&coverageList.count),arrayLength(&coverageList.pixels))) { return; }
    let flat = coverageList.pixels[index];
    id = vec3u(flat%size.x,flat/size.x,0u);
  }${mixed ? " else { id = groupRayPhases(thread, size); }" : ""}
  if (any(id.xy >= textureDimensions(${output}))) { return; }
  let pixel = select(sourcePixel(vec2i(id.xy),size),vec2i(id.xy),repair);`;
}

export class CoverageRepair {
  private list?: GPUBuffer;
  private args?: GPUBuffer;
  private group?: GPUBindGroup;

  bind(device: GPUDevice, pipeline: GPUComputePipeline, width: number, height: number,
    trace: GPUBindGroupEntry[], filter: GPUBindGroupEntry[]) {
    const limits = device.limits;
    const bytes = Math.min((width * height + 3) * 4, limits.maxStorageBufferBindingSize, limits.maxBufferSize);
    if (!this.list || this.list.size !== bytes) {
      this.list?.destroy();
      this.list = device.createBuffer({label:"Uncovered receivers", size:bytes,
        usage:GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC});
    }
    if (!this.args) {
      this.args = device.createBuffer({label:"Coverage dispatch",size:12,usage:GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST});
      device.queue.writeBuffer(this.args,0,new Uint32Array([0,0,1]));
    }
    const queue = {binding:repairBinding,resource:{buffer:this.list}};
    trace.push(queue);
    filter.push(queue);
    // Only the resolved opaque attachments differ. The sparse pass does
    // not write the half-rate fog and thin-reflection targets.
    const full = trace.map(entry => filter.find(f=>f.binding===entry.binding) ?? entry);
    this.group = device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:full});
    return bytes + 12;
  }

  clear(encoder: GPUCommandEncoder) {
    encoder.clearBuffer(this.list!,0,12);
  }

  trace(encoder: GPUCommandEncoder, main: GPUComputePipeline, indirectLight?: GPUComputePipeline) {
    // Argument buffers may not alias read/write storage in the same pass.
    encoder.copyBufferToBuffer(this.list!,0,this.args!,0,8);
    const compute = encoder.beginComputePass();
    compute.setPipeline(main);
    compute.setBindGroup(0,this.group!);
    compute.dispatchWorkgroupsIndirect(this.args!,0);
    if (indirectLight) {
      compute.setPipeline(indirectLight);
      compute.dispatchWorkgroupsIndirect(this.args!,0);
    }
    compute.end();
  }

  dispose() {
    this.list?.destroy();
    this.args?.destroy();
    this.list = this.args = undefined;
    this.group = undefined;
  }
}
