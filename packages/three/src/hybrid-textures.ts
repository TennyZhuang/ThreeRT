import type * as THREE from "three/webgpu";

// Reserve a single sampled binding for overflow, only when a view exceeds
// the direct texture budget. Fullscreen draws convert sRGB and arbitrary
// input sizes on the GPU. Never read back the source or change its sampler.
const SIZE = 256;
const blit = /* wgsl */ `
struct Vertex { @builtin(position) p: vec4f, @location(0) uv: vec2f }
@vertex fn vertex(@builtin(vertex_index) i: u32) -> Vertex {
  let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Vertex(vec4f(uv * vec2f(2,-2) + vec2f(-1,1), 0, 1), uv);
}
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
@fragment fn fragment(v: Vertex) -> @location(0) vec4f {
  return textureSample(image, linearSampler, v.uv);
}
`;

type Page = { sampler: GPUSampler; layer: number; version: number; source: number };

export class HitTextureArray {
  private array?: GPUTexture;
  private pipeline?: GPURenderPipeline;
  private readonly pages = new Map<GPUTexture, Page>();
  private readonly free: number[] = [];
  private readonly active = new Set<GPUTexture>();
  private encoder?: GPUCommandEncoder;
  version = 0;
  copied = 0;
  readonly limit: number;

  private readonly device: GPUDevice;
  constructor(device: GPUDevice) {
    this.device = device;
    // Up to 128 MiB at the cap. Small views don't allocate an array.
    this.limit = Math.min(256, device.limits.maxTextureArrayLayers);
  }

  begin(images: GPUTexture[], first: number) {
    this.copied = 0;
    this.active.clear();
    for (let i = first; i < images.length; i++) this.active.add(images[i]);
    for (const [image, page] of this.pages) {
      if (this.active.has(image)) continue;
      this.free.push(page.layer);
      this.pages.delete(image);
    }
    const needed = this.active.size;
    if (!needed || (this.array && this.array.depthOrArrayLayers >= needed)) return;
    const layers = Math.min(this.limit, Math.max(4, 2 ** Math.ceil(Math.log2(needed))));
    this.array?.destroy();
    this.array = this.device.createTexture({
      label: "ThreeRT secondary textures", size: [SIZE, SIZE, layers], format: "rgba16float",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.version++;
    this.pages.clear();
    this.free.length = 0;
    for (let i = layers - 1; i >= 0; --i) this.free.push(i);
    if (this.pipeline) return;
    const module = this.device.createShaderModule({ code: blit });
    this.pipeline = this.device.createRenderPipeline({
      label: "ThreeRT reduce secondary texture", layout: "auto",
      vertex: { module, entryPoint: "vertex" },
      fragment: { module, entryPoint: "fragment", targets: [{ format: "rgba16float" }] },
    });
  }

  add(gpu: GPUTexture, image: THREE.Texture, sampler: GPUSampler) {
    const known = this.pages.get(gpu);
    const version = image.version, source = image.source.version;
    // Render and compute writes do not increment Texture.version. Refresh
    // these overflow layers on the GPU, including ping-pong and MRT inputs.
    const live = image.isRenderTargetTexture || ("isStorageTexture" in image && image.isStorageTexture);
    if (!live && known && known.sampler === sampler && known.version === version && known.source === source) return known.layer;
    const layer = known?.layer ?? this.free.pop()!;
    const pipeline = this.pipeline!;
    const group = this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: gpu.createView() }, { binding: 1, resource: sampler },
    ] });
    const view = this.array!.createView({ dimension: "2d", baseArrayLayer: layer, arrayLayerCount: 1 });
    const encoder = this.encoder ??= this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [
      { view, loadOp: "clear", clearValue: [0,0,0,0], storeOp: "store" },
    ] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.draw(3);
    pass.end();
    this.pages.set(gpu, { sampler, layer, version, source });
    this.copied++;
    return layer;
  }

  submit() {
    if (this.encoder) this.device.queue.submit([this.encoder.finish()]);
    this.encoder = undefined;
  }

  view() { return this.array!.createView({ dimension: "2d-array" }); }
  dispose() { this.array?.destroy(); this.pages.clear(); this.active.clear(); }
}
