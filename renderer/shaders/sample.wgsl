// Stateful path decisions using gpu/shaders/sequence.wgsl.
// A path's sample: its index in the pixel's sequence, the pixel's seed, which path of the invocation it is.
var<private> RNG_INDEX: u32;
var<private> RNG_SEED: u32;
var<private> RNG_PATH: u32;

// The id of decision `slot` at the path's current vertex (`cur_depth`); `rng_sub` the k-th part of decision `d` (a
// loop's iteration, a light).
fn rng_dim(slot: u32) -> u32 { return (RNG_PATH << 28u) ^ (cur_depth << 20u) ^ slot; }
fn rng_sub(d: u32, k: u32) -> u32 { return hash_hp(d ^ hash_hp(k + 0x9e3779b9u)) | 0x80000000u; }

// A path vertex's decisions (`rng_dim`).
const D_CAMERA: u32 = 0u;    // pixel jitter, lens (4D)
const D_BSDF: u32 = 1u;      // lobe, specular or not, direction (4D)
const D_RR: u32 = 2u;        // Russian roulette
const D_PICK: u32 = 3u;      // light_pick's kind of light
const D_SUN: u32 = 4u;       // a directional light's cone (2D a light)
const D_SUN_VIS: u32 = 5u;   // its shadow ray
const D_LOCAL: u32 = 6u;     // local lights (`local_lights`)
const D_EMIT: u32 = 7u;      // emitters (`sample_emitter_ris`, `sample_emitter`)
const D_EMIT_VIS: u32 = 8u;
const D_ENV: u32 = 9u;       // the environment map (4D)
const D_ENV_VIS: u32 = 10u;
const D_FOG: u32 = 11u;      // height fog's in-scattering (`fog_scatter`)
const D_MEDIA: u32 = 12u;    // bounded media (`media_track`, `media_march`)
const D_PHASE: u32 = 13u;    // a medium's scattered direction (`sample_hg`)
const D_VOL_LIGHT: u32 = 14u; // lights at a point in a medium (`phase_direct`, `point_direct`)
const D_VOXEL: u32 = 15u;    // the radiance cache's volume points (`point_sphere`)
const D_CACHE: u32 = 16u;    // the cache's fixed-point dither
const D_COVERAGE: u32 = 17u; // independent coverage of overlapping transparent mesh layers

// Live: Sobol only for the camera path's first vertex (not a loop's parts: `rng_sub` sets the top bit), a hash
// elsewhere (as NVIDIA's RTXPT; variance only: all-Sobol is 0.14 ms more of Bistro's trace, 0.9 of Kabukichō's, for
// flicker 0.443 -> 0.431). Offline: Sobol everywhere (as Cycles).
fn rng_white(d: u32) -> bool { return LIVE && (cur_depth > 0u || RNG_PATH != 0u || d >= 0x80000000u); }
fn white(d: u32, c: u32) -> f32 { return f32(hash_hp(rng_seed(d) ^ (RNG_INDEX * 0x9e3779b9u + c * 0x85ebca6bu)) >> 8u) * (1.0 / 16777216.0); }

// A hash, always: for loops of no fixed length (delta tracking's steps), where a new Sobol dimension a step is QMC's
// worst case (as pbrt-v4, which draws its majorant tracking from a hashed RNG).
fn rng_hash(d: u32, c: u32) -> f32 { return white(d, c); }
fn rng_hash3(d: u32) -> vec3<f32> { return vec3<f32>(white(d, 0u), white(d, 1u), white(d, 2u)); }

// Dimension id `d`'s scramble seed; the shuffled index, 16 bits (65,536 samples, then it repeats; Cycles' index mask).
fn rng_seed(d: u32) -> u32 { return RNG_SEED ^ hash_hp(d); }
fn rng_index(salt: u32) -> u32 { return owen_rev(reverseBits(RNG_INDEX), salt) & 0xffff0000u; }

fn rng1(d: u32) -> f32 {
    if (rng_white(d)) { return white(d, 0u); }
    let s = rng_seed(d);
    return sobol_owen(rng_index(s ^ 0xbff95bfeu), 0u, s ^ 0x635c77bdu);
}
fn rng2(d: u32) -> vec2<f32> {
    if (rng_white(d)) { return vec2<f32>(white(d, 0u), white(d, 1u)); }
    return sobol_pair(RNG_INDEX, rng_seed(d));
}
fn rng3(d: u32) -> vec3<f32> {
    if (rng_white(d)) { return vec3<f32>(white(d, 0u), white(d, 1u), white(d, 2u)); }
    let s = rng_seed(d);
    let i = rng_index(s ^ 0xcaa726acu);
    return vec3<f32>(sobol_owen(i, 0u, s ^ 0x9e78e391u), sobol_owen(i, 1u, s ^ 0x67c33241u), sobol_owen(i, 2u, s ^ 0x78c395c5u));
}
fn rng4(d: u32) -> vec4<f32> {
    if (rng_white(d)) { return vec4<f32>(white(d, 0u), white(d, 1u), white(d, 2u), white(d, 3u)); }
    let s = rng_seed(d);
    let i = rng_index(s ^ 0xc2c1a055u);
    return vec4<f32>(sobol_owen(i, 0u, s ^ 0x39468210u), sobol_owen(i, 1u, s ^ 0xe9d8a845u), sobol_owen(i, 2u, s ^ 0x5f32b482u), sobol_owen(i, 3u, s ^ 0x1524cc56u));
}

// Starts sample `index` of a pixel (the sample offline, the frame live) on path `path`; `seed`: the render's
// (THREERT_SEED offline) and the stream's.
fn rng_start(pix: vec2<u32>, index: u32, seed: u32, path: u32) {
    RNG_SEED = hash_hp(pix.x ^ hash_hp(pix.y ^ hash_hp(seed)));
    RNG_INDEX = index;
    RNG_PATH = path;
}
