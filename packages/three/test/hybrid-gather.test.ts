import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three/webgpu";
import { BounceMaterials } from "../src/hybrid-bounce.ts";
import { DeformationPass } from "../src/hybrid-deform.ts";
import { RayEffects } from "../src/hybrid-effects.ts";
import { SceneDraws } from "../src/hybrid-gather.ts";
import { emptyStats } from "../src/hybrid-options.ts";
import { ParticlePass } from "../src/hybrid-particles.ts";
import { MotionTable } from "../src/hybrid-temporal.ts";
import type { RayScene } from "../src/three-compat.ts";

// Exercise actual collection, material rows and motion history. Only the
// GPU bindings and the final native TLAS slot allocator are stand-ins.
function fixture() {
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera();
  const device = { limits: { maxSampledTexturesPerShaderStage: 16 } } as GPUDevice;
  const buffers = new WeakMap<object, GPUBuffer>();
  const renderer = {
    getDrawingBufferSize: (v: T.Vector2) => v.set(64, 64),
    getRenderTarget: () => null,
    shadowMap: { transmitted: false },
    _attributes: { update() {} },
    backend: {
      get(a: object) {
        if (!buffers.has(a)) buffers.set(a, {} as GPUBuffer);
        return { buffer: buffers.get(a) };
      },
    },
  } as unknown as T.WebGPURenderer;
  const unused = (): never => {
    throw Error("unexpected GPU allocation");
  };
  const hits = new BounceMaterials(renderer, device, unused);
  const motion = new MotionTable(true);
  const deformations = new DeformationPass(device, renderer, unused, unused);
  const effects = new RayEffects();
  const particles = new ParticlePass();
  const slots = new Map<number, number>();
  const submitted: Parameters<RayScene["add"]>[] = [];
  const retained: number[] = [];
  const rays = {
    supportsSections: true,
    begin() {
      submitted.length = retained.length = 0;
    },
    add(...args: Parameters<RayScene["add"]>) {
      submitted.push(args);
      if (!slots.has(args[0])) slots.set(args[0], slots.size);
      return slots.get(args[0])!;
    },
    retain(slot: number) {
      retained.push(slot);
    },
  } as RayScene;
  const draws = new SceneDraws({
    renderer,
    device,
    rays,
    motion,
    deformations,
    shadows: true,
    traceReflections: true,
    maxShadowLights: 3,
    worldEffects: true,
    bounce: true,
    occlusion: true,
  });
  function frame(commit = true) {
    const stats = emptyStats();
    const view = draws.collect(scene, camera, {
      stats,
      hits,
      effects,
      particles,
      lights: [],
      params: new Float32Array(128),
      origins: false,
      vertexMotion: false,
    });
    hits.layout(1 << 20);
    draws.submit(camera, view);
    if (commit) draws.commit();
    assert.equal(stats.instances, submitted.length + retained.length);
    assert.equal(stats.reusedInstances, retained.length);
    return stats;
  }
  return { scene, camera, frame, draws, submitted, retained, motion, buffers };
}

test("retained scalar draws follow visibility, parents, layers, buffer replacement and failed frames", () => {
  const { scene, camera, frame, draws, submitted, motion, buffers } = fixture();
  const mesh = new T.Mesh(new T.PlaneGeometry(), new T.MeshStandardMaterial());
  const parent = new T.Group();
  parent.add(mesh);
  scene.add(parent);
  assert.equal(frame().reusedInstances, 0);
  assert.equal(frame().reusedInstances, 1);
  parent.position.x = 500; // still an off-screen reflection candidate
  assert.equal(frame().reusedInstances, 0);
  assert.equal(motion.moving, 1);
  assert.equal(frame().reusedInstances, 1);
  assert.equal(motion.moving, 0);
  mesh.layers.set(2);
  assert.equal(frame().instances, 0);
  assert.equal(draws.receives(mesh, mesh.material), false);
  camera.layers.enable(2);
  assert.equal(frame().reusedInstances, 0);
  assert.equal(frame().reusedInstances, 1);
  const p = mesh.geometry.getAttribute("position");
  buffers.delete(p);
  assert.equal(frame().reusedInstances, 0);
  assert.equal(submitted.length, 1);
  assert.equal(frame(false).reusedInstances, 1);
  assert.equal(frame().reusedInstances, 0);
  parent.visible = false;
  assert.equal(frame().instances, 0);
  parent.visible = true;
  assert.equal(frame().reusedInstances, 0);
  mesh.userData.threeRTComposite = true;
  assert.equal(frame().instances, 0);
  delete mesh.userData.threeRTComposite;
  assert.equal(frame().reusedInstances, 0);
  assert.equal(frame().reusedInstances, 1);
  parent.remove(mesh);
  assert.equal(frame().instances, 0);
});

