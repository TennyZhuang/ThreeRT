import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three/webgpu";
import { ShadowSet } from "../src/hybrid-shadow-set.ts";
import type { DirectLight } from "../src/hybrid-lights.ts";

function lamp(x: number, y: number, z: number, intensity = 30, reach = 4) {
  const light = new T.PointLight(0xffffff, intensity, reach);
  light.position.set(x,y,z);
  return light;
}
const view = () => new T.PerspectiveCamera(70,1,0.1,300);
test("over-budget selection includes a bulb outside the image whose light reaches the frustum", () => {
  const camera = view();
  const sun = new T.DirectionalLight(0xffffff, 7);
  const first = lamp(60,5,-2,1e6);
  const crossing = lamp(3.8,0,-3);
  const weak = lamp(0,0,-3,0.1);
  const dark = lamp(0,0,0,0);
  const strong = lamp(0,1,-4,20);
  const all = [first,weak,dark,sun,crossing,strong];
  for (const lamps of [all.slice(), all.slice().reverse()]) {
    new ShadowSet().select(lamps,camera,3);
    assert.deepEqual(lamps.map(l=>l.id),[sun,crossing,strong].map(l=>l.id));
  }
});
test("disjoint cones, parent transforms, held slots, previews and reordering", () => {
  const camera = view();
  const parent = new T.Group();
  const back = new T.SpotLight(0xffffff,1e6,8,0.1);
  back.position.set(0,0,3);
  back.target.position.set(0,0,10);
  const a = lamp(0,0,-2,1), b = lamp(0,0,-2,0.99);
  parent.add(a);
  const lights = new ShadowSet();
  const pick = (preview = false) => {
    const set: DirectLight[] = [back,b,a];
    lights.select(set,camera,1,preview);
    return set[0];
  };
  assert.equal(pick(),a);
  b.intensity = 2;
  assert.equal(pick(true),b);
  b.intensity = 1.06;
  assert.equal(pick(),a);
  parent.position.x = 50;
  assert.equal(pick(),b);
  const stable = [b,back,a];
  lights.select(stable,camera,3);
  assert.deepEqual(stable.map(l=>l.id),[back,a,b].map(l=>l.id));
});
