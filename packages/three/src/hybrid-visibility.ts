// WGSL for ThreeRT's native WebGPU ray-query extension. This is a visibility
// pass, not a second lighting model. RGB holds one shadow factor per light;
// alpha attenuates indirect light. Three.js still evaluates the material.
import { decodeNormal, reflectionGuide } from "./hybrid-guide.ts";
import { depthWGSL } from "./hybrid-depth.ts";
import { mediaFields } from "./hybrid-media.ts";
import { shadowQuery, traceQuery } from "./hybrid-alpha.ts";
import { irradianceTrace, radianceWGSL } from "./hybrid-radiance.ts";
import { scatterWGSL } from "./hybrid-fog-scattering.ts";
import { thinDeclarations, thinTrace } from "./hybrid-thin-reflections.ts";
import { gradientFields } from "./hybrid-environment.ts";
import { regionFields } from "./hybrid-relight.ts";
import { coverageWGSL, coverageStart } from "./hybrid-coverage.ts";
import { counterWGSL, type RayProbe } from "./hybrid-counters.ts";
import { interleavedPhaseWGSL, samplingWGSL, type RaySampling } from "./hybrid-sampling.ts";
import { decodeMotion, temporalWGSL } from "./hybrid-temporal.ts";
import type { ReflectionMode } from "./hybrid-reflections.ts";

// Additional lights each take five uniform vectors and one RGB layer.
export const extraShadowCapacity = 8;
export const extraShadowStride = 20;

