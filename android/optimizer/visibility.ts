// This display-only path compacts plain opaque instance matrices without
// renumbering any instances whose IDs, custom attributes or callbacks are visible.
import { displayTarget } from './target.ts';
import { visibleInstances } from '../../raster/js/instances.ts';

export function compactable(o: any, g: any, m: any) {
  if (
    !o.isInstancedMesh ||
    o.count < 4 ||
    o.isBatchedMesh ||
    !o.frustumCulled ||
    o.morphTexture ||
    o.instanceColor ||
    o.instanceMatrix?.usage !== 35044 ||
    o.instanceMatrix?.count !== o.count ||
    o.occlusionTest ||
    o.morphTargetInfluences?.length ||
    o.customDepthMaterial ||
    o.customDistanceMaterial ||
    !Object.hasOwn(o.constructor.prototype, 'setMatrixAt') ||
    Object.hasOwn(o, 'onBeforeRender') ||
    Object.hasOwn(o, 'onAfterRender') ||
    g.isInstancedBufferGeometry ||
    g.indirect ||
    g.attributes.position?.itemSize !== 3 ||
    !m.isMaterial ||
    m.isShaderMaterial ||
    !m.depthWrite ||
    !m.depthTest ||
    m.transparent ||
    m.displacementMap ||
    m.alphaHash ||
    m.stencilWrite ||
    m.wireframe ||
    m.vertexNode ||
    m.positionNode ||
    m.fragmentNode ||
    Object.hasOwn(m, 'onBeforeRender') ||
    Object.hasOwn(m, 'onBeforeCompile')
  )
    return false;
  for (const k in g.attributes) {
    const a = g.attributes[k];
    if (
      a.isInstancedBufferAttribute ||
      a.isStorageBufferAttribute ||
      a.data?.isInstancedInterleavedBuffer ||
      (a.data ?? a).usage !== 35044
    )
      return false;
  }
  for (const key of Object.keys(m)) if (key.endsWith('Node') && m[key]?.isNode) return false;
  return true;
}

export function visibility(r: any) {
  if (!r.backend?.isWebGPUBackend || !r.drawingPipeline || !r._renderObjects) return;
  const stats = { instances: 0, culled: 0, instanceWrites: 0 };
  const view = visibleInstances(r, stats, compactable),
    base = r._renderObjects;
  let primary: any,
    active = false;
  const buffer: any[] = [];
  r._renderObjects = function (rows: any[], camera: any, scene: any, ...args: any[]) {
    const dst = this.getRenderTarget();
    if (
      active ||
      !scene?.isScene ||
      scene.overrideMaterial ||
      !camera?.isPerspectiveCamera ||
      camera.isArrayCamera ||
      this.getRenderObjectFunction?.() ||
      !displayTarget(this, dst) ||
      (primary && primary !== camera) ||
      this.xr?.isPresenting
    )
      return base.call(this, rows, camera, scene, ...args);
    primary = camera;
    active = true;
    const before = stats.instances;
    try {
      let changed = false;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const result = row.object?.isInstancedMesh ? view(row, camera, stats.instances === before) : row;
        if (!changed && result !== row) {
          for (let j = 0; j < i; j++) buffer.push(rows[j]);
          changed = true;
        }
        if (changed && result) buffer.push(result);
      }
      return base.call(this, changed ? buffer : rows, camera, scene, ...args);
    } finally {
      active = false;
      buffer.length = 0;
    }
  };
  return stats;
}
