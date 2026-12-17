import {unpackTriples} from './geometry.ts';
import {reducedLighting} from './lighting-state.ts';
// Optional mobile detail preset for the Three r187 WebGPU backend. Retain the
// original geometry (including raycasts, bounds and animation) and swap only
// the index stream that Geometries supplies to the GPU. Shadows share it too.
import {renderPolicy, type GeometryBudget, type GeometryPolicy} from './policy.ts';

declare const __ANDROID_HOST__:boolean;
type Optimizer = typeof import('meshoptimizer/simplifier').MeshoptSimplifier;
type Index = typeof import('three/src/core/BufferAttribute.js').BufferAttribute;
type Stats = {
  ready: boolean; checked: number; reduced: number; sourceTriangles: number;
  triangles: number; bytes: number; buildMs: number; errors: number; invalidated: number;
  tier: 'lod' | 'mobile'; rebuilt: number; maxError: number;
  native?: boolean; cacheHits: number; message?: string;
};
let scratch=new Uint32Array(0);
const stats = new WeakMap<object, Stats>();
export function lodStats(renderer: any) {
  const data = stats.get(renderer);
  return data && {...data, buildMs: Math.round(data.buildMs)};
}

const version = (a: any) => a?.data?.version ?? a?.version;

// Color meshes can carry a second packed vertex channel (e.g. surface
// parameters or wind weights). Preserve it in the simplifier error metric.
// The exact same source vertices and shader attributes remain bound.
function packedChannel(g:any,renderer:any) {
  const a=g.attributes;
  if(g.index||!a.normal||a.color&&a.color.itemSize!==3||a.tangent||a.skinIndex||a.skinWeight||
     !reducedLighting(renderer))return;
  const extra=Object.keys(a).filter(k=>!['position','normal','color','uv'].includes(k));
  if(extra.length!==1)return;
  const attribute=a[extra[0]];
  if(attribute.itemSize>=1&&attribute.itemSize<=4&&attribute.array instanceof Float32Array&&
     !attribute.isInterleavedBufferAttribute&&!attribute.normalized)return attribute;
}

function eligible(g: any, mobile: boolean, indexedAttributes?: readonly string[], minimum?:number, extra?:any) {
  const p = g.attributes.position;
  const size = g.index?.count ?? p?.count;
  if (!p || p.itemSize !== 3 || p.count > 300000 || size > 600000 || size % 3 ||
      size < (minimum ?? (g.index ? (mobile ? 1440 : 2700) : (extra ? 1800 : mobile ? 10800 : 24000))) ||
      g.indirect || g.isInstancedBufferGeometry ||
      g.groups?.length || Object.keys(g.morphAttributes).length) return false;
  if (g.index && (g.index.usage !== 35044 || g.index.itemSize !== 1 ||
      !(g.index.array instanceof Uint32Array || g.index.array instanceof Uint16Array))) return false;
  for (const [name, a] of Object.entries<any>(g.attributes)) {
    if ((a.data ?? a).usage !== 35044 || !a.array || a.count !== p.count ||
        a.isInstancedBufferAttribute || a.isStorageBufferAttribute ||
        a!==extra && !/^(position|normal|tangent|color|uv|skinIndex|skinWeight)$/.test(name) &&
        !(g.index && indexedAttributes?.includes(name))) return false;
  }
  return true;
}

