// The portable API takes only the renderer and, optionally, its RenderPipeline.
// Boot data, device tiers, assets and catalog metadata stay in the host.
import { geometry, surface } from './appearance.ts';
import { visibility } from './visibility.ts';
import { installSceneBudget, installPipeline } from './scene-policy.ts';
import { lodStats } from '../runtime/lod.ts';

const installed = new WeakMap<object, Optimizer>();
const pipelines = new WeakSet<object>();
export interface Optimizer {
  readonly ready: Promise<void>;
  pipeline(node: unknown): boolean;
  stats(): Record<string, unknown>;
}

/** Opt in once before renderer.init(). Does not start a GPU or change the viewport. */
export function optimize(renderer: any): Optimizer | undefined {
  if (!renderer || typeof renderer.render !== 'function') return;
  const existing = installed.get(renderer);
  if (existing) return existing;
  const gpu =
    renderer.isWebGPURenderer && renderer.backend?.isWebGPUBackend && typeof renderer.init === 'function';
  const gl = renderer.isWebGLRenderer && typeof renderer.renderBufferDirect === 'function';
  if (!gpu && !gl) return;
  const state: Record<string, unknown> = {};
  const report = (fields: Record<string, unknown>) => {
    Object.assign(state, fields);
  };
  const materials = gpu ? surface(renderer) : undefined;
  const instances = gpu ? visibility(renderer) : undefined;
  const mesh = geometry(renderer);
  installSceneBudget(renderer, report);
  const optimizer: Optimizer = {
    // WebGPU hooks wait for the app's normal init. WebGL loads WASM in parallel.
    ready: mesh?.ready ?? Promise.resolve(),
    pipeline(node: any) {
      if (!gpu || !node?.isRenderPipeline || node.renderer !== renderer || typeof node.render !== 'function')
        return false;
      if (!pipelines.has(node)) {
        installPipeline(node, report);
        pipelines.add(node);
      }
      return true;
    },
    stats() {
      return { ...state, ...materials, ...instances, ...mesh?.stats, geometry: lodStats(renderer) };
    },
  };
  installed.set(renderer, optimizer);
  return optimizer;
}
