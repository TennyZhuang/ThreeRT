// Adapt the shared FSR 1 kernels to the live renderer's storage buffers.
fn fsr_read(q: vec2u) -> vec3f { return fb[q.y * L.isz.x + q.x].rgb; }
fn fsr_write(id: vec2u, color: vec3f) {
    let i = id.y * L.size.x + id.x;
    let img = vec4<f32>(color, dof_coc(sample_vel[sample_under(id.x, id.y)].z));
    if (L.misc2.z > 0.0 || L.dof.x > 0.0) { sb[i] = img; } else { fa[i] = img; }
}
