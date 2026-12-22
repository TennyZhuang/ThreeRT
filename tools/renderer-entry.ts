import { join } from "node:path";
import type { RendererPreference } from "../runtime/js/core/capabilities.ts";
import { rendererPreference } from "../runtime/js/core/requirements.ts";

const source = (file: string) => JSON.stringify(join(import.meta.dirname, "..", file));

export function rendererCheck(preference: RendererPreference, backend: "webgpu" | "raster") {
  const pref = rendererPreference(preference);
  return checkSource(backend, JSON.stringify(pref), !!pref.requiredFeatures?.includes("meshlet"));
}

export function rendererEntry(entry: string, preference: RendererPreference, backend: "webgpu" | "raster") {
  return guardedEntry(entry, backend, rendererCheck(preference, backend));
}

// A hosted catalog already uses "renderer" to identify the source Web API.
export function catalogEntry(entry: string, preferences: RendererPreference[]) {
  const meshlet = preferences.some(p => p.requiredFeatures?.includes("meshlet"));
  return guardedEntry(entry, "raster", `
    const requirements = globalThis.__boot.game.rendererRequirements;
    if (requirements !== undefined) {
      const { rendererPreference } = await import(${source("runtime/js/core/requirements.ts")});
      ${checkSource("raster", "rendererPreference(requirements)", meshlet)}
    }
  `);
}

// Only link the diagnostic and meshoptimizer when a build actually needs them.
function checkSource(backend: "webgpu" | "raster", requirements: string, meshlet: boolean) {
  const probe = meshlet ? `
    if (pref.requiredFeatures?.includes("meshlet")) {
      const { verifyMeshlet } = await import(${source("webgpu/js/admission.ts")});
      const { probeMeshlet } = await import(${source("packages/three/src/meshlet-probe.ts")});
      await verifyMeshlet(rt, "${backend}", probeMeshlet);
    }
  ` : "";
  return `
    const rt = globalThis.ThreeRT;
    if (!rt) throw new Error("This game requires a ThreeRT capability provider");
    const pref = ${requirements};
    ${probe}
    const choice = rt.resolveRenderer(pref);
    if (choice.descriptor.id !== "${backend}") throw new Error("Incompatible renderer for this game bundle");
  `;
}

// A static game import would evaluate the entire game graph before the check.
function guardedEntry(entry: string, backend: "webgpu" | "raster", check: string) {
  const start = `${check}\nawait import(${JSON.stringify(entry)});`;
  // Desktop awaits _run() and reports rejection to the native host.
  // Mobile loads a classic script and surfaces startup failures on its error card.
  return backend === "webgpu" ? start : `
    (async () => { ${start} })().catch(error => {
      if (globalThis.__androidPost) globalThis.__androidPost(JSON.stringify({type:"error",message:String(error)}));
      else throw error;
    });
  `;
}
