/// <reference types="@webgpu/types" />
import { TemporalUpscale } from "../../packages/three/src/hybrid-upscale.ts";
import type { ViewTiming } from "../../packages/three/src/hybrid-resolution.ts";

declare const __native: { sys: { exit(code: number): void } };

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
