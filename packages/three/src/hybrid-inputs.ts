// Common to visibility-only node cutouts and fully shaded secondary hits.
import { particleHit, particleUV, readParticle } from "./hybrid-particles.ts";
import { physicalSurface, physicalTypes } from "./hybrid-physical.ts";
export const inputsWGSL = (helpers: string, uv: boolean, physicalFlags: number, extra: boolean, particles = false) => /* wgsl */ `
@group(0) @binding(11) var<storage, read> triangles: array<vec4u>;

// TSL's UV convention flips the V axis at the engine boundary. The bound
// Three.js views already perform sRGB decoding on color textures.
fn msample(m: Material, hit: MatIn, slot: u32, coords: vec2f, density: f32) -> vec4f {
  return mapAt(m.mt[slot / 4u][slot % 4u], vec2f(coords.x, 1.0-coords.y), false);
}
fn msample_color(m: Material, hit: MatIn, slot: u32, coords: vec2f, density: f32) -> vec4f {
  return msample(m, hit, slot, coords, density);
}
fn msample_level(m: Material, hit: MatIn, slot: u32, coords: vec2f, level: f32) -> vec4f {
  return mapLevel(m.mt[slot / 4u][slot % 4u], vec2f(coords.x,1.0-coords.y), false, level);
}
fn msample_cube(m: Material, slot: u32, direction: vec3f, level: f32) -> vec4f {
  return cubeAt(m.mt[slot / 4u][slot % 4u], direction, level);
}
${extra ? "fn hitAttribute(i: MatIn, k: u32) -> vec4f { return readAttribute(i.object,i.tri,i.bary,i.inst,k); }" : "fn hitAttribute(i: MatIn, k: u32) -> vec4f { return vec4f(0); }"}
// Vertex color is independent of explicitly declared attribute columns.
fn vertex_color(i: MatIn) -> vec3f { return i.custom.xyz; }
// Per-invocation, updated at each committed hit. Reuse both transforms
// already supplied by the hardware instead of uploading another object table.
var<private> rayModel: mat4x3f;
var<private> rayFront: bool;
var<private> rayInverse: mat4x3f;
fn object_local_position(i: MatIn) -> vec3f { return rayInverse * vec4f(i.wp,1); }
fn object_local_normal(i: MatIn) -> vec3f { return normalize((transpose(rayModel) * i.n).xyz); }
fn affine(x: mat4x3f) -> mat4x4f {
  return mat4x4f(vec4f(x[0],0), vec4f(x[1],0), vec4f(x[2],0), vec4f(x[3],1));
}
fn object_matrix(i: MatIn) -> mat4x4f { return affine(rayModel); }
fn object_matrix_inverse(i: MatIn) -> mat4x4f { return affine(rayInverse); }
fn object_normal_matrix(i: MatIn) -> mat3x3f {
  return transpose(mat3x3f(rayInverse[0],rayInverse[1],rayInverse[2]));
}
// The resident switch may keep a dormant particle case for a later frame.
${particleHit}
${particles ? particleUV : ""}
${helpers}

fn unpack(packed: u32) -> vec3f {
  return vec3f((vec3u(packed) >> vec3u(0,10,20)) & vec3u(1023)) - vec3f(511);
}

fn oriented(g: vec3f, d: vec3f) -> vec3f {
  let l = dot(g,g);
  return select(-d, faceForward(g * inverseSqrt(max(l,1e-18)), d, g), l > 1e-18 && l < 1e30);
}

${physicalTypes}
struct HitMaterial { value: MatOut, coat: vec2f, localEnv: vec4f, fx: PhysicalHit }
fn standardSurface(i: MatIn, row: MaterialRow, m: Material) -> HitMaterial {
  let coords = vec2f(i.uv.x, 1.0-i.uv.y);
  let color = mapAt(row.maps.x, coords, true);
  let emissive = mapAt(row.maps.y, coords, true);
  let rough = row.geometry.z * mapAt(row.maps.z, coords, true).g;
  let metal = row.albedo.w * mapAt(row.maps.w, coords, true).b;
  var normal = i.n;
  if (m.detail.z > 0.0 && row.optics.x >= 0.0) {
    let tn = 2.0 * mapAt(m.detail.z, coords, true).rgb - 1.0;
    normal = select(tangent_normal(i, tn * vec3f(m.detail.xy,1.0)),
      oriented(object_normal_matrix(i)*tn, -i.view), m.filmMaps.w > 0.0);
  }
  var base = MatOut(row.albedo.xyz * color.rgb, rough, metal, m.detail.w, false,
    row.emission.xyz * select(emissive.rgb, color.rgb, row.geometry.w > 0.5), normal, color.a);
  ${physicalSurface(physicalFlags)}
  var coat = m.coat.xy;
  if (m.coat.z > 0.0) { coat.x *= mapAt(m.coat.z,coords,true).r; }
  if (m.coat.w > 0.0) { coat.y *= mapAt(m.coat.w,coords,true).g; }
  var localEnv = vec4f(0);
  if (m.coverage.w < 0.0) {
    let d = reflect(-i.view, base.normal);
    localEnv = vec4f(cubeAt(m.coverage.w, vec3f(-d.x, d.yz), 0.0).rgb, 1);
  }
  return HitMaterial(base, saturate(coat), localEnv, fx);
}
struct ShadedHit { input: MatIn, row: MaterialRow, uv: vec2f }

fn readSurface(sourceRow: MaterialRow, hitTriangle: u32, instance: u32, b: vec2f, p: vec3f,
    d: vec3f, depth: u32) -> ShadedHit {
  var row = sourceRow;
  var primitive = hitTriangle;${particles ? readParticle + /* wgsl */ `
  if (row.inputs.x < 0.0) { primitive = hitTriangle % u32(row.inputs.z); }` : ""}
  let colored = row.optics.y < 0.0;
  let tri = triangles[u32(row.geometry.x) + primitive];
  let interpolated = unpack(tri.x) * (1.0-b.x-b.y) + unpack(tri.y)*b.x + unpack(tri.z)*b.y;
  let frame = transpose(rayInverse);
  let ng = oriented((frame * unpack(tri.w)).xyz, d);
  let n = select(oriented((frame * interpolated).xyz, d), ng, row.geometry.y > 0.5 && row.optics.z >= 0.0);
  var i: MatIn;
  i.wp = p;
  i.op = rayModel[3];
  i.n = n;
  i.ng = ng;
  i.view = -d;
  i.time = params.env.z;
  i.depth = depth;
  i.power = 1.0;
  i.bary = b;
  i.inst = u32(row.inputs.z);
  i.object = u32(row.inputs.x);
  i.tri = u32(row.inputs.y) + primitive;
  ${particles ? /* wgsl */ `
  if (row.inputs.x < 0.0) {
    let copy = hitTriangle / u32(row.inputs.z);
    let address = u32(-1.0-row.inputs.x) + copy*(u32(row.inputs.y) >> 3u);
    let center = triangles[address];
    i.op = bitcast<vec3f>(center.xyz);
    i.object = address+1u;
    i.inst = center.w;
    i.tri = primitive;
    i.power = 1e20;
  }` : ""}
  setChannels(row,primitive,b);
  i.custom = vec4f(1);
  ${uv ? `
  let textured = row.optics.x >= 0.0;
  var corner = u32(select(-1.0-row.optics.x, row.optics.x, textured)) +
    primitive * (select(1u, 2u, colored && textured) + ((u32(row.inputs.w)>>7u)&1u));
  if (colored) {
    let packed = corners[corner];
    let tint = (unpack4x8unorm(packed.x).xyz * (1.0-b.x-b.y) +
      unpack4x8unorm(packed.y).xyz * b.x + unpack4x8unorm(packed.z).xyz * b.y) * bitcast<f32>(packed.w);
    let alpha = 1.0 - dot(vec3f(1.0-b.x-b.y,b), vec3f(packed.xyz >> vec3u(24)) / 255.0);
    i.custom = vec4f(tint, alpha);
    if (row.geometry.w == 1.0) { row.emission = vec4f(row.emission.xyz * tint, row.emission.w); }
    if (row.geometry.w == 0.0) { row.albedo = vec4f(row.albedo.xyz * tint, row.albedo.w); }
    corner += 1u;
  }
  if (textured) {
    let attr = corners[corner];
    let st = unpack2x16float(attr.x) * (1.0-b.x-b.y) + unpack2x16float(attr.y)*b.x + unpack2x16float(attr.z)*b.y;
    i.uv = vec2f(st.x,1.0-st.y);
    let t = rayModel * vec4f(unpack(attr.w),0);
    let orth = t - n * dot(n,t);
    let det = dot(cross(rayModel[0],rayModel[1]),rayModel[2]);
    let signUv = select(1.0,-1.0,(attr.w & 0x40000000u) != 0u);
    i.t = select(basis(n)[0], normalize(orth), dot(orth,orth) > 1e-12);
    i.b = cross(n,i.t) * signUv * sign(det);
  }` : ""}
  let coords = select(vec2f(0), vec2f(i.uv.x,1.0-i.uv.y), row.optics.x >= 0.0);
  return ShadedHit(i,row,coords);
}

`;
