// A thin red strip behind the camera is reflected in a plane under a
// constant blue sky. Only the green channel of the roughness map varies.
import * as T from "three/webgpu";
import { createHybridPass } from "@threert/three/hybrid";
import { interleavedPhaseWGSL } from "../../packages/three/src/hybrid-sampling.ts";
import { guideDecodeWGSL, mappedGuideWGSL } from "../../packages/three/src/hybrid-temporal.ts";

declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: { sys: { shot(path: string): void; exit(code: number): void } };
const next = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

// Exercise every row, including the highest ID, rather than just the low
// addresses in the small test scene. Check both encodings on the actual GPU.
async function verifyRows(device: GPUDevice) {
  const module = device.createShaderModule({ code: `
${interleavedPhaseWGSL}
${mappedGuideWGSL}
${guideDecodeWGSL}
@group(0) @binding(0) var<storage,read_write> status: array<atomic<u32>>;
@compute @workgroup_size(128)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let id = gid.x;
  if (id < 4u) {
    // Check the four spatial lanes of one tile at each phase, then
    // follow a single cell through all phases of a complete rotation.
    var columns = 0u;
    var rows = 0u;
    var visits = 0u;
    let cell = vec2i(i32(id & 1u), i32(id >> 1u));
    for (var i = 0; i < 4; i++) {
      let xy = vec2i(i & 1, i >> 1u);
      let q = interleavedPhase(xy, i32(id));
      columns |= 1u << u32(2 * xy.x + (q & 1));
      rows |= 1u << u32(2 * xy.y + (q >> 1u));
      visits |= 1u << u32(interleavedPhase(cell, i));
    }
    if (columns != 15u || rows != 15u || visits != 15u) { atomicAdd(&status[0],1u); }
  }
  let w = (id + (id >> 14u)) & 127u;
  let mapped = vec4f(0, 0, quantizeToF16(mappedGuide(f32(id), f32(w)/127.0)));
  let plain = vec4f(0, 0, quantizeToF16(vec2f(f32(id % 2048u), f32(id / 2048u))));
  if (rowId(mapped) != id || rowId(plain) != id ||
      u32(round(guideInfo(mapped, vec4f(0)).y*127.0)) != w || guideInfo(plain,vec4f(-1)).y != -1.0) {
    atomicAdd(&status[0], 1u);
  }
  if (id == 4194303u) { atomicStore(&status[1],1u); }
}` });
  const pipeline = device.createComputePipeline({layout:"auto",compute:{module,entryPoint:"main"}});
  const dst = device.createBuffer({size:8,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
  const read = device.createBuffer({size:8,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
  const entries = [{binding:0,resource:{buffer:dst}}];
  const group = device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries});
  const enc = device.createCommandEncoder();
  const pass = enc.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0,group);
  pass.dispatchWorkgroups(32768);
  pass.end();
  enc.copyBufferToBuffer(dst,0,read,0,8);
  device.queue.submit([enc.finish()]);
  await read.mapAsync(GPUMapMode.READ);
  const [failed, ran] = new Uint32Array(read.getMappedRange());
  read.unmap(); read.destroy(); dst.destroy();
  if (failed || !ran) throw Error("Invalid ray grid or motion rows " + failed + " " + ran);
}

async function main() {
  const r = new T.WebGPURenderer({ canvas: __threertGpuCanvas, antialias: false });
  r.setSize(innerWidth, innerHeight, false);
  await r.init();
  await verifyRows((r.backend as unknown as {device: GPUDevice}).device);
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-2,2,1.25,-1.25,0.1,150);
  camera.position.z = 1;
  const data = new Uint8Array(64*32*4);
  for (let i = 0; i < data.length; i += 4) data[i+2] = data[i+3] = 255;
  const sky = new T.DataTexture(data,64,32);
  sky.mapping = T.EquirectangularReflectionMapping;
  sky.minFilter = sky.magFilter = T.LinearFilter;
  sky.needsUpdate = true;
  scene.environment = sky;
  const map = new T.DataTexture(new Uint8Array([192,0,96,255,192,255,96,255]),2,1);
  map.wrapS = T.RepeatWrapping;
  map.needsUpdate = true;
  const plane = new T.Mesh(new T.PlaneGeometry(4.2,2.7),
    new T.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 1, roughnessMap: map }));
  const strip = new T.Mesh(new T.PlaneGeometry(24,0.4),
    new T.MeshBasicMaterial({color:0xff0000,side:T.DoubleSide}));
  strip.position.z = 3;
  scene.add(plane,strip);
  for (const denoiser of ["spatial","temporal"] as const) {
    const pass = createHybridPass(r, {diffuseSamples:1,diffuseBounces:1,reflectionSamples:8,aoSamples:0,
      raySampling:"sobol",denoiser,rayScale:0.5});
    for (const index of [0,1]) {
      map.offset.x = index * 0.5;
      pass.resetHistory();
      for (let frame = 0; frame < 3; frame++) {
        await next();
        pass.render(scene,camera);
        if (!pass.stats.active || !pass.stats.tracedSky) throw Error(JSON.stringify(pass.stats));
      }
      __native.sys.shot(__THREERT_SHOT_DIR__ + "/glossy-" + denoiser + index + ".png");
    }
    await next();
    pass.dispose();
  }
  // Under uniform, unsaturated illumination, the rough half of the white
  // metal should have the same mean brightness at either sampling budget.
  scene.remove(strip);
  scene.environmentIntensity = 0.125;
  map.offset.x = 0;
  for (const reflectionSamples of [1,8]) {
    const pass = createHybridPass(r, {diffuseSamples:1,diffuseBounces:1,reflectionSamples,
      aoSamples:0,raySampling:"sobol",denoiser:"temporal",rayScale:0.5});
    for (let frame = 0; frame < 3; frame++) {
      await next();
      pass.render(scene,camera);
      if (!pass.stats.active || !pass.stats.tracedSky) throw Error(JSON.stringify(pass.stats));
    }
    __native.sys.shot(__THREERT_SHOT_DIR__ + "/glossy-uniform-" + reflectionSamples + ".png");
    if (reflectionSamples === 8) {
      await next();
      scene.userData.threeRTEnvironmentTint = new T.Color(1,1,0.25);
      pass.render(scene,camera);
      if (pass.stats.historyFrames !== 1) throw Error(JSON.stringify(pass.stats));
      __native.sys.shot(__THREERT_SHOT_DIR__ + "/glossy-uniform-tint.png");
      delete scene.userData.threeRTEnvironmentTint;
    }
    await next();
    pass.dispose();
  }
  // At a grazing angle the red card fills only the low part of the
  // reflection. A black dielectric favors that band much more than metal.
  // Edit the same material in place, including in the shared spatial pass.
  const card = new T.Mesh(new T.PlaneGeometry(240,12),
    new T.MeshStandardMaterial({color:0,emissive:0xff0000,side:T.DoubleSide}));
  card.rotation.x = Math.PI/2;
  card.position.set(0,24,6);
  scene.add(card);
  scene.environmentIntensity = 1;
  camera.position.set(0,-12,3);
  camera.lookAt(0,0,0);
  plane.scale.y = 10;
  plane.material.roughnessMap = null;
  plane.material.roughness = 0.5;
  plane.material.needsUpdate = true;
  for (const denoiser of ["spatial","temporal"] as const) {
    const pass = createHybridPass(r, {diffuseSamples:1,diffuseBounces:1,reflectionSamples:16,aoSamples:0,
      raySampling:"sobol",denoiser,rayScale:0.5});
    for (const metal of [0,1]) {
      plane.material.color.setScalar(metal);
      plane.material.metalness = metal;
      pass.resetHistory();
      for (let frame = 0; frame < 3; frame++) {
        await next();
        pass.render(scene,camera);
        if (!pass.stats.active || !pass.stats.tracedSky) throw Error(JSON.stringify(pass.stats));
      }
      __native.sys.shot(__THREERT_SHOT_DIR__ + "/glossy-edge-" + denoiser + metal + ".png");
    }
    await next();
    pass.dispose();
  }
  console.log("glossy sky checks passed");
  __native.sys.exit(0);
}
main().catch(e => { console.error(String(e), e.stack); __native.sys.exit(1); });
