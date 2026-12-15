import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three/webgpu";
import { installCandyWarmup } from "../../runtime/candy-warmup.ts";

Object.assign(globalThis, { THREE });
const sha256 = "28690137a48ef10e9c93f8be7601868d4ad2cf220ffa07679a9ddd42f34aeee0";
function setup(preset = "rapid") {
  const boot = { preset, tune: "handheld", game: { trial: "candy", entry: "test", revision: { modules: { test: { sha256 } } } } };
  const camera = new THREE.Camera(), scene = new THREE.Scene();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(9), 3));
  geometry.setAttribute("dip", new THREE.BufferAttribute(new Float32Array(12), 4));
  const materials = Array.from({ length: 3 }, () => new THREE.ShaderMaterial({ uniforms: { source: { value: null } } }));
  const meshes = materials.map((m,i) => new THREE.Mesh(i ? geometry : new THREE.PlaneGeometry(), m));
  scene.add(...meshes);
  let current: any = null, read: any, writes = 0, regular = 0, releases = 0;
  const renderer: any = {
    backend: { isWebGPUBackend: true },
    hasInitialized: () => true, getRenderTarget: () => current, getMRT: () => null,
    getOutputRenderTarget: () => null, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    setRenderTarget(t: any) { current = t; },
    initRenderTarget(t: any) { read = t; t.addEventListener("dispose", () => releases++); },
    async compileAsync() { regular++; return "original"; },
    render(s: object,c: object) {
      assert.equal(s, scene);
      assert.equal(c, camera);
      assert.notEqual(current, read);
      assert.deepEqual([current.width, current.height, current.depthBuffer], [2,2,false]);
      current.addEventListener("dispose", () => releases++);
      assert.equal(read.texture.isRenderTargetTexture, true);
      assert.ok(materials.every(m => m.uniforms.source.value === read.texture));
      assert.equal(geometry.getAttribute("under").itemSize, 2);
      writes++;
    },
  };
  const install = () => installCandyWarmup(renderer, boot);
  const compile = () => renderer.compileAsync(scene, camera);
  const restored = () => {
    assert.equal(renderer.getRenderTarget(), null);
    assert.equal(geometry.hasAttribute("under"), false);
    for (const m of materials) assert.equal(m.uniforms.source.value, null);
  };
  return { boot,renderer,scene,camera,geometry,meshes,materials,install,compile,restored,
    counts: () => ({writes,regular,releases}) };
}

test("coating precompile uses two independent depthless targets and restores all temporary bindings before yielding", async () => {
  for (const preset of ["rapid","mobile"]) {
    const q = setup(preset);
    q.install();
    const hook = q.renderer.compileAsync;
    q.install();
    assert.equal(q.renderer.compileAsync,hook);
    const completion = q.compile();
    q.restored();
    await completion;
    assert.deepEqual(q.counts(), {writes:1,regular:0,releases:2});
  }
});

test("precompile failure releases scratch textures and restores the scene without a material fallback", async () => {
  const q = setup();
  q.install();
  const render = q.renderer.render;
  q.renderer.render = (...args: any[]) => { render(...args); throw Error("pipeline unavailable"); };
  await assert.rejects(q.compile(), /pipeline unavailable/);
  q.restored();
  assert.equal(q.counts().releases, 2);
});

test("other revisions, settings, callback-bearing meshes and live uniforms stay on Three's regular compile path", async () => {
  for (const change of [
    (q: any) => q.boot.game.trial = "snowball",
    (q: any) => q.boot.game.revision.modules.test.sha256 = "changed",
    (q: any) => q.boot.preset = "original",
    (q: any) => q.boot.tune = "stock",
    (q: any) => q.renderer._precompilationState = {},
    (q: any) => q.renderer.getMRT = () => ({}),
    (q: any) => q.renderer.hasInitialized = () => false,
    (q: any) => q.meshes[0].onBeforeRender = () => { throw Error("do not call"); },
    (q: any) => q.materials[0].uniforms.source.value = new THREE.Texture(),
    (q: any) => q.geometry.setAttribute("under", new THREE.BufferAttribute(new Float32Array(6), 2)),
    (q: any) => q.scene.remove(q.meshes[1]),
  ]) {
    const q = setup();
    change(q);
    q.install();
    assert.equal(await q.compile(), "original");
    assert.deepEqual(q.counts(), {writes:0,regular:1,releases:0});
  }
});

