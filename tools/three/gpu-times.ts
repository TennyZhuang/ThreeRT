import { strict as assert } from "node:assert";

export interface DeviceSample {
  frame: number;
  ns: number | null;
  passes: { kind: string; ns: number | null; labels: string[] }[];
}

// Pass intervals may overlap or leave gaps. Never add them up to estimate
// a queue duration. An incomplete queue profile still fails validation.
export function deviceSamples(log: string, warmup: number, measured: number) {
  const passOnly = /^\[gpu-profile-mode\] passes\r?$/m.test(log);
  const points = Array.from(log.matchAll(/^\[gpu-profile\] (\{[^\n]+\})/gm),
    m => JSON.parse(m[1]) as DeviceSample);
  assert.equal(points.length, warmup + measured + 1, "incomplete GPU timestamp coverage");
  points.forEach((sample, i) => assert.equal(sample.frame, i, "out-of-order GPU sample"));
  const device = points.slice(warmup,-1);
  for (const { ns, passes } of device) {
    if (passOnly) {
      assert.equal(ns, null, "unexpected queue total in pass-only profile");
      assert.ok(passes.some(p => p.ns !== null && Number.isFinite(p.ns) && p.ns > 0), "missing GPU pass timestamps");
    } else {
      assert.ok(ns !== null && Number.isFinite(ns) && ns > 0, "invalid GPU queue duration");
    }
  }
  return { passOnly, device };
}
