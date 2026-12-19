/// <reference types="@webgpu/types" />
import type { Upscaler } from "./hybrid-reconstruction.ts";
import type { PipelineSource } from "./hybrid-pipelines.ts";
import { checkReflectionMode, type ReflectionMode } from "./hybrid-reflections.ts";
import { checkRaySampling, type RaySampling } from "./hybrid-sampling.ts";

export interface HybridOptions {
  /** Opt in to preparing hidden and offscreen node materials on first use of a view. */
  prewarm?: boolean;
  /** Amortized milliseconds per view for staging off-camera deformation
   * node builds. Defaults to 2 with prewarm enabled, otherwise 0. */
  materialWarmupMs?: number;
  /** Keep rendering during background compilation. Compatible surfaces
   * can still be traced. Explicit compileAsync waits for the full view. */
  backgroundCompile?: boolean;
  /** Trace shadows and AO separately from indirect light. By default this
   * applies when custom coverage and separate surface programs coexist. */
  splitVisibility?: boolean;
  /** Group secondary hits by material before shading. Automatically selected
   * for diverse, texture-heavy programs with mixed coverage. */
  materialBinning?: boolean;
  /** Total scratch budget in MiB per pass, including instance transforms.
   * Defaults to 64. Smaller budgets split the work or select inline tracing. */
  materialBinBudgetMiB?: number;
  /** Include depth-tested world effects or only those marked with threeRTEffect. */
  effects?: "marked" | "world";
  /** Collect a JSON-compatible report for the last main view. Off by default. */
  diagnostics?: boolean;
  /** Replace main-view surface colors with the coverage legend. Implies diagnostics. */
  debugView?: "coverage";
  /** Up to three castShadow directional, point or spot lights. */
  shadows?: boolean;
  /** Disk radius in world units for local lights, tangent of the angular radius for distant lights. */
  lightRadius?: number;
  shadowSamples?: number;
  /** Fixed preserves existing output. Sobol uses both sequence dimensions.
   * Adaptive uses temporal feedback within each configured sample ceiling. */
  raySampling?: RaySampling;
  /** Reuse world-space diffuse irradiance with the built-in temporal filter.
   * Stable receivers can use fewer diffuse samples, even with a fixed sequence. */
  radianceCache?: boolean;
  /** Diagnostic atomics, read explicitly using readSamplingCounters(). */
  samplingCounters?: boolean;
  /** World-space occlusion radius. Zero disables AO. */
  aoRadius?: number;
  aoSamples?: number;
  aoStrength?: number;
  /** Depth- and normal-aware spatial filtering, enabled by default. */
  denoise?: boolean;
  /** Temporal adds per-instance motion, disocclusion rejection and history clamping. */
  denoiser?: "off" | "spatial" | "temporal" | "auto" | "oidn" | "dlss-rr" | "metalfx-denoised";
  /** Reconstruct the HDR frame before post processing. Explicit OIDN is offline only. */
  upscaler?: Upscaler;
  /** Render resolution relative to display when using a reconstruction method. */
  renderScale?: number;
  /** Cap for temporal accumulation, 2 to 32 frames. */
  historyLength?: number;
  /** Trace at full or half width and height. The primary view stays full size.
   * Half resolution always uses the depth/normal-aware resolve. */
  rayScale?: 1 | 0.5;
  /** Optional one-bounce samples. Defaults to zero. */
  diffuseSamples?: number;
  reflectionSamples?: number;
  /** Use per-pixel material inputs for reflection rays when available.
   * Set false to use geometric normals and scalar roughness without the extra attachment. */
  reflectionGuide?: boolean;
  /** First specular segment. Both reuse paths fall back to hardware. */
  reflectionMode?: ReflectionMode;
  /** Enable diagnostic GPU atomics. Call readReflectionCounters() explicitly. */
  reflectionCounters?: boolean;
  /** Specular segments on smooth surfaces. Independent of clear sheets and glass. */
  reflectionBounces?: 1 | 2 | 3 | 4;
  /** Ordered transparent surfaces per path, 1 to 16. Defaults to four in a standalone pass. */
  maxTransparentLayers?: number;
  /** Refraction or internal reflection events per path, 1 to 16. */
  maxTransmissionCrossings?: number;
  /** Surface offset in world units. */
  normalBias?: number;
  /** Directional light visibility range. Also sets the legacy bounce limit unless overridden. */
  shadowDistance?: number;
  /** Maximum length of one reflected or indirect ray. With no explicit
   * distance, cover at least the finite far plane of the active camera. */
  secondaryDistance?: number;
}

export type RasterReason =
  | "disabled"
  | "ray-query-unavailable"
  | "native-library"
  | "multiple-render-targets"
  | "depth-mode"
  | "override-material"
  | "drawing-pipeline"
  | "scissor"
  | "render-hook"
  | "target"
  | "viewport"
  | "camera"
  | "no-geometry"
  | "no-effects"
  | "storage-limit"
  | "shadow-layers"
  | "pipeline-compiling"
  | "pipeline-error";

