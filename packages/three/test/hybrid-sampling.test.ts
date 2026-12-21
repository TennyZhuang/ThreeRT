import assert from "node:assert/strict";
import { test } from "node:test";
import { planSampling, effectiveSampling } from "../src/hybrid-options.ts";
import { TemporalFilter } from "../src/hybrid-temporal.ts";

test("adaptive sampling only reads feedback with a built-in temporal filter", () => {
  const plain = planSampling({});
  assert.equal(plain.requested, "fixed");
  assert.equal(plain.filter, "spatial");
  assert.equal(plain.motion, false);
  assert.equal(plain.historyTextures, 0);

  for (const denoiser of ["off", "spatial", "oidn"] as const) {
    const plan = planSampling({ raySampling: "adaptive", denoiser, rayScale: 0.5, reflectionSamples: 2 });
    assert.equal(plan.resolve, true, "half-rate samples must expand even without denoising");
    assert.equal(plan.historyTextures, 0);
    assert.equal(plan.classifyReflections, false);
    assert.equal(effectiveSampling(plan.requested, plan.accumulate), "sobol");
  }
  assert.equal(planSampling({ denoiser: "off", rayScale: 1 }).resolve, false);
});

test("a joint provider can release ownership without rebuilding the pass", () => {
  const plan = planSampling({ denoiser: "dlss-rr", raySampling: "adaptive", reflectionSamples: 2 });
  assert.ok(plan.reconstruct && plan.motion && plan.validateColor && plan.classifyReflections);
  const filter = new TemporalFilter(12, plan.accumulate, plan.validateColor);
  for (const joint of [true, false, true]) {
    filter.joint = joint;
    assert.equal(effectiveSampling(plan.requested, filter.usesLightingHistory), joint ? "sobol" : "adaptive");
    for (const mode of ["fixed", "sobol"] as const)
      assert.equal(effectiveSampling(mode, filter.usesLightingHistory), mode);
  }
});

test("velocity is shared and HDR history is reserved only for active reflections", () => {
  const base = { raySampling: "adaptive", radianceCache: true, diffuseSamples: 2 } as const;
  assert.equal(planSampling(base).historyTextures, 1);
  const disabled = planSampling({ ...base, reflectionMode: "screen-first", reflectionSamples: 0 });
  assert.equal(disabled.historyTextures, 1);
  assert.equal(disabled.reconstruct, false);
  for (const reflectionMode of ["screen-first", "hit-reuse"] as const) {
    const active = planSampling({ ...base, reflectionMode, reflectionSamples: 1 });
    assert.equal(active.historyTextures, 2);
    assert.equal(active.reuseMode, reflectionMode);
    assert.equal(active.reconstruct, true);
    const guides = planSampling({ reflectionMode, reflectionSamples: 1, denoiser: "off" });
    assert.ok(guides.motion && guides.validateColor && !guides.accumulate);
  }
});

test("surface probes need diffuse paths and exclusive ownership of the lighting history", () => {
  const settings = { denoiser: "temporal", diffuseBounces: 2, diffuseSamples: 1 } as const;
  assert.ok(planSampling(settings).probes);
  assert.equal(planSampling({ ...settings, diffuseSamples: 0, irradianceProbes: true }).probes, false);
  for (const variant of [{ radianceCache: true }, { denoiser: "dlss-rr" }, { irradianceProbes: false }] as const) {
    const plan = planSampling({ ...settings, ...variant });
    assert.equal(plan.trackEmission, true);
    assert.equal(plan.probes, false);
  }
});
