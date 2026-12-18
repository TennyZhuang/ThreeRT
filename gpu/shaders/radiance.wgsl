// World-space surface cache primitives shared by live paths and hybrid ray queries.
// Each caller supplies the scale, receiver identity, storage and tracing policy.
const CACHE_FACE: f32 = 0.0625;      // a surface's key is taken this far (in voxels) in front of it

fn pcg(v: u32) -> u32 {
    let s = v * 747796405u + 2891336453u;
    let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
    return (w >> 22u) ^ w;
}

fn radiance_voxel(p: vec3<f32>, ng: vec3<f32>, lvl: i32) -> vec3<i32> {
    return vec3<i32>(floor(p * exp2(f32(-lvl)) + ng * CACHE_FACE));
}

fn radiance_direction(ng: vec3<f32>, adaptive: bool) -> u32 {
    if (adaptive) {
        // 26-direction ternary normal bucket: separates 45-degree slopes, chamfers, and curved sides from cardinal walls
        // while keeping < 24.6-degree gentle curvature unified; globally invariant across all integer cascade levels.
        let nq = vec3<i32>(round(clamp(ng, vec3<f32>(-1.0), vec3<f32>(1.0)) * 1.2)) + vec3<i32>(1);
        return 64u | u32(nq.x + nq.y * 3 + nq.z * 9);
    }
    let a = abs(ng);
    let axis = select(select(2u, 1u, a.y >= a.z), 0u, a.x >= a.y && a.x >= a.z);
    let neg = select(select(ng.z, ng.y, axis == 1u), ng.x, axis == 0u) < 0.0;
    return axis * 2u + u32(neg);
}

fn radiance_key(q: vec3<i32>, lvl: i32, dir_code: u32, adaptive: bool) -> vec2<u32> {
    let qu = bitcast<vec3<u32>>(q);
    let tag = select((u32(lvl + 64) << 3u) | dir_code, (u32(lvl + 64) << 7u) | dir_code, adaptive);
    let h = pcg(qu.x ^ pcg(qu.y ^ pcg(qu.z ^ pcg(tag))));
    let c = pcg((qu.x * 73856093u) ^ (qu.y * 19349663u) ^ (qu.z * 83492791u) ^ (tag * 2654435761u)) | 1u;
    return vec2<u32>(h, c);
}

// Fixed point: 2^21 units per firefly clamp, so 255 samples of up to 4 clamps per channel fit 32 bits.
fn radiance_fixed(e: vec3<f32>, ceiling: f32, dither: vec3<f32>) -> vec3<u32> {
    return vec3<u32>(min(e, vec3<f32>(4.0 * ceiling)) * (2097152.0 / ceiling) + dither);
}

// (sample history, weight for this frame's mean). The caller supplies n > 0 and cz >= 1.
fn radiance_history(hist_prev: f32, n: u32, capacity: f32, cz: f32, stale: f32) -> vec2<f32> {
    var hist = min(hist_prev + f32(n), capacity);
    var a: f32;
    if (cz <= 8.0) {
        // Changing lighting: include `stale` frames so sparsely hit voxels flush immediately.
        hist = min(hist, cz * 6.0);
        a = clamp(max(f32(n) / max(hist, 1.0), (stale + 1.0) / cz), 0.0, 1.0);
    } else {
        // Stationary lighting: weight strictly by arrived sample count `f32(n)` (never empty `stale` frames!) so sparsely
        // hit reflection / off-axis voxels never pop by `(stale + 1) / cz` on single-ray updates.
        a = clamp(max(f32(n) / max(hist, 1.0), f32(n) / cz), 0.0, 1.0);
    }
    return vec2<f32>(hist, a);
}
