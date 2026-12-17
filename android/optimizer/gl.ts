// WebGLRenderer passes the geometry and material directly to a draw.
// Change only those arguments. The scene, bounds, hooks and raycasts see
// the original geometry and material. WebGLBindingStates checks the index
// identity before binding the element buffer, even on a cached VAO.
import { displayTarget } from './target.ts';
import type { IndexSource } from '../runtime/lod.ts';

function candidate(m: any) {
  return (
    m?.isMeshStandardMaterial &&
    !m.isMeshPhysicalMaterial &&
    !m.transparent &&
    !m.wireframe &&
    m.depthTest &&
    m.depthWrite &&
    !m.envMap &&
    !m.alphaHash &&
    !m.transmission &&
    !Object.hasOwn(m, 'onBeforeCompile') &&
    !Object.hasOwn(m, 'customProgramCacheKey') &&
    Object.keys(m.defines ?? {}).every((k) => k === 'STANDARD')
  );
}
function diffuseView(source: any) {
  // Use inherited uniform values, including subsequent property changes.
  // Keep the WebGL program release listener on the view, never the original.
  const local = Object.create(source, {
    type: { value: 'MeshLambertMaterial' },
    isMeshLambertMaterial: { value: true },
    isMeshStandardMaterial: { value: false },
    defines: { value: {} },
    combine: { value: 0 },
    reflectivity: { value: 1 },
    refractionRatio: { value: 0.98 },
    _listeners: { value: {}, writable: true },
  });
  return local;
}

export function glDraw(r: any, diffuse: boolean) {
  if (!r.isWebGLRenderer || typeof r.renderBufferDirect !== 'function') return;
  const draw = r.renderBufferDirect,
    surfaces = new WeakMap(),
    views = new WeakMap();
  const stats = { glDiffuse: 0, glViews: 0 };
  const source: IndexSource = {
    getIndex: ({ geometry }) => geometry.index,
    attributes: {
      delete(a) {
        views.delete(a);
      },
    },
  };
  r.renderBufferDirect = function (camera: any, scene: any, g: any, m: any, object: any, group: any) {
    if (object?.isMesh && g?.attributes?.position && !object.isBatchedMesh && !scene?.overrideMaterial) {
      const index = source.getIndex({ geometry: g, material: m, object, group });
      if (index && index !== g.index) {
        let view = views.get(index);
        if (!view) {
          view = Object.create(g, { index: { value: index } });
          views.set(index, view);
          stats.glViews++;
        }
        g = view;
      }
      if (diffuse && displayTarget(this, this.getRenderTarget()) && candidate(m)) {
        let view = surfaces.get(m);
        if (!view) {
          view = diffuseView(m);
          surfaces.set(m, view);
          const original = m;
          const release = () => {
            surfaces.delete(original);
            original.removeEventListener('dispose', release);
            view.dispose();
          };
          original.addEventListener('dispose', release);
          stats.glDiffuse++;
        }
        m = view;
      }
    }
    return draw.call(this, camera, scene, g, m, object, group);
  };
  return { source, stats };
}
