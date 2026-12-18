import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three/webgpu";
import { float, vec4 } from "three/tsl";
import { rayTracingOptions } from "../src/hybrid.ts";
import { RadianceCache } from "../src/hybrid-radiance.ts";
import { MotionTable, TemporalFilter } from "../src/hybrid-temporal.ts";
import { visibilityWGSL } from "../src/hybrid-visibility.ts";

test("the radiance cache is explicit and does not override effect switches", () => {
  assert.equal(rayTracingOptions().radianceCache, undefined);
  const opts = rayTracingOptions({ radianceCache: true, globalIllumination: false });
  assert.equal(opts.radianceCache, true);
  assert.equal(opts.diffuseSamples, 0);
  assert.throws(() => rayTracingOptions({ radianceCache: "false" as never }), /radianceCache/);
});

test("cache support requires a free binding and space for the whole table", () => {
  const cache = new RadianceCache("// optional irradiance helpers");
  const bytes = 6 * 1024 * 1024;
  const limits = {
    maxStorageBuffersPerShaderStage: 8,
    maxBufferSize: bytes,
    maxStorageBufferBindingSize: bytes,
  } as GPUSupportedLimits;
  assert.equal(cache.blocker(3, true, 7, limits), null);
  assert.equal(cache.blocker(3, true, 8, limits), "storage-limit");
  for (const key of ["maxStorageBufferBindingSize", "maxBufferSize"] as const) {
    assert.equal(cache.blocker(3, true, 7, { ...limits, [key]: bytes - 1 }), "storage-limit");
  }
  assert.equal(cache.blocker(0, true, 7, limits), "no-diffuse");
  assert.equal(cache.blocker(3, false, 7, limits), "temporal-required");
  assert.equal(new RadianceCache().blocker(3, true, 7, limits), "native-library");
});

test("cache invalidation ignores camera motion, sampling phase and shader time", () => {
  const cache = new RadianceCache("// optional irradiance helpers");
  const params = new Float32Array(152);
  const env = new T.Texture();
  let clears = 0;
  const encoder = {
    clearBuffer() {
      clears++;
    },
  } as unknown as GPUCommandEncoder;
  assert.ok(cache.lightingChanged(params, env, false));
  cache.begin(encoder, 1);
  for (const i of [0, 31, 64, 71, 98, 112, 144]) params[i] = 2;
  assert.equal(cache.lightingChanged(params, env, false), false);
  cache.begin(encoder, 2);
  assert.equal(clears, 1);
  params[40] = 4;
  assert.ok(cache.lightingChanged(params, env, false));
  params[40] = 4.01;
  assert.equal(cache.lightingChanged(params, env, false), false);
  params[40] = 4.1;
  assert.ok(cache.lightingChanged(params, env, false));
  env.needsUpdate = true;
  assert.ok(cache.lightingChanged(params, env, false));
  assert.ok(cache.lightingChanged(params, null, false));
  assert.ok(cache.lightingChanged(params, null, true));
  cache.invalidate();
  assert.ok(cache.lightingChanged(params, null, false));
  cache.begin(encoder, 3);
  cache.begin(encoder, 1);
  assert.equal(clears, 3);
  env.dispose();
});

test("animated lighting rejects stale history while all four subpixels keep rotating", () => {
  const filter = new TemporalFilter(12);
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera();
  const params = new Float32Array(152);
  const prepare = (lights: T.Light[] = []) => filter.prepare(params, scene, camera, null, lights);
  const phases = new Set<number>();
  for (let i = 0; i < 4; i++) {
    filter.invalidateLighting();
    assert.equal(prepare(), 1);
    assert.equal(params[145], 0);
    assert.equal(params[31], i);
    phases.add(params[147]!);
  }
  assert.equal(phases.size, 4);
  assert.equal(prepare(), 2);
  assert.equal(params[145], 1);
  const sun = new T.DirectionalLight();
  assert.equal(prepare([sun]), 1);
  assert.equal(params[145], 0);
  assert.equal(params[31], 5);
  assert.equal(prepare(), 1);
  assert.equal(params[31], 6);
  sun.dispose();
  filter.reset();
  assert.equal(prepare(), 1);
  assert.equal(params[31], 0);
  assert.equal(params[147], 0);
  filter.dispose();
});

test("only a known zero camera response bypasses reflection samples", () => {
  const table = new MotionTable(true);
  const material = new T.MeshStandardNodeMaterial();
  const mesh = new T.Mesh(new T.PlaneGeometry(), material);
  function check(skip: boolean, roughness = 1, m: T.Material = material) {
    table.begin();
    const batch = table.register(mesh, 1, m);
    assert.equal(batch.roughness, roughness);
    assert.equal(batch.skipReflection, skip);
  }
  check(false);
  table.classifyReflections = true;
  check(true);
  // r187 assigns roughness before applying a custom output color.
  material.outputNode = vec4(1);
  check(true);
  material.outputNode = null;
  material.fragmentNode = vec4(1);
  check(false);
  material.fragmentNode = null;
  material.roughnessMap = new T.Texture();
  check(false);
  material.roughnessMap.dispose();
  material.roughnessMap = null;
  material.roughnessNode = float(0.15);
  check(false);
  material.roughnessNode = null;
  material.roughness = 0.06;
  check(false, 0.06);
  material.envMap = new T.Texture();
  check(false, 0.06);
  material.roughness = 2;
  check(false);
  const coat = new T.MeshPhysicalNodeMaterial();
  coat.clearcoatNode = float(0.5);
  check(false, 1, coat);
  coat.clearcoatNode = null;
  coat.clearcoat = 1;
  check(false, 1, coat);
  const basic = new T.MeshBasicMaterial();
  check(false, -1, basic);
  basic.dispose();
  table.dispose();
  mesh.geometry.dispose();
  material.envMap.dispose();
  material.dispose();
  coat.dispose();
});

test("cache decisions and secondary diagnostics run exactly once with either trace layout", () => {
  const options = {
    bounce: "// full lighting",
    temporal: true,
    sampling: "adaptive" as const,
    counters: { sampling: true },
  };
  const ordinary = visibilityWGSL("", options);
  assert.doesNotMatch(ordinary, /IrradianceCell|resolveIrradiance/);
  const cached = { ...options, radianceLibrary: "// optional irradiance helpers" };
  const combined = visibilityWGSL("", cached);
  const split = visibilityWGSL("", { ...cached, split: true });
  const direct = split.slice(split.indexOf("fn main("), split.indexOf("fn indirectLight("));
  assert.doesNotMatch(direct, /irradianceSlot|trainIrradiance/);
  const indirect = split.slice(split.indexOf("fn indirectLight("));
  assert.match(indirect, /irradianceSlot/);
  assert.ok(indirect.indexOf("counts.y = select") < indirect.indexOf("radiance = indirect("));
  assert.ok(indirect.indexOf("trainIrradiance(") < indirect.indexOf("mix(prior"));
  const diagnostics = (s: string) => s.match(/atomicAdd\(&rayCounts\[.*\);/g)?.sort();
  assert.deepEqual(diagnostics(combined), diagnostics(split));
  assert.equal(diagnostics(visibilityWGSL("", { ...cached, counters: undefined })), undefined);
});