function reduce(opt: Optimizer|null, IndexAttribute: Index, g: any, instanced: boolean, mobile: boolean,
                budget?: GeometryBudget, extra?:any, preserved?:readonly string[]) {
  const {position: p, normal, uv, color, skinWeight, skinIndex} = g.attributes;
  const skin = skinWeight && skinIndex;
  if (!!skinWeight !== !!skinIndex || (skin && (skinWeight.itemSize !== 4 || skinIndex.itemSize !== 4))) return;
  const stream = unpackTriples(p);
  const pos = stream ?? new Float32Array(p.count * 3);
  if (!stream) {
    for (let i = 0, k = 0; i < p.count; i++) {
      pos[k++] = p.getX(i); pos[k++] = p.getY(i); pos[k++] = p.getZ(i);
    }
  }
  // The native parser validates every position, weight, index and channel.
  if (opt) for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) return;

  // Include normals, UVs and color in the collapse error. Encode joint weights
  // in eight buckets so changing joint IDs also penalizes a collapse. No new
  // vertex values are synthesized, including tangents and custom attributes.

  const weights: number[] = [];
  if (normal) weights.push(.005, .005, .005);
  // UV charts can be tiny adjacent islands in an atlas. A low geometric
  // error alone does not prevent a collapsed seam from sampling a neighbor.
  if (uv) weights.push(.2, .2);
  if (color) weights.push(.10, .10, .10);
  const channels:any[]=extra?[extra]:[];
  if (g.index && preserved) for (const key of preserved) {
    const attr=g.attributes[key];
    if (attr && !/^(position|normal|tangent|color|uv|skinIndex|skinWeight)$/.test(key))channels.push(attr);
  }
  for(const channel of channels){
    if(!Number.isInteger(channel.itemSize)||channel.itemSize<1||channel.itemSize>4||
       typeof channel.getX!=='function'||channel.isFloat16BufferAttribute)return;
    for(let j=0;j<channel.itemSize;j++)weights.push(.08);
  }
  if (skin) weights.push(...Array(8).fill(.03));
  if (!weights.length || weights.length>16) return;
  const norm = normal && weights.length===3 ? unpackTriples(normal) : undefined;
  const attr = norm ?? new Float32Array(p.count * weights.length);
  if (!norm) for (let i = 0, k = 0; i < p.count; i++) {
    if (normal) { attr[k++] = normal.getX(i); attr[k++] = normal.getY(i); attr[k++] = normal.getZ(i); }
    if (uv) { attr[k++] = uv.getX(i); attr[k++] = uv.getY(i); }
    if (color) { attr[k++] = color.getX(i); attr[k++] = color.getY(i); attr[k++] = color.getZ(i); }
    for(const channel of channels){
      attr[k++]=channel.getX(i);
      if(channel.itemSize>1)attr[k++]=channel.getY(i);
      if(channel.itemSize>2)attr[k++]=channel.getZ(i);
      if(channel.itemSize>3)attr[k++]=channel.getW(i);
    }
    if (skin) {
      for (let j = 0; j < 4; j++) attr[k + (skinIndex.getComponent(i, j) & 7)] += skinWeight.getComponent(i, j);
      k += 8;
    }
  }
  let indices = g.index?.array;
  if (!indices && (skin || g.attributes.tangent || color?.itemSize === 4)) return;
  // Meshoptimizer reports a normalized error against object-space extent
  // plus attribute penalties. Keep a tighter ceiling for deforming models.
  // Error limits take precedence over the requested count.
  // A one-percent object-space bound is roughly one pixel for a 100 px
  // subject. Keep material seams in the error metric even at the low tier.
  const [ratio, errorLimit] = budget ? [budget.ratio,budget.tolerance] : extra ? (instanced ? [.16,.035] : p.count>75000 ? [.075,.01] : [.15,.015]) : mobile
    ? skin ? [.35,.003] : instanced ? [.18,.015] : g.index ? [.24,.0035] : [.30,.004]
    : [skin ? .50 : .40, skin ? .002 : instanced ? .008 : .0025];
  const size=indices?.length ?? p.count;
  const target = Math.floor(size / 3 * ratio) * 3;
  const tolerance=uv?Math.min(errorLimit,.005):errorLimit;
  const permissive = !uv && (instanced || !indices || budget?.permissive);
  if (!opt) {
    // Keep the vertex ABI identical in both indexed and non-indexed draws.
    // The native simplifier also constructs the seam-preserving position map.
    const mode=skin ? 17 : permissive ? extra ? 32 : 33 : 1;
    if(scratch.length<size)scratch=new Uint32Array(size);
    const level=(globalThis as any).__native.simplify(pos,indices??null,attr,new Float32Array(weights),target,tolerance,mode,scratch);
    if(!level || !Number.isSafeInteger(level.count) || level.count < 3 || level.count > size * .85 || !(level.error <= tolerance)) return;
    const compact=p.count<65535 ? new Uint16Array(scratch.subarray(0,level.count)) : scratch.slice(0,level.count);
    return {index: new IndexAttribute(compact, 1), error:level.error, cached:level.cached};
  }
  // Browser visual regression harness. ThreeRT uses the C++ kernel above.
  if (indices) {
    for (let i = 0; i < indices.length; i++) if (indices[i] >= p.count) return;
  } else {
    indices = opt.generatePositionRemap(pos, 3);
    const stride = weights.length;
    for (let i = 0; i < indices.length; i++) {
      const j = indices[i];
      if (j === i) continue;
      for (let k = 0; k < stride; k++) {
        if (attr[i * stride + k] !== attr[j * stride + k]) { indices[i] = i; break; }
      }
    }
  }
  const flags:import('meshoptimizer/simplifier').Flags[]=skin ? ['LockBorder', 'Regularize'] :
    permissive ? extra ? ['Permissive'] : ['LockBorder', 'Permissive'] : ['LockBorder'];
  // As in the native path, welding a triangle soup leaves vertex gaps.
  if (!g.index) flags.push('Sparse');
  const [compact, error] = opt.simplifyWithAttributes(
    indices, pos, 3, attr, weights.length, weights, null, target, tolerance, flags,
  );
  if (compact.length < 3 || compact.length > indices.length * .85 || !(error <= tolerance)) return;
  return {index: new IndexAttribute(compact, 1), error};
}

