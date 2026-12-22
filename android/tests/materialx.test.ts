import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { WGSLNodeBuilder } from 'three/webgpu';
import { mx_noise_float, mx_worley_noise_float, vec3 } from 'three/tsl';
import { fastSurfaceNoise, functionGraph } from '../runtime/materialx.ts';
import { referenceNoise } from '../tools/materialx.ts';

function fixture() {
  const builder: any = new WGSLNodeBuilder(null as any, {
    backend: {}, debug: {diagnostics: {keywords: true}}, hasFeature: () => false,
  } as any);
  builder.setShaderStage('fragment');
  const sample: any = mx_noise_float(vec3(1));
  const cell: any = mx_worley_noise_float(vec3(1));
  return {builder, perlin: sample.aNode.aNode.functionNodes[1].shaderNode, worley: cell.shaderNode};
}

test('fast math recognizes two complete upstream functions and remains local to a display builder', () => {
  const library = referenceNoise();
  const {builder, perlin, worley} = fixture();
  const original = builder.buildFunctionNode.bind(builder);
  for (const [key, shader] of [['perlin', perlin], ['worley', worley]] as const) {
    const full = original(shader);
    const before = full.code;
    assert.equal(functionGraph(full), library[key]);
    fastSurfaceNoise(builder, library);
    const fast = builder.buildFunctionNode(shader);
    assert.notEqual(fast, full);
    assert.equal(fast, builder.buildFunctionNode(shader));
    assert.equal(fast.includes.length, 0);
    assert.equal(fast.code.split('{')[0], before.split('{')[0]);
    assert.equal(full.code, before);
    assert.equal(original(shader), full);
    builder.setShaderStage('vertex');
    // r188 caches a separate function graph for each shader stage.
    const vertex = original(shader);
    assert.notEqual(vertex, full);
    assert.equal(builder.buildFunctionNode(shader), vertex);
    builder.setShaderStage('fragment');
    builder.currentFunctionNode = {};
    assert.equal(builder.buildFunctionNode(shader), full);
    builder.currentFunctionNode = null;
  }
});

test('id renumbering is harmless but a different helper, call edge or incomplete graph cannot qualify', () => {
  const {builder, perlin} = fixture();
  const full = builder.buildFunctionNode(perlin);
  const copies = new Map();
  function clone(f: any): any {
    if (copies.has(f)) return copies.get(f);
    const copy = {code: f.code.replace(/\bfn(\d+)\b/g, (_: string, n: string) => 'fn' + (+n + 40)), includes: [] as any[]};
    copies.set(f, copy);
    copy.includes = f.includes.map(clone);
    return copy;
  }
  const renamed = clone(full);
  assert.equal(functionGraph(renamed), functionGraph(full));
  const changed = renamed.includes[0];
  changed.code += '\n// different implementation';
  assert.notEqual(functionGraph(renamed), functionGraph(full));
  const other: any = {shaderStage:'fragment', buildFunctionNode: () => renamed};
  fastSurfaceNoise(other, referenceNoise());
  assert.equal(other.buildFunctionNode(perlin), renamed);
  assert.equal(functionGraph({code:'x'.repeat(40000),includes:[]}), undefined);
  assert.equal(functionGraph({code:'x',includes:[{}]}), undefined);
});
