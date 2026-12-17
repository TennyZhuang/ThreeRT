// Three r187 uses one per-object base influence and reads setMorphAt()
// from a texture only for count > 1. Supply a renderer-local mesh view
// for these two cases. Game objects, source attributes and weights stay
// untouched, including while compiling or when a user callback throws.
import * as T from "three/webgpu";
import { instanceMorphIssue } from "./hybrid-instance-vertices.ts";

type Attribute = T.BufferAttribute | T.InterleavedBufferAttribute;
type Channel = "position" | "normal" | "color";
type Base = { name:Channel; attribute?:Attribute; version?:number };
const relative = new WeakMap<T.BufferGeometry,{view:T.BufferGeometry; bases:Base[]; retire:()=>void}>();
const version = (a?:Attribute) => a instanceof T.InterleavedBufferAttribute ? a.data.version : a?.version;
const sources = new WeakMap<T.Object3D,T.InstancedMesh>();
export function motionSource(object:T.Object3D) { return sources.get(object) ?? object; }

function delta(target:Attribute, base?:Attribute) {
  const width = target.itemSize;
  const a = new T.Float32BufferAttribute(new Float32Array(width*target.count),width);
  for (let i=0;i<a.count;i++) {
    a.setXYZ(i,target.getX(i)-(base?.getX(i) ?? 1),target.getY(i)-(base?.getY(i) ?? 1),
      target.getZ(i)-(base?.getZ(i) ?? 1));
    if (width===4) a.setW(i,target.getW(i)-(base?.itemSize===4 ? base.getW(i) : 1));
  }
  return a;
}

function relativeGeometry(g:T.BufferGeometry) {
  const cached = relative.get(g);
  // Targets are immutable, but their base is not. Three caches a packed
  // morph texture by geometry identity, so a new difference needs a new view.
  if (cached?.bases.every(b=>b.attribute===g.getAttribute(b.name) &&
      b.version===version(b.attribute))) return cached.view;
  cached?.retire();
  const morphs:T.BufferGeometry["morphAttributes"] = {};
  const bases:Base[] = [];
  for (const name of ["position","normal","color"] as const) {
    const targets = g.morphAttributes[name];
    if (!targets) continue;
    const attribute = g.getAttribute(name);
    bases.push({name,attribute,version:version(attribute)});
    morphs[name] = targets.map(a => delta(a,attribute));
  }
  const listeners = {};
  let retiring = false;
  const view = new Proxy(g,{
    get(target,key,receiver) {
      // Retiring a cached view disposes its packed texture only. The
      // original attributes and index can still be in use by other draws.
      if (key==="_listeners") return listeners;
      if (retiring && key==="attributes") return {};
      if (retiring && key==="index") return null;
      if (key==="morphAttributes") return morphs;
      if (key==="morphTargetsRelative") return true;
      return Reflect.get(target,key,receiver);
    }
  });
  const dispose = () => {
    g.removeEventListener("dispose",dispose);
    relative.delete(g);
    view.dispatchEvent({type:"dispose"});
  };
  g.addEventListener("dispose",dispose);
  relative.set(g,{view,bases,retire() {
    retiring = true;
    try { dispose(); } finally { retiring = false; }
  }});
  return view;
}

class MorphView {
  readonly mesh: T.InstancedMesh;
  readonly geometry: T.BufferGeometry;
  readonly weights?: number[];
  private readonly colors?: T.InstancedBufferAttribute;
  readonly dispose?: () => void;
  private version = -1;
  private tintVersion = -1;
  private count = 0;
  private sourceColor?: T.InstancedBufferAttribute | null;
  readonly texture: T.DataTexture;

