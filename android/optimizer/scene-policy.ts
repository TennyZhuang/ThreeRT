// Portable scene policy. No game or device information is available here.
import { colorPlan, withColorOutput } from '../runtime/attachments.ts';
import { extractPassExposure } from '../runtime/exposure.ts';
import { displayTarget } from './target.ts';
import { BasicShadowMap } from 'three/src/constants.js';

export type Report = (event: Record<string, unknown>) => void;

// Renderer internals are versioned. Unknown nodes can hide a second pass,
// history reads, texture feedback or callbacks. Keep those pipelines intact.
const displayNodes = new Set([
  'OperatorNode',
  'MathNode',
  'SplitNode',
  'JoinNode',
  'ConvertNode',
  'ConstNode',
  'UniformNode',
  'UniformGroupNode',
  'VarNode',
  'RenderOutputNode',
  'ToneMappingNode',
  'ColorSpaceNode',
  'SetNode',
  'FlipNode',
  'BloomNode',
]);

export function traceColor(root: any) {
  const queue = [root],
    seen = new Set(),
    types = new Set<string>();
  let pass: any = null,
    color = false;
  while (queue.length) {
    const n = queue.pop();
    if (!n || seen.has(n)) continue;
    if (seen.size >= 2048) return { info: 'complex', pass: null };
    seen.add(n);
    types.add(n.type);
    if (
      n.isStorageBufferNode ||
      n.isComputeNode ||
      n.isDiscardNode ||
      n.isAssignNode ||
      n.isStorageTextureNode ||
      n.isAtomicNode ||
      n.previousTexture ||
      n.isViewportTextureNode
    )
      return { info: 'feedback', pass: null };
    const p = n.isPassNode ? n : n.passNode;
    if (p?.isPassNode) {
      if (
        n.uvNode ||
        n.levelNode ||
        n.gradNode ||
        n.biasNode ||
        n.offsetNode ||
        n.compareNode ||
        n.gatherNode ||
        n.depthNode
      )
        return { info: 'sample', pass: null };
      if ((pass && pass !== p) || p.scope !== 'color' || !p.scene?.isScene)
        return { info: 'multiple', pass: null };
      if (p === n || n.textureName === 'output' || (n.value && n.value === p._textures?.output)) color = true;
      else if (n.textureName !== 'emissive') return { info: 'auxiliary', pass: null };
      pass = p;
      continue;
    }
    if (!displayNodes.has(n.type) || typeof n.getChildren !== 'function')
      return { info: 'unknown', pass: null };
    if (p?.isNode) queue.push(p);
    if (n.isNode && typeof n.getChildren === 'function') for (const c of n.getChildren()) queue.push(c);
  }
  return { info: [...types].slice(0, 30).join('/'), pass: color ? pass : null };
}

export function eligible(p: any, r: any) {
  const mrt = p?._mrt;
  const primary = mrt?.outputNodes?.output;
  if (
    mrt &&
    (!mrt.isMRTNode ||
      !primary?.isPropertyNode ||
      primary.nodeType !== 'output' ||
      Object.keys(mrt.outputNodes).some((k) => k !== 'output' && k !== 'emissive'))
  )
    return false;
  return (
    !!r &&
    p?.isPassNode &&
    p.scope === 'color' &&
    p.scene?.isScene &&
    p.camera?.isCamera &&
    !p.camera.isArrayCamera &&
    !p._layers &&
    !p._scissor &&
    !p._viewport &&
    !p.contextNode &&
    !p.overrideMaterial &&
    !p.scene.overrideMaterial &&
    p.opaque !== false &&
    p.transparent !== false &&
    r.autoClear !== false &&
    !r.xr?.isPresenting &&
    !r.getOutputRenderTarget?.() &&
    !r.getRenderTarget?.() &&
    !r.getMRT?.() &&
    !p.camera.isStereoCamera &&
    !r.getScissorTest?.() &&
    (p._resolutionScale == null || p._resolutionScale === 1)
  );
}

// Install on the selected renderer only. Never walk all scenes in the host.
export function installSceneBudget(renderer: any, report: Report) {
  if (renderer.isWebGPURenderer && !renderer.hasInitialized?.()) renderer._samples = 0;
  const seen = new WeakSet();
  for (const key of ['render', 'compileAsync']) {
    const draw = renderer[key];
    if (typeof draw !== 'function') continue;
    renderer[key] = function (scene: any, camera: any, ...args: any[]) {
      if (
        scene?.isScene &&
        !seen.has(scene) &&
        camera?.isCamera &&
        !camera.isArrayCamera &&
        !scene.overrideMaterial &&
        displayTarget(this, this.getRenderTarget?.())
      ) {
        seen.add(scene);
        if (this.shadowMap) this.shadowMap.type = BasicShadowMap;
        let shadows = 0;
        scene.traverse((o: any) => {
          const shadow = o.isLight && o.shadow;
          if (!shadow || !o.castShadow || shadow.map || !shadow.mapSize?.set) return;
          const { x, y } = shadow.mapSize;
          const scale = 512 / Math.max(x, y);
          if (scale > 0 && scale < 1) {
            shadow.mapSize.set(Math.max(1, Math.round(x * scale)), Math.max(1, Math.round(y * scale)));
            shadows++;
          }
        });
        report({ budget: 'scene', shadows });
      }
      return draw.call(this, scene, camera, ...args);
    };
  }
}

export function installPipeline(node: any, report: Report) {
  const render = node.render;
  const renderer = node.renderer;
  let last = '';
  node.render = function (...args: any[]) {
    const r = this.renderer;
    if (r !== renderer || !r?.backend?.isWebGPUBackend) return render.apply(this, args);
    // The same root node can receive new inputs. Revalidate its bounded graph
    // and current material attachments even when its identity did not change.
    const { pass, info } = traceColor(this.outputNode);
    const plan = eligible(pass, r) ? colorPlan(pass, r) : 'pipeline';
    const selection = plan === 'project' ? 'color-projection' : plan === 'direct' ? 'inline' : 'full';
    if (last !== selection) {
      last = selection;
      report({ plan: selection, pipeline: info });
    }
    if (plan === 'pipeline') return render.apply(this, args);
    const exposure = r.toneMappingExposure,
      tone = r.toneMapping;
    const out = this.outputColorTransform === false ? extractPassExposure(this.outputNode, pass) : null;
    try {
      if (out) {
        r.toneMappingExposure = exposure * out.scale;
        if (!tone && out.toneMapping) r.toneMapping = out.toneMapping;
      }
      return withColorOutput(r, plan, () => r.render(pass.scene, pass.camera));
    } finally {
      r.toneMappingExposure = exposure;
      r.toneMapping = tone;
    }
  };
}
