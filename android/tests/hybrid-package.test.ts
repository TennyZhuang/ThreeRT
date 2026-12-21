import assert from "node:assert/strict";
import test from "node:test";
import { packageHybrid, readPackageHybrid } from "../catalog/hybrid-package.ts";
import { hybridLaunchOptions } from "../runtime/policy.ts";
import { rayTracingOptions } from "../../packages/three/src/hybrid-options.ts";
import { qualityProfiles } from "../../packages/three/src/hybrid-quality.ts";
import { hybridChoices } from "../../packages/three/src/hybrid-settings.ts";

test("format 1 can run with only the original hybrid object, without a preset vocabulary", () => {
  const game = packageHybrid({
    quality: "high", raySampling: "sobol", renderScale: 0.75, upscaler: "temporal",
    reflectionSamples: 4, diffuseBounces: 1, targetFps: 60, maxRenderPixels: 900000,
    shadowRayScale: 1, diffuseRayScale: 0.5, reflectionRayScale: 1,
  });
  assert.deepEqual(game.hybrid, {
    renderScale: 0.75, rayScale: 0.5, shadowSamples: 10, aoSamples: 0, diffuseSamples: 6,
    reflectionSamples: 4, reflectionBounces: 1, diffuseBounces: 1, maxTransparentLayers: 8,
    maxTransmissionCrossings: 8, upscaler: "auto", raySampling: "sobol",
  });
  assert.deepEqual(game.hybridV2, {
    targetFps: 60, maxRenderPixels: 900000, shadowRayScale: 1, diffuseRayScale: 0.5,
    reflectionRayScale: 1, upscaler: "temporal",
  });
  assert.deepEqual(readPackageHybrid({hybrid: game.hybrid}), game.hybrid);
  assert.deepEqual(readPackageHybrid(game), {...game.hybrid, ...game.hybridV2});
  assert.deepEqual(packageHybrid({effects: "world"}), {hybrid: {effects: "world"}});
});

test("the packaged and direct rendering paths agree for every preset and effect override", () => {
  for (const quality of Object.keys(qualityProfiles) as (keyof typeof qualityProfiles)[]) {
    const cases: Parameters<typeof packageHybrid>[0][] = [
      {}, {ambientOcclusion: false, aoSamples: 9}, {diffuseBounces: 2, ambientOcclusion: true},
      {diffuseBounces: 1, aoSamples: 0}, {diffuseBounces: 1, globalIllumination: true, reflections: true},
      {diffuseBounces: 1, globalIllumination: false, diffuseSamples: 3, reflections: false, reflectionSamples: 5},
      {diffuseSamples: 0, reflectionSamples: 0, upscaler: "temporal", targetFps: 60},
    ];
    for (const overrides of cases) {
      const settings = {quality, ...overrides};
      const portable = JSON.parse(JSON.stringify(packageHybrid(settings)));
      assert.equal("quality" in portable.hybrid, false);
      assert.deepEqual(rayTracingOptions(readPackageHybrid(portable)), rayTracingOptions(settings));
    }
  }
});

test("a newer player reads the original and transitional format-1 presets with their historical costs", () => {
  // Frozen outputs of the released 0.6.6 renderer. Do not derive these from today's profiles.
  for (const [name, costs] of Object.entries({
    performance: [4, 4, 1, 2, 1, 0.5, 0.5, 4, 4],
    balanced: [6, 8, 3, 4, 1, 0.5, 2/3, 4, 4],
    quality: [10, 12, 6, 8, 2, 1, 0.75, 8, 8],
    ultra: [16, 24, 12, 12, 2, 1, 1, 12, 8],
  })) {
    const x = rayTracingOptions(readPackageHybrid({hybrid: {quality: name}}));
    assert.deepEqual([x.shadowSamples, x.aoSamples, x.diffuseSamples, x.reflectionSamples,
      x.reflectionBounces, x.rayScale, x.renderScale, x.maxTransparentLayers, x.maxTransmissionCrossings], costs);
  }
  const v3 = readPackageHybrid({hybrid: {reflectionSamples: 4, quality: "performance", renderScale: 0.75, diffuseBounces: 1}});
  const resolved = rayTracingOptions(v3);
  assert.equal(resolved.renderScale, 0.75);
  assert.equal(resolved.reflectionSamples, 4);
  assert.equal(resolved.aoSamples, 0);
  const v4 = {quality: "high", targetFps: 60, reflectionSamples: 4};
  assert.deepEqual(readPackageHybrid({hybrid: v4}), v4);
});

test("unknown optional fields do not poison valid settings or smuggle in policy overrides", () => {
  const warnings: string[] = [];
  const game = {
    hybrid: JSON.parse('{"quality":"future","raySampling":"blue","renderScale":0.8,"reflections":false,"__proto__":{"effects":"marked"},"constructor":true}'),
    hybridV2: {targetFps: 0, rayScale: 1, reflectionRayScale: 0.5, upscaler: "future", quality: "ultra", enabled: true},
  };
  const options = hybridLaunchOptions({game}, warning => warnings.push(warning));
  assert.deepEqual(options, {
    effects: "world", quality: "low", raySampling: "sobol", renderScale: 0.8,
    reflectionRayScale: 0.5, reflections: false,
  });
  assert.equal(warnings.length, 9);
  assert.ok(warnings.some(w => w.includes("hybrid.quality")));
  assert.ok(warnings.some(w => w.includes("hybridV2.upscaler")));
  assert.equal(rayTracingOptions(options).reflectionSamples, 0);
  for (const raw of [null, 42, false, [], "quality"]) {
    assert.deepEqual(readPackageHybrid({hybrid: raw}), {});
    assert.deepEqual(readPackageHybrid({hybrid: {shadows: false}, hybridV2: raw}), {shadows: false});
  }
  for (const key of Object.keys(hybridChoices)) {
    assert.deepEqual(readPackageHybrid({hybrid: {[key]: "constructor"}}), {});
  }
  assert.deepEqual(readPackageHybrid({hybrid: {upscaler: "off"}, hybridV2: {upscaler: "future"}}), {upscaler: "off"});
});

test("legacy acceptance stops at the package reader and author errors still fail the build", () => {
  for (const quality of ["performance", "balanced", "quality", "unknown", "__proto__"]) {
    assert.throws(() => packageHybrid({quality}), /hybrid.quality/);
    assert.throws(() => rayTracingOptions({quality: quality as never}), /quality/);
  }
  assert.throws(() => packageHybrid({reflections: "yes"}), /hybrid.reflections/);
  assert.throws(() => packageHybrid({maxShadowLights: 12}), /hybrid.maxShadowLights/);
  assert.throws(() => packageHybrid({unknown: 1}), /unknown field/);
});
