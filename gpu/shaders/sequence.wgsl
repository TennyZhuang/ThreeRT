// Pure sequence functions shared by the path tracer and WebGPU ray queries.
// The kernel's random numbers: shuffled, Owen-scrambled Sobol (Burley 2020; Cycles' Sobol-Burley). Four dimensions,
// more by padding: each decision has a dimension id that seeds the scramble. renderer/src/sample.rs: the same on the CPU.

// Sobol dimensions 1-3 (Joe & Kuo, bit-reversed) of a 16-bit bit-reversed index, unrolled. Dimension 0: reverseBits.
fn sobol_d1(x: u32) -> u32 {
    var r = 0u;
    r ^= select(0u, 0x00000001u, (x & 0x80000000u) != 0u);
    r ^= select(0u, 0x00000003u, (x & 0x40000000u) != 0u);
    r ^= select(0u, 0x00000005u, (x & 0x20000000u) != 0u);
    r ^= select(0u, 0x0000000fu, (x & 0x10000000u) != 0u);
    r ^= select(0u, 0x00000011u, (x & 0x08000000u) != 0u);
    r ^= select(0u, 0x00000033u, (x & 0x04000000u) != 0u);
    r ^= select(0u, 0x00000055u, (x & 0x02000000u) != 0u);
    r ^= select(0u, 0x000000ffu, (x & 0x01000000u) != 0u);
    r ^= select(0u, 0x00000101u, (x & 0x00800000u) != 0u);
    r ^= select(0u, 0x00000303u, (x & 0x00400000u) != 0u);
    r ^= select(0u, 0x00000505u, (x & 0x00200000u) != 0u);
    r ^= select(0u, 0x00000f0fu, (x & 0x00100000u) != 0u);
    r ^= select(0u, 0x00001111u, (x & 0x00080000u) != 0u);
    r ^= select(0u, 0x00003333u, (x & 0x00040000u) != 0u);
    r ^= select(0u, 0x00005555u, (x & 0x00020000u) != 0u);
    r ^= select(0u, 0x0000ffffu, (x & 0x00010000u) != 0u);
    return r;
}
fn sobol_d2(x: u32) -> u32 {
    var r = 0u;
    r ^= select(0u, 0x00000001u, (x & 0x80000000u) != 0u);
    r ^= select(0u, 0x00000003u, (x & 0x40000000u) != 0u);
    r ^= select(0u, 0x00000006u, (x & 0x20000000u) != 0u);
    r ^= select(0u, 0x00000009u, (x & 0x10000000u) != 0u);
    r ^= select(0u, 0x00000017u, (x & 0x08000000u) != 0u);
    r ^= select(0u, 0x0000003au, (x & 0x04000000u) != 0u);
    r ^= select(0u, 0x00000071u, (x & 0x02000000u) != 0u);
    r ^= select(0u, 0x000000a3u, (x & 0x01000000u) != 0u);
    r ^= select(0u, 0x00000116u, (x & 0x00800000u) != 0u);
    r ^= select(0u, 0x00000339u, (x & 0x00400000u) != 0u);
    r ^= select(0u, 0x00000677u, (x & 0x00200000u) != 0u);
    r ^= select(0u, 0x000009aau, (x & 0x00100000u) != 0u);
    r ^= select(0u, 0x00001601u, (x & 0x00080000u) != 0u);
    r ^= select(0u, 0x00003903u, (x & 0x00040000u) != 0u);
    r ^= select(0u, 0x00007706u, (x & 0x00020000u) != 0u);
    r ^= select(0u, 0x0000aa09u, (x & 0x00010000u) != 0u);
    return r;
}
fn sobol_d3(x: u32) -> u32 {
    var r = 0u;
    r ^= select(0u, 0x00000001u, (x & 0x80000000u) != 0u);
    r ^= select(0u, 0x00000003u, (x & 0x40000000u) != 0u);
    r ^= select(0u, 0x00000004u, (x & 0x20000000u) != 0u);
    r ^= select(0u, 0x0000000au, (x & 0x10000000u) != 0u);
    r ^= select(0u, 0x0000001fu, (x & 0x08000000u) != 0u);
    r ^= select(0u, 0x0000002eu, (x & 0x04000000u) != 0u);
    r ^= select(0u, 0x00000045u, (x & 0x02000000u) != 0u);
    r ^= select(0u, 0x000000c9u, (x & 0x01000000u) != 0u);
    r ^= select(0u, 0x0000011bu, (x & 0x00800000u) != 0u);
    r ^= select(0u, 0x000002a4u, (x & 0x00400000u) != 0u);
    r ^= select(0u, 0x0000079au, (x & 0x00200000u) != 0u);
    r ^= select(0u, 0x00000b67u, (x & 0x00100000u) != 0u);
    r ^= select(0u, 0x0000101eu, (x & 0x00080000u) != 0u);
    r ^= select(0u, 0x0000302du, (x & 0x00040000u) != 0u);
    r ^= select(0u, 0x00004041u, (x & 0x00020000u) != 0u);
    r ^= select(0u, 0x0000a0c3u, (x & 0x00010000u) != 0u);
    return r;
}

// Owen scrambling of a bit-reversed integer (Vegdahl 2021's hash, a better Laine-Karras permutation).
fn owen_rev(n_in: u32, seed: u32) -> u32 {
    var n = n_in;
    n ^= n * 0x3d20adeau;
    n += seed;
    n *= (seed >> 16u) | 1u;
    n ^= n * 0x05526c56u;
    n ^= n * 0x53a22864u;
    return n;
}

fn hash_hp(x: u32) -> u32 {
    var i = x;
    i ^= i >> 16u;
    i *= 0x21f0aaadu;
    i ^= i >> 15u;
    i *= 0xd35a2d97u;
    i ^= i >> 15u;
    return i ^ 0xe6fe3bebu;
}

// One dimension (0-3) of the Sobol point at a bit-reversed index, Owen-scrambled.
fn sobol_owen(rev_index: u32, dim: u32, seed: u32) -> f32 {
    var r = 0u;
    if (dim == 0u) {
        r = reverseBits(rev_index);
    } else if (dim == 1u) {
        r = sobol_d1(rev_index);
    } else if (dim == 2u) {
        r = sobol_d2(rev_index);
    } else {
        r = sobol_d3(rev_index);
    }
    r = reverseBits(owen_rev(r, seed));
    return f32(r) * (1.0 / 4294967808.0);
}

// Shuffled index in a 2D net. Consecutive power-of-two prefixes keep both
// dimensions stratified even at low sample counts. All state lives with the caller.
fn sobol_pair(index: u32, seed: u32) -> vec2<f32> {
    let i = owen_rev(reverseBits(index), seed ^ 0xf8ade99au) & 0xffff0000u;
    return vec2<f32>(sobol_owen(i, 0u, seed ^ 0xe0aaaf76u), sobol_owen(i, 1u, seed ^ 0x94964d4eu));
}
