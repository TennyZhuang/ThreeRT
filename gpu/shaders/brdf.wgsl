// Shared by the path tracer and WebGPU ray queries.
// Unpolarised Fresnel reflectance: `c` the cosine on the incident side, `eta` = n(far) / n(incident); 1 at total
// internal reflection (Walter eq. 22).
fn fresnel_dielectric(c: f32, eta: f32) -> f32 {
    let g2 = eta * eta - 1.0 + c * c;
    if (g2 <= 0.0) { return 1.0; }
    let g = sqrt(g2);
    let a = (g - c) / (g + c);
    let b = (c * (g + c) - 1.0) / (c * (g - c) + 1.0);
    return 0.5 * a * a * (1.0 + b * b);
}

// Thin-walled Air->Glass->Air slab reflectance with infinite internal inter-reflections: R = 2 F / (1 + F).
fn fresnel_dielectric_thin(c: f32, ior: f32) -> f32 {
    let f = fresnel_dielectric(c, ior);
    return (2.0 * f) / (1.0 + f);
}

// Smith's Lambda (GGX) at |cosine| c: g1 = 1 / (1 + Lambda).
fn lambda_ggx(a2: f32, c: f32) -> f32 {
    let c2 = c * c;
    return 0.5 * (sqrt(1.0 + a2 * (1.0 - c2) / max(c2, 1e-8)) - 1.0);
}

// The microfacet terms of the specular lobes (a2 = alpha^2, alpha = roughness^2: Burley 2012).
// The GGX (Trowbridge-Reitz) distribution of microfacet normals: Walter et al., "Microfacet Models for Refraction
// through Rough Surfaces", EGSR 2007, eq. 33, written over cos(theta_h): a2 / (pi ((n.h)^2 (a2 - 1) + 1)^2), the
// denominator arranged as in Lagarde & de Rousiers 2014, Listing 2 (`D_GGX`). (In f32 a mirror's a2, 1.6e-7 at the
// roughness floor of 0.02, is a few steps of n.h below 1: light samples see such a lobe coarsely whatever the
// arrangement; BSDF samples divide by the same D.)
fn d_ggx(a2: f32, noh: f32) -> f32 {
    let d = (noh * a2 - noh) * noh + 1.0;
    return a2 / (PI * d * d);
}

// The visibility V = G2 / (4 n.v n.l) of the height-correlated Smith masking-shadowing for GGX (Heitz, "Understanding
// the Masking-Shadowing Function in Microfacet-Based BRDFs", JCGT 2014: G2 = 1 / (1 + Lambda(v) + Lambda(l)), which is
// V = 0.5 / (n.l sqrt(a2 + (1 - a2) (n.v)^2) + n.v sqrt(a2 + (1 - a2) (n.l)^2))), with each square root
// sqrt(a2 + (1 - a2) c^2) replaced by alpha + (1 - alpha) c, exact at c = 0, c = 1, alpha = 0 and alpha = 1: the
// denominator becomes a blend of 2 n.l n.v and n.l + n.v by alpha (Hammon, "PBR Diffuse Lighting for GGX+Smith
// Microsurfaces", GDC 2017; Filament, `V_SmithGGXCorrelated_Fast`, Apache-2.0,
// https://github.com/google/filament/blob/main/shaders/src/surface_brdf.fs). No square root over the directions; the
// one here turns the lobes' a2 back into alpha. (lib.rs `specular_albedo` and `glass_energy` integrate this form.)
fn vis_smith_joint_approx(a2: f32, nov: f32, nol: f32) -> f32 {
    return 0.5 / max(mix(2.0 * nol * nov, nol + nov, sqrt(a2)), 1e-7);
}

// Fresnel reflectance by Schlick's approximation ("An Inexpensive BRDF Model for Physically-based Rendering", 1994)
// with a reflectance at grazing incidence: f0 + (f90 - f0) (1 - v.h)^5.
fn f_schlick(f0: vec3<f32>, f90: vec3<f32>, voh: f32) -> vec3<f32> {
    let c = 1.0 - voh;
    let c2 = c * c;
    return f0 + (f90 - f0) * (c2 * c2 * c);
}

// Dielectric clear film (IOR 1.5). Both callers layer the base using their
// own directional energy estimate and multiply the lobe by coverage.
fn clearcoat_ggx(a2: f32, noh: f32, nov: f32, nol: f32, voh: f32) -> f32 {
    return d_ggx(a2, noh) * vis_smith_joint_approx(a2, nov, nol)
        * f_schlick(vec3<f32>(0.04), vec3<f32>(1.0), voh).x;
}
