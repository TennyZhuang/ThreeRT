// Translate native build and command-line flags using the public quality profiles.
import { rayTracingOptions, type HybridOptions, type RayTracingOptions } from "@threert/three/hybrid";

export type LightingFlags = Pick<RayTracingOptions, "retainedPrepass" | "prewarm" | "effects" | "quality" | "radianceCache" | "raySampling" | "diffuseBounces" | "irradianceProbes" | "coverageRepair" | "maxShadowLights" | "reflectionSamples" | "reflectionBounces" | "maxTransparentLayers" | "maxTransmissionCrossings" | "reflectionMode" | "upscaler" | "denoiser" | "renderScale" | "targetFps" | "maxRenderPixels" | "shadowRayScale" | "diffuseRayScale" | "reflectionRayScale">;
declare const __THREERT_HYBRID_OPTIONS__: LightingFlags;
declare const __native: { sys: LightingFlags & {
  mode: string; balanced: number; live: number; interactive: number; samplingCounters?: number; reflectionCounters?: number; bounces?: 1 | 2 | 3 | 4;
} };

const defaults = typeof __THREERT_HYBRID_OPTIONS__ === "undefined" ? {} : __THREERT_HYBRID_OPTIONS__;

export const prewarm = !!defaults.prewarm;

// Communicate the preset to the window before the first frame. Subsequent
// Q/F7 changes replace that scale in either direction.
export function initializeRayScale() {
  const sys = __native.sys;
  const quality = sys.quality ?? defaults.quality;
  sys.raySampling ??= defaults.raySampling ?? ((sys.targetFps ?? defaults.targetFps) ? "adaptive" : "fixed");
  sys.reflectionMode ??= defaults.reflectionMode ?? "hardware";
  if (sys.interactive && quality && rayTracingOptions({ quality }).rayScale === 0.5) sys.balanced = 1;
}

export function lightingOptions(defaultsForView?: Pick<HybridOptions, "lightRadius" | "aoRadius">, bounces: 1 | 2 = 1): HybridOptions {
  const sys = __native.sys;
  const quality = sys.quality ?? defaults.quality;
  const mode = sys.mode;
  const targetFps = sys.targetFps ?? defaults.targetFps;
  const maxRenderPixels = sys.maxRenderPixels ?? defaults.maxRenderPixels;
  const raySampling = sys.raySampling ?? defaults.raySampling ?? (targetFps ? "adaptive" : undefined);
  const live = !!sys.live;
  const radianceCache = !!(sys.radianceCache ?? defaults.radianceCache);
  const full = mode === "hybrid" || (sys.interactive && (mode === "raster" || mode === "maps"));
  const preset = rayTracingOptions({
    quality: quality ?? (live ? "balanced" : "ultra"),
    maxShadowLights: sys.maxShadowLights ?? defaults.maxShadowLights,
    diffuseBounces: sys.diffuseBounces ?? defaults.diffuseBounces,
    irradianceProbes: sys.irradianceProbes ?? defaults.irradianceProbes,
    coverageRepair: sys.coverageRepair ?? defaults.coverageRepair,
    reflectionSamples: sys.reflectionSamples ?? defaults.reflectionSamples,
    globalIllumination: !!full || mode === "indirect",
    reflections: !!full || mode === "reflection",
  });
  return {
    ...preset, prewarm, effects: defaults.effects, retainedPrepass: defaults.retainedPrepass,
    raySampling,
    radianceCache,
    samplingCounters: !!sys.samplingCounters,
    reflectionMode: sys.reflectionMode ?? defaults.reflectionMode,
    reflectionCounters: !!sys.reflectionCounters,
    denoiser: sys.denoiser ?? defaults.denoiser ?? (quality || live || radianceCache || raySampling === "adaptive" ? "temporal" : "spatial"),
    upscaler: sys.upscaler ?? defaults.upscaler ?? (targetFps || maxRenderPixels ? "temporal" : "off"),
    targetFps, maxRenderPixels,
    renderScale: sys.renderScale ?? defaults.renderScale ?? (targetFps || maxRenderPixels ? 1 : quality ? preset.renderScale : 2/3),
    shadowRayScale: sys.shadowRayScale ?? defaults.shadowRayScale,
    diffuseRayScale: sys.diffuseRayScale ?? defaults.diffuseRayScale,
    reflectionRayScale: sys.reflectionRayScale ?? defaults.reflectionRayScale,
    rayScale: sys.balanced ? 0.5 : sys.interactive || !quality ? 1 : preset.rayScale,
    lightRadius: defaultsForView?.lightRadius, aoRadius: defaultsForView?.aoRadius,
    shadows: !!full || mode === "shadows" || mode === "visibility",
    aoSamples: full || mode === "ao" || mode === "visibility" ? preset.aoSamples : 0,
    reflectionBounces: sys.bounces ?? defaults.reflectionBounces ?? (quality ? preset.reflectionBounces : bounces),
    maxTransparentLayers: sys.maxTransparentLayers ?? defaults.maxTransparentLayers ?? preset.maxTransparentLayers,
    maxTransmissionCrossings: sys.maxTransmissionCrossings ?? defaults.maxTransmissionCrossings ?? preset.maxTransmissionCrossings,
  };
}
