import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three/webgpu";
import { AttachmentResolve, canResolveAttachments } from "../src/hybrid-attachments.ts";
import { emptyStats, planSampling, rayTracingOptions, viewUpscaler } from "../src/hybrid-options.ts";
import { Reconstruction, type ReconstructionAPI } from "../src/hybrid-reconstruction.ts";
import { ViewBudget, ViewTimer, primarySize } from "../src/hybrid-resolution.ts";

test("screen percentage rounds odd dimensions up and observes an absolute pixel ceiling", () => {
  assert.deepEqual(primarySize(641,401,0.5), [321,201]);
  assert.deepEqual(primarySize(3840,2160,1,1920*1080), [1920,1080]);
  assert.deepEqual(primarySize(3840,2160,0.5,3840*2160), [1920,1080]);
  for (const [w,h] of [[2560,1494],[1,2048],[2048,1],[5,7]]) {
    for (const cap of [1,7,1000,1000000]) {
      const [x,y] = primarySize(w,h,1,cap);
      assert.ok(x*y <= cap && x > 0 && x <= w && y > 0 && y <= h);
    }
  }
});

test("adaptive resolution is opt-in and always requests the reconstruction guides", () => {
  assert.equal(viewUpscaler({}), "off");
  assert.equal(viewUpscaler(rayTracingOptions()), "auto");
  assert.equal(planSampling({targetFps:60}).requested, "adaptive");
  assert.equal(planSampling({targetFps:60, raySampling:"fixed"}).requested, "fixed");
  assert.throws(() => rayTracingOptions({upscaler:"invalid" as never}), /upscaler/);
  assert.equal(viewUpscaler({upscaler:"off",targetFps:60}), "off");
  assert.equal(viewUpscaler({upscaler:"dlss",targetFps:60}), "dlss");
  const fsr = planSampling({ upscaler: "fsr", denoiser: "off" });
  assert.ok(fsr.motion && fsr.reconstruct);
  assert.equal(fsr.accumulate, false);
  for (const key of ["targetFps","maxRenderPixels"] as const) {
    const opts = rayTracingOptions({[key]:60, denoiser:"off"});
    assert.equal(opts.renderScale,rayTracingOptions().renderScale);
    assert.equal(planSampling(opts).reconstruct,true);
    assert.equal(planSampling(opts).motion,true);
    for (const n of [-1,0,Infinity,NaN,0.5,null,"60",2**32])
      assert.throws(() => rayTracingOptions({[key]:n}), new RegExp(key));
  }
});

test("budget scales down only on sustained GPU load, restores lobes first and rejects stale timings", () => {
  const b = new ViewBudget({targetFps:60,raySampling:"adaptive"},1);
  b.resize(1920,1080);
  const old = b.generation;
  const feed = (n:number, cost:number) => {
    for (let i=0; i<n; i++) b.sample(cost,b.generation,true);
  };
  for (const invalid of [0,NaN,-5,Number.POSITIVE_INFINITY,3000]) feed(8,invalid);
  feed(1,70);
  assert.deepEqual(b.size(),[1920,1080]);
  feed(1,70);
  assert.deepEqual(b.size(),[960,540]);
  for (let i=0;i<8;i++) b.sample(70,old,true);
  assert.equal(b.level,0);
  feed(4,40);
  assert.equal(b.level,2);
  feed(4,6);
  assert.equal(b.level,2);
  feed(6,6);
  assert.equal(b.level,0);
  assert.equal(b.scale,0.5);
  feed(5,6);
  assert.equal(b.scale,0.5625);
  b.resize(1000,800);
  assert.deepEqual(b.size(),[1000,800]);
  feed(24,15.4);
  assert.equal(b.scale,1);
});

test("missing GPU timestamps preserve both successful reconstruction and real fallback reasons", () => {
  const camera = new THREE.PerspectiveCamera();
  const renderer = {
    autoClear: true, autoClearColor: true, autoClearDepth: true, coordinateSystem: camera.coordinateSystem,
    getRenderTarget: () => null, getMRT: () => null, getDrawingBufferSize: () => new THREE.Vector2(640, 400),
    setRenderTarget() {}, initTexture() {}, render() {},
  } as unknown as THREE.WebGPURenderer;
  const fsr: ReturnType<ReconstructionAPI["reconstruct"]> = { method: "fsr", reason: null, input: [320, 200] };
  const native: ReconstructionAPI = {
    hasOidn: false, timestampPeriod: 0, denoiseHdr: () => false,
    prepareReconstruction: () => fsr,
    reconstruct: () => fsr,
  };
  const gbuffer = new THREE.RenderTarget();
  for (const denoiser of ["off", "oidn"] as const) {
    const pass = new Reconstruction(renderer, {} as GPUDevice, native, () => ({} as GPUTexture),
      { targetFps: 60, upscaler: "fsr", renderScale: 0.5, denoiser });
    const stats = emptyStats();
    pass.render(camera, gbuffer, undefined, [], stats, () => {}, false);
    assert.equal(stats.upscaler, "fsr");
    assert.equal(stats.reconstructionFallback, denoiser === "oidn" ? "OIDN is unavailable in this build" : null);
    assert.equal(stats.dynamicResolution, false);
    assert.equal(stats.viewGpuMs, null);
    assert.equal(stats.dynamicResolutionFallback, "gpu-timestamps-unavailable");
    pass.dispose();
  }
  gbuffer.dispose();
});

