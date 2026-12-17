import assert from "node:assert/strict";
import test from "node:test";
import * as root from "../src/index.ts";
import * as path from "../src/path.ts";
import * as tsl from "../src/tsl.ts";
import * as hybrid from "../src/hybrid.ts";

test("@threert/three/path is the path tracer, and @threert/three exports the same", () => {
  assert.equal(typeof path.PathTracedRenderer, "function");
  assert.deepEqual(Object.keys(root).sort(), Object.keys(path).sort());
  assert.equal(root.PathTracedRenderer, path.PathTracedRenderer);
});

test("only path tracing exports renderer constructors, including the TSL variant", () => {
  const renderers = (entry: object) => Object.keys(entry).filter(name => name.endsWith("Renderer")).sort();
  assert.deepEqual(renderers(path), ["PathTracedRenderer", "PathTracingRenderer"]);
  assert.deepEqual(renderers(tsl), ["PathTracedRenderer"]);
  assert.deepEqual(renderers(hybrid), []);
  assert.ok(tsl.PathTracedRenderer.prototype instanceof path.PathTracedRenderer);
});

test("the path and hybrid aliases retain their respective implementations", () => {
  assert.equal(path.PathTracingRenderer, path.PathTracedRenderer);
  assert.equal(hybrid.enableRayTracing, hybrid.enableHybridRayTracing);
});
