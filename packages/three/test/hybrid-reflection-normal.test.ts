import { strict as assert } from "node:assert";
import { test } from "node:test";
import * as T from "three/webgpu";
import { positionWorld, vec3 } from "three/tsl";
import { normalMRT, normalTarget, NormalMaterials } from "../src/hybrid-prepass.ts";
import { reflectionNormal } from "../src/hybrid-normals.ts";

test("reflection normals append one optional RG guide after shadow and motion deltas", () => {
  for (const origins of [false, true]) for (const motion of [false, true]) for (const mirror of [false, true]) {
    const target = normalTarget(origins, motion, mirror);
    const outputs = normalMRT(origins, motion, mirror);
    const names = ["output"];
    if (origins) names.push("shadowDelta");
    if (motion) names.push("vertexDelta");
    if (mirror) names.push("reflectionNormal");
    assert.deepEqual(target.textures.map(t => t.name), names);
    assert.equal(outputs === null, names.length === 1);
    for (const name of names) if (outputs) assert.ok(outputs.has(name));
    const guide = target.textures.at(-1)!;
    assert.equal(guide.type, T.HalfFloatType);
    assert.equal(guide.format, mirror ? T.RGFormat : T.RGBAFormat);
    target.dispose();
  }
});

test("only opted-in standard surfaces override the prepass reflection normal", () => {
  const mat = new T.MeshPhysicalNodeMaterial();
  const geo = new T.PlaneGeometry();
  const pass = new NormalMaterials();
  pass.begin(true, true);
  const delta = vec3(0, 1, 0);
  const draw = (active = true) => pass.get(mat, geo, false, undefined, false, delta, false, active);
  mat.userData.threeRTReflectionNormal = true;
  assert.equal(reflectionNormal(mat), false);
  mat.normalNode = vec3(0.1, 0, 1).normalize();
  assert.equal(reflectionNormal(mat), true);
  assert.ok(!draw(false).mrtNode?.has("reflectionNormal"));
  const initial = draw();
  assert.ok(initial.mrtNode?.has("reflectionNormal"));
  assert.ok(initial.mrtNode?.has("vertexDelta"));
  mat.receivedShadowPositionNode = positionWorld;
  assert.ok(draw().mrtNode?.has("shadowDelta"));
  assert.ok(draw().mrtNode?.has("reflectionNormal"));
  mat.receivedShadowPositionNode = null;
  assert.ok(!draw().mrtNode?.has("shadowDelta"));
  assert.equal(draw(), initial);
  mat.normalNode = vec3(-0.1, 0, 1).normalize();
  assert.notEqual(draw(), initial);
  mat.userData.threeRTReflectionNormal = false;
  assert.ok(!draw().mrtNode?.has("reflectionNormal"));
  const map = new T.Texture();
  const standard = new T.MeshStandardMaterial({ bumpMap: map });
  standard.userData.threeRTReflectionNormal = true;
  assert.ok(reflectionNormal(standard));
  standard.bumpMap = null;
  standard.normalMap = map;
  assert.ok(reflectionNormal(standard));
  pass.end();
  pass.dispose();
  mat.dispose();
  standard.dispose();
  map.dispose();
  geo.dispose();
});
