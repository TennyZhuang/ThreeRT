// World-space reflection geometry shared by the live path tracer and the
// WebGPU hybrid resolve. Direction points from the camera to the receiver.
// A curved mirror reduces the virtual image distance. Curvature is the
// magnitude of the normal change per world unit on the same surface.
fn virtual_distance(dist: f32, curvature: f32, cosine: f32) -> f32 {
    return dist / (1.0 + 2.0 * curvature * dist / max(abs(cosine), 0.12));
}

// A translation of the local reflecting plane along its normal produces
// twice that translation of the virtual image of a stationary object.
fn virtual_image(p: vec3<f32>, dir: vec3<f32>, dist: f32, n: vec3<f32>, moved: vec3<f32>) -> vec3<f32> {
    return p + dir * dist + 2.0 * dot(moved, n) * n;
}

// Reconnect a neighbour's ray to its finite hit for contact reflections.
fn reflection_direction(p: vec3<f32>, neighbour: vec3<f32>, dir: vec3<f32>, dist: f32) -> vec3<f32> {
    return normalize(neighbour + dir * dist - p);
}

// GGX BRDF (without Fresnel) times cosine, divided by the density at the
// original receiver. Caller tests the hemisphere and a positive density.
fn reflection_weight(a2: f32, nov: f32, nol: f32, noh: f32, density: f32) -> f32 {
    return d_ggx(a2, max(noh, 0.0)) * vis_smith_joint_approx(a2, nov, nol) * nol / density;
}
