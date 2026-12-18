import { strict as assert } from "node:assert";
import { test } from "node:test";
import { deviceSamples } from "../gpu-times.ts";

const log = (queue: number | null, ticks: number | null = 20) =>
  [0,1,2,3].map(frame => "[gpu-profile] " + JSON.stringify({
    frame, ns: queue, passes: [{ kind: "compute", ns: ticks, labels: ["ThreeRT visibility"] }],
  })).join("\n");
const mode = "[gpu-profile-mode] passes\r\n";

test("pass-only profiles preserve individual timestamps and omit the queue duration", () => {
  const { device, passOnly } = deviceSamples(mode + log(null),1,2);
  assert.ok(passOnly);
  assert.deepEqual(device.map(s => [s.frame,s.ns,s.passes[0].ns]),[[1,null,20],[2,null,20]]);
  assert.throws(() => deviceSamples(mode + log(null,null),1,2),/missing GPU pass/);
  assert.throws(() => deviceSamples(mode + log(20),1,2),/unexpected queue/);
});

test("queue profiles still reject absent or incomplete samples", () => {
  const { device, passOnly } = deviceSamples(log(17),1,2);
  assert.ok(!passOnly);
  assert.deepEqual(device.map(s => s.ns),[17,17]);
  assert.throws(() => deviceSamples(log(null),1,2),/invalid GPU queue/);
  assert.throws(() => deviceSamples(log(0),1,2),/invalid GPU queue/);
  assert.throws(() => deviceSamples(log(12),1,3),/incomplete/);
  assert.throws(() => deviceSamples(log(12).replace('"frame":2','"frame":1'),1,2),/out-of-order/);
});