export interface HybridStats {
  /** How the visibility compute pipelines for this draw were obtained. */
  pipelineSource: PipelineSource | null;
  /** Separate direct and indirect phases, excluding subpasses within each. */
  visibilityPasses: 0 | 1 | 2;
  materialBinning: boolean;
  materialBinningReason: "inline" | "reflection-mode" | "counters" | "radiance-cache" | "media" | "dispersion" | "limits" | "budget" | null;
  materialBinTiles: number;
  materialBinBytes: number;
  active: boolean;
  /** Why the whole view used the regular draw. Partial material or mesh
   * coverage and reconstruction provider fallback have separate counters. */
  rasterReason: RasterReason | null;
  bounce: boolean;
  raySampling: RaySampling | null;
  /** True when the draw uses the world-space cache, including training on cold frames. */
  radianceCache: boolean;
  radianceCacheReason: "no-diffuse" | "temporal-required" | "native-library" | "storage-limit" | null;
  reflectionMode: ReflectionMode | null;
  /** Per-pixel camera material inputs in the existing normal prepass. */
  reflectionGuide: boolean;
  reflectionGuideReason: "attachment-limit" | "texture-limit" | null;
  /** A validated previous color view is available. Per-hit validation still applies. */
  reflectionHistory: boolean;
  /** Only populated for a requested color shortcut. The hardware path remains available. */
  reflectionHistoryReason: "medium" | "previous-medium" | "history-reset" | "missing-color" | null;
  lights: number;
  instances: number;
  skippedMeshes: number;
  /** Meshes visible to the camera but temporarily withheld from secondary rays during background compilation. */
  pendingMeshes: number;
  /** Surface programs still compiling while a compatible visibility pipeline runs. */
  pendingPrograms: number;
  /** All BLAS commands this frame, including refits. */
  blasBuilds: number;
  /** Full builds, including new geometries and changes to topology. */
  blasRebuilds: number;
  /** In-place updates of existing hierarchies. */
  blasRefits: number;
  /** Subset of full builds scheduled after a large change of shape. */
  blasQualityRebuilds: number;
  /** Meshes sampled asynchronously for deformation this frame. */
  blasSampled: number;
  /** Live geometries with no BLAS command, when reported by the runtime. */
  blasReused: number;
  /** Stable TLAS slots sent to the native backend this frame, including removals. */
  instanceUpdates: number;
  /** Live instances carried forward without rebuilding their world transforms. */
  reusedInstances: number;
  tlasBuilt: boolean;
  /** True for an in-place TLAS update, false for a full build or no work. */
  tlasRefit: boolean;
  triangles: number;
  materialGroups: number;
  maskedGroups: number;
  decalGroups: number;
  transparentGroups: number;
  coloredShadows: boolean;
  effectInstances: number;
  /** Number of billboard batches, particles placed on GPU and host bytes for placement this frame. */
  particleBatches: number;
  computedParticles: number;
  particleUploadBytes: number;
  /** Bytes of packed position data prepared for CPU-readable nonstandard geometry. */
  preparedVertexBytes: number;
  /** Vertices actually computed this frame. Unchanged inputs reuse the buffer. */
  deformedVertices: number;
  deformationUploadBytes: number;
  normalUploadBytes: number;
  materialUploadBytes: number;
  sampledTextures: number;
  cubeTextures: number;
  /** Direct 3D density or color fields, including GPU storage textures. */
  volumeTextures: number;
  packedTextures: number;
  textureCopies: number;
  skippedTextures: number;
  fallbackMaterials: number;
  partialMaterials: number;
  /** Number of distinct active secondary TSL programs and the records using them. */
  materialPrograms: number;
  programmedMaterials: number;
  /** Zero-vertex warmup submissions in the main color view this frame. */
  prewarmedDraws: number;
  /** Deformation stages prepared this frame and time spent building them. */
  prewarmedStages: number;
  materialWarmupMs: number;
  volumes: number;
  skippedVolumes: number;
  denoiser: Exclude<NonNullable<HybridOptions["denoiser"]>, "auto">;
  upscaler: Exclude<Upscaler, "auto"> | "dlss-rr" | "metalfx-denoised";
  reconstructionFallback: string | null;
  renderWidth: number;
  renderHeight: number;
  historyFrames: number;
  movingInstances: number;
  motionUploadBytes: number;
  rayWidth: number;
  rayHeight: number;
}

export function clamp(v: number, lo: number, hi: number) {
  if (!Number.isFinite(v)) throw new RangeError("Hybrid rendering requires finite settings");
  return Math.max(lo, Math.min(hi, v));
}

