import type {RayTracingOptions} from '../../packages/three/src/hybrid.ts';
import {readPackageHybrid, type PackageLighting} from '../catalog/hybrid-package.ts';
import type {DrawLimits} from './budget.ts';
import type {GpuQualityStep} from '../catalog/manifest.ts';

// The bridge derives this view from the validated manifest once per session.
// The active step changes without replacing or accumulating callbacks.
export interface GeometryBudget {
  ratio: number;
  tolerance: number;
  permissive?: boolean;
  minimumIndices?: number;
}

export interface GeometryPolicy {
  readonly level?: number;
  exclude?: (geometry: any) => boolean;
  budget?: (object: any, geometry: any) => GeometryBudget | undefined;
  /** Extra attributes known to be safe when retaining the original vertices. */
  indexedAttributes?: readonly string[];
}

export interface RenderPolicy {
  /** Capabilities determine which hooks can be installed. Read the current
   * step at use time so recovery and degradation follow the same ladder. */
  readonly levels?: readonly Readonly<GpuQualityStep>[];
  readonly current?: Readonly<GpuQualityStep>;
  drawLimits?: DrawLimits;
  geometry?: GeometryPolicy;
  directColor?: boolean;
  exposure?: number;
  shaderFastMath?: boolean;
  staticBatching?: boolean;
  shadowsOff?: boolean;
  stableShadows?: boolean;
  discardSamples?: boolean;
  rasterQuality?: 'standard' | 'performance';
}

// The page bundle is shared with desktop hosts. Mobile defaults cover
// partial launches before the device or project supplies individual fields.
export function hybridLaunchOptions(boot?: {desktop?: string; game?: PackageLighting}, warn?: (problem: string) => void): RayTracingOptions {
  const defaults: RayTracingOptions = boot?.desktop ? {} : {quality:'low', raySampling:'sobol'};
  return {effects:'world', ...defaults, ...readPackageHybrid(boot?.game, warn)};
}

const empty: RenderPolicy = Object.freeze({});
export function renderPolicy(boot: any): RenderPolicy {
  return boot?.renderPolicy ?? empty;
}

// Apply a declared multiplier once at the display boundary. Scene textures,
// probes and full postprocessing retain the publisher's exposure.
export function displayExposure(policy: RenderPolicy) {
  const scale = policy.exposure;
  return policy.directColor && typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : 1;
}

/** A subscriber may be the developer HUD or a workload owner. Subscriptions
 * have no side effects on the material path. Only reviewed shader reductions
 * apply to a declared ladder. Undeclared games use the hardware preset. */
export function approximateMaterials(boot:any) {
  const step=renderPolicy(boot).current;
  return step ? step.shaderFastMath===true : boot?.preset==='rapid'||boot?.preset==='mobile';
}

// A fixed renderer can select its permanent fast program at construction.
// A ladder installs display specialization on the active draw instead. An
// eager fast program would win registration and block the scoped one, then
// remain in force after a recovery to full rendering.
export function initialRasterQuality(boot:any,request?:'standard'|'performance') {
  const policy=renderPolicy(boot);
  if(boot?.adaptive&&policy.levels?.length)return 'standard';
  return request??policy.rasterQuality??'standard';
}

export function reducedAttributes(boot:any){
  const step=renderPolicy(boot).current;
  return approximateMaterials(boot)&&(!step||step.rasterQuality==='performance');
}