test("continuous motion, a stop and a singular transform recover the right retained slot", () => {
  const { scene, frame, submitted, motion } = fixture();
  const mesh = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
  scene.add(mesh);
  frame();
  assert.equal(frame().reusedInstances, 1);
  for (const x of [1, 2, 3, 4]) {
    mesh.position.x = x;
    assert.equal(frame().reusedInstances, 0);
    assert.equal(motion.moving, 1);
    assert.equal(submitted[0][9][12], x);
  }
  assert.equal(frame().instances, 1);
  assert.equal(motion.moving, 0);
  assert.equal(frame().reusedInstances, 1);
  mesh.scale.x = 0;
  assert.equal(frame().instances, 0);
  assert.equal(frame().instances, 0);
  mesh.scale.x = -1;
  assert.equal(frame().reusedInstances, 0);
  assert.equal(submitted[0][9][0], -1);
  assert.equal(motion.moving, 0);
  assert.equal(frame().reusedInstances, 1);
  mesh.geometry.getAttribute("position").needsUpdate = true;
  assert.equal(frame().reusedInstances, 0);
  assert.equal(frame().reusedInstances, 1);
  mesh.geometry.index!.setUsage(T.DynamicDrawUsage);
  assert.equal(frame().reusedInstances, 0);
  assert.equal(frame().reusedInstances, 0);
});

test("a partial draw keeps its section packet until its range or coverage changes", () => {
  const { scene, frame, submitted } = fixture();
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), 3);
  scene.add(mesh);
  mesh.geometry.setDrawRange(0, 6);
  assert.equal(frame().reusedInstances, 0);
  const first = submitted[0][10]!;
  assert.deepEqual([...first], [0, 6, 0]);
  assert.equal(frame().reusedInstances, 3);
  mesh.instanceMatrix.array[12] = 4;
  assert.equal(frame().reusedInstances, 2);
  assert.equal(submitted[0][10], first);
  mesh.geometry.drawRange.start = 3;
  assert.equal(frame().reusedInstances, 0);
  assert.deepEqual([...submitted[0][10]!], [3, 6, 0]);
  assert.deepEqual([...first], [0, 6, 0]);
  assert.equal(frame().reusedInstances, 3);
  mesh.material.alphaHash = true;
  assert.equal(frame().reusedInstances, 0);
  assert.deepEqual([...submitted[0][10]!], [3, 6, 1]);
  assert.equal(frame().reusedInstances, 3);
  mesh.geometry.setDrawRange(0, 0);
  assert.equal(frame().instances, 0);
});

test("group changes invalidate the slot and each material retains its own history", () => {
  const { scene, frame, draws, submitted } = fixture();
  const g = new T.PlaneGeometry();
  g.addGroup(0, 3, 0);
  g.addGroup(3, 3, 1);
  const a = new T.MeshStandardMaterial();
  const b = a.clone();
  const mesh = new T.Mesh(g, [a, b]);
  scene.add(mesh);
  assert.equal(frame().materialGroups, 2);
  assert.equal(frame().reusedInstances, 1);
  b.visible = false;
  assert.equal(frame().reusedInstances, 0);
  assert.deepEqual([...submitted[0][10]!], [0, 3, 0]);
  assert.equal(draws.receives(mesh, b), false);
  b.visible = true;
  assert.equal(frame().reusedInstances, 0);
  assert.equal(frame().reusedInstances, 1);
  mesh.material[1] = a.clone();
  assert.equal(frame().reusedInstances, 0);
  assert.equal(frame().reusedInstances, 1);
  g.groups[1].materialIndex = 0;
  assert.equal(frame().reusedInstances, 0);
  assert.equal(frame().reusedInstances, 1);
  g.groups[0].start = 3;
  assert.equal(frame().reusedInstances, 0);
});

