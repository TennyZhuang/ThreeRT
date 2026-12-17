// Match the complete function graph emitted by the installed Three.js, not
// material names, shader lengths or layout alone. The numeric ids allocated
// to anonymous Fn helpers are local to each bundle.
export type NoiseLibrary = { perlin: string; worley: string };
declare const __THREERT_NOISE_LIBRARY__: NoiseLibrary;

export function functionGraph(root: any): string | undefined {
  const seen = new Set(), names = new Map<string, number>(), code: string[] = [];
  const pending = [root];
  let size = 0;
  while (pending.length) {
    const part = pending.pop();
    if (seen.has(part)) continue;
    if (seen.size >= 32 || typeof part?.code !== 'string' || !Array.isArray(part.includes) ||
        part.includes.length > 32 || (size += part.code.length) > 32768) return;
    seen.add(part);
    code.push(part.code.replace(/\bfn\d+\b/g, (id: string) => {
      if (!names.has(id)) names.set(id, names.size);
      return 'fn' + names.get(id);
    }));
    for (const child of part.includes) pending.push(child);
  }
  return JSON.stringify(code);
}

// Signed smooth value noise. Hash four lattice corners in parallel per
// plane. The smooth interpolation keeps adjacent cells and time continuous.
const perlin = `{
  let cell = vec3<u32>(vec3<i32>(floor(p)));
  let k = vec3<u32>(1597334677u, 3812015801u, 2798796415u);
  let seed = dot(cell, k);
  let q = vec4<u32>(seed) + vec4<u32>(0u, k.x, k.y, k.x + k.y);
  let r = q + vec4<u32>(k.z);
  let a = vec4<f32>(((q ^ (q >> vec4<u32>(16u))) * vec4<u32>(2246822519u)) >> vec4<u32>(8u));
  let b = vec4<f32>(((r ^ (r >> vec4<u32>(16u))) * vec4<u32>(2246822519u)) >> vec4<u32>(8u));
  let f = fract(p);
  let t = f * f * (vec3<f32>(3.0) - 2.0 * f);
  let v = mix(a, b, t.z);
  let w = mix(v.xy, v.zw, t.y);
  return (mix(w.x, w.y, t.x) * 5.96046448e-8 - 0.5) * 1.25;
}`;

// Cell-local approximation for small surface detail. Retain the control
// inputs, avoid a 3 x 3 x 3 search for every shaded pixel.
const worley = `{
  let q = fract(floor(position) * vec3<f32>(0.1031, 0.1030, 0.0973));
  let d = q + vec3<f32>(dot(q, q.yxz + vec3<f32>(33.33)));
  let j = fract((d.xxy + d.yzz) * d.zyx);
  let delta = fract(position) - vec3<f32>(0.5) - (j - vec3<f32>(0.5)) * jitter * 0.7;
  return select(length(delta), j.x, style == 1);
}`;

const substitutes = new WeakMap<object, any>();
const installed = new WeakSet<object>();

// Local to a single opaque display builder. Never change the cached Fn,
// vertex displacement, nested library definitions, shadows or offscreen
// passes. Three's shader/function caches are shared by the entire backend.
export function fastSurfaceNoise(builder: any, library: NoiseLibrary | undefined =
    typeof __THREERT_NOISE_LIBRARY__ === 'undefined' ? undefined : __THREERT_NOISE_LIBRARY__) {
  if (!library || typeof builder?.buildFunctionNode !== 'function' || installed.has(builder)) return;
  installed.add(builder);
  const build = builder.buildFunctionNode;
  builder.buildFunctionNode = function (shader: any) {
    const fn = build.call(this, shader);
    if (!fn || this.shaderStage !== 'fragment' || this.currentFunctionNode || shader?.layout?.type !== 'float' ||
        shader.layout.inputs?.[0]?.type !== 'vec3') return fn;
    if (substitutes.has(fn)) return substitutes.get(fn);
    const graph = functionGraph(fn);
    const body = graph && (graph === library.perlin ? perlin : graph === library.worley ? worley : null);
    if (!body) {
      substitutes.set(fn, fn);
      return fn;
    }
    const view = new fn.constructor();
    view.code = fn.code.slice(0, fn.code.indexOf('{')) + body;
    substitutes.set(fn, view);
    return view;
  };
}
