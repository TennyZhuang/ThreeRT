// Compare bytes written by the native and JS paths in the same JS realm.
// Include offset views, mirrored and degenerate UVs, flat shading and HDR tint.
import * as T from "three/webgpu";
import { HitNormals } from "../../packages/three/src/hybrid-normals.ts";
import { HitCorners } from "../../packages/three/src/hybrid-surface.ts";

declare const __native: { sys: { exit(status: number): void } };

async function main() {
  const device = await (await navigator.gpu.requestAdapter())!.requestDevice() as GPUDevice & {
    packRayTriangles(p: Float32Array, n?: Float32Array, uv?: Float32Array, rgb?: Float32Array): Uint32Array | null;
  };
  const pack = device.packRayTriangles.bind(device);
  const geometry = new T.BufferGeometry();
  const vertices = 3 * 1024;
  let state = 1;
  function values(width: number) {
    const a = new Float32Array(vertices * width + 10).subarray(7, 7 + vertices * width);
    for (let i = 0; i < a.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      a[i] = (state / 4294967296 - 0.25) * 3;
    }
    return a;
  }
  const p = values(3), n = values(3), c = values(3), uv = values(2);
  p.fill(0, 0, 9);
  n.fill(0, 0, 3);
  uv.fill(0, 0, 6);
  uv.set([-0, 65504, -65504, 2 ** -24, -(2 ** -15), 2 ** -14], 6);
  c.set([0, 0.5, 1, -1, 4, 8, 0.25, 0.5, 1]);
  geometry.setAttribute("position", new T.BufferAttribute(p, 3));
  geometry.setAttribute("color", new T.BufferAttribute(c, 3));
  geometry.setAttribute("uv", new T.BufferAttribute(uv, 2));
  function rows(native: boolean) {
    const result: number[] = [];
    let calls = 0;
    const mock = {
      packRayTriangles: native ? (...args: Parameters<typeof pack>) => {
        const packet = pack(...args);
        if (!packet) throw new Error("unexpected native fallback");
        calls++;
        return packet;
      } : undefined,
      queue: { writeBuffer(_: GPUBuffer, offset: number, src: Uint32Array, start: number, count: number) {
        if (offset !== 0) throw new Error("unexpected offset");
        for (let i = 0; i < count; i++) result.push(src[start+i]);
      } },
    } as unknown as GPUDevice;
    for (let mode = 0; mode < 5; mode++) {
      const table = mode < 2 ? new HitNormals() : new HitCorners();
      table.begin();
      if (table instanceof HitNormals) {
        if (mode) geometry.setAttribute("normal", new T.BufferAttribute(n, 3));
        else geometry.deleteAttribute("normal");
        table.add(geometry);
      } else table.add(geometry, mode !== 2, mode !== 3);
      table.buffer = { size: table.bytes } as GPUBuffer;
      table.upload(mock);
    }
    if (native && calls !== 5) throw new Error("missing native call");
    return result;
  }
  const js = rows(false), native = rows(true);
  if (js.length !== 6 * 1024 * 4 || native.length !== js.length) throw new Error("table length");
  for (let i = 0; i < js.length; i++) {
    if (js[i] !== native[i]) throw new Error("word " + i + ": " + js[i] + " vs " + native[i]);
  }
  if (pack(p, n.subarray(3)) || pack(p.subarray(1)) || pack(p, n, uv, c)) throw Error("bad attribute lengths");
  uv[0] = Infinity;
  if (pack(p, undefined, uv)) throw Error("invalid UV");
  console.log("triangle packing exact", js.length);
  __native.sys.exit(0);
}

main().catch(e => { console.error(String(e), e.stack); __native.sys.exit(1); });