test("vertex bindings refresh per view, retain object callbacks and rebind named inputs", () => {
  const usage = Object.getOwnPropertyDescriptor(globalThis, "GPUBufferUsage");
  if (!usage)
    Object.defineProperty(globalThis, "GPUBufferUsage", {
      value: { STORAGE: 1, COPY_DST: 2, UNIFORM: 4 },
      configurable: true,
    });
  const shaders: string[] = [];
  const device = {
    limits: { maxStorageBufferBindingSize: 1 << 20, maxBufferSize: 1 << 20 },
    queue: { writeBuffer() {}, submit() {} },
    createCommandEncoder: () => ({
      beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
      finish: () => ({}),
    }),
    createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }),
    createBindGroup: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createShaderModule: ({ code }: GPUShaderModuleDescriptor) => {
      shaders.push(code);
      return {};
    },
  } as unknown as GPUDevice;
  const pass = new DeformationPass(
    device,
    {} as T.WebGPURenderer,
    () => ({}) as GPUBuffer,
    () => {
      throw Error("no texture expected");
    }
  );
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera();
  const material = new T.MeshStandardNodeMaterial();
  const make = () => {
    const g = new T.PlaneGeometry();
    g.setAttribute("offset", g.getAttribute("normal").clone());
    return new T.Mesh(g, material);
  };
  const a = make(),
    b = make();
  const calls: unknown[] = [];
  type Vertex = Parameters<DeformationPass["add"]>[3];
  const vertex: Vertex = {
    name: "place",
    code: "return vert.p;",
    inputs: { uv: false, normal: false, restPosition: false, restNormal: false, time: false, samplerMask: 0 },
    helpers: "",
    perObject: false,
    attributes: [
      { name: "offset", size: 3, instanced: false },
      { name: "uv", size: 2, instanced: false },
    ],
    params(frame) {
      calls.push(frame.object);
      return new Array(32).fill(frame.time);
    },
  };
  const frame = (v: Vertex, t: number, stride = 16) => {
    calls.length = 0;
    pass.begin(scene, camera, t);
    const first = pass.add(a, a.geometry, material, v)!;
    const second = pass.add(b, b.geometry, material, v)!;
    pass.end();
    pass.dispatch();
    assert.deepEqual([first.stride, second.stride], [stride, stride]);
    return [first.revision, second.revision];
  };
  try {
    assert.deepEqual(frame(vertex, 1), [1, 1]);
    assert.deepEqual(calls, [a]);
    assert.deepEqual(frame(vertex, 1), [1, 1]);
    assert.deepEqual(calls, [a]);
    assert.deepEqual(frame(vertex, 2), [2, 2]);
    a.geometry.setAttribute("offset", a.geometry.getAttribute("offset").clone());
    assert.deepEqual(frame(vertex, 2), [3, 2]);
    frame({ ...vertex, perObject: true }, 2);
    assert.deepEqual(calls, [a, b]);
    // Shrink the same program in place, then remove all its named inputs.
    vertex.attributes!.pop();
    frame(vertex, 2, 12);
    assert.match(shaders.at(-1)!, /extra: array<vec4f,1>/);
    delete vertex.attributes;
    frame(vertex, 2, 8);
    assert.doesNotMatch(shaders.at(-1)!, /extra: array/);
  } finally {
    pass.dispose();
    if (!usage) Reflect.deleteProperty(globalThis, "GPUBufferUsage");
  }
});
