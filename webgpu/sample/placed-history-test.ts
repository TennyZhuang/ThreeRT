/// <reference types="@webgpu/types" />
// Probe the real prepass, binary16 attachment and temporal shader together.
// A depth or RGB comparison cannot catch two identical tiles sharing an ID.
import * as T from "three/webgpu";
import { positionLocal, uv, vec3 } from "three/tsl";
import { createHybridPass } from "@threert/three/hybrid";

type View = { device: GPUDevice; temporal: { guides: GPUTexture[]; parity: number } };
declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __native: { sys: { exit(code: number): void }; gpu: { profileHybrid?: (pass: View) => void } };
const next = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
function check(ok: unknown, reason: string) {
  if (!ok) throw Error(reason);
}

async function readTiles({ device, temporal }: View) {
  const guide = temporal.guides[temporal.parity];
  const module = device.createShaderModule({
    code: `
    @group(0) @binding(0) var guide:texture_2d<u32>;
    @group(0) @binding(1) var<storage,read_write> result:array<vec2u>;
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) p:vec3u) {
      let tile=vec2u(p.x%64u,p.x/64u);
      let xy=(2u*tile+vec2u(1))*textureDimensions(guide)/vec2u(128,80);
      result[p.x]=textureLoad(guide,xy,0).zw;
    }
  `,
  });
  const pipeline = device.createComputePipeline({ layout: "auto", compute: { module, entryPoint: "main" } });
  const size = 64 * 40 * 8;
  const dst = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const read = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: guide.createView() },
      { binding: 1, resource: { buffer: dst } },
    ],
  });
  const enc = device.createCommandEncoder();
  const compute = enc.beginComputePass();
  compute.setPipeline(pipeline);
  compute.setBindGroup(0, group);
  compute.dispatchWorkgroups(40);
  compute.end();
  enc.copyBufferToBuffer(dst, 0, read, 0, size);
  device.queue.submit([enc.finish()]);
  await read.mapAsync(GPUMapMode.READ);
  const words = new Uint32Array(read.getMappedRange()).slice();
  read.unmap();
  read.destroy();
  dst.destroy();
  return words;
}

async function main() {
  let view!: View;
  __native.gpu.profileHybrid = pass => {
    view = pass;
  };
  const r = new T.WebGPURenderer({ canvas: __threertGpuCanvas, antialias: false });
  r.setSize(innerWidth, innerHeight, false);
  await r.init();
  const camera = new T.OrthographicCamera(-32, 32, 20, -20, 0.1, 20);
  camera.position.z = 3;
  const scene = new T.Scene();
  const back = new T.Mesh(new T.PlaneGeometry(68, 44), new T.MeshStandardMaterial());
  back.position.z = -0.25;
  scene.add(back);
  const material = new T.MeshStandardNodeMaterial();
  material.positionNode = positionLocal.add(vec3(0, 0, 0.01));
  const field = new T.InstancedMesh(new T.PlaneGeometry(0.8, 0.8), material, 2051);
  field.frustumCulled = false;
  const matrix = new T.Matrix4();
  for (let i = 0; i < field.count; i++)
    field.setMatrixAt(i, matrix.makeTranslation((i % 64) - 31.5, 19.5 - Math.floor(i / 64), 0));
  scene.add(field);
  const pass = createHybridPass(r, {
    shadows: false,
    aoSamples: 1,
    denoiser: "temporal",
    rayScale: 1,
    reflectionMode: "hardware",
  });
  for (const cutout of [false, true]) {
    if (cutout) {
      material.opacityNode = uv().x.add(0.5);
      material.alphaTest = 0.65;
      material.needsUpdate = true;
    }
    await pass.compileAsync(scene, camera);
    let previous = 0;
    for (const count of [2051, 129, 63, 2051]) {
      field.count = count;
      for (let i = 0; i < 2; i++) {
        await next();
        pass.render(scene, camera);
        const s = pass.stats;
        check(s.active, "inactive " + JSON.stringify(s));
        if (!i && !cutout && !previous) check(s.motionUploadBytes === 34 * 64, "first upload " + s.motionUploadBytes);
        if (i) check(!s.motionUploadBytes, "unchanged motion re-uploaded");
      }
      const words = await readTiles(view);
      const base = words[0],
        background = words[words.length - 2];
      check(
        base > 0 && base !== previous && background > 0 && (background < base || background >= base + count),
        "history alias " + [count, base, previous, background]
      );
      for (let i = 0; i < 64 * 40; i++) {
        check(words[2 * i] === (i < count ? base + i : background), "wrong ID " + [count, i, base, words[2 * i]]);
        if (i < count) check(words[2 * i + 1] === 2, "wrong age " + [count, i, words[2 * i + 1]]);
      }
      previous = base;
    }
  }
  pass.dispose();
  r.dispose();
  console.log("placed history checks passed");
  __native.sys.exit(0);
}
main().catch(e => {
  console.error(String(e), e.stack);
  __native.sys.exit(1);
});