  constructor(o:T.InstancedMesh, geometry:T.BufferGeometry, single:boolean, tinted:boolean) {
    this.texture = o.morphTexture!;
    this.geometry = geometry;
    if (single) this.weights = new Array(this.texture.image.width-1);
    if (tinted) {
      const colors = this.colors = new T.InstancedBufferAttribute(new Float32Array(o.instanceMatrix.count*3),3);
      const dispose = this.dispose = () => {
        colors.dispose();
        o.removeEventListener("dispose",dispose);
      };
      o.addEventListener("dispose",dispose);
    }
    const before: T.InstancedMesh["onBeforeRender"] = (r,s,c,_g,m,group) =>
      o.onBeforeRender(r,s,c,o.geometry,m,group);
    const after: T.InstancedMesh["onAfterRender"] = (r,s,c,_g,m,group) =>
      o.onAfterRender(r,s,c,o.geometry,m,group);
    this.mesh = new Proxy(o,{
      get: (target,key,receiver) => {
        if (key==="geometry") return this.geometry;
        if (key==="onBeforeRender") return before;
        if (key==="onAfterRender") return after;
        if (key==="morphTargetInfluences" && single) return this.weights;
        if (key==="instanceColor" && this.colors) return this.colors;
        return Reflect.get(target,key,receiver);
      }
    });
    sources.set(this.mesh,o);
  }

  update(o:T.InstancedMesh) {
    const texture = this.texture;
    const {width} = texture.image;
    const data = texture.image.data as Float32Array;
    if (this.weights) {
      for (let i=0;i<this.weights.length;i++) this.weights[i] = data[i+1];
    }
    if (this.colors) {
      const tint = o.instanceColor!;
      if (this.count===o.count && this.version===texture.version && this.sourceColor===tint &&
          this.tintVersion===tint.version && tint.usage!==T.DynamicDrawUsage) return;
      // Color is tinted before the morph. With absolute targets the base
      // term is base*tint*(1-sum), so compensate for subtracting untinted
      // base from each target. This also preserves zero and negative weights.
      for (let i=0;i<o.count;i++) {
        let base = 1;
        for (let j=1;j<width;j++) base -= data[i*width+j];
        this.colors.setXYZ(i,1+(tint.getX(i)-1)*base,1+(tint.getY(i)-1)*base,1+(tint.getZ(i)-1)*base);
      }
      this.version = texture.version;
      this.sourceColor = tint;
      this.tintVersion = tint.version;
      this.count = o.count;
      this.colors.needsUpdate = true;
    }
  }
}

const views = Array.from({length:3},()=>new WeakMap<T.InstancedMesh,MorphView>());
export function morphView(o:T.InstancedMesh, material:T.Material) {
  if (!o.morphTexture || (o.count>1 && o.geometry.morphTargetsRelative) || instanceMorphIssue(o)) return o;
  const single = o.count===1;
  const tinted = !single && !!o.geometry.morphAttributes.color && !!o.instanceColor && material.vertexColors;
  const cache = views[single ? 0 : tinted ? 2 : 1];
  let view = cache.get(o);
  const geometry = single ? o.geometry : relativeGeometry(o.geometry);
  if (!view || view.geometry!==geometry || view.texture!==o.morphTexture) {
    view?.dispose?.();
    cache.set(o,view=new MorphView(o,geometry,single,tinted));
  }
  view.update(o);
  return view.mesh;
}

// Only needed on explicit compilation. Live renders select the view
// while submitting the existing draw list without another scene traversal.
export function needsMorphView(root:T.Object3D):boolean {
  if (!root.visible) return false;
  if (root instanceof T.InstancedMesh && root.morphTexture &&
      (root.count===1 || !root.geometry.morphTargetsRelative)) return true;
  return root.children.some(needsMorphView);
}

// StandardDrawingPipeline compiles via renderer.renderObject, ignoring the
// normal render-object hook. Scope the substitution to synchronous draw
// collection. No patched methods are kept while awaiting shader compilation.
export function compileMorphViews(renderer:T.WebGPURenderer, compile:()=>Promise<void>) {
  const draw = renderer.renderObject;
  if (!draw) return compile();
  const own = Object.hasOwn(renderer,"renderObject");
  renderer.renderObject = function(o,s,c,g,m,...rest) {
    const view = o instanceof T.InstancedMesh && o.morphTexture ? morphView(o,m) : o;
    draw.call(renderer,view,s,c,view===o ? g : (view as T.Mesh).geometry,m,...rest);
  };
  try { return compile(); }
  finally {
    if (own) renderer.renderObject=draw;
    else Reflect.deleteProperty(renderer,"renderObject");
  }
}