test("fixed ray budgets survive overload and resizing respects the view ceiling", () => {
  const b = new ViewBudget({maxRenderPixels:400*200,targetFps:60,raySampling:"fixed"},0.75);
  b.resize(1600,800);
  for (let i=0;i<40;i++) b.sample(75,b.generation,false);
  assert.deepEqual(b.size(),[400,200]);
  assert.equal(b.level,0);
  b.resize(400,200);
  assert.deepEqual(b.size(),[300,150]);
});

test("GPU timing bounds outstanding maps, rejects late results and shuts down on read errors", async t => {
  for (const [key, value] of Object.entries({
    GPUBufferUsage: { QUERY_RESOLVE: 512, COPY_SRC: 4, COPY_DST: 8, MAP_READ: 1 },
    GPUMapMode: { READ: 1 },
  })) {
    if (!(key in globalThis)) {
      Reflect.set(globalThis, key, value);
      t.after(() => { Reflect.deleteProperty(globalThis, key); });
    }
  }
  const budget = new ViewBudget({ targetFps: 60 }, 1);
  budget.resize(800, 600);
  function readback() {
    let resolve!: () => void, reject!: (reason: Error) => void;
    const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
    return { promise, resolve, reject };
  }
  let maps = 0, destroyed = 0;
  let pending = readback();
  const destroy = () => { destroyed++; };
  const device = {
    createQuerySet: () => ({ destroy }),
    createBuffer: () => ({
      destroy,
      mapAsync() { maps++; return pending.promise; },
      getMappedRange: () => new BigUint64Array([10n, 6000010n]).buffer,
      unmap() {},
    }),
    createCommandEncoder: () => ({
      beginComputePass: () => ({ end() {} }),
      resolveQuerySet() {}, copyBufferToBuffer() {}, finish() {},
    }),
    queue: { submit() {} },
  } as unknown as GPUDevice;
  const timer = new ViewTimer(device, 2);
  const stats = emptyStats();
  const frame = () => {
    timer.update(budget, stats);
    if (timer.begin(budget)) timer.end(true);
  };
  for (let i = 0; i < 25; i++) frame();
  assert.equal(maps, 1);
  budget.resize(900, 600);
  pending.resolve();
  await pending.promise;
  frame();
  assert.equal(stats.viewGpuMs, null);
  pending = readback();
  for (let i = 0; i < 10; i++) frame();
  assert.equal(maps, 2);
  pending.resolve();
  await pending.promise;
  frame();
  assert.equal(stats.viewGpuMs, 12);
  pending = readback();
  for (let i = 0; i < 10; i++) frame();
  pending.reject(new Error("device lost"));
  await pending.promise.catch(() => {});
  frame();
  assert.equal(stats.dynamicResolution, false);
  timer.dispose();
  assert.equal(destroyed, 3);
});

test("MRT reconstruction owns its depth and preserves attachment order including nonzero beauty slots", () => {
  const target = new THREE.RenderTarget(640,480,{type:THREE.HalfFloatType,count:2,
    depthTexture:new THREE.DepthTexture(640,480)});
  const [mask,output] = target.textures;
  mask.name = "mask";
  output.name = "output";
  assert.equal(canResolveAttachments(target,true),true);
  const view = new AttachmentResolve(target,new THREE.StorageTexture());
  view.input.setSize(320,240);
  assert.notEqual(view.input.depthTexture,target.depthTexture);
  assert.notEqual(view.input.textures[0],mask);
  assert.equal(view.color,view.input.textures[1]);
  assert.equal(target.width,640);
  assert.equal((mask.image as {width: number}).width,640);
  assert.equal(view.matches(target),true);
  mask.name = "output";
  assert.equal(view.matches(target),false);
  assert.equal(canResolveAttachments(target,true),false);
  mask.name = "mask";
  target.samples = 4;
  assert.equal(canResolveAttachments(target,true),false);
  target.samples = 0;
  target.stencilBuffer = true;
  assert.equal(canResolveAttachments(target,true),false);
  target.stencilBuffer = false;
  mask.format = THREE.RedIntegerFormat;
  assert.equal(canResolveAttachments(target,true),false);
  view.dispose();
  target.dispose();
});
