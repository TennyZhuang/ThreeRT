import { strict as assert } from "node:assert";
import { test } from "node:test";
import * as T from "three/webgpu";
import { needsReversedDepth, reverseRow, reversedVertex, reverseZ } from "../src/hybrid-depth.ts";
import { NormalMaterials } from "../src/hybrid-prepass.ts";

test("only perspective ranges that can exhaust the receiver bias need reversal", () => {
  const camera = new T.PerspectiveCamera(55, 1, 0.1, 25);
  assert.equal(needsReversedDepth(camera, 0.002), false);
  assert.equal(needsReversedDepth(camera, 0.0001), true);
  camera.far = 790;
  camera.updateProjectionMatrix();
  assert.equal(needsReversedDepth(camera, 0.002), true);
  assert.equal(needsReversedDepth(new T.OrthographicCamera(-1, 1, 1, -1, 0.01, 3000), 0), false);
});

test("the reversed depth row and inverse round-trip an off-center, jittered perspective view", () => {
  const camera = new T.PerspectiveCamera(55, 1.6, 0.01, 3000);
  camera.coordinateSystem = T.WebGPUCoordinateSystem;
  camera.setViewOffset(1280, 800, 32.5, 40.25, 1152, 720);
  camera.position.set(210, -115, 40);
  camera.lookAt(-4, 10, -5);
  camera.updateMatrixWorld();
  const row = reverseRow(camera.projectionMatrix, new T.Vector4());
  const inverse = camera.matrixWorld.clone().multiply(camera.projectionMatrixInverse).multiply(reverseZ);
  assert.ok(inverse.elements[11] > 0);
  const fp32 = (v: T.Vector4) => v.fromArray(v.toArray().map(Math.fround));
  inverse.fromArray(inverse.elements.map(Math.fround));
  for (const distance of [camera.near, 5, 100, 1000, camera.far]) {
    const view = new T.Vector4(0.2 * distance, -0.1 * distance, -distance, 1);
    const clip = view.clone().applyMatrix4(camera.projectionMatrix);
    assert.ok(Math.abs(clip.w - clip.z - row.dot(view)) < 1e-9);
    const ndc = new T.Vector4(clip.x / clip.w, clip.y / clip.w, fp32(row.clone()).dot(view) / clip.w, 1);
    const world = fp32(fp32(ndc).applyMatrix4(inverse));
    world.divideScalar(world.w);
    const expected = view.applyMatrix4(camera.matrixWorld);
    assert.ok(world.sub(expected).length() < 0.001, "lost receiver at distance " + distance);
  }
});

test("a shared normal material restores conventional depth when the camera changes", () => {
  const normals = new NormalMaterials();
  const geometry = new T.PlaneGeometry();
  const material = new T.MeshStandardMaterial();
  for (const reverse of [false, true, true, false, true]) {
    normals.begin(false, false, reverse);
    const normal = normals.get(material, geometry, false);
    assert.equal(normal.vertexNode, reverse ? reversedVertex : null);
    assert.equal(normal.depthFunc, reverse ? T.GreaterEqualDepth : T.LessEqualDepth);
    assert.equal(normal.depthNode, null);
    normals.end();
  }
  normals.dispose();
  material.dispose();
  geometry.dispose();
});