// Other Three draw paths may have their index provider ready before
// renderer.init(). They share validation, cache lifetime and fallback.
export interface IndexSource {
  getIndex(ro: any): any;
  updateAttribute?(index: any, type: number): void;
  attributes: { delete(index: any): void };
}

function attach(renderer: any, opt: Optimizer|null, IndexAttribute: Index, data: Stats, report: () => void,
                policy?: GeometryPolicy, manager: IndexSource = renderer._geometries) {
  if (!manager?.getIndex) throw Error('Expected r187 WebGPU Geometries');
  const original = manager.getIndex;
  const mobile = data.tier === 'mobile';
  type Level = {index: any; position: any; iv: number; pv: number; reduced: any; reducedOnly:boolean; channels:[string,any,number][]};
  // Keep a single stream for meshes sharing a source at one level.
  // A reduced index (or a rejection) must not survive a change of budget.
  const cache = new WeakMap<object, Map<number, Level | null>>();
  // A newly added attribute can carry data that was absent from the error
  // metric. Check the full layout without allocating a key array per draw.
  function sameChannels(g: any, level: Level) {
    let count = 0;
    for (const key in g.attributes) if (key !== 'position') count++;
    if (count !== level.channels.length) return false;
    for (const [key, attribute, previous] of level.channels) {
      if (g.attributes[key] !== attribute || version(attribute) !== previous) return false;
    }
    return true;
  }
  function build(g: any, object: any, budget?:GeometryBudget): Level | null {
    const extra=packedChannel(g,renderer);
    if (!eligible(g, mobile, policy?.indexedAttributes, budget?.minimumIndices, extra)) return null;
    data.checked++;
    const start = performance.now();
    try {
      const result = reduce(opt, IndexAttribute, g, object.isInstancedMesh && object.count >= 4, mobile,
        budget, extra, policy?.indexedAttributes);
      if (!result) return null;
      const reduced = result.index;
      if ('cached' in result && result.cached) data.cacheHits++;
      data.maxError = Math.max(data.maxError, result.error);
      const {index, attributes: {position}} = g;
      const level:Level = {index, position, iv:version(index), pv:version(position), reduced, reducedOnly:!!extra,
        channels:Object.entries<any>(g.attributes).filter(([key])=>key!=='position').map(([key,a])=>[key,a,version(a)])};
      // A cached material path can skip updateAttributes on a later pass.
      // Prime the buffer on transitions. Three deduplicates by render call.
      manager.updateAttribute?.(reduced, 2); // r187 AttributeType.INDEX
      const dispose = () => {
        manager.attributes.delete(reduced);
        cache.delete(g);
        g.removeEventListener('dispose', dispose);
      };
      g.addEventListener('dispose', dispose);
      data.reduced++;
      data.sourceTriangles += (index?.count ?? position.count) / 3;
      data.triangles += reduced.count / 3;
      data.bytes += reduced.array.byteLength;
      return level;
    } catch (e) {
      data.errors++;
      data.message ??= String(e).slice(0, 160);
      return null;
    } finally {
      data.buildMs += performance.now() - start;
      report();
    }
  }
  manager.getIndex = function(ro: any) {
    const {geometry: g, material, object} = ro;
    if (!object?.isMesh || object.isBatchedMesh || material.wireframe || material.isShaderMaterial ||
        ro.group || g.drawRange.start !== 0 || g.drawRange.count < (g.index?.count ?? g.attributes.position?.count)) {
      return original.call(this, ro);
    }
    if (policy?.exclude?.(g)) return original.call(this, ro);
    const budget=policy?.budget?.(object,g);
    if (policy?.budget && !budget) return original.call(this,ro);
    const key=policy?.level ?? 0;
    let levels = cache.get(g);
    if (!levels) cache.set(g, levels=new Map());
    let level = levels.get(key);
    if (level === undefined) {
      level = build(g, object, budget);
      levels.set(key, level);
    }
    if (level === null) return original.call(this,ro);
    if(level.reducedOnly&&!reducedLighting(renderer))return original.call(this,ro);
    if (g.index === level.index && version(g.index) === level.iv &&
        g.attributes.position === level.position && version(level.position) === level.pv &&
        sameChannels(g, level)) return level.reduced;
    // Some skinned assets bake their bind pose after the first render. The
    // mobile tier allows exactly one rebuild on that first position update.
    // Streaming edits, further changes or new topology revert to the source.
    if (mobile && object.isSkinnedMesh && g.index === level.index && version(g.index) === level.iv &&
        g.attributes.position === level.position && level.pv === 0 && version(level.position) === 1) {
      const next = build(g, object, budget);
      levels.set(key, next);
      if (next) {
        data.rebuilt++;
        return next.reduced;
      }
    }
    levels.set(key, null);
    if (g.index) manager.updateAttribute?.(g.index, 2);
    data.invalidated++;
    report();
    return g.index;
  };
  data.ready = true;
  report();
}