function shapes() {
  const q = setup();
  const { renderer: r } = q;
  const camera = new THREE.PerspectiveCamera(), scene = new THREE.Scene();
  const hidden = new THREE.Group();
  scene.add(hidden);
  hidden.visible = false;
  const quad = new THREE.PlaneGeometry();
  for (let i=0; i<5; i++) hidden.add(new THREE.Mesh(quad, new THREE.MeshStandardMaterial()));
  const shape = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshPhysicalMaterial());
  shape.geometry.setAttribute("front", new THREE.BufferAttribute(new Float32Array(4), 1));
  shape.castShadow = true;
  shape.visible = false;
  scene.add(shape);
  const dummy = new THREE.BufferGeometry();
  dummy.setAttribute("position", new THREE.BufferAttribute(new Float32Array(9), 3));
  const layers = Array.from({length: 2}, () => {
    const m = new THREE.MeshPhysicalMaterial({side:THREE.DoubleSide});
    m.onBeforeCompile = () => {};
    const mesh = new THREE.Mesh(dummy, m);
    mesh.visible = false;
    scene.add(mesh);
    return mesh;
  });
  const work: any[] = [], normal: object[] = [], built: object[] = [];
  const list = { scene,camera,push: (o: object) => work.push(o) };
  const finish = () => {};
  const get = async (o: any) => { normal.push(o.object); };
  r.drawingPipeline = { finishRenderList: finish };
  r._nodes = { getForRenderAsync: get, getForRender: (o: any) => built.push(o.object) };
  r._currentRenderContext = {clippingContext:{}};
  r._createObjectPipeline = () => {};
  r.compileAsync = async function() {
    // No extra meshes should be visible to a draw or shadow pass.
    r.drawingPipeline.finishRenderList(list);
    assert.equal(work.length, 0);
    r._precompilationState = {};
    r._compilationPromises = [];
    try {
      r.drawingPipeline.finishRenderList(list);
      assert.equal(work.length, 0);
      r._handleObjectFunction = r._createObjectPipeline;
      r.drawingPipeline.finishRenderList({...list,camera:new THREE.Camera()});
      assert.equal(work.length,0);
      r.drawingPipeline.finishRenderList(list);
      const count = work.length;
      r.drawingPipeline.finishRenderList(list);
      assert.equal(work.length, count);
      await Promise.resolve();
      for (const object of work) await r._nodes.getForRenderAsync({scene,object});
      await r._nodes.getForRenderAsync({ scene, object:hidden });
    } finally {
      r._precompilationState = r._compilationPromises = null;
      r._handleObjectFunction = null;
    }
  };
  const restored = () => {
    assert.equal(r.drawingPipeline.finishRenderList,finish);
    assert.equal(r._nodes.getForRenderAsync,get);
    assert.deepEqual([shape.visible,hidden.visible], [false,false]);
    assert.equal(scene.children.length,4);
    for (const m of layers) {
      assert.equal(m.geometry,dummy);
      assert.equal(m.visible,false);
    }
    assert.deepEqual(Object.keys(dummy.attributes), ["position"]);
  };
  return { ...q, work, built, normal, hidden, layers, shape, restored, compile: () => r.compileAsync(scene,camera) };
}

test("only the first matching compile queues the unshown shapes, with no new scene nodes or draws", async () => {
  const q = shapes();
  q.install();
  await q.compile();
  q.restored();
  assert.equal(q.work.length,8);
  assert.equal(q.work[0], q.shape);
  assert.equal(q.built.length,8);
  assert.deepEqual(q.normal,[q.hidden]);
  assert.equal(q.work[1].material,q.layers[0].material);
  assert.equal(q.work[7].material,q.layers[1].material);
  assert.equal(q.work[1].geometry.getAttribute("under").itemSize,2);
  assert.equal(q.work[7].geometry.getAttribute("rest").itemSize,2);
  let disposed = 0;
  q.work[1].geometry.addEventListener("dispose", () => disposed++);
  q.layers[0].material.dispose();
  assert.equal(disposed,1);
  q.work.length = 0;
  await q.compile();
  assert.equal(q.work.length,0);
  q.restored();
});

test("a changed shape layout or a failed hidden build cannot leak the compile hooks to live frames", async () => {
  const q = shapes();
  q.hidden.remove(q.hidden.children[0]);
  q.install();
  await q.compile();
  assert.equal(q.work.length,0);
  q.restored();
  const fail = shapes();
  fail.renderer._nodes.getForRender = () => { throw Error("TSL error"); };
  fail.install();
  await assert.rejects(fail.compile(), /TSL error/);
  fail.restored();
});
