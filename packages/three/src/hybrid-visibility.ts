// WGSL for ThreeRT's native WebGPU ray-query extension. This is a visibility
// pass, not a second lighting model. RGB holds one shadow factor per light;
// alpha attenuates indirect light. Three.js still evaluates the material.
import { decodeNormal, reflectionGuide } from "./hybrid-guide.ts";
import { mediaFields } from "./hybrid-media.ts";
import { shadowQuery, traceQuery } from "./hybrid-alpha.ts";
import { irradianceTrace, radianceWGSL } from "./hybrid-radiance.ts";
import { counterWGSL, type RayProbe } from "./hybrid-counters.ts";
import { samplingWGSL, type RaySampling } from "./hybrid-sampling.ts";
import { decodeMotion, temporalWGSL } from "./hybrid-temporal.ts";
import type { ReflectionMode } from "./hybrid-reflections.ts";

export interface VisibilityOptions {
  bounce?: string;
  coverage?: string;
  temporal?: boolean;
  half?: boolean;
  reflection?: ReflectionMode;
  sampling?: RaySampling;
  radianceLibrary?: string;
  counters?: Pick<RayProbe, "sampling">;
  colored?: boolean;
  tinted?: boolean;
  origins?: boolean;
  deformed?: boolean;
  guide?: boolean;
  split?: boolean;
  materialBinning?: boolean;
}

// The temporal path decodes a unit vector from the motion attachment.
// Raw normals also need normalization after the half-float round trip.
// Cleared pixels may contain zero before the caller tests depth.
const rawReceiver = /* wgsl */ `
fn receiver(p: vec2i) -> vec4f {
  let m = textureLoad(normals, p, 0);
  let n = m.xyz * inverseSqrt(max(dot(m.xyz, m.xyz), 1e-8));
  return vec4f(n, m.w);
}
`;

