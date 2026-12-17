import { strict as assert } from "node:assert";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";

// A JS-only update can run on either generation of the native pipeline API.
const script = buildSync({
  entryPoints: [join(import.meta.dirname, "../../../webgpu/js/webgpu.ts")],
  format: "iife", globalName: "bridge", bundle: true, write: false,
}).outputFiles[0].text;

for (const kind of ["Render", "Compute"]) {
  test(`create${kind}PipelineAsync preserves results on older native hosts`, { timeout: 3000 }, async () => {
    const native: Record<string, unknown> = {};
    const api = runInNewContext(script + "\nbridge", { __native: { gpu: native } });
    api.installWebGPU();
    const device = new api.GPUDevice(new Set(), {}, {});
    const method = `create${kind}PipelineAsync`;
    const desc = { label: "original" };

    native[method] = () => [17, null];
    const direct = await device[method](desc);
    assert.ok(direct instanceof api[`GPU${kind}Pipeline`]);
    assert.equal(direct._id, 17);

    native[method] = (_spec: string, done: (id: number, error: string | null) => void) => {
      queueMicrotask(() => done(23, null));
      return null;
    };
    const pending = device[method](desc);
    desc.label = "changed after submission";
    const callback = await pending;
    assert.equal(callback._id, 23);
    assert.equal(callback.label, "original");

    native[method] = (_spec: string, done: (id: number, error: string) => void) =>
      queueMicrotask(() => done(0, "invalid descriptor"));
    await assert.rejects(device[method](desc), { name: "GPUPipelineError", reason: "validation" });
    native[method] = () => { throw new Error("invalid type"); };
    await assert.rejects(device[method](desc), { name: "TypeError", message: "invalid type" });
  });
}
