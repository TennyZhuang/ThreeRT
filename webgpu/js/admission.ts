import type { RendererId, ThreeRTRuntimeAPI } from "../../runtime/js/core/capabilities.ts";

// The native bridge only exports this API when ray queries were enabled on
// the actual wgpu device. Builds with an older shader library cannot use the pass.
export function supportsRayQueries(gpu?: { createRayScene?: unknown; rayLibrary?: string }) {
  return typeof gpu?.createRayScene === "function" && !!gpu.rayLibrary?.includes("fn clearcoat_ggx(");
}

type Pipeline = new () => object;
const slot = "threert.meshlet";

// Both the qualification host and the game bootstrap use the same real draw.
// Invalidate the previous result first. A late result cannot enable a replaced device.
export async function verifyMeshlet(rt: ThreeRTRuntimeAPI, id: RendererId, probe: () => Promise<Pipeline>) {
  const current = () => rt.resolveRenderer({ prefer: [id], fallback: "throw" }).plugin;
  const plugin = current();
  const features = plugin.descriptor.features.filter(f => f !== "meshlet");
  rt.extensions.unregister(slot);
  rt.registerRenderer({ ...plugin, descriptor: { ...plugin.descriptor, features } });
  const pending = current();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const DrawingPipeline = await Promise.race([
      probe(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("probe timed out")), 15000);
      }),
    ]);
    if (pending !== current()) throw new Error("renderer changed during probe");
    rt.registerRenderer({ ...pending, descriptor: { ...pending.descriptor, features: [...features, "meshlet"] } });
    const owner = current();
    rt.extensions.register({ id: slot, slot: "custom", targetRenderers: [id], hooks: () => {
      if (owner !== current()) throw new Error("Renderer changed, repeat Meshlet verification");
      return new DrawingPipeline();
    } });
  } catch (cause) {
    throw new Error("Meshlet unavailable: " + String(cause));
  } finally {
    clearTimeout(timer);
  }
}

// Only a qualified build opts into automatic installation. The app may already
// have assigned its own pipeline between construction and init().
export function installDrawingPipeline<T extends object>(renderer: { drawingPipeline: T }, standard: Function) {
  if (renderer.drawingPipeline.constructor !== standard) return;
  const rt = (globalThis as { ThreeRT?: ThreeRTRuntimeAPI }).ThreeRT;
  const makePipeline = rt?.extensions.get<() => T>(slot)?.hooks;
  if (makePipeline) renderer.drawingPipeline = makePipeline();
}
