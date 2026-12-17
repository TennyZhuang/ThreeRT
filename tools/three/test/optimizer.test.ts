// Runs in the ordinary root test job, without the Android SDK or a catalog.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import * as T from 'three/webgpu';
import * as N from 'three/tsl';
import { buildOptimizer } from '../../../android/tools/build-optimizer.ts';
import { optimize } from '../../../android/optimizer/index.ts';
import { eligible, traceColor } from '../../../android/optimizer/scene-policy.ts';
import { compactable } from '../../../android/optimizer/visibility.ts';
import { displayTarget } from '../../../android/optimizer/target.ts';
import { diffuseCandidate } from '../../../android/optimizer/appearance.ts';
import { arithmetic, splitBlend } from '../../../android/optimizer/color.ts';

const view = () => N.pass(new T.Scene(), new T.PerspectiveCamera());
function renderer(): any {
  return {
    isWebGPURenderer: true,
    backend: { isWebGPUBackend: true },
    init: async () => {},
    toneMappingExposure: 1.7,
    toneMapping: 3,
    render() {
      return 'inline';
    },
  };
}

test('standalone ESM has one entry point and no catalog or launch dependencies', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'portable-'));
  try {
    const path = join(dir, 'optimizer.mjs');
    await buildOptimizer(path);
    const text = readFileSync(path, 'utf8');
    assert.doesNotMatch(
      text,
      /__boot|entrySha256|\.slug\b|\.userData\b|navigator\.userAgent|\.location\.href|\.gameId\b/,
    );
    const api = await import(pathToFileURL(path).href);
    assert.deepEqual(Object.keys(api), ['optimize']);
    assert.equal(api.optimize({ render() {} }), undefined);
    const r = renderer(),
      api1 = api.optimize(r),
      draw = r.render;
    assert.equal(api.optimize(r), api1);
    assert.equal(r.render, draw);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('changing game, asset and device metadata cannot select the display path', () => {
  for (const label of ['a', 'b'.repeat(64), 'somewhere.invalid/#tier=high']) {
    const r = renderer(),
      pass = view();
    const identity = { name: label, slug: label, entrySha256: label, model: label, url: label };
    r.userData = identity;
    Object.assign(pass.scene, { name: label, userData: identity });
    const opt = optimize(r)!;
    const col = pass.getTextureNode(),
      second = view().getTextureNode();
    const root: any = col.mul(0.7);
    const p: any = { isRenderPipeline: true, renderer: r, outputNode: root, render: () => 'original' };
    assert.equal(opt.pipeline({ ...p, renderer: renderer() }), false);
    assert.equal(opt.pipeline(p), true);
    const before = p.render;
    assert.equal(opt.pipeline(p), true);
    assert.equal(p.render, before);
    assert.equal(p.render(), 'inline');
    // Mutating the same node must invalidate the decision.
    const previous = root.bNode;
    root.bNode = second;
    assert.equal(p.render(), 'original');
    root.bNode = previous;
    assert.equal(p.render(), 'inline');
    p.outputNode = col.add(N.texture(new T.RenderTarget().texture));
    assert.equal(p.render(), 'original');
    p.outputNode = col;
    r.getRenderTarget = () => new T.RenderTarget();
    assert.equal(p.render(), 'original');
  }
});

test('a single display pass can inline, histories, depth and multiple views cannot', () => {
  const a = view(),
    b = view(),
    col = a.getTextureNode();
  assert.equal(traceColor(col.mul(0.7)).pass, a);
  assert.equal(traceColor(col.add(a.getTextureNode('emissive'))).pass, a);
  for (const graph of [
    col.add(b.getTextureNode()),
    a.getTextureNode('depth'),
    a.getTextureNode('emissive'),
    a.getPreviousTextureNode(),
    N.color(0x443322),
    { isNode: true, type: 'UnknownEffect', getChildren: () => [col] },
  ]) {
    assert.equal(traceColor(graph).pass, null);
  }
  assert.equal(eligible(a, {}), true);
  for (const r of [
    { autoClear: false },
    { xr: { isPresenting: true } },
    { getRenderTarget: () => ({}) },
    { getMRT: () => ({}) },
    { getScissorTest: () => true },
  ])
    assert.ok(!eligible(a, r));
  a.setResolutionScale(0.5);
  assert.ok(!eligible(a, {}));
  b.setMRT(N.mrt({ output: N.output, emissive: N.vec4(1) }));
  assert.ok(eligible(b, {}));
  b.setMRT(N.mrt({ output: N.vec4(0), emissive: N.vec4(1) }));
  assert.ok(!eligible(b, {}));
  b.setMRT(N.mrt({ output: N.output, custom: N.vec4(1) }));
  assert.ok(!eligible(b, {}));
});

test('exceptions and unsupported attachments never leave the publisher state modified', () => {
  const pass = view(),
    r = renderer();
  r.render = function () {
    this.toneMappingExposure = 1;
    this.toneMapping = 4;
    throw Error('draw failed');
  };
  const p = { isRenderPipeline: true, renderer: r, outputNode: pass.getTextureNode(), render: () => 7 };
  const opt = optimize(r)!;
  opt.pipeline(p);
  assert.throws(() => p.render(), /draw failed/);
  assert.equal(r.toneMappingExposure, 1.7);
  assert.equal(r.toneMapping, 3);
  pass.setMRT(N.mrt({ output: N.output, velocity: N.vec4(0) }));
  assert.equal(p.render(), 7);
});

test('scope display optimizations to the screen and internal single-color targets', () => {
  const r = { domElement: { width: 480, height: 270 } };
  assert.ok(displayTarget(r, null));
  assert.ok(displayTarget(r, { isPostProcessingRenderTarget: true, textures: [{}] }));
  assert.ok(!displayTarget(r, { isPostProcessingRenderTarget: true, textures: [{}, {}] }));
  for (const type of [T.FloatType, T.HalfFloatType, T.UnsignedByteType])
    assert.ok(!displayTarget(r, new T.RenderTarget(480, 270, { type })));
});

test('exclude custom, physical and translucent shading and derivative or feedback inputs', () => {
  assert.ok(diffuseCandidate(new T.MeshStandardNodeMaterial()));
  for (const m of [
    new T.MeshPhysicalNodeMaterial(),
    new T.MeshLambertNodeMaterial(),
    new T.MeshStandardNodeMaterial({ alphaTest: 0.1 }),
    new T.MeshStandardNodeMaterial({ transparent: true }),
    new T.MeshStandardNodeMaterial({ wireframe: true }),
    Object.assign(new T.MeshStandardNodeMaterial(), { outputNode: N.vec4(0) }),
  ]) {
    assert.ok(!diffuseCandidate(m));
  }
  for (const n of [
    N.positionLocal.dFdx(),
    N.texture(new T.Texture()),
    N.screenUV,
    N.texture(new T.RenderTarget().texture, N.positionLocal.xy).level(N.float(0)),
    { isNode: true, type: 'VendorFunction' },
  ])
    assert.equal(arithmetic(n, 0, {}), false);
});

test('never compact visible instance IDs, custom attributes or individual colors', () => {
  const g = new T.SphereGeometry(0.1),
    m = new T.MeshStandardMaterial(),
    o = new T.InstancedMesh(g, m, 12);
  assert.ok(compactable(o, g, m));
  assert.ok(!compactable(o, g, new T.ShaderMaterial()));
  const custom = new T.MeshStandardNodeMaterial();
  custom.colorNode = N.color(0xffffff).mul(N.float(N.instanceIndex));
  assert.ok(!compactable(o, g, custom));
  g.setAttribute('color2', new T.InstancedBufferAttribute(new Float32Array(12), 1));
  assert.ok(!compactable(o, g, m));
  g.deleteAttribute('color2');
  o.setColorAt(2, new T.Color(0x443322));
  assert.ok(!compactable(o, g, m));
});

test('reconstruct fine periodic detail through affine operations without changing the source', () => {
  const mask = N.smoothstep(0, 0.05, N.positionLocal.x.fract());
  const blend: any = N.mix(N.color(0xff0000), N.color(0x112233), mask);
  const root: any = N.mix(blend.mul(0.25), N.color(0x443322), N.uniform(0.1)).add(0.1);
  const split = splitBlend(root);
  assert.equal(split.cNode, mask);
  assert.equal(split.aNode.type, 'VaryingNode');
  assert.equal(split.bNode.type, 'VaryingNode');
  assert.equal(split.aNode.node.node.aNode.aNode.aNode, blend.aNode);
  assert.equal(split.bNode.node.node.aNode.aNode.aNode, blend.bNode);
  assert.equal(root.aNode.aNode.aNode, blend);
  const crossing = mask.mul(N.smoothstep(0.2, 0.3, N.positionLocal.y.fract()));
  assert.equal(
    splitBlend(N.mix(N.mix(blend.aNode, blend.bNode, crossing), blend.aNode, mask)).cNode,
    crossing,
  );
  assert.equal(splitBlend(root.pow(2)), null);
  assert.equal(splitBlend(N.float(1).div(root)), null);
  assert.equal(splitBlend(N.mix(N.color(1), N.color(2), N.positionLocal.x)), null);
});

test('WebGL shares reduction, rejects target draws, and restores the original after edits', async () => {
  let target: any = null;
  const r: any = {
    isWebGLRenderer: true,
    render() {},
    getRenderTarget: () => target,
    renderBufferDirect(_camera: any, _scene: any, g: any, m: any) {
      return [g, m];
    },
  };
  const opt = optimize(r)!;
  await opt.ready;
  const g = new T.SphereGeometry(1, 60, 36),
    m = new T.MeshStandardMaterial(),
    o = new T.Mesh(g, m);
  const original = g.index;
  const draw = () => r.renderBufferDirect(null, null, g, m, o, null);
  const [reduced, diffuse] = draw();
  assert.ok(reduced.index.count < original!.count);
  assert.ok(diffuse.isMeshLambertMaterial);
  assert.equal(o.material, m);
  assert.equal(g.index, original);
  target = new T.RenderTarget(640, 360, { type: T.FloatType });
  assert.deepEqual(draw(), [g, m]);
  target = null;
  g.attributes.position.needsUpdate = true;
  assert.equal(draw()[0], g);
  assert.equal(g.index, original);
  assert.equal((opt.stats().geometry as any).invalidated, 1);
  const other = g.clone();
  const item = new T.Mesh(other, m);
  const second = () => r.renderBufferDirect(null, null, other, m, item, null);
  assert.notEqual(second()[0], other);
  other.setAttribute('weights', new T.BufferAttribute(new Float32Array(other.attributes.position.count), 1));
  assert.equal(second()[0], other);
  assert.equal((opt.stats().geometry as any).invalidated, 2);
  other.dispose();
  g.dispose();
  m.dispose();
});