export function installLOD(renderer: any, boot: any, source?: IndexSource) {
  const available=boot?.adaptive && renderPolicy(boot).levels?.some(step=>step.geometryLod);
  if ((!available && !['lod','mobile','rapid'].includes(boot?.preset)) || stats.has(renderer)) return;
  const data: Stats = {ready:false, checked:0, reduced:0, sourceTriangles:0, triangles:0, bytes:0,
    buildMs:0, cacheHits:0, errors:0, invalidated:0, rebuilt:0, maxError:0, tier:['mobile','rapid'].includes(boot.preset) ? 'mobile' : 'lod'};
  stats.set(renderer, data);
  let pending = false;
  function report() {
    if (!boot.diagnostic || pending) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      (globalThis as any).__androidPost?.(JSON.stringify({type:'diagnostic', lod:lodStats(renderer)}));
    }, 500);
  }
  const failure = (e: unknown) => {
    data.errors++;
    data.message = String(e).slice(0, 160);
    report();
  };
  // Never start a GPU device here. Wait for the guest's initialization and
  // keep the stock renderer available if WebAssembly is unsupported.
  data.native=typeof (globalThis as any).__native?.simplify==='function';
  const load = import('three/src/core/BufferAttribute.js')
    .then(async ({BufferAttribute}) => {
      if(data.native)return {opt:null, BufferAttribute};
      const opt=typeof __ANDROID_HOST__!=='undefined' && __ANDROID_HOST__
        ? null : (await import('meshoptimizer/simplifier')).MeshoptSimplifier;
      if(!opt)throw Error('Native mesh optimizer unavailable');
      if (!opt.supported) throw Error('WebAssembly unavailable');
      await opt.ready;
      return {opt, BufferAttribute};
    }).catch(failure);
  const install = async () => {
    const tools = await load;
    if (tools && !data.ready && !data.errors) {
      try { attach(renderer, tools.opt, tools.BufferAttribute, data, report, renderPolicy(boot).geometry, source); }
      catch (e) { failure(e); }
    }
  };
  if (source || renderer.hasInitialized?.()) return install();
  const init = renderer.init;
  renderer.init = async function(...args: any[]) {
    const result = await init.apply(this, args);
    await install();
    return result;
  };
}
