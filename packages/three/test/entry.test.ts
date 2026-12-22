import assert from "node:assert/strict";
import test from "node:test";
import { WebGPURenderer } from "three/webgpu";
import * as root from "../src/index.ts";
import * as path from "../src/path.ts";
import * as tsl from "../src/tsl.ts";
import * as hybrid from "../src/hybrid.ts";

test("@threert/three/path is the path tracer, and @threert/three exports the same", () => {
  assert.equal(typeof path.PathTracedRenderer, "function");
  assert.deepEqual(Object.keys(root).sort(), Object.keys(path).sort());
  assert.equal(root.PathTracedRenderer, path.PathTracedRenderer);
});

test("the path, TSL and hybrid entries export their own renderer constructors", () => {
  const renderers = (entry: object) => Object.keys(entry).filter(name => name.endsWith("Renderer")).sort();
  assert.deepEqual(renderers(path), ["PathTracedRenderer", "PathTracingRenderer"]);
  assert.deepEqual(renderers(tsl), ["PathTracedRenderer"]);
  assert.deepEqual(renderers(hybrid), ["HybridRenderer"]);
  assert.ok(tsl.PathTracedRenderer.prototype instanceof path.PathTracedRenderer);
  assert.ok(hybrid.HybridRenderer.prototype instanceof WebGPURenderer);
});

test("the path and hybrid aliases retain their respective implementations", () => {
  assert.equal(path.PathTracingRenderer, path.PathTracedRenderer);
  assert.equal(hybrid.enableRayTracing, hybrid.enableHybridRayTracing);
});
