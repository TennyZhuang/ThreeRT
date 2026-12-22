import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/src/Three.WebGPU.js';
import * as TSL from 'three/src/Three.TSL.js';
import { installNodeUpdates } from '../../raster/js/node-updates.ts';

// Exercise the actual r188 node manager and WGSL compiler on the CPU. These
// two private modules have no public type declarations.
const internal = async (name: string) => (await import('three/src/renderers/common/' + name + '.js')).default;
const NodeManager = await internal('nodes/NodeManager');
const Bindings = await internal('Bindings');

function fixture() {
  const renderer: any = new THREE.WebGPURenderer({canvas: {width: 960, height: 540} as HTMLCanvasElement});
  renderer.backend.renderer = renderer;
  renderer.hasFeature = renderer.backend.hasFeature = () => false;
  const manager = renderer._nodes = new NodeManager(renderer, renderer.backend);
  renderer._bindings = new Bindings(renderer.backend, manager, {}, null, {}, renderer.info);
  const frame = manager.nodeFrame;
  frame.frameId = frame.renderId = 1;
  return {renderer, manager, frame};
}

test('r188 WGSL uniforms and sampled textures match across objects sharing a builder', () => {
  const {renderer, manager, frame} = fixture();
  const stock = manager.updateForRender;
  installNodeUpdates(renderer, {tune: 'handheld'});
  assert.notEqual(manager.updateForRender, stock);
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
  const lightsNode = TSL.lights([new THREE.DirectionalLight(), new THREE.AmbientLight()]);
  const scene = new THREE.Scene(), geometry = new THREE.BoxGeometry();
  const textures = [new THREE.Texture(), new THREE.Texture()];
  const custom = new THREE.MeshStandardNodeMaterial();
  custom.colorNode = TSL.uniform(new THREE.Color()).onObjectUpdate((f: any) => f.material.color);
  for (const material of [new THREE.MeshBasicMaterial(), new THREE.MeshPhongMaterial(),
    new THREE.MeshStandardMaterial({map: textures[0]}), new THREE.MeshPhysicalMaterial(), custom]) {
    const mesh = new THREE.Mesh(geometry, material);
    const first: any = {renderer, scene, camera, lightsNode, object: mesh, material, clippingContext: null};
    const builder = manager._createNodeBuilder(first, material);
    builder.build();
    first.getNodeBuilderState = () => builder;
    const other = new THREE.Mesh(geometry, material.clone());
    const second = {...first, object: other, material: other.material};
    const bindings = builder.getBindings().flatMap((g: any) => g.bindings);
    const groups = bindings.filter((b: any) => b.isNodeUniformsGroup);
    assert.ok(groups.length >= 2 && builder.updateNodes.length >= 4);

    function replay(draw: (renderObject: any) => void) {
      const snapshots = [];
      frame.updateMap = new WeakMap();
      for (let i = 0; i < 8; i++) {
        frame.frameId = frame.renderId = i + 1;
        camera.position.set(0, 1, i + 1);
        camera.updateMatrixWorld();
        for (const object of [first, second]) {
          const scale = object === first ? 0.5 : 1.25;
          object.object.rotation.set(i * 0.03, scale, 0);
          object.object.scale.set(1, scale, 1.5);
          object.object.updateMatrixWorld();
          object.material.color.setRGB(scale, 0.5, i / 10);
          object.material.opacity = 0.35 + i / 100;
          object.material.roughness = scale / 2;
          if (material.map) object.material.map = textures[(i + Number(object === second)) % 2];
          draw.call(manager, object);
          snapshots.push(groups.map((g: any) => {
            g.update();
            g.clearUpdateRanges();
            return Buffer.from(g.buffer.buffer).toString('hex');
          }), bindings.filter((b: any) => b.isSampledTexture).map((b: any) => b.textureNode.value.id));
        }
      }
      return snapshots;
    }
    const expected = replay(stock);
    assert.notDeepEqual(expected[0], expected[2]);
    if (material.map) assert.notDeepEqual(expected[1], expected[3]);
    assert.deepEqual(replay(manager.updateForRender), expected, material.type);
  }
});

function callbacks(fast: boolean) {
  const {renderer, manager, frame} = fixture();
  if (fast) installNodeUpdates(renderer, {});
  const events: string[] = [];
  function node(name: string, type: string) {
    const n: any = new THREE.Node();
    n.updateType = type;
    n.update = () => events.push(name);
    return n;
  }
  const projection = node('projection', 'render'), light = node('light', 'frame');
  const late = node('late', 'render'), model = node('model', 'object');
  let ready = false;
  late.update = () => { events.push('attempt'); return ready; };
  const explicit = new THREE.MeshBasicMaterial();
  explicit.userData.weight = 0.75;
  const weight: any = new THREE.MaterialReferenceNode('userData.weight', 'float', explicit);
  const custom = node('custom', 'object');
  custom.getUpdateType = (f: any) => { events.push('type'); return f.material.rate; };
  custom.updateReference = (f: any) => { events.push('reference'); return f.material; };
  const updateNodes = [projection, light, late, model, weight, custom];
  const object = {renderer, material: {rate: 'frame'}, getNodeBuilderState: () => ({updateNodes})};
  function draw() {
    manager.updateForRender(object);
    events.push('weight=' + weight.node.value);
  }
  draw();
  ready = true;
  draw();
  draw();
  explicit.userData.weight = 0.25;
  frame.renderId = 2;
  draw();
  frame.renderId = 1; // return from nested render
  draw();
  object.material = {rate: 'object'};
  model.updateReference = () => { events.push('model reference'); return model; };
  weight.update = () => { events.push('material changed'); weight.node.value = 0.5; };
  projection.getUpdateType = () => 'object';
  frame.frameId++;
  draw();
  updateNodes[0] = node('replacement', 'object');
  light.updateReference = () => { events.push('light reference'); return object; };
  late.updateType = 'object';
  updateNodes.push(node('appended', 'object'));
  draw();
  return events;
}