export function visibilityWGSL(library: string, options: VisibilityOptions = {}) {
  const {
    bounce = "", coverage = "", half, temporal, reflection = "hardware", sampling = "fixed",
    counters, colored = false, tinted = colored, origins, deformed, split,
  } = options;
  const guide = !!options.guide && !!bounce;
  const reuse = reflection !== "hardware";
  const sampler = samplingWGSL(sampling, !!counters?.sampling);
  const cache = options.radianceLibrary && bounce && temporal
    ? irradianceTrace(sampler.adaptive, !!counters?.sampling)
    : undefined;
  // Keep the ordinary counters in main. With the cache, only the indirect
  // entry knows how many secondary samples were actually scheduled.
  const trace = (entry: "main" | "indirectLight" | "traceHits") => {
    const direct = entry === "main";
    const enqueue = entry === "traceHits";
    const tiled = options.materialBinning && !direct;
    const indirect = !!bounce && (!split || !direct);
    return /* wgsl */ `@compute @workgroup_size(8, 8)
fn ${entry}(@builtin(global_invocation_id) ${tiled ? "local" : "id"}: vec3u) {
  ${tiled ? `if (any(local.xy >= rayTile.zw)) { return; }
  let id = local + vec3u(rayTile.xy,0u);` : ""}
  let size = textureDimensions(depth);
  if (any(id.xy >= textureDimensions(${direct ? "visibility" : "diffuseOut"}))) { return; }
  let pixel = sourcePixel(vec2i(id.xy), size);
  let z = textureLoad(depth, pixel, 0);
  let material = receiver(pixel);
  ${direct ? "var result = vec4f(1.0);" : ""}
  ${indirect ? "var radiance: mat2x4f;" : ""}
  if (z < 1.0 && material.w >= 0.0) {
    let world = unproject(pixel, size, z);
    let pos = world.xyz;
    let normal = normalize(material.xyz);
    let origin = pos + normal * params.settings.x;
    let phase = 6.2831853 * fract(params.history.x + 52.982 * fract(dot(vec2f(pixel), vec2f(0.06711056, 0.00583715))));
    ${direct && origins ? "let delta = textureLoad(shadowDelta,pixel,0).xyz;" : ""}
    ${direct ? sampler.budgets : samplingWGSL(sampling, false).budgets}${direct && !cache ? sampler.indirect : ""}
${direct ? `    for (var i = 0u; i < u32(params.sampling.x); i++) {
      let lit = shadow(${origins ? "pos + delta, origin + delta" : "pos, origin"}, normal, params.lights[i], params.radii[i], phase, id.xy, ${sampler.adaptive ? "flags" : "0u"}, i);
      let rgb = mix(vec3f(1), lit, params.intensities[i].w);
      result[i] = max(max(rgb.r,rgb.g),rgb.b);
      ${colored ? "textureStore(chroma, id.xy, i, vec4f(rgb,result[i]));" : ""}
    }
    result.a = ambient(origin, normal, phase, id.xy, counts.x);` : ""}
    ${indirect ? `${cache ? cache.budget + sampler.indirect : ""}
    let lobe = ${guide ? "reflectionLobe(pixel, material)" : "vec4f(normal,material.w)"};
    ${enqueue ? "traceDirections" : "radiance = indirect"}(origin, normal, phase, lobe, id.xy, counts.y, counts.z);${!enqueue && sampler.adaptive ? `
    if ((flags & SKIP_REFLECTION) != 0u) { radiance[1].w = -1.0; }` : ""}${cache?.finish ?? ""}` : ""}
  }
  ${direct && colored ? `if (z >= 1.0 || material.w < 0.0) {
    for (var i = 0u; i < u32(params.sampling.x); i++) { textureStore(chroma,id.xy,i,vec4f(1)); }
  }` : ""}
  ${direct ? "textureStore(visibility, id.xy, result);" : ""}
  ${indirect && !enqueue ? `
  textureStore(diffuseOut, id.xy, radiance[0]);
  textureStore(specularOut, id.xy, radiance[1]);` : ""}
}`;
  };
  return /* wgsl */ `
enable wgpu_ray_query;
// Three's minimum width is 0.045. Include its nearest binary16 value.
const MIRROR_WIDTH = 0.0451;
struct LocalMedium { worldToLocal: mat4x4f, scattering: vec4f }
struct Params {
  worldFromClip: mat4x4f,
  // xyz = direction towards a distant light, or the position of a local one.
  // w = 0 for a distant light, 1 for a local one.
  lights: array<vec4f, 3>,
  radii: vec4f, // xyz = light radii, w = progressive sample frame
  // light count, shadow samples, AO samples, AO radius
  sampling: vec4f,
  // normal bias, AO strength, shadow distance, secondary light count
  settings: vec4f,
  intensities: array<vec4f, 3>,
  // up.xyz is the hemisphere axis, up.w is the secondary segment limit.
  sky: vec4f, ground: vec4f, up: vec4f, eye: vec4f,
  bounce: vec4f,
  // distance cutoff, decay exponent, outer and inner spot cone cosines
  falloff: array<vec4f, 3>,
  // w holds the layer budget, refraction budget and packed shadow masks.
  spotDirections: array<vec4f, 3>,
  env: vec4f, envRotation: mat3x3f,
  prevClipFromWorld: mat4x4f, prevWorldFromClip: mat4x4f,
  history: vec4f, jitter: vec4f,
  ${mediaFields}
  clipFromWorld: mat4x4f,
};
@group(0) @binding(0) var scene: acceleration_structure;
@group(0) @binding(1) var depth: texture_depth_2d;
@group(0) @binding(2) var normals: texture_2d<f32>;
@group(0) @binding(3) var visibility: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(4) var<uniform> params: Params;
@group(0) @binding(5) var raw: texture_2d<f32>;
${origins ? "@group(0) @binding(51) var shadowDelta: texture_2d<f32>;" : ""}

${coverage}
// Mask bits 1/64/128 select shadow cameras, 2 AO and 4 secondary shading.
${shadowQuery(!!coverage,tinted)}
${colored ? `
@group(0) @binding(48) var chroma: texture_storage_2d_array<rgba8unorm,write>;
@group(0) @binding(49) var chromaIn: texture_2d_array<f32>;` : ""}

const PI: f32 = 3.14159265358979;
${library}

${counters ? counterWGSL : ""}
${sampler.declarations}
${cache ? options.radianceLibrary : ""}
${cache ? radianceWGSL : ""}

fn shadow(pos: vec3f, origin: vec3f, normal: vec3f, light: vec4f, radius: f32, phase: f32,
    cell: vec2u, flags: u32, lightIndex: u32) -> vec3f {
  let toLight = light.xyz - pos * light.w;
  let lengthToLight = max(length(toLight), 1e-5);
  let dir = toLight / lengthToLight;
  let limit = select(params.settings.z, lengthToLight, light.w > 0.5);
  if (dot(normal, dir) <= 0.0) { return vec3f(0); }
  ${sampler.shadow}
  let casterMask = shadowMask(lightIndex);
  if (radius == 0.0) { return lightVisibility(origin,dir,limit,casterMask); }
  let frame = basis(dir);
  var lit = vec3f(0);
  for (var i = 0u; i < count; i++) {
    let d = normalize(frame * vec3f(disk(i, count, phase, cell, lightIndex) * radius, lengthToLight));
    lit += lightVisibility(origin,d,limit,casterMask);
  }
  return lit / f32(count);
}

fn ambient(origin: vec3f, normal: vec3f, phase: f32, cell: vec2u, count: u32) -> f32 {
  if (count == 0u) { return 1.0; }
  let frame = basis(normal);
  var hits = 0.0;
  for (var i = 0u; i < count; i++) {
    let xy = disk(i, count, phase, cell, 3u);
    let d = frame * vec3f(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
    var query: ray_query;
    ${traceQuery("query", "2u", "params.sampling.w", "d", !!coverage)}
    let hit = rayQueryGetCommittedIntersection(&query);
    if (hit.kind != 0u) {
      hits += 1.0 - smoothstep(0.0, params.sampling.w, hit.t);
    }
  }
  return 1.0 - params.settings.y * hits / f32(count);
}

fn unproject(pixel: vec2i, size: vec2u, z: f32) -> vec4f {
  let uv = (vec2f(pixel) + 0.5) / vec2f(size);
  let clip = vec4f(uv * vec2f(2, -2) + vec2f(-1, 1), z, 1.0);
  let world = params.worldFromClip * clip;
  return vec4f(world.xyz, 1.0) / world.w;
}

${bounce}
${temporal || guide ? decodeNormal : ""}
${guide ? reflectionGuide : ""}
${temporal ? decodeMotion + temporalWGSL(!!bounce, reuse, sampler.adaptive, deformed, !!cache, guide) : rawReceiver}

// The same mapping is used when generating and when filtering the rays.
const stride = ${half ? 2 : 1}i;
fn sourcePixel(cell: vec2i, size: vec2u) -> vec2i {
  let phase = i32(params.history.w);
  let offset = vec2i(phase & 1, phase >> 1u) * (stride - 1);
  return min(cell * stride + offset, vec2i(size) - 1);
}

${trace("main")}${options.materialBinning ? "\n\n" + trace("traceHits") : ""}${split && bounce ? "\n\n" + trace("indirectLight") : ""}

// Cross-bilateral resolve. Test distance to the local tangent plane rather
// than raw depth so a grazing floor can filter across several pixels without
// bleeding a foreground silhouette into the shadows behind it.
@compute @workgroup_size(8, 8)
fn resolve(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(depth);
  if (any(id.xy >= size)) { return; }
  let p = vec2i(id.xy);
  let z = textureLoad(depth, p, 0);
  if (z >= 1.0 || receiver(p).w < 0.0) {
    textureStore(visibility, p, vec4f(1.0));
    ${colored ? "for (var i = 0u; i < u32(params.sampling.x); i++) { textureStore(chroma,p,i,vec4f(1)); }" : ""}
    ${bounce ? `
    textureStore(diffuseOut, p, vec4f(0));
    textureStore(specularOut, p, vec4f(0));` : ""}
    return;
  }
  let surface = unproject(p, size, z);
  let n = normalize(receiver(p).xyz);
  let slope = f32(size.y) / max(0.001, surface.w);
  var sum = vec4f(0);
  ${colored ? "var colors: array<vec4f,3>;" : ""}
  ${bounce ? `
  var diffuse = vec4f(0);
  var specular = vec4f(0);
  var specWeight = 0.0;
  var hitWeight = 0.0;
  // A smooth mirror should retain narrow lines and contact detail. Broader
  // lobes need the larger footprint used for diffuse illumination.
  let centerLobe = ${guide ? "reflectionLobe(p,receiver(p))" : "receiver(p)"};
  let rough = centerLobe.w;
  let sharp = (1.0 - smoothstep(MIRROR_WIDTH, 0.29, rough)) * select(1.45, select(0.70,1.22,params.history.z > 0.0), stride == 2);` : ""}
  var total = 0.0;
  const radius = 2i;
  for (var y = -radius; y <= radius; y++) {
    for (var x = -radius; x <= radius; x++) {
      let cell = clamp(p / stride + vec2i(x, y), vec2i(0), vec2i(textureDimensions(raw)) - 1);
      let q = sourcePixel(cell, size);
      let d = textureLoad(depth, q, 0);
      let neighbour = receiver(q);
      if (d >= 1.0 || neighbour.w < 0.0) { continue; }
      let delta = unproject(q, size, d).xyz - surface.xyz;
      let plane = dot(delta, n) * slope;
      let similarity = max(dot(n, neighbour.xyz), 0.0);
      let deltaPixel = vec2f(q-p)/f32(stride);
      let r2 = dot(deltaPixel,deltaPixel);
      let area = exp2(-0.25 * r2 - 4.0 * plane * plane);
      let w = area * pow(similarity, 32.0);
      sum += textureLoad(raw, cell, 0) * w;
      ${colored ? "for (var j = 0u; j < u32(params.sampling.x); j++) { colors[j] += textureLoad(chromaIn,cell,j,0)*w; }" : ""}
      ${bounce ? `
      diffuse += textureLoad(diffuseIn, cell, 0) * w;
      let sample = textureLoad(specularIn, cell, 0);
      ${sampler.adaptive ? "if (sample.w < 0.0) { total += w; continue; }" : ""}
      let nextLobe = ${guide ? "reflectionLobe(q,neighbour)" : "neighbour"};
      let gap = rough - nextLobe.w;
      ${guide ? `// Limit cross-edge reuse by either normal, without counting a smooth geometric normal twice.
      let alignment = min(similarity, saturate(dot(centerLobe.xyz, nextLobe.xyz)));
      let planeWeight = area * pow(alignment, 32.0);` : ""}
      let ws = ${guide ? "planeWeight" : "w"} * exp2(-sharp * r2 - 32.0 * gap * gap);
      specular += sample * ws;
      specWeight += ws;
      hitWeight += select(0.0,ws,sample.w > 0.0);` : ""}
      total += w;
    }
  }
  ${colored ? `for (var j = 0u; j < u32(params.sampling.x); j++) {
    textureStore(chroma,p,j,select(vec4f(1),colors[j]/max(total,1e-6),total>1e-4));
  }` : ""}
  // Leave sub-pixel surfaces unshadowed if no sample belongs to them.
  textureStore(visibility, p, select(vec4f(1), sum / max(total, 1e-6), total > 1e-4));
  ${bounce ? `
  // Carry the receiver's own roughness to the temporal filter. Resolved
  // diffuse alpha is free until adaptive history writes its residuals.
  textureStore(diffuseOut, p, vec4f(diffuse.rgb / max(total, 1e-6), rough));
  // Misses still contribute to radiance normalization, never to hit depth.
  textureStore(specularOut, p, specular / max(vec4f(vec3f(specWeight),hitWeight),vec4f(1e-5)));` : ""}
}
`;
}
