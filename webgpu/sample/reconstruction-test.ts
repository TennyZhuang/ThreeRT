/// <reference types="@webgpu/types" />
import { reflectionWeights } from "../../packages/three/src/hybrid-reflection-filter.ts";
import { TemporalUpscale } from "../../packages/three/src/hybrid-upscale.ts";
import type { ViewTiming } from "../../packages/three/src/hybrid-resolution.ts";

declare const __native: { sys: { exit(code: number): void } };

// Use the production WGSL so a static camera cannot bypass per-pixel warm-up.
async function checkReflectionWeights(device: GPUDevice, read: GPUBuffer) {
  const module = device.createShaderModule({ code: `
${reflectionWeights}
@group(0) @binding(0) var<storage,read_write> weights: array<f32>;
@compute @workgroup_size(1) fn check() {
  weights[0] = reflectionBaseWeight(2.0,true,1.0,0.0,1.0);
  weights[1] = reflectionBaseWeight(4.0,true,0.0,1.0,1.0);
  weights[2] = reflectionBaseWeight(7.0,true,1.0,1.0,1.0);
  weights[3] = reflectionBaseWeight(10.0,true,0.0,1.0,1.0);
  weights[4] = reflectionBaseWeight(10.0,true,0.0,0.0,1.0);
  weights[5] = reflectionBaseWeight(10.0,false,1.0,1.0,1.0);
}` });
  const expected = [0.5, 0.75, 1 - 0.75 / 7, 0.95, 0.9, 0.9];
  const size = 4 * expected.length;
  const weights = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const pipeline = device.createComputePipeline({ layout: "auto", compute: { module, entryPoint: "check" } });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: weights } }],
  }));
  pass.dispatchWorkgroups(1);
  pass.end();
  encoder.copyBufferToBuffer(weights, 0, read, 0, size);
  device.queue.submit([encoder.finish()]);
  await read.mapAsync(GPUMapMode.READ);
  const actual = new Float32Array(read.getMappedRange());
  expected.forEach((weight, i) => {
    if (!(Math.abs(actual[i] - weight) < 1e-6)) throw Error("reflection weight " + i + " was " + actual[i]);
  });
  read.unmap();
  weights.destroy();
}

async function main() {
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter!.requestDevice();
  const input = () => device.createTexture({ size: [2, 2], format: "rgba16float",
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  const color = input(), motion = input();
  const output = device.createTexture({ size: [4, 4], format: "rgba16float",
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC });
  const read = device.createBuffer({ size: 4 * 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const upscale = new TemporalUpscale(device);
  const fill = (texture: GPUTexture, pixel: number[]) => device.queue.writeTexture(
    { texture }, new Uint16Array([...pixel, ...pixel, ...pixel, ...pixel]), { bytesPerRow: 16 }, [2, 2]);

  // A uniform changes from red to green while transforms and motion stay still.
  // FP16 encodings for 1 and 8 keep this test independent of Float16Array support.
  const one = 0x3c00;
  fill(motion, [0, 0, 0x4800, 0]);
  fill(color, [one, 0, 0, one]);
  upscale.resolve(color, motion, output, -0.25, -0.25, true);
  fill(color, [0, one, 0, one]);
  upscale.resolve(color, motion, output, 0.25, -0.25, false);
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture: output }, { buffer: read, bytesPerRow: 256 }, [4, 4]);
  device.queue.submit([encoder.finish()]);
  await read.mapAsync(GPUMapMode.READ);
  const pixels = new Uint16Array(read.getMappedRange());
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const i = y * 128 + x * 4;
    if (pixels[i] > 0x2400 || pixels[i + 1] < 0x3b00) throw Error("stale color at " + x + "," + y);
  }
  read.unmap();

  await checkReflectionWeights(device, read);
  const scene = (device as GPUDevice & { createRayScene(): { viewTiming?: ViewTiming; destroy(): void } }).createRayScene();
  const timer = scene.viewTiming;
  if (timer) {
    if (!timer.begin()) throw Error("unable to start view timing");
    if (timer.readMs() !== null || timer.begin() !== null) throw Error("nested timing disturbed the outer sample");
    const clear = () => {
      const enc = device.createCommandEncoder();
      enc.clearBuffer(read);
      device.queue.submit([enc.finish()]);
    };
    clear();
    await device.queue.onSubmittedWorkDone();
    const start = performance.now();
    await new Promise(resolve => setTimeout(resolve, 150));
    const gap = performance.now() - start;
    clear();
    timer.end();
    await device.queue.onSubmittedWorkDone();
    const ms = timer.readMs();
    console.log("view GPU ms", ms, "CPU gap ms", gap);
    if (ms === null || ms <= 0 || ms >= gap) throw Error("invalid split view timing");
  }
  scene.destroy();
  upscale.dispose();
  for (const resource of [color, motion, output, read]) resource.destroy();
  console.log("reconstruction checks passed");
  __native.sys.exit(0);
}
main().catch(error => { console.error(String(error), error.stack); __native.sys.exit(1); });
