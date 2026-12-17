import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three/webgpu";
import { LightWriter, type DirectLight } from "../src/hybrid-lights.ts";
import { TemporalFilter } from "../src/hybrid-temporal.ts";

function view() {
  const filter = new TemporalFilter(12);
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera();
  const params = new Float32Array(152);
  const writer = new LightWriter();
  function frame(selected: DirectLight[] = [], lights?: T.Light[]) {
    selected.forEach((light, i) => writer.write(light, params, 16 + 4*i, 40 + 4*i, 72 + 4*i, 84 + 4*i));
    const age = filter.prepare(params, scene, camera, null, selected, lights);
    assert.equal(params[145], Number(age > 1));
    if (age === 1) {
      assert.equal(params[31], 0);
      assert.equal(params[147], 0);
    }
    return age;
  }
  return { frame, scene };
}

test("time-of-day cuts invalidate shadows, motion and reuse even with stable light IDs", () => {
  const { frame } = view();
  const sun = new T.DirectionalLight();
  const lights = [sun];
  assert.equal(frame(lights), 1);
  assert.equal(frame(lights), 2);
  sun.position.set(1, 0, 0);
  assert.equal(frame(lights), 1);
  assert.equal(frame(lights), 2);
  sun.color.set(0x779aff);
  assert.equal(frame(lights), 1);
  sun.intensity = 0.15;
  assert.equal(frame(lights), 1);
  assert.equal(frame(lights), 2);
  assert.equal(frame([sun.clone()]), 1);
});

test("smooth solar motion, fades and environment rotations preserve temporal convergence", () => {
  const { frame, scene } = view();
  scene.environment = new T.Texture();
  const light = new T.DirectionalLight();
  const lamp = new T.SpotLight();
  for (let i = 0; i <= 200; i++) {
    const t = i / 200;
    light.intensity = 1 - t;
    light.position.set(Math.sin(t), Math.cos(t), 0);
    lamp.intensity = 380 * t * t;
    scene.environmentIntensity = 1 - 0.97 * t;
    scene.environmentRotation.y = t;
    assert.equal(frame([light, lamp]), Math.min(12, i + 1));
  }
});

test("a sky swap, an intensity cut, or a large sky rotation resets history once", () => {
  const { scene, frame } = view();
  scene.environment = new T.Texture();
  assert.equal(frame(), 1);
  assert.equal(frame(), 2);
  scene.environment = new T.Texture();
  assert.equal(frame(), 1);
  assert.equal(frame(), 2);
  scene.environmentIntensity = 0.06;
  assert.equal(frame(), 1);
  scene.environmentRotation.y = Math.PI;
  assert.equal(frame(), 1);
  scene.environmentRotation.y = -Math.PI;
  assert.equal(frame(), 2);
  scene.environment = null;
  assert.equal(frame(), 1);
  assert.equal(frame(), 2);
});

test("secondary scene lamps, hemisphere ground and spot targets participate in cut detection", () => {
  const { frame } = view();
  const lamp = new T.PointLight(0xff9933, 0);
  const sky = new T.HemisphereLight(0xffffff, 0x666666);
  const spot = new T.SpotLight();
  const render = () => frame([spot], [sky, lamp, spot]);
  assert.equal(render(), 1);
  assert.equal(render(), 2);
  lamp.intensity = 20;
  assert.equal(render(), 1);
  sky.groundColor.set(0xffffff);
  assert.equal(render(), 1);
  spot.target.position.x = 10;
  assert.equal(render(), 1);
  assert.equal(render(), 2);
});

test("a faint sun can hand over to a rising moon without a cut", () => {
  const { frame } = view();
  const key = new T.DirectionalLight(0xff9955,0.002);
  key.position.set(1,0.01,0);
  assert.equal(frame([key]),1);
  key.position.set(-1,0.01,0);
  key.color.set(0x6688ff);
  key.intensity = 0.0001;
  assert.equal(frame([key]),2);
  key.intensity = 0.004;
  assert.equal(frame([key]),3);
  key.intensity = 0.8;
  assert.equal(frame([key]),1);
  key.position.set(1,0.01,0);
  key.intensity = 0;
  assert.equal(frame([key]),1);
});
