// Read capabilities from the guest renderer, including its own copy of TSL.
// Only the view used to compile the current material is modified.
import { displayTarget } from './target.ts';
import { fastSurfaceNoise } from '../runtime/materialx.ts';
import { simplifyBaseLayer, simplifyProceduralPhysical } from '../runtime/base-layer.ts';
import { installLOD } from '../runtime/lod.ts';
import { glDraw } from './gl.ts';
import { vertexPaint } from './color.ts';
import { vertexLights } from './lighting.ts';

export function diffuseCandidate(m: any) {
  return (
    !!m?.isMeshStandardNodeMaterial &&
    !m.isShadowPassMaterial &&
    !m.isMeshPhysicalNodeMaterial &&
    !m.envMap &&
    !m.metalnessNode &&
    !m.transmissionNode &&
    !m.lightsNode &&
    !m.backdropNode &&
    !m.transmission &&
    !m.vertexNode &&
    !m.fragmentNode &&
    !m.outputNode &&
    !m.depthNode &&
    !m.maskNode &&
    !m.transparent &&
    m.depthWrite !== false &&
    m.depthTest !== false &&
    !m.wireframe &&
    !m.alphaHash &&
    !m.alphaTest &&
    !m.alphaTestNode &&
    !m.opacityNode &&
    !m.alphaToCoverage &&
    !Object.hasOwn(m, 'setupLightingModel')
  );
}

function standardDiffuse(node: any, lambert: any, vertex: boolean, stats: any) {
  // Base meshes still respond to the original lights, fog, normal maps,
  // shadow lookups and irradiance. Gloss and the BRDF lookup are omitted.
  node.setupVariants = () => {};
  node.setupLightingModel = function (builder: any) {
    const model = lambert.setupLightingModel.call(this, builder);
    const indirect = model.indirect;
    model.indirect = function (b: any) {
      const c = b.context;
      if (c.iblIrradiance) c.irradiance.addAssign(c.iblIrradiance);
      return indirect.call(this, b);
    };
    if (vertex) vertexLights(model, this, stats);
    return model;
  };
}

export function surface(r: any, vertex = true, hybrid = true) {
  const lib = r.library,
    from = lib?.fromMaterial;
  if (!r.backend?.isWebGPUBackend || typeof from !== 'function') return;
  const lambert = lib.getMaterialNodeClass?.('MeshLambertMaterial')?.prototype;
  const stats = {
    surface: 0,
    diffuse: 0,
    procedural: 0,
    paint: 0,
    detail: 0,
    bands: [] as number[][],
    varying: 0,
    lights: 0,
  };
  lib.fromMaterial = function (m: any) {
    const source = from.call(this, m);
    if (!source?.setupOutput) return source;
    const destination = r.getRenderTarget?.();
    if (!r.backend?.isWebGPUBackend || m?.isShadowPassMaterial || !displayTarget(r, destination))
      return source;
    // One per material compilation, never a mutation of the editor's object.
    const local = Object.create(source);
    stats.surface++;
    if (lambert?.setupLightingModel && diffuseCandidate(source)) {
      standardDiffuse(local, lambert, vertex, stats);
      stats.diffuse++;
    }
    if (
      source.colorNode &&
      source.setup &&
      (source.isMeshStandardNodeMaterial || source.isMeshLambertNodeMaterial || source.isMeshToonNodeMaterial)
    ) {
      local.setup = function (builder: any) {
        const paint =
          vertex &&
          vertexPaint(
            this,
            builder.object,
            builder,
            hybrid,
            stats.bands.length < 24 ? stats.bands : undefined,
          );
        if (paint) stats.paint++;
        if (paint === 'split') stats.detail++;
        if (
          !this.transparent &&
          this.depthWrite &&
          this.depthTest &&
          !this.alphaHash &&
          !this.alphaTest &&
          !this.alphaTestNode &&
          !this.maskNode &&
          !this.fragmentNode &&
          !this.depthNode &&
          !this.outputNode &&
          !this.transmission &&
          !this.transmissionNode
        )
          fastSurfaceNoise(builder);
        if (simplifyProceduralPhysical(this, builder.object) || simplifyBaseLayer(this, builder.object))
          stats.procedural++;
        return source.setup.call(this, builder);
      };
    }
    return local;
  };
  return stats;
}

export function geometry(r: any, diffuse = true) {
  const gl = glDraw(r, diffuse);
  const source = gl?.source;
  if (!source && (!r.isWebGPURenderer || !r.backend?.isWebGPUBackend)) return;
  // Reuse the existing C++ / WASM simplifier with the same limits and
  // original index buffers for ray queries. Never simplify a partial group.
  const ready = installLOD(
    r,
    {
      preset: 'mobile',
      renderPolicy: {
        geometry: {
          budget(o: any, g: any) {
            if (
              !displayTarget(r, r.getRenderTarget?.()) ||
              !o?.isMesh ||
              o.isBatchedMesh ||
              g.isInstancedBufferGeometry ||
              o.morphTargetInfluences?.length
            )
              return;
            if (
              o.material?.wireframe ||
              o.material?.displacementMap ||
              o.material?.vertexNode ||
              o.material?.isShaderMaterial ||
              o.material?.transparent ||
              o.material?.alphaTestNode
            )
              return;
            if (o.isSkinnedMesh || g.attributes?.skinWeight) return { ratio: 0.38, tolerance: 0.003 };
            if (o.isInstancedMesh)
              return { ratio: 0.18, tolerance: 0.012, minimumIndices: 240, permissive: true };
            return { ratio: 0.24, tolerance: 0.006, permissive: true };
          },
        },
      },
    },
    source,
  );
  return { source, stats: gl?.stats, ready };
}
