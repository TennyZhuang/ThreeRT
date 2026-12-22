import assert from "node:assert/strict";
import { test } from "node:test";
import { createThreeRTRuntime, type RendererDescriptor } from "../../../runtime/js/core/capabilities.ts";
import { compatibleGames, type GameBuild } from "../../../runtime/js/core/delivery.ts";
import { verifyMeshlet } from "../../../webgpu/js/admission.ts";

const gpu: RendererDescriptor = { id: "webgpu", installed: true, paradigm: "raster", priority: 80, features: ["compute", "meshlet"] };
const target = { platform: "windows", runtime: "native-r188-x64" } as const;
const device = { ...target, expiresAt: 100, renderers: [gpu] };
const high: GameBuild = { ...target, id: "com.example.demo", version: "1", build: 2, backend: "webgpu",
  format: "zip", sha256: "a".repeat(64), renderer: { requiredFeatures: ["meshlet", "hw-rt"], fallback: "best" } };
const base = { ...high, renderer: {}, sha256: "b".repeat(64) };
const catalog = [high, base];

test("select only a compatible artifact, never pool renderers or use stale data", () => {
  const other = { ...gpu, id: "path", features: ["hw-rt"] };
  const both = { ...gpu, features: ["hw-rt", "meshlet"] };
  for (const renderers of [[gpu], [gpu, other], [gpu, { ...both, id: "alt" }]]) {
    assert.deepEqual(compatibleGames(catalog, { ...device, renderers }, 1), [base]);
    assert.deepEqual(compatibleGames([high], { ...device, renderers }, 1), []);
  }
  assert.deepEqual(compatibleGames(catalog, { ...device, renderers: [both] }, 1), [high]);
  assert.deepEqual(compatibleGames(catalog, { ...device, renderers: [{ ...both, installed: false }] }, 1), []);
  assert.deepEqual(compatibleGames(catalog, device, 100), []);
  assert.deepEqual(compatibleGames(catalog, null, 1), []);
  assert.deepEqual(compatibleGames(catalog, { ...device, runtime: "old" }, 1), []);
  assert.deepEqual(compatibleGames(catalog, { ...device, platform: "linux" }, 1), []);
  for (const [platform, backend] of [["ps3", "rsx"], ["vita", "gxm"]] as const) {
    const host = { ...device, platform, renderers: [{ ...gpu, id: backend, features: [] }] };
    const consoleBuild = { ...base, platform, backend };
    assert.deepEqual(compatibleGames([...catalog, consoleBuild], host, 1), [consoleBuild]);
    assert.deepEqual(compatibleGames([{ ...high, platform, backend }], host, 1), []);
  }
});

test("malformed renderer fields, duplicated devices and ambiguous catalog entries fail closed", () => {
  for (const renderer of [null, undefined, { requireFeatures: ["meshlet"] }, { requiredFeatures: "meshlet" }]) {
    assert.throws(() => compatibleGames([{ ...high, renderer }], device, 1), /renderer/);
  }
  for (const renderers of [[gpu, gpu], [{ ...gpu, features: "meshlet" }], [{ ...gpu, installed: 1 }]]) {
    assert.throws(() => compatibleGames(catalog, { ...device, renderers }, 1), /profile/);
  }
  assert.throws(() => compatibleGames([{ ...high, sha256: "../other" }], device, 1), /build/);
});

test("a new probe invalidates stale support and cannot qualify a replacement backend", async () => {
  const rt = createThreeRTRuntime("windows");
  const install = () => rt.registerRenderer({ descriptor: { ...gpu, features: ["compute"] }, create() {} });
  const required = () => rt.resolveRenderer({ requiredFeatures: ["meshlet"] });
  install();
  class Pipeline {}
  await verifyMeshlet(rt, "webgpu", async () => Pipeline);
  assert.equal(required().descriptor.id, "webgpu");
  const makePipeline = rt.extensions.get<() => object>("threert.meshlet")!.hooks;
  assert.ok(makePipeline() instanceof Pipeline);
  install();
  assert.throws(makePipeline, /changed/);
  await assert.rejects(verifyMeshlet(rt, "webgpu", async () => { throw Error("blocked"); }), /blocked/);
  assert.throws(required, /meshlet/);
  assert.equal(rt.extensions.get("threert.meshlet"), undefined);
  await assert.rejects(verifyMeshlet(rt, "webgpu", async () => { install(); return Pipeline; }), /changed/);
  assert.throws(required, /meshlet/);
  assert.equal(rt.resolveRenderer({ requiredFeatures: ["compute"] }).descriptor.id, "webgpu");
});
