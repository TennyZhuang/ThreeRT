import { strict as assert } from "node:assert";
import { test } from "node:test";
import * as T from "three/webgpu";
import { HitNormals } from "../src/hybrid-normals.ts";
import { packTriangles } from "../src/hybrid-triangles.ts";

const vertices = 3 * 256;
const geometry = (count = vertices) => new T.BufferGeometry()
  .setAttribute("position", new T.BufferAttribute(new Float32Array(count * 3), 3));

test("packing respects Three attribute semantics and older hosts", () => {
  const device = { packRayTriangles() { throw Error("unsupported layout"); } } as unknown as GPUDevice;
  const data = new Uint32Array(256 * 4);
  const g = geometry();
  assert.equal(packTriangles({} as GPUDevice, g, data, 0), false);
  assert.equal(packTriangles(device, geometry(3), data, 0), false);
  assert.equal(packTriangles(device, geometry(vertices + 1), data, 0), false);
  assert.equal(packTriangles(device, g.setIndex([0,1,2]), data, 0), false);
  g.setIndex(null);
  const rgb = new T.BufferAttribute(new Float32Array(vertices * 3), 3, true);
  const rgba = new T.BufferAttribute(new Float32Array(vertices * 4), 4);
  const uv = new T.InterleavedBufferAttribute(new T.InterleavedBuffer(new Float32Array(vertices * 4), 4), 2, 0);
  assert.equal(packTriangles(device, g, data, 0, undefined, undefined, rgb), false);
  assert.equal(packTriangles(device, g, data, 0, undefined, undefined, rgba), false);
  assert.equal(packTriangles(device, g, data, 0, undefined, uv), false);
  g.getAttribute("position").getX = () => 42;
  assert.equal(packTriangles(device, g, data, 0), false);
});

test("packing splits large views at triangle boundaries and preserves offsets", () => {
  const limit = 1 << 18, count = limit + 1;
  const g = geometry(3 * count);
  const data = new Uint32Array(8 * count + 2);
  const uv = new T.Float32BufferAttribute(new Float32Array(6 * count), 2);
  const rgb = new T.BufferAttribute(new Float32Array(9 * count), 3);
  let calls = 0;
  const device = { packRayTriangles(p: Float32Array, n: undefined, st: Float32Array, c: Float32Array) {
    const size = calls === 0 ? limit : 1;
    assert.equal(p.byteOffset, calls * limit * 9 * 4);
    assert.equal(st.byteOffset, calls * limit * 6 * 4);
    assert.deepEqual([p.length, st.length, c.length], [9 * size, 6 * size, 9 * size]);
    assert.equal(n, undefined);
    return new Uint32Array(8 * size).fill(++calls);
  } } as unknown as GPUDevice;
  assert.ok(packTriangles(device, g, data, 1, undefined, uv, rgb));
  assert.equal(calls, 2);
  assert.deepEqual([data[0], data[1], data[8*limit], data[8*limit+1], data.at(-2), data.at(-1)], [0,1,1,2,2,0]);
});

test("a declined or incomplete packet falls back to a complete JS upload", () => {
  for (const packet of [null, new Uint32Array(1)]) {
    const g = geometry(), table = new HitNormals();
    let calls = 0;
    const result = new Uint32Array(4 * 256);
    const device = {
      packRayTriangles() { calls++; return packet; },
      queue: { writeBuffer(_: GPUBuffer, offset: number, src: Uint32Array, start: number, count: number) {
        result.set(src.subarray(start, start + count), offset / 4);
      } },
    } as unknown as GPUDevice;
    table.begin();
    table.add(g);
    table.buffer = { size: table.bytes } as GPUBuffer;
    assert.equal(table.upload(device), result.byteLength);
    assert.ok(result.every(word => word === (511 | 511 << 10 | 511 << 20)));
    table.begin();
    table.add(g);
    assert.equal(table.upload(device), 0);
    assert.equal(calls, 1);
  }
});