export const emptyStats = (): HybridStats => ({
  pipelineSource: null,
  visibilityPasses: 0,
  materialBinning: false,
  materialBinningReason: null,
  materialBinTiles: 0,
  materialBinBytes: 0,
  active: false,
  bounce: false,
  raySampling: null,
  radianceCache: false,
  radianceCacheReason: null,
  reflectionMode: null,
  reflectionGuide: false,
  reflectionGuideReason: null,
  reflectionHistory: false,
  reflectionHistoryReason: null,
  lights: 0,
  instances: 0,
  skippedMeshes: 0,
  pendingMeshes: 0,
  pendingPrograms: 0,
  upscaler: "off",
  rasterReason: null,
  reconstructionFallback: null,
  renderWidth: 0,
  renderHeight: 0,
  denoiser: "off",
  historyFrames: 0,
  movingInstances: 0,
  motionUploadBytes: 0,
  materialUploadBytes: 0,
  sampledTextures: 0,
  cubeTextures: 0,
  volumeTextures: 0,
  packedTextures: 0,
  textureCopies: 0,
  skippedTextures: 0,
  fallbackMaterials: 0,
  partialMaterials: 0,
  materialPrograms: 0,
  programmedMaterials: 0,
  prewarmedDraws: 0,
  prewarmedStages: 0,
  materialWarmupMs: 0,
  volumes: 0,
  skippedVolumes: 0,
  blasBuilds: 0,
  blasRebuilds: 0,
  blasRefits: 0,
  blasQualityRebuilds: 0,
  blasSampled: 0,
  blasReused: 0,
  instanceUpdates: 0,
  reusedInstances: 0,
  tlasBuilt: false,
  tlasRefit: false,
  triangles: 0,
  materialGroups: 0,
  maskedGroups: 0,
  decalGroups: 0,
  transparentGroups: 0,
  coloredShadows: false,
  effectInstances: 0,
  particleBatches: 0,
  computedParticles: 0,
  particleUploadBytes: 0,
  preparedVertexBytes: 0,
  deformedVertices: 0,
  deformationUploadBytes: 0,
  normalUploadBytes: 0,
  rayWidth: 0,
  rayHeight: 0,
});

export type RayTracingQuality = "performance" | "balanced" | "quality" | "ultra";

export interface RayTracingOptions extends HybridOptions {
  quality?: RayTracingQuality;
  ambientOcclusion?: boolean;
  reflections?: boolean;
  globalIllumination?: boolean;
}

export function checkHybridOptions(options: HybridOptions) {
  if (options.effects !== undefined && options.effects !== "marked" && options.effects !== "world")
    throw new RangeError("Unknown effect selection " + options.effects);
  for (const name of ["materialWarmupMs", "materialBinBudgetMiB"] as const) {
    const budget = options[name];
    if (budget !== undefined && (!Number.isFinite(budget) || budget < 0))
      throw new RangeError(name + " must be a finite nonnegative number");
  }
  checkReflectionMode(options.reflectionMode);
  checkRaySampling(options.raySampling);
  for (const name of ["radianceCache", "reflectionGuide", "materialBinning"] as const) {
    if (options[name] !== undefined && typeof options[name] !== "boolean")
      throw new TypeError(name + " must be a boolean");
  }
  for (const [name, max] of [
    ["reflectionBounces", 4],
    ["maxTransparentLayers", 16],
    ["maxTransmissionCrossings", 16],
  ] as const) {
    const n = options[name];
    if (n !== undefined && (!Number.isInteger(n) || n < 1 || n > max))
      throw new RangeError(name + " must be an integer from 1 to " + max);
  }
}

const profiles = {
  performance: [4, 4, 1, 2, 1, 0.5, 0.5],
  balanced: [6, 8, 3, 4, 1, 0.5, 2 / 3],
  quality: [10, 12, 6, 8, 2, 1, 0.75],
  ultra: [16, 24, 12, 12, 2, 1, 1],
} as const;

/** Resolve the same controls for an installed renderer, a standalone pass
 * or a bundled application. Explicit effect switches override sample counts. */
export function rayTracingOptions(options: RayTracingOptions = {}): HybridOptions {
  const { quality = "balanced", ambientOcclusion, reflections, globalIllumination, ...settings } = options;
  checkHybridOptions(options);
  if (!Object.hasOwn(profiles, quality)) throw new RangeError("Unknown ray tracing quality " + quality);
  const [shadowSamples, aoSamples, diffuseSamples, reflectionSamples, reflectionBounces, rayScale, renderScale] =
    profiles[quality];
  return {
    shadows: true,
    shadowSamples,
    rayScale,
    renderScale,
    reflectionBounces,
    maxTransparentLayers: quality === "ultra" ? 12 : quality === "quality" ? 8 : 4,
    maxTransmissionCrossings: quality === "quality" || quality === "ultra" ? 8 : 4,
    denoiser: options.denoise === false ? "off" : "auto",
    ...settings,
    aoSamples: ambientOcclusion === false ? 0 : (options.aoSamples ?? aoSamples),
    diffuseSamples: globalIllumination === false ? 0 : (options.diffuseSamples ?? diffuseSamples),
    reflectionSamples: reflections === false ? 0 : (options.reflectionSamples ?? reflectionSamples),
  };
}