test('the same skinned program binds the moving bones of each mesh', () => {
  const {renderer, manager, frame} = fixture();
  renderer.backend.device = {limits: {maxUniformBufferBindingSize: 65536}};
  installNodeUpdates(renderer, {});
  const geometry = new THREE.BoxGeometry();
  const count = geometry.attributes.position.count;
  const weights = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) weights[i * 4] = 1;
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(count * 4), 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  const material = new THREE.MeshStandardMaterial();
  const meshes = [0, 1].map(() => {
    const mesh = new THREE.SkinnedMesh(geometry, material), bone = new THREE.Bone();
    mesh.add(bone);
    mesh.bind(new THREE.Skeleton([bone]));
    return mesh;
  });
  const ro: any = {renderer, material, object: meshes[0], scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(), lightsNode: TSL.lights([]), clippingContext: null};
  const builder = manager._createNodeBuilder(ro, material);
  builder.build();
  ro.getNodeBuilderState = () => builder;
  // r188 shares a sampled bone texture across passes and swaps it per object.
  const bones = builder.getBindings().flatMap((g: any) => g.bindings)
    .find((b: any) => b.isSampledTexture && b.textureNode.value === meshes[0].skeleton.boneTexture);
  assert.ok(bones);
  for (let i = 1; i <= 3; i++) {
    frame.frameId = frame.renderId = i;
    for (const [index, mesh] of meshes.entries()) {
      ro.object = mesh;
      const x = (index + i) * 0.25;
      mesh.skeleton.bones[0].position.x = x;
      mesh.updateMatrixWorld(true);
      manager.updateForRender(ro);
      assert.equal(bones.textureNode.value, mesh.skeleton.boneTexture);
      assert.equal(bones.textureNode.value.image.data, mesh.skeleton.boneMatrices);
      assert.equal(bones.textureNode.value.image.data[12], x);
    }
  }
});

test('shared stamps, retry, replacement and live callbacks keep stock order', () => {
  const expected = callbacks(false);
  assert.ok(expected.includes('material changed') && expected.includes('weight=0.25'));
  assert.deepEqual(callbacks(true), expected);
});

test('planning does not execute getters early and a hook installed during a draw takes effect immediately', () => {
  const {renderer, manager, frame} = fixture();
  installNodeUpdates(renderer, {});
  const calls: string[] = [];
  const first = new THREE.Node().onObjectUpdate(() => calls.push('first'));
  const dynamic = new THREE.Node().onObjectUpdate(() => calls.push('dynamic'));
  Object.defineProperty(dynamic, 'updateType', {get() { calls.push('read'); return 'object'; }});
  const swap = new THREE.Node().onObjectUpdate(() => {
    frame.updateNode = () => calls.push('hook');
  });
  const updateNodes = [first, dynamic, first, swap, first, first];
  manager.updateForRender({renderer, getNodeBuilderState: () => ({updateNodes})});
  assert.deepEqual(calls, ['first', 'read', 'dynamic', 'first', 'hook', 'hook']);
});

test('waits for init and preserves wrappers, custom frame hooks and exceptions', () => {
  const {renderer, manager, frame} = fixture();
  const stock = manager.updateForRender;
  renderer._nodes = null;
  const draw = renderer._renderObjects = function (this: any, a: number, b: number) {
    assert.equal(this, renderer);
    return a + b;
  };
  installNodeUpdates(renderer, {});
  installNodeUpdates(renderer, {});
  assert.equal(renderer._renderObjects(1, 2), 3);
  assert.equal(manager.updateForRender, stock);
  renderer._nodes = manager;
  assert.equal(renderer._renderObjects(2, 3), 5);
  assert.equal(renderer._renderObjects, draw);
  assert.notEqual(manager.updateForRender, stock);
  const node = new THREE.Node();
  const object = {renderer, getNodeBuilderState: () => ({updateNodes: [node, node, node, node]})};
  frame.updateNode = () => { throw new Error('custom hook'); };
  assert.throws(() => manager.updateForRender(object), /custom hook/);
});

test('stock, bridge, custom managers and other backends stay untouched', () => {
  const {renderer, manager} = fixture();
  const stock = manager.updateForRender;
  for (const tune of ['stock', 'bridge']) installNodeUpdates(renderer, {tune});
  assert.equal(manager.updateForRender, stock);
  renderer.backend.isWebGPUBackend = false;
  installNodeUpdates(renderer, {});
  assert.equal(manager.updateForRender, stock);
  renderer.backend.isWebGPUBackend = true;
  const custom = manager.updateForRender = () => {};
  installNodeUpdates(renderer, {});
  assert.equal(manager.updateForRender, custom);
});
