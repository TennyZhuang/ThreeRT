import assert from "node:assert/strict";
import test from "node:test";
import { installConvolverFallback } from "../runtime/audio.ts";

test("the compatibility layer leaves existing audio implementations alone", () => {
  class Context {
    createGain() { throw Error("Unused"); }
    createConvolver() { return "native"; }
  }
  const native = Context.prototype.createConvolver;
  installConvolverFallback(Context as unknown as typeof AudioContext);
  assert.equal(Context.prototype.createConvolver, native);
  assert.equal(new Context().createConvolver(), "native");
});

test("a missing convolution effect uses a silent branch and leaves the dry gain alone", () => {
  class Context {
    createGain() { return { gain: { value: 1 } }; }
  }
  const ctor = Context as unknown as typeof AudioContext;
  installConvolverFallback(ctor);
  const fallback = ctor.prototype.createConvolver;
  installConvolverFallback(ctor);
  assert.equal(ctor.prototype.createConvolver, fallback);
  const context = new ctor();
  const dry = context.createGain();
  const wet = context.createConvolver();
  assert.equal(wet.buffer, null);
  assert.equal(wet.normalize, true);
  wet.normalize = false;
  assert.equal((wet as unknown as GainNode).gain.value, 0);
  assert.equal(dry.gain.value, 1);
});
