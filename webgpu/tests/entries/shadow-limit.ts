// A scene can decide how many lamps to enable before any are drawn.
import * as T from "three/webgpu";

const renderer: T.WebGPURenderer & { getHybridShadowLimit?(): number } = new T.WebGPURenderer();
if (renderer.getHybridShadowLimit?.() !== 0) throw Error("query before renderer initialization");
await renderer.init();
const limit = renderer.getHybridShadowLimit?.();
console.log("entry shadow limit", limit);
renderer.dispose();
if (renderer.getHybridShadowLimit?.() !== 0) throw Error("shadow limit after disposal");

declare const __native: { sys: { exit(code: number): void } };
__native.sys.exit(0);
