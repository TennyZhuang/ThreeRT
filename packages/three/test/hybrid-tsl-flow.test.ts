import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three/webgpu";
import {
  Fn,
  cameraPosition,
  float,
  fwidth,
  instanceIndex,
  mx_noise_float,
  normalLocal,
  positionGeometry,
  screenUV,
  time,
  uniform,
  uv,
  varyingProperty,
  vec3,
  vertexIndex,
} from "three/tsl";
import { compileNodeMaterial, withPositionVaryings } from "../src/tsl.ts";
import { resolver } from "../src/hybrid-attributes.ts";

const frame = { camera: new T.PerspectiveCamera(), scene: null, renderer: null, material: null, object: null, time: 0 };

test("dropping a derivative slot preserves live resources and shares the remaining hybrid outputs", () => {
  const m = new T.MeshStandardNodeMaterial();
  const amount = uniform(0.35);
  const weight = normalLocal.y.mul(amount).toVar("weight");
  const field = mx_noise_float(positionGeometry.mul(5)).mul(weight).toVar();
  m.colorNode = vec3(field.mul(fwidth(uv().x)));
  m.roughnessNode = field;
  m.metalnessNode = weight;
  for (const context of [{ hybrid: {} }, {}]) {
    const fn = compileNodeMaterial(m, context);
    assert.deepEqual(fn.used, ["roughnessNode", "metalnessNode"]);
    assert.deepEqual(
      fn.dropped.map(d => d.slot),
      ["colorNode"]
    );
    assert.match(fn.dropped[0]!.needs.join(" "), /fwidth/);
    const copies = context.hybrid ? 1 : 2;
    assert.equal(fn.code.match(/var normalLocal\s*:/g)?.length, copies);
    assert.equal(fn.code.match(/weight = .*m\.mp\[0\]\.x/g)?.length, copies);
    assert.match(fn.code, /o\.metal\w* = weight/);
    assert.match(fn.code, /var nodeVar\d+\s*:\s*f32/);
    const helpers = Array.from(fn.helpers.matchAll(/\bfn (\w+)/g), x => x[1]);
    assert.ok(helpers.length > 1);
    assert.equal(new Set(helpers).size, helpers.length);
    assert.deepEqual(fn.params(frame).slice(0, 2), [amount.value, 0]);
    amount.value += 0.1;
    assert.equal(fn.params(frame)[0], amount.value);
  }
});

test("explicit varyings preserve the vertex writer and resolve consumers at a secondary hit", () => {
  const m = new T.MeshStandardNodeMaterial();
  const point = varyingProperty("vec3", "customPoint");
  const writer = Fn(() => {
    point.assign(positionGeometry);
    return positionGeometry.add(1);
  })();
  m.positionNode = writer;
  m.colorNode = point;
  m.roughnessNode = point.y;
  const geometry = new T.BoxGeometry();
  const fn = compileNodeMaterial(m, { hybrid: { attribute: resolver(geometry, 1, []) } });
  assert.deepEqual(fn.dropped, []);
  assert.deepEqual(fn.used, ["colorNode", "roughnessNode", "positionNode"]);
  assert.deepEqual(
    fn.attributes?.map(a => a.name),
    ["position"]
  );
  assert.match(fn.code, /hitAttribute\(hit, 0u\)\.xyz/);
  assert.equal(fn.vertex?.writesVaryings, true);
  assert.match(fn.vertex!.code, /= vert\.restP;/);
  assert.doesNotMatch(fn.code + fn.vertex!.code, /customPoint/);
  assert.match(fn.approximations.join(" "), /varyingProperty/);
  assert.equal(m.positionNode, writer);
  // The camera executes the original writer but returns the shared
  // computed position for the visible and cutout passes.
  const view = new T.MeshStandardNodeMaterial();
  view.positionNode = withPositionVaryings(writer, vec3(4, 5, 6));
  const camera = compileNodeMaterial(view, { hybrid: {} }).vertex!;
  assert.equal(camera.writesVaryings, true);
  assert.match(camera.code, /p = vec3<f32>\( 4\.0, 5\.0, 6\.0 \)/);
  geometry.dispose();
});

test("camera-facing placement can write multiple varying types for animated cutouts", () => {
  const m = new T.MeshBasicNodeMaterial();
  const center = varyingProperty("vec3");
  const power = varyingProperty("float", "power");
  m.positionNode = Fn(() => {
    const seed = instanceIndex.toFloat().mul(0.15).toVar();
    const p = cameraPosition.add(vec3(seed)).toVar();
    center.assign(p);
    power.assign(time.add(seed).sin());
    return p.add(positionGeometry.mul(0.1));
  })();
  m.colorNode = vec3(1, 0.7, 0.1);
  m.opacityNode = center.length().mul(power).mul(positionGeometry.x);
  const fn = compileNodeMaterial(m, { hybrid: {} });
  assert.deepEqual(fn.dropped, []);
  assert.match(fn.code, /hit\.inst/);
  assert.match(fn.code, /hit\.time/);
  assert.match(fn.code, /o\.opacity = o\.opacity/);
  assert.match(fn.vertex!.code, /vert\.copy/);
  assert.doesNotMatch(fn.code + fn.vertex!.code, /nodeVarying|\bpower\b/);
  assert.ok(fn.params(frame).every(Number.isFinite));
});

test("unavailable vertex inputs drop only their own varying consumers", () => {
  const m = new T.MeshStandardNodeMaterial();
  const point = varyingProperty("vec3", "unavailableValue");
  m.colorNode = point;
  m.roughnessNode = float(0.35);
  const missing = compileNodeMaterial(m, { hybrid: {} });
  assert.deepEqual(missing.used, ["roughnessNode"]);
  assert.match(missing.dropped[0]!.needs.join(" "), /varyingProperty unavailableValue/);
  m.positionNode = Fn(() => {
    point.assign(vec3(vertexIndex.toFloat()));
    return positionGeometry;
  })();
  const indexed = compileNodeMaterial(m, { hybrid: {} });
  assert.deepEqual(indexed.used, ["roughnessNode", "positionNode"]);
  assert.match(indexed.dropped[0]!.needs.join(" "), /vertexIndex/);
  assert.doesNotMatch(indexed.code + indexed.vertex!.code, /unavailableValue/);
  m.positionNode = Fn(() => {
    point.assign(vec3(screenUV, 1));
    return positionGeometry;
  })();
  const screen = compileNodeMaterial(m, { hybrid: {} });
  assert.equal(screen.vertex, null);
  assert.deepEqual(
    screen.dropped.map(d => d.slot),
    ["colorNode", "positionNode"]
  );
});
