// Transfer lighting samples together with their exact depth, surface ID,
// normal and age. Filtering independently could pair radiance with another
// receiver. The next reprojection still validates each transferred sample.
const kernels = new WeakMap<GPUDevice, Map<string, GPUComputePipeline>>();

function pipeline(device: GPUDevice, formats: GPUTextureFormat[]) {
  let cache = kernels.get(device);
  if (!cache) kernels.set(device, cache = new Map());
  const key = formats.join(",");
  let kernel = cache.get(key);
  if (!kernel) {
    const code = `
${formats.map((format, i) => `
@group(0) @binding(${2*i}) var src${i}: texture_2d<${i ? "f32" : "u32"}>;
@group(0) @binding(${2*i+1}) var dst${i}: texture_storage_2d<${format},write>;`).join("")}

@compute @workgroup_size(8,8)
fn transfer(@builtin(global_invocation_id) gid: vec3u) {
  let p = gid.xy;
  let size = textureDimensions(dst0);
  if (any(p >= size)) { return; }
  let q = ((2u*p + 1u) * textureDimensions(src0)) / (2u*size);
  ${formats.map((_, i) => `textureStore(dst${i},p,textureLoad(src${i},q,0));`).join("\n  ")}
}`;
    kernel = device.createComputePipeline({ label: "Resize lighting history", layout: "auto",
      compute: { module: device.createShaderModule({ code }), entryPoint: "transfer" } });
    cache.set(key, kernel);
  }
  return kernel;
}

export function resizeHistory(device: GPUDevice, source: GPUTexture[], width: number, height: number) {
  const kernel = pipeline(device, source.map(t => t.format));
  const textures = source.map(t => device.createTexture({
    size: [width, height], format: t.format, usage: t.usage | GPUTextureUsage.STORAGE_BINDING,
  }));
  const entries = source.flatMap((t, i) => [
    { binding: 2*i, resource: t.createView() },
    { binding: 2*i+1, resource: textures[i].createView() },
  ]);
  const encoder = device.createCommandEncoder();
  const compute = encoder.beginComputePass();
  compute.setPipeline(kernel);
  compute.setBindGroup(0, device.createBindGroup({ layout: kernel.getBindGroupLayout(0), entries }));
  compute.dispatchWorkgroups(Math.ceil(width/8), Math.ceil(height/8));
  compute.end();
  device.queue.submit([encoder.finish()]);
  return textures;
}