export interface VisibilityOptions {
  bounce?: string;
  coverage?: string;
  temporal?: boolean;
  filterIrradiance?: boolean;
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
  extraShadows?: boolean;
  scattering?: boolean;
  thinReflections?: boolean;
  coverageRepair?: boolean;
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
    counters, colored = false, tinted = colored, origins, deformed, split, extraShadows = false, scattering = false,
  } = options;
  const guide = !!options.guide && !!bounce;
  const reuse = reflection !== "hardware";
  const recovery = !!(options.coverageRepair && half && bounce);
  const filterIrradiance = !!(bounce && temporal && options.filterIrradiance);
  // With many lamps most receivers only need a few layers. Iterate set
  // bits in increasing order on every tap, including the half-rate repair.
  const eachLayer = extraShadows
    ? `for (var slots = live; slots != 0u; slots &= slots - 1u) {
        let j = firstTrailingBit(slots);`
    : "for (var j = 0u; j < u32(params.sampling.x); j++) {";
  const sampler = samplingWGSL(sampling, !!counters?.sampling);
  const cache = options.radianceLibrary && bounce && temporal
    ? irradianceTrace(sampler.adaptive, !!counters?.sampling)
    : undefined;
  // Keep the ordinary counters in main. With the cache, only the indirect
  // entry knows how many secondary samples were actually scheduled.
  const interleave = half && temporal && !!bounce && sampling !== "fixed";
  const metalness = temporal ? "movementAt(textureLoad(normals,pixel,0)).info.w" : "0.0";
  const trace = (entry: "main" | "indirectLight" | "traceHits") => {
    const direct = entry === "main";
    const enqueue = entry === "traceHits";
    const tiled = options.materialBinning && !direct;
    const indirect = !!bounce && (!split || !direct);
    const thin = indirect && options.thinReflections;
    const target = direct ? "visibility" : "diffuseOut";
    return /* wgsl */ `@compute @workgroup_size(8, 8)
fn ${entry}(@builtin(global_invocation_id) ${tiled ? "local" : recovery ? "thread" : "id"}: vec3u) {
  ${tiled ? `if (any(local.xy >= rayTile.zw)) { return; }
  let id = local + vec3u(rayTile.xy,0u);` : ""}
  let size = textureDimensions(depth);
  ${recovery ? coverageStart(target) : `if (any(id.xy >= textureDimensions(${target}))) { return; }
  let pixel = sourcePixel(vec2i(id.xy), size);`}
  let z = textureLoad(depth, pixel, 0);
  let material = receiver(pixel);
  ${direct ? "var result = vec4f(1.0);" : ""}
  ${indirect ? "var radiance: mat2x4f;" : ""}
  ${thin ? "var query: EyeRay;" : ""}
  ${thin && sampler.adaptive ? "var skipSpecular = false;" : ""}
  if (z < 1.0 && material.w >= 0.0) {
    let world = unproject(pixel, size, z);
    let pos = world.xyz;
    let normal = normalize(material.xyz);
    let bias = receiverBias(world, normal, size);
    ${direct ? "let origin = pos + normal * bias;" : ""}
    let phase = 6.2831853 * fract(params.history.x + 52.982 * fract(dot(vec2f(pixel), vec2f(0.06711056, 0.00583715))));
    ${direct && origins ? "let delta = textureLoad(shadowDelta,pixel,0).xyz;" : ""}
    ${direct ? sampler.budgets : samplingWGSL(sampling, false).budgets}${direct && !cache ? sampler.indirect : ""}
${direct ? `    for (var i = 0u; i < u32(params.sampling.x); i++) {
      let lamp = shadowLamp(i);
      let lit = shadow(${origins ? "pos + delta, origin + delta" : "pos, origin"}, normal, lamp, phase, id.xy,
        ${sampler.adaptive ? extraShadows ? "select(flags, 0xffffffffu, i >= 3u)" : "flags" : "0u"}, i);
      let rgb = mix(vec3f(1), lit, lamp.energy.w);
      let energy = max(max(rgb.r,rgb.g),rgb.b);
      ${extraShadows ? "if (i < 3u) { result[i] = energy; }" : "result[i] = energy;"}
      ${colored ? "textureStore(chroma, id.xy, i, vec4f(rgb,energy));" : ""}
    }
    result.a = ambient(origin, normal, phase, id.xy, counts.x);` : ""}
    ${indirect ? `${cache ? cache.budget + sampler.indirect : ""}
    let lobe = ${guide ? "reflectionLobe(pixel, material)" : "vec4f(normal,material.w)"};
    ${enqueue ? "traceDirections" : thin && !cache ? "query = EyeRay" : "radiance = indirect"}(pos, bias, normal, lobe.xyz, phase, lobe.w, ${metalness}, ${thin && !cache ? "" : "id.xy, "}counts.y, counts.z);${thin && sampler.adaptive ? "skipSpecular = (flags & SKIP_REFLECTION) != 0u;" : !enqueue && sampler.adaptive ? `
    if ((flags & SKIP_REFLECTION) != 0u) { radiance[1].w = -1.0; }` : ""}${cache?.finish ?? ""}` : ""}
  }
  ${thin ? thinTrace(recovery) : ""}
  ${thin && sampler.adaptive ? "if (skipSpecular) { radiance[1].w = -1.0; }" : ""}
  ${direct && colored ? `if (z >= 1.0 || material.w < 0.0) {
    for (var i = 0u; i < u32(params.sampling.x); i++) { textureStore(chroma,id.xy,i,vec4f(1)); }
  }` : ""}
  ${direct && scattering ? recovery ? "if (!repair) { textureStore(scattered,id.xy,cameraScattering(pixel,size,z)); }" :
    "textureStore(scattered,id.xy,cameraScattering(pixel,size,z));" : ""}
  ${direct ? "textureStore(visibility, id.xy, result);" : ""}
  ${indirect && !enqueue ? `
  ${recovery ? `if (repair) {
    // Store resolved irradiance and roughness rather than raw tap support.
    let value = ${filterIrradiance ? "limitRadiance(radiance[0].rgb,6.0*PI)" : "radiance[0].rgb"};
    radiance[0] = vec4f(value,material.w);
  }` : ""}
  textureStore(diffuseOut, id.xy, radiance[0]);
  textureStore(specularOut, id.xy, radiance[1]);` : ""}
}`;
  };
  return /* wgsl */ `
enable wgpu_ray_query;
// Three's minimum width is 0.045. Include its nearest binary16 value.
const MIRROR_WIDTH = 0.0451;
struct LocalMedium { worldToLocal: mat4x4f, scattering: vec4f }
struct ShadowLamp {
  light: vec4f, energy: vec4f, falloff: vec4f, direction: vec4f,
  shape: vec4f, // radius, caster mask
}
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
  // ground.w preserves unrestricted masks for custom shadow consumers.
  // up.xyz is the hemisphere axis, up.w is the secondary segment limit.
  sky: vec4f, ground: vec4f, up: vec4f, eye: vec4f,
  bounce: vec4f,
  // distance cutoff, decay exponent, outer and inner spot cone cosines
  falloff: array<vec4f, 3>,
  // w holds the layer budget, refraction budget and packed shadow masks.
  spotDirections: array<vec4f, 3>,
  // Rotation in xyz, linear sky tint in the three column padding words.
  env: vec4f, envBasis: mat3x4f,
  prevClipFromWorld: mat4x4f, prevWorldFromClip: mat4x4f,
  history: vec4f, jitter: vec4f,
  ${regionFields}
  ${gradientFields}
  ${mediaFields}
  clipFromWorld: mat4x4f,${extraShadows ? `
  extra: array<ShadowLamp, ${extraShadowCapacity}>,` : ""}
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
const filterIrradiance = ${filterIrradiance};
${library}

${counters ? counterWGSL : ""}
${sampler.declarations}
${cache ? options.radianceLibrary : ""}
${cache ? radianceWGSL : ""}

fn shadowLamp(i: u32) -> ShadowLamp {${extraShadows ? `
  if (i >= 3u) { return params.extra[i-3u]; }` : ""}
  return ShadowLamp(params.lights[i], params.intensities[i], params.falloff[i], params.spotDirections[i],
    vec4f(params.radii[i],f32(shadowMask(i)),0.0,0.0));
}

// A custom shadow hook may read a mask even outside a light's influence.
// For standard receivers keep a guard band around range and cone boundaries.
fn shadowRegion(lamp: ShadowLamp, distance: f32, dir: vec3f) -> bool {
  if (params.ground.w != 0.0) { return true; }
  if (lamp.energy.w == 0.0 || all(lamp.energy.rgb == vec3f(0))) { return false; }
  if (lamp.light.w > 0.5) {
    let f = lamp.falloff;
    if (f.x > 0.0 && distance >= 1.5 * f.x) { return false; }
    if (f.z > 0.0 && dot(dir,lamp.direction.xyz) < 2.0*f.z*f.z - 1.0) { return false; }
  }
  return true;
}

fn shadow(pos: vec3f, origin: vec3f, normal: vec3f, lamp: ShadowLamp, phase: f32,
    cell: vec2u, flags: u32, lightIndex: u32) -> vec3f {
  let toLight = lamp.light.xyz - pos * lamp.light.w;
  let lengthToLight = max(length(toLight), 1e-5);
  let dir = toLight / lengthToLight;
  let limit = select(params.settings.z, lengthToLight, lamp.light.w > 0.5);
  if (dot(normal, dir) <= 0.0) { return vec3f(0); }
  if (!shadowRegion(lamp, lengthToLight, dir)) { return vec3f(1); }
  let radius = lamp.shape.x;
  ${sampler.shadow}
  let casterMask = u32(lamp.shape.y);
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

${depthWGSL}
fn unproject(pixel: vec2i, size: vec2u, z: f32) -> vec4f {
  let uv = (vec2f(pixel) + 0.5) / vec2f(size);
  let world = worldFromDepth(params.worldFromClip, uv, z);
  return vec4f(world.xyz, 1.0) / world.w;
}

// Differentiate the homogeneous divide with respect to stored D32 depth.
// Only the error normal to this plane needs clearance. Cap it at half a
// pixel to keep distant contact shadows attached. Secondary intersections
// have no raster depth error, so their bias is unchanged.
fn receiverBias(world: vec4f, n: vec3f, size: vec2u) -> f32 {
  let dz = params.worldFromClip[2];
  let slope = abs(dot(n, dz.xyz - world.xyz * dz.w) * world.w);
  let halfPixel = abs(world.w) * length(params.worldFromClip[1].xyz) / f32(size.y);
  // Two float32 depth steps immediately below 1.0.
  let clearance = min(slope * 1.1920929e-7, halfPixel);
  return select(0.0, max(params.settings.x, clearance), params.settings.x > 0.0);
}

${scattering ? scatterWGSL : ""}
${options.thinReflections ? thinDeclarations : ""}
${recovery ? coverageWGSL : ""}
${bounce}
${temporal || guide || options.thinReflections ? decodeNormal : ""}
${guide ? reflectionGuide : ""}
${temporal ? decodeMotion + temporalWGSL(!!bounce, reuse, sampler.adaptive, deformed, !!cache, guide, filterIrradiance) : rawReceiver}

// The same mapping is used when generating and when filtering the rays.
const stride = ${half ? 2 : 1}i;
${interleave ? interleavedPhaseWGSL : ""}
fn sourcePixel(cell: vec2i, size: vec2u) -> vec2i {
  ${interleave ? `let base = i32(params.history.w);
  let phase = select(base, interleavedPhase(cell, base), params.history.z > 0.0);` : "let phase = i32(params.history.w);"}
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
  ${half ? `// A narrow bevel can miss the ray grid and reject every normal.
  // Look for the nearest surface in the same 5×5 footprint. The
  // inverse projection maps two ray cells (four pixels) to a world
  // distance at this depth. Reject distant background samples.
  let reach = params.worldFromClip[1].xyz * (8.0 * surface.w / f32(size.y));
  var nearest = vec2i(-1);
  var nearest2 = dot(reach,reach);` : ""}
  ${colored ? `var colors: array<vec4f,${extraShadows ? 3 + extraShadowCapacity : 3}>;` : ""}
  ${extraShadows ? `// Avoid 25 texture reads per distant or inactive light.
  var live = 0u;
  for (var j = 0u; j < u32(params.sampling.x); j++) {
    let lamp = shadowLamp(j);
    let toLight = lamp.light.xyz - surface.xyz * lamp.light.w;
    let dist = max(length(toLight),1e-5);
    if (shadowRegion(lamp, dist, toLight / dist)) { live |= 1u << j; }
  }` : ""}
  ${bounce ? `
  var diffuse = vec4f(0);${filterIrradiance ? `
  var brightest = vec4f(0);
  var peak = 0.0;` : ""}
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
      ${half ? `let separation = dot(delta,delta);
      if (separation < nearest2) {
        nearest = cell;
        nearest2 = separation;
      }` : ""}
      let plane = dot(delta, n) * slope;
      let similarity = max(dot(n, neighbour.xyz), 0.0);
      let deltaPixel = vec2f(q-p)/f32(stride);
      let r2 = dot(deltaPixel,deltaPixel);
      let area = exp2(-0.25 * r2 - 4.0 * plane * plane);
      let w = area * pow(similarity, 32.0);
      sum += textureLoad(raw, cell, 0) * w;
      ${colored ? `${eachLayer}
        colors[j] += textureLoad(chromaIn,cell,j,0)*w;
      }` : ""}
      ${bounce ? `
      let indirectLight = textureLoad(diffuseIn, cell, 0);
      ${filterIrradiance ? `// A clamped border must not count one ray as multiple witnesses.
      if (all(cell == p / stride + vec2i(x,y))) {
        let energy = indirectLight.rgb * w;
        let level = max(energy.x,max(energy.y,energy.z));
        brightest = select(brightest,vec4f(energy,w),level>peak);
        peak = max(peak,level);
        diffuse += vec4f(energy,w);
      }` : "diffuse += indirectLight * w;"}
      let sample = textureLoad(specularIn, cell, 0);
      ${sampler.adaptive ? "if (sample.w < 0.0) { total += w; continue; }" : ""}
      let nextLobe = ${guide ? "reflectionLobe(q,neighbour)" : "neighbour"};
      let gap = rough - nextLobe.w;
      ${guide ? `// Limit cross-edge reuse by either normal, without counting a smooth geometric normal twice.
      let alignment = min(similarity, saturate(dot(centerLobe.xyz, nextLobe.xyz)));
      let planeWeight = area * pow(alignment, 32.0);` : ""}
      let ws = ${guide ? "planeWeight" : "w"} * indirectLight.a * exp2(-sharp * r2 - 32.0 * gap * gap);
      specular += sample * ws;
      specWeight += ws;
      hitWeight += select(0.0,ws,sample.w > 0.0);` : ""}
      total += w;
    }
  }
  ${recovery ? `// An invalid support weight is distinct from a legitimate black
  // return. Never brighten a tested ray based on its colour.
  if (total < 0.0025) { requestCoverage(p,size); }` : ""}
  ${half ? `// Only repair unsupported shadows. Leave AO and both indirect
  // lobes alone, including their original normalization.
  let fill = total <= 1e-4 && nearest.x >= 0;
  if (fill) {
    sum = vec4f(textureLoad(raw,nearest,0).rgb,1.0);${colored ? `
    ${eachLayer}
      colors[j] = textureLoad(chromaIn,nearest,j,0);
    }` : ""}
  }
  let maskWeight = select(total,1.0,fill);` : "let maskWeight = total;"}
  ${colored ? `for (var j = 0u; j < u32(params.sampling.x); j++) {
    textureStore(chroma,p,j,select(vec4f(1),colors[j]/max(maskWeight,1e-6),maskWeight>1e-4${extraShadows ? " && (live & (1u << j)) != 0u" : ""}));
  }` : ""}
  textureStore(visibility, p, select(vec4f(1), sum / max(maskWeight, 1e-6), maskWeight > 1e-4));
  ${bounce ? `
  // Carry the receiver's own roughness to the temporal filter. Resolved
  // diffuse alpha is free until adaptive history writes its residuals.
  ${filterIrradiance ? `// Leave the brightest tap out of the estimate of its support.
  // For an isolated tap the original ceiling is in radiance units:
  // convert it to weighted irradiance. A broad return can retain
  // energy supported by other rays without changing its hue.
  let rest = max(diffuse.rgb-brightest.rgb,vec3f(0));
  let ceiling = 6.0 * PI * brightest.w + max(rest.r,max(rest.g,rest.b));
  let incident = rest + limitRadiance(brightest.rgb,max(ceiling,1e-6));` : "let incident = diffuse.rgb;"}
  textureStore(diffuseOut, p, vec4f(incident / max(${filterIrradiance ? "diffuse.w" : "total"}, 1e-6), rough));
  // Misses still contribute to radiance normalization, never to hit depth.
  textureStore(specularOut, p, specular / max(vec4f(vec3f(specWeight),hitWeight),vec4f(1e-5)));` : ""}
}
`;
}
