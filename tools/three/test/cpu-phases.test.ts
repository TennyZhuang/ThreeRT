import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { hostPhases, summarizeHostPhases, type HostFrame } from "../cpu-phases.ts";

const sample: HostFrame = {
  frameNs: 20_000_000, turnNs: 18_000_000, callbackNs: 17_000_000,
  js: { nativeMs: 4, phases: { "primary.draw": 6, "probe.draw": 5, gather: 1 } },
};
test("exclusive phases partition callback, end of turn and explicit wait without double counting", () => {
  const phases = hostPhases(sample);
  assert.deepEqual(phases, { "primary.draw": 6, "probe.draw": 5, gather: 1,
    outside: 1, native: 4, endFrame: 1, waitIdle: 2 });
  assert.equal(Object.values(phases).reduce((a,b) => a+b),20);
});
test("staggered views contribute zero on absent frames; means and shares add up", () => {
  const report = summarizeHostPhases([sample, { ...sample, frameNs: 22_000_000,
    js: { nativeMs: 3, phases: { "primary.draw": 5, gather: 2 } } }])!;
  assert.equal(report.mean,21);
  assert.equal(report.data.reduce((v,d) => v+d.mean,0),report.mean);
  assert.ok(Math.abs(report.data.reduce((v,d) => v+d.pct,0)-100) < 1e-6);
  const probe = report.data.find(d => d.key === "probe.draw")!;
  assert.deepEqual([probe.mean,probe.p50,probe.p95],[2.5,0,5]);
  assert.equal(summarizeHostPhases([]),undefined);
  assert.equal(summarizeHostPhases([{ ...sample, js: {nativeMs: 2} }]),undefined);
});

test("profiling reports new TSL builds inside their draw and excludes native time", () => {
  let clock = 0;
  const gpu = { writeBuffer() { clock += 3; } };
  const sys = { now: () => clock } as {
    now(): number;
    profileRenderer(r: unknown): void;
    beginCpuSample(): void;
    takeCpuSample(): string;
  };
  const script = readFileSync(new URL("../../../webgpu/sample/src/cpu.js",import.meta.url),"utf8");
  runInNewContext(script, { __native:{gpu,sys} });
  const nodes = {
    _createNodeBuilder(_draw: object, _material: object) {
      return { build(ms: number) { clock += ms; gpu.writeBuffer(); return ms; } };
    },
  };
  const scene = { isScene: true };
  const renderer = {
    getRenderTarget: () => ({ texture:{} }),
    _nodes: nodes,
    render(_scene: object) { this._renderObjects([1,2]); },
    _renderObjects(items: number[]) {
      for (const id of items) {
        const builder = nodes._createNodeBuilder({object:{name:"Pane"}},{name:"Dye",id});
        assert.equal(builder.build(id),id);
      }
    },
  };
  sys.profileRenderer(renderer);
  sys.profileRenderer(renderer);
  renderer.render(scene);
  const point = JSON.parse(sys.takeCpuSample());
  assert.equal(point.nativeMs,6);
  assert.equal(point.phases["auxiliary.draw"],3);
  assert.deepEqual(point.nodeBuilds, { "auxiliary.draw": {
    count:2,ms:3,peakMs:2,object:"Pane",material:"Dye",materialId:2,
  } });
  sys.beginCpuSample();
  assert.deepEqual(JSON.parse(sys.takeCpuSample()).nodeBuilds,{});
});
