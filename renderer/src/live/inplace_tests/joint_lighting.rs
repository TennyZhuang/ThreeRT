//! One-sample radiance at the reconstruction boundary. No vendor SDK or temporal filter in the test provider.

use super::*;
use serde_json::json;

const PROBE: &str = "custom:lighting";

/// Composite the packed lighting and premultiplied overlay at native resolution. This exercises the
/// joint path through surface_guides, rc_joint_inputs and rc_output_to_post before read_hdr returns nits.
struct Probe(wgpu::ComputePipeline);

impl JointProvider for Probe {
    fn prepare(&mut self, _: &gpu::Gpu, size: ReconstructionSize) -> Result<Prepared> {
        assert_eq!(size.input, size.output);
        Ok(Prepared::ready(size))
    }

    fn encode(&mut self, f: ReconstructionFrame<'_>, j: JointGuides<'_>, e: &mut wgpu::CommandEncoder) -> Result<Option<wgpu::CommandBuffer>> {
        let inputs = [f.color, j.overlay, f.output];
        let entries: Vec<_> = inputs.into_iter().enumerate().map(|(i, view)| wgpu::BindGroupEntry {
            binding: i as u32, resource: wgpu::BindingResource::TextureView(view),
        }).collect();
        let bg = f.gpu.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None, layout: &self.0.get_bind_group_layout(0), entries: &entries,
        });
        let mut pass = e.begin_compute_pass(&Default::default());
        pass.set_pipeline(&self.0);
        pass.set_bind_group(0, &bg, &[]);
        pass.dispatch_workgroups(f.size.input[0].div_ceil(8), f.size.input[1].div_ceil(8), 1);
        Ok(None)
    }
}

fn probe(g: gpu::Gpu, w: &World) -> LiveCore {
    let module = g.device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: None,
        source: wgpu::ShaderSource::Wgsl(r#"
            @group(0) @binding(0) var light: texture_2d<f32>;
            @group(0) @binding(1) var overlay: texture_2d<f32>;
            @group(0) @binding(2) var image: texture_storage_2d<rgba16float, write>;
            @compute @workgroup_size(8,8) fn composite(@builtin(global_invocation_id) id: vec3<u32>) {
                if (any(id.xy >= textureDimensions(image))) { return; }
                let layer = textureLoad(overlay, id.xy, 0);
                let rgb = layer.rgb + (1.0 - layer.a) * textureLoad(light, id.xy, 0).rgb;
                textureStore(image, id.xy, vec4<f32>(rgb, 1.0));
            }
        "#.into()),
    });
    let pipeline = g.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
        label: None, layout: None, module: &module, entry_point: Some("composite"),
        compilation_options: Default::default(), cache: None,
    });
    let mut live = LiveCore::new(g, w, Path::new("."), &crate::default_presets_dir(), 96, 64).unwrap();
    live.fixed_dt = Some(1.0 / 60.0);
    live.view_mode = 0;
    live.register_joint_denoiser(PROBE, Probe(pipeline)).unwrap();
    live.set_reconstruction(Method::parse(PROBE).unwrap());
    live
}

fn crop(live: &mut LiveCore, method: &str, half: usize) -> Vec<Vec3> {
    live.render(1, |_, _| {});
    assert_eq!(live.reconstruction().name(), method);
    let hdr = live.read_hdr().unwrap();
    (32 - half..32 + half).flat_map(|y| (48 - half..48 + half).map(move |x| y * 96 + x))
        .map(|i| Vec3::from_slice(&hdr[3 * i..3 * i + 3])).collect()
}

fn mean(rgb: &[Vec3]) -> Vec3 {
    rgb.iter().copied().sum::<Vec3>() / rgb.len() as f32
}

/// The lamps are coincident and equally powerful. The exact red minus blue residual is zero at every wall
/// pixel, even with camera jitter. A reservoir holding on to a colour shows up in its lag-one correlation.
#[test]
fn joint_lamps_respond_on_the_first_frame_and_refresh_colour() {
    let Ok(g) = gpu::Gpu::new() else { return };
    if !g.is_native_tier() { return eprintln!("skipped: direct reservoirs require Native"); }
    let mut w = wall_world(2.0, json!({
        "name": "matte", "color": [0.8, 0.8, 0.8], "opacity": 1, "metalness": 0,
        "roughness": 1, "emissive": [0, 0, 0], "emissiveIntensity": 0, "doubleSided": true
    }));
    let place = |w: &mut World, id, z: f32| w.set_transform(id, Vec3::Z * z, glam::Quat::IDENTITY, Vec3::ONE).unwrap();
    for i in 0..32 {
        let color = if i < 16 { [1, 0, 0] } else { [0, 0, 1] };
        let lamp = serde_json::from_value(json!({
            "type": "point", "color": color, "castShadow": true, "intensity": 0.5, "radius": 0, "range": 0
        })).unwrap();
        w.set_object(100 + i, format!("lamp {i}"), None, Kind::Light(lamp), true, false).unwrap();
        place(&mut w, 100 + i, if i < 16 { -1.0 } else { 1.0 });
    }
    let mut live = probe(g, &w);
    live.direct_pass = true;
    live.light_reuse = true;
    let order = live.sc.tables.retained.light_nodes.clone();
    assert_eq!(order.len(), 32);
    w.take_changes();
    for _ in 0..16 { live.render(1, |_, _| {}); }
    assert!(live.lreuse_cap >= 96 * 64);
    let before = mean(&crop(&mut live, PROBE, 20));
    for i in 0..16 { place(&mut w, 100 + i, 1.0); }
    assert!(!live.commit(&mut w).unwrap(), "move the red lights in place");
    let first = mean(&crop(&mut live, PROBE, 20));
    for _ in 0..12 { live.render(1, |_, _| {}); }
    let mut sum = Vec3::ZERO;
    let (mut product, mut power) = (0.0f64, 0.0f64);
    let mut prev = crop(&mut live, PROBE, 20);
    for _ in 0..32 {
        let next = crop(&mut live, PROBE, 20);
        sum += mean(&next);
        for (a, b) in prev.iter().zip(&next) {
            let (x, y) = ((a.x - a.z) as f64, (b.x - b.z) as f64);
            product += x * y;
            power += (x * x + y * y) * 0.5;
        }
        prev = next;
    }
    let settled = sum / 32.0;
    let lag = product / power.max(1e-12);
    eprintln!("joint lamps before {before:?}, first {first:?}, settled {settled:?}, lag one {lag:.4}");
    assert!(before.z > 0.1 && before.x < 0.01 * before.z);
    for channel in [0, 2] {
        assert!((settled[channel] / before.z - 1.0).abs() < 0.12, "{settled:?} vs {before:?}");
        assert!((first[channel] / before.z - 1.0).abs() < 0.20, "{first:?} vs {before:?}");
    }
    assert!(lag.abs() < 0.20, "persistent lamp colour error, lag one {lag:.4}");

    // Cross the spatial split in both directions. A reservoir's slot must keep naming the same light
    // while positions update, and the stationary blue contribution must survive the edit.
    for z in [4.0, -1.0] {
        for i in 0..16 { place(&mut w, 100 + i, z); }
        assert!(!live.commit(&mut w).unwrap());
        let moved = mean(&crop(&mut live, PROBE, 20));
        let nodes = &live.sc.tables.retained.light_nodes;
        if gpu::light_tiles_on() { assert_eq!(nodes, &order, "tile indices changed after motion"); }
        for (slot, &id) in nodes.iter().enumerate() {
            let light = &live.sc.tables.lights[slot];
            assert_eq!(light.pos[2], if id < 116 { z } else { 1.0 }, "lamp {id} in slot {slot}");
            assert_eq!(light.color[if id < 116 { 0 } else { 2 }], 0.5);
        }
        assert!((moved.z / before.z - 1.0).abs() < 0.20, "blue changed at red z={z}: {moved:?} vs {before:?}");
    }
}

/// Three independent signals in the same pixels. The red sign is behind the camera, visible only in
/// reflection from the tilted normal. The wall glows green and scatters blue light from a point inside.
/// A single mean luminance could hide a missing path, or a random choice between the two sides of the pane.
#[test]
fn joint_and_builtin_keep_both_sides_of_a_shaded_window_stable() {
    let Ok(g) = gpu::Gpu::new() else { return };
    let mut w = wall_world(2.0, json!({
        "name": "window", "color": [1, 1, 1], "opacity": 1, "metalness": 0, "roughness": 0.04,
        "emissive": [0, 0, 0], "emissiveIntensity": 0, "doubleSided": true,
        "transmission": 1, "thinWalled": true, "ior": 1.46,
        "shader": { "id": "ripples", "params": [], "textures": [] }
    }));
    w.set_shader("ripples", r#"fn mf_ripples(i: MatIn, m: Material, base: MatOut) -> MatOut {
        var o = base;
        let ripple = sin(35.0 * i.wp.y + i.time * 3.0);
        o.normal = normalize(i.n + vec3<f32>(0.14 + 0.005 * ripple, 0.0, 0.0));
        o.roughness = select(0.034 + 0.013 * ripple, 0.38, i.wp.x > 0.25);
        o.base = vec3<f32>(1.0, 0.5, 0.8);
        o.animated = true;
        return o;
    }"#.into(), String::new());
    w.set_material(1, serde_json::from_value(json!({
        "name": "wall", "color": [0, 0, 1], "opacity": 1, "metalness": 0, "roughness": 1, "specularIntensity": 0,
        "emissive": [0, 1, 0], "emissiveIntensity": 2, "doubleSided": true
    })).unwrap());
    w.set_material(2, serde_json::from_value(json!({
        "name": "sign", "color": [0, 0, 0], "opacity": 1, "metalness": 0, "roughness": 1, "specularIntensity": 0,
        "emissive": [1, 0, 0], "emissiveIntensity": 60, "doubleSided": true
    })).unwrap());
    let mesh = |material| Kind::Mesh { geometry: 1, material, materials: vec![], own_blas: false };
    w.set_object(11, "pane".into(), None, mesh(3), true, false).unwrap();
    w.set_transform(11, Vec3::Z, glam::Quat::IDENTITY, Vec3::ONE).unwrap();
    w.set_object(12, "sign".into(), None, mesh(2), true, false).unwrap();
    w.set_transform(12, Vec3::new(0.57, 0.0, 3.0), glam::Quat::IDENTITY, Vec3::splat(0.33)).unwrap();
    // Lambertian wall, unit blue albedo. At the centre a point source at distance d gives I/(pi d²).
    let lamp = serde_json::from_value(json!({
        "type": "point", "color": [0, 0, 1], "castShadow": true, "radius": 0, "range": 0,
        "intensity": 2.0 * std::f32::consts::PI * 0.9 * 0.9
    })).unwrap();
    w.set_object(13, "inside".into(), None, Kind::Light(lamp), true, false).unwrap();
    w.set_transform(13, Vec3::Z * 0.9, glam::Quat::IDENTITY, Vec3::ONE).unwrap();

    // Normal-incidence thin-sheet limit of fresnel_dielectric_thin (kernel/bsdf_lighting.wgsl).
    let f = ((1.46_f32 - 1.0) / (1.46 + 1.0)).powi(2);
    let r = 2.0 * f / (1.0 + f);
    let reference = Vec3::new(60.0 * r, 2.0 * 0.5 * (1.0 - r), 2.0 * 0.8 * (1.0 - r));
    let mut live = probe(g, &w);
    live.bounces = 2;
    let mut stats = vec![];
    for (method, scale) in [(PROBE, 1.0), ("builtin", 1.0), ("builtin", 0.5)] {
        live.set_reconstruction(Method::parse(method).unwrap());
        live.set_scale(scale);
        for _ in 0..6 { live.render(1, |_, _| {}); }
        let mut prev = crop(&mut live, method, 4);
        let mut sum = Vec3::ZERO;
        let mut squared = Vec3::ZERO;
        let mut peak = 0.0f32;
        for _ in 0..16 {
            let next = crop(&mut live, method, 4);
            for (&a, &b) in prev.iter().zip(&next) {
                let diff = (a - b) / reference;
                squared += diff * diff;
                peak = peak.max((b / reference).max_element());
            }
            sum += mean(&next);
            prev = next;
        }
        let rgb = sum / 16.0;
        let rms = (squared.max_element() / (16 * prev.len()) as f32).sqrt();
        eprintln!("{method} scale {scale}, window {rgb:?} vs {reference:?}, relative delta RMS {rms:.4}, peak ratio {peak:.3}");
        stats.push((method, scale, rgb, rms, peak));
    }
    for (method, scale, rgb, rms, peak) in stats {
        assert!((rgb / reference - Vec3::ONE).abs().max_element() < 0.10, "{method} scale {scale} lost window radiance");
        assert!(rms < 0.06 && peak < 1.25, "{method} scale {scale} one-sample window flicker");
    }
    // The same material is frosted at the right. Only the clear part should see through to wall depth.
    let (iw, ih) = live.internal_size();
    let samples: Vec<[f32; 20]> = read_back(&live, &live.targets.accum, 0, u64::from(iw * ih) * gpu::SAMPLE_BYTES);
    let depth = |x| samples[(iw * (ih / 2) + x) as usize][3];
    let (clear, frosted) = (depth(iw / 2), depth(iw * 3 / 4));
    assert!((clear - 2.0).abs() < 0.1 && (frosted - 1.0).abs() < 0.2, "clear {clear}, frosted {frosted}");

    // Only the reflected sign switches off. Neither the pane nor the transmitted wall changes
    // depth, so an overlay history validated by depth alone would leave a red afterimage.
    live.set_scale(1.0);
    live.set_reconstruction(Method::parse(PROBE).unwrap());
    w.take_changes();
    for _ in 0..16 { live.render(1, |_, _| {}); }
    let lit = mean(&crop(&mut live, PROBE, 4));
    w.set_power(12, 0.0).unwrap();
    assert!(!live.commit(&mut w).unwrap(), "switch off the reflected sign in place");
    let dark = mean(&crop(&mut live, PROBE, 4));
    eprintln!("joint reflected sign {lit:?} -> {dark:?} on the first frame");
    assert!(lit.x > 0.9 * reference.x && dark.x < 0.05 * lit.x, "stale reflection {lit:?} -> {dark:?}");
    assert!((dark.y / reference.y - 1.0).abs() < 0.1 && (dark.z / reference.z - 1.0).abs() < 0.1,
        "transmission changed with the sign {lit:?} -> {dark:?}");
}

fn window_world(half_width: f32) -> World {
    let mut w = wall_world(2.0, json!({
        "name": "pane", "color": [1, 1, 1], "opacity": 1, "metalness": 0, "roughness": 0.02,
        "emissive": [0, 0, 0], "emissiveIntensity": 0, "doubleSided": true,
        "transmission": 1, "thinWalled": true, "ior": 1.5
    }));
    let pane = Kind::Mesh { geometry: 1, material: 3, materials: vec![], own_blas: false };
    w.set_object(11, "pane".into(), None, pane, true, false).unwrap();
    w.set_transform(11, Vec3::Z, glam::Quat::IDENTITY, Vec3::new(half_width, 1.0, 1.0)).unwrap();
    w
}

/// Rays from the diffuse wall around the narrow pane train the cache on the same metal panel
/// the pane reflects. Only blue light can return to the eye. The green spots have specular
/// disabled and face only the metal, which has no diffuse lobe. Using cached total irradiance
/// as the panel's lighting both invents green patches and loses the blue highlight.
#[test]
fn joint_and_builtin_keep_local_highlights_in_a_window_reflection() {
    let Ok(g) = gpu::Gpu::new() else { return };
    let mut w = window_world(0.14);
    w.set_material(1, serde_json::from_value(json!({
        "name": "wall", "color": [1, 0, 0], "opacity": 1, "metalness": 0, "roughness": 1, "specularIntensity": 0,
        "emissive": [0, 0, 0], "emissiveIntensity": 0, "doubleSided": true
    })).unwrap());
    w.set_material(2, serde_json::from_value(json!({
        "name": "panel", "color": [1, 1, 1], "opacity": 1, "metalness": 1, "roughness": 0.45,
        "emissive": [0, 0, 0], "emissiveIntensity": 0, "doubleSided": true
    })).unwrap());
    let panel = Kind::Mesh { geometry: 1, material: 2, materials: vec![], own_blas: false };
    w.set_object(12, "panel".into(), None, panel, true, false).unwrap();
    w.set_transform(12, Vec3::Z * 2.2, glam::Quat::IDENTITY, Vec3::ONE).unwrap();
    let facing_panel = glam::Quat::from_rotation_y(std::f32::consts::PI);
    for i in 0..16 {
        let (color, spec) = if i < 8 { ([0, 0, 1], 1) } else { ([0, 1, 0], 0) };
        let lamp = serde_json::from_value(json!({
            "type": "spot", "color": color, "castShadow": true, "radius": 0, "range": 0, "intensity": 0.5,
            "angle": 0.7, "penumbra": 0.1, "specularScale": spec
        })).unwrap();
        w.set_object(100 + i, format!("spot {i}"), None, Kind::Light(lamp), true, false).unwrap();
        w.set_transform(100 + i, Vec3::Z * 1.2, facing_panel, Vec3::ONE).unwrap();
    }
    let mut live = probe(g, &w);
    live.bounces = 3;
    // On axis the thin sheet reflects 1/13. Before multiple-scattering compensation the
    // metal's GGX response is D/4 = 1/(4*pi*roughness^4) for 4 cd at 1 m. The 8x8 crop
    // averages over the falloff either side of the peak.
    let peak = 1.0 / (13.0 * std::f32::consts::PI * 0.45_f32.powi(4));
    let cold = mean(&crop(&mut live, PROBE, 4));
    assert!((0.55 * peak..1.2 * peak).contains(&cold.z) && cold.y < 0.05 * peak, "cold {cold:?} vs peak {peak}");
    let mut stats = vec![];
    for (method, scale) in [(PROBE, 1.0), ("builtin", 0.5)] {
        live.set_reconstruction(Method::parse(method).unwrap());
        live.set_scale(scale);
        for _ in 0..24 { live.render(1, |_, _| {}); }
        let mut sum = Vec3::ZERO;
        let mut green_peak = 0.0_f32;
        for _ in 0..16 {
            let next = crop(&mut live, method, 4);
            sum += mean(&next);
            for pixel in next { green_peak = green_peak.max(pixel.y); }
        }
        let warm = sum / 16.0;
        eprintln!("{method} window highlight cold {cold:?}, warm {warm:?}, peak green {green_peak:.4}");
        stats.push((method, warm, green_peak));
    }
    for (method, warm, green_peak) in stats {
        assert!(green_peak < 0.10 * cold.z, "{method} diffuse-only light on metal, peak green {green_peak}");
        assert!((warm.z / cold.z - 1.0).abs() < 0.30, "{method} highlight changed from {cold:?} to {warm:?}");
    }
}

/// A grazing glossy surface behind a clear pane. The unlit strip is visible to mirror-like
/// rays alone, so the band measures the reconstruction of the glossy lobe, independently of
/// direct light sampling. The red diffuse lobe competes for rays but cannot return cyan.
#[test]
fn joint_glossy_band_through_a_window_keeps_energy_and_stays_stable() {
    let Ok(g) = gpu::Gpu::new() else { return };
    if !g.is_native_tier() { return eprintln!("skipped: joint specular resolve requires Native"); }
    let mut w = window_world(1.0);
    w.set_material(1, serde_json::from_value(json!({
        "name": "gloss", "color": [1, 0, 0], "opacity": 1, "metalness": 0, "roughness": 0.18,
        "emissive": [0, 0, 0], "emissiveIntensity": 0, "doubleSided": true
    })).unwrap());
    // The normal (0,3,1)/sqrt(10) reflects the centre ray (0,0,-1) into (0,0.6,-0.8).
    // At z=-1 that ray hits the centre of the strip. Its direct image is 17 rows higher.
    let tilt = glam::Quat::from_rotation_x(-3.0_f32.atan());
    w.set_transform(10, Vec3::ZERO, tilt, Vec3::splat(4.0)).unwrap();
    w.set_material(2, serde_json::from_value(json!({
        "name": "strip", "color": [0, 1, 1], "opacity": 1, "metalness": 0, "roughness": 1,
        "emissive": [0, 0, 0], "emissiveIntensity": 0, "doubleSided": true, "unlit": true
    })).unwrap());
    let strip = Kind::Mesh { geometry: 1, material: 2, materials: vec![], own_blas: false };
    w.set_object(12, "strip".into(), None, strip, true, false).unwrap();
    w.set_transform(12, Vec3::new(0.0, 0.75, -1.0), glam::Quat::IDENTITY, Vec3::new(1.5, 0.12, 1.0)).unwrap();

    let mut live = probe(g, &w);
    live.bounces = 2;
    for _ in 0..8 { live.render(1, |_, _| {}); }
    // Integrating the engine's GGX D*V*F*NoL times the solid angle of the strip
    // (cos_light * dA / distance²), then multiplying by the sheet transmission 12/13,
    // gives ~0.107 in the middle four rows and <0.005 six to eight rows off axis.
    // Jitter alone gives ~0.11 relative RMS between frames. Allow residual sampling
    // noise while rejecting the near on/off signal of a single glossy ray.
    let band = 10 * 24..14 * 24;
    let mut prev = crop(&mut live, PROBE, 12);
    let (mut sum, mut outside, mut delta) = (0.0_f32, 0.0_f32, 0.0_f32);
    for _ in 0..32 {
        let next = crop(&mut live, PROBE, 12);
        for i in band.clone() {
            sum += next[i].y;
            delta += (next[i].y - prev[i].y).powi(2);
        }
        for i in (4 * 24..6 * 24).chain(18 * 24..20 * 24) { outside += next[i].y; }
        prev = next;
    }
    let count = (32 * band.len()) as f32;
    let energy = sum / count;
    let shoulders = outside / count;
    let rms = (delta / count).sqrt() / energy.max(1e-6);
    eprintln!("joint glossy band {energy:.4}, outside {shoulders:.4}, relative delta RMS {rms:.3}");
    assert!((0.070..0.145).contains(&energy), "glossy band radiance {energy}");
    assert!(shoulders < 0.20 * energy, "lost band contrast, centre {energy} vs outside {shoulders}");
    assert!(rms < 0.60, "glossy band flicker, relative delta RMS {rms}");
}

/// A white ceiling reflected by a 45-degree glossy wall. Only the left half of the view
/// crosses glass. Two adjoining panes absorb all or half of the red so the test also
/// catches applying the tint twice. Fresnel and any sampling noise scale all channels alike.
#[test]
fn joint_glossy_reflection_takes_the_tint_of_its_own_camera_ray() {
    let Ok(g) = gpu::Gpu::new() else { return };
    if !g.is_native_tier() { return eprintln!("skipped: joint specular resolve requires Native"); }
    let mut w = window_world(0.5);
    let mesh = |material| Kind::Mesh { geometry: 1, material, materials: vec![], own_blas: false };
    for (id, material, y, red) in [(11, 3, 0.5, 0.0), (13, 4, -0.5, 0.5)] {
        let mut pane = w.materials[&3].clone();
        pane.color = [red, 1.0, 1.0];
        w.set_material(material, pane);
        w.set_object(id, "glass".into(), None, mesh(material), true, false).unwrap();
        w.set_transform(id, Vec3::new(-0.5, y, 1.0), glam::Quat::IDENTITY, Vec3::new(0.5, 0.5, 1.0)).unwrap();
    }
    let mut wall = w.materials[&1].clone();
    wall.color = [1.0; 3];
    wall.metalness = 1.0;
    wall.roughness = 0.20;
    w.set_material(1, wall);
    w.set_transform(10, Vec3::ZERO, glam::Quat::from_rotation_x(-std::f32::consts::FRAC_PI_4), Vec3::ONE).unwrap();
    let mut ceiling = w.materials[&2].clone();
    ceiling.color = [1.0; 3];
    ceiling.unlit = true;
    w.set_material(2, ceiling);
    w.set_object(12, "ceiling".into(), None, mesh(2), true, false).unwrap();
    w.set_transform(12, Vec3::Y * 0.7, glam::Quat::from_rotation_x(std::f32::consts::FRAC_PI_2), Vec3::splat(0.85)).unwrap();

    let mut live = probe(g, &w);
    live.bounces = 2;
    w.take_changes();
    let mut seam = [Vec3::ZERO; 2];
    // Three columns each side of the vertical edge. Stay clear of the horizontal seam.
    let mut sums = [Vec3::ZERO; 4];
    for _ in 0..16 {
        let pixels = crop(&mut live, PROBE, 12);
        for (k, start) in [(0, 0), (2, 16)] {
            for row in pixels.chunks_exact(24).skip(start).take(8) {
                sums[k] += mean(&row[9..12]);
                sums[k + 1] += mean(&row[12..15]);
            }
        }
        // The horizontal seam projects exactly between rows 31 and 32. Both rows
        // stay fully inside their own pane throughout the subpixel jitter cycle.
        for (sum, row) in seam.iter_mut().zip(pixels.chunks_exact(24).skip(11)) {
            *sum += mean(&row[..8]) / 16.0;
        }
    }
    // Only the lower pane changes, from half to full red absorption. Allow three
    // frames to settle, then sample its interior away from both edges.
    let mut pane = w.materials[&4].clone();
    pane.color[0] = 0.0;
    w.set_material(4, pane);
    assert!(!live.commit(&mut w).unwrap(), "change the tint in place");
    for _ in 0..3 { live.render(1, |_, _| {}); }
    let mut edited = Vec3::ZERO;
    for row in crop(&mut live, PROBE, 12).chunks_exact(24).skip(16) { edited += mean(&row[..8]) / 8.0; }
    let means = sums.map(|sum| sum / (16.0 * 8.0));
    eprintln!("joint glass edge, inside and outside each pane {means:?}, seam {seam:?}, edited {edited:?}");
    let extra = [(seam[0], 0.0), (seam[1], 0.5), (edited, 0.0)];
    for (rgb, red) in means.into_iter().zip([0.0, 1.0, 0.5, 1.0]).chain(extra) {
        let expected = Vec3::new(red, 1.0, 1.0);
        assert!(rgb.y > 0.5 && (rgb / rgb.y - expected).abs().max_element() < 0.03,
            "expected relative colour {expected:?}, got {rgb:?}");
    }
}

/// The glossy band changes hue without changing luminance, motion or depth. The red
/// diffuse wall cannot return either colour. Any blue after the edit is old reflection.
#[test]
fn joint_glossy_band_through_a_window_follows_a_colour_change() {
    let Ok(g) = gpu::Gpu::new() else { return };
    if !g.is_native_tier() { return eprintln!("skipped: joint specular resolve requires Native"); }
    let mut w = window_world(1.0);
    let mut wall = w.materials[&1].clone();
    wall.color = [1.0, 0.0, 0.0];
    wall.roughness = 0.18;
    w.set_material(1, wall);
    w.set_transform(10, Vec3::ZERO, glam::Quat::from_rotation_x(-3.0_f32.atan()), Vec3::splat(4.0)).unwrap();
    let mut strip = w.materials[&2].clone();
    strip.unlit = true;
    strip.color = [0.0, 0.0, 1.0];
    w.set_material(2, strip.clone());
    let mesh = Kind::Mesh { geometry: 1, material: 2, materials: vec![], own_blas: false };
    w.set_object(12, "strip".into(), None, mesh, true, false).unwrap();
    w.set_transform(12, Vec3::new(0.0, 0.75, -1.0), glam::Quat::IDENTITY, Vec3::new(1.5, 0.12, 1.0)).unwrap();

    let mut live = probe(g, &w);
    live.bounces = 2;
    w.take_changes();
    let band = |live: &mut LiveCore| mean(&crop(live, PROBE, 12)[10 * 24..14 * 24]);
    for _ in 0..32 { live.render(1, |_, _| {}); }
    let blue = (0..8).map(|_| band(&mut live).z).sum::<f32>() / 8.0;
    // Equal luminance in kernel/bsdf_lighting.wgsl. The band should retain the same
    // radiance after dividing out the new strip intensity.
    let green = 0.0722 / 0.7152;
    strip.color = [0.0, green, 0.0];
    w.set_material(2, strip);
    assert!(!live.commit(&mut w).unwrap(), "recolour the strip in place");
    let after: [Vec3; 8] = std::array::from_fn(|_| band(&mut live));
    let settled = mean(&after[3..]);
    eprintln!("joint glossy band blue {blue:.4}, first eight frames {after:?}");
    assert!(blue > 0.06 && after[0].z < 0.75 * blue && after[0].y > 0.25 * green * blue,
        "no immediate colour response, blue {blue}, first {:?}", after[0]);
    assert!(after[3..].iter().all(|rgb| rgb.z < 0.10 * blue), "old reflection after four frames");
    assert!((settled.y / (green * blue) - 1.0).abs() < 0.30, "replacement reflection {settled:?}");

    // Let the green history fill. With the only source black, no colour remains on
    // any path. Allow a short blend, but the band must fade even without a new hue.
    for _ in 0..24 { live.render(1, |_, _| {}); }
    let mut dark = w.materials[&2].clone();
    dark.color = [0.0; 3];
    w.set_material(2, dark);
    assert!(!live.commit(&mut w).unwrap(), "turn the strip off in place");
    let residual: [f32; 8] = std::array::from_fn(|_| band(&mut live).max_element() / settled.y);
    eprintln!("joint glossy band after switch-off, fraction of green {residual:?}");
    assert!(residual[0] < 0.75 && residual[3..].iter().all(|&r| r < 0.10),
        "lingering reflection after switch-off {residual:?}");
}

/// The pane covers only the left half of the view. Light travels upward and slightly
/// toward +Z, so it lights the ceiling and misses the +Z-facing wall. Both crops see
/// the wall only via diffuse reflection from the ceiling. All of that path is indoors
/// except for the final trip to the camera. The clear sheet loses <1e-7 on that trip.
#[test]
fn joint_neutral_window_preserves_indirect_light_at_two_bounces() {
    let Ok(g) = gpu::Gpu::new() else { return };
    let mut w = wall_world(3.0, json!({
        "name": "pane", "color": [1, 1, 1], "opacity": 1, "metalness": 0, "roughness": 0.02,
        "emissive": [0, 0, 0], "emissiveIntensity": 0, "doubleSided": true,
        "transmission": 1, "thinWalled": true, "ior": 1.0001
    }));
    let mut matte = w.materials[&1].clone();
    matte.specular_intensity = Some(0.0);
    w.set_material(1, matte);
    let mesh = |material| Kind::Mesh { geometry: 1, material, materials: vec![], own_blas: false };
    w.set_object(11, "window".into(), None, mesh(3), true, false).unwrap();
    w.set_transform(11, Vec3::new(-1.0, 0.0, 2.5), glam::Quat::IDENTITY, Vec3::ONE).unwrap();
    w.set_object(12, "ceiling".into(), None, mesh(1), true, false).unwrap();
    let down = glam::Quat::from_rotation_x(std::f32::consts::FRAC_PI_2);
    w.set_transform(12, Vec3::new(0.0, 0.8, 1.05), down, Vec3::new(4.0, 1.0, 1.0)).unwrap();
    let light = serde_json::from_value(json!({
        "type": "directional", "color": [1, 1, 1], "castShadow": true,
        "intensity": std::f32::consts::PI, "angularDiameter": 0.25
    })).unwrap();
    w.set_object(13, "uplight".into(), None, Kind::Light(light), true, false).unwrap();
    w.set_transform(13, Vec3::ZERO, down * glam::Quat::from_rotation_x(0.015), Vec3::ONE).unwrap();

    let mut live = probe(g, &w);
    live.bounces = 2;
    for _ in 0..24 { live.render(1, |_, _| {}); }
    // Paired 8x24 regions, four columns clear of the edge. A diffuse ceiling of
    // radiance ~0.8 fills ~32% of the cosine-weighted hemisphere here, so the first
    // bounce alone gives the 0.8-albedo wall ~0.20. Guard against two black regions.
    let (mut pane, mut open) = (0.0, 0.0);
    for _ in 0..32 {
        for row in crop(&mut live, PROBE, 12).chunks_exact(24) {
            pane += mean(&row[..8]).y;
            open += mean(&row[16..]).y;
        }
    }
    let (pane, open) = (pane / (32.0 * 24.0), open / (32.0 * 24.0));
    eprintln!("two-bounce indirect light through glass {pane:.4}, open {open:.4}");
    assert!(open > 0.10, "unlit reference wall {open:.4}");
    assert!((pane / open - 1.0).abs() < 0.15, "neutral pane changed indirect light from {open:.4} to {pane:.4}");
}

/// The static glossy-band fixture, with a long uniform strip parallel to the slide.
/// Translation along X leaves the plane, normals, view directions and section of the
/// strip under the specular lobe unchanged. The band stays in the same image rows.
#[test]
fn joint_glossy_band_through_a_window_survives_camera_translation() {
    let Ok(g) = gpu::Gpu::new() else { return };
    if !g.is_native_tier() { return eprintln!("skipped: joint specular resolve requires Native"); }
    let mut w = window_world(1.0);
    let mut ground = w.materials[&1].clone();
    ground.color = [1.0, 0.0, 0.0];
    ground.roughness = 0.18;
    w.set_material(1, ground);
    w.set_transform(10, Vec3::ZERO, glam::Quat::from_rotation_x(-3.0_f32.atan()), Vec3::splat(4.0)).unwrap();
    let mut strip = w.materials[&2].clone();
    strip.unlit = true;
    strip.color = [0.0, 1.0, 1.0];
    w.set_material(2, strip);
    let mesh = Kind::Mesh { geometry: 1, material: 2, materials: vec![], own_blas: false };
    w.set_object(12, "strip".into(), None, mesh, true, false).unwrap();
    w.set_transform(12, Vec3::new(0.0, 0.75, -1.0), glam::Quat::IDENTITY, Vec3::new(8.0, 0.12, 1.0)).unwrap();

    // Probe dispatches one invocation per traced pixel. Replicate each result 3x3
    // to exercise one-third render scale without adding any filtering or history.
    struct Third(Probe);
    impl JointProvider for Third {
        fn prepare(&mut self, _: &gpu::Gpu, size: ReconstructionSize) -> Result<Prepared> {
            assert_eq!((size.input, size.output), ([96, 64], [288, 192]));
            Ok(Prepared::ready(size))
        }
        fn encode(&mut self, f: ReconstructionFrame<'_>, j: JointGuides<'_>, e: &mut wgpu::CommandEncoder) -> Result<Option<wgpu::CommandBuffer>> {
            self.0.encode(f, j, e)
        }
    }
    let module = g.device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: None,
        source: wgpu::ShaderSource::Wgsl(r#"
            @group(0) @binding(0) var light: texture_2d<f32>;
            @group(0) @binding(1) var overlay: texture_2d<f32>;
            @group(0) @binding(2) var image: texture_storage_2d<rgba16float, write>;
            @compute @workgroup_size(8,8) fn composite(@builtin(global_invocation_id) id: vec3<u32>) {
                let layer = textureLoad(overlay, id.xy, 0);
                let rgb = layer.rgb + (1.0 - layer.a) * textureLoad(light, id.xy, 0).rgb;
                for (var y = 0u; y < 3u; y++) {
                    for (var x = 0u; x < 3u; x++) {
                        textureStore(image, id.xy * 3u + vec2<u32>(x, y), vec4<f32>(rgb, 1.0));
                    }
                }
            }
        "#.into()),
    });
    let pipeline = g.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
        label: None, layout: None, module: &module, entry_point: Some("composite"),
        compilation_options: Default::default(), cache: None,
    });
    let mut live = LiveCore::new(g, &w, Path::new("."), &crate::default_presets_dir(), 288, 192).unwrap();
    live.fixed_dt = Some(1.0 / 60.0);
    live.view_mode = 0;
    live.bounces = 2;
    live.register_joint_denoiser(PROBE, Third(Probe(pipeline))).unwrap();
    live.set_reconstruction(Method::parse(PROBE).unwrap());
    live.set_scale(1.0 / 3.0);

    // One full jitter cycle per run (frame.rs, 8 / scale²). Compare matching phases
    // in two fast passes through x=0, one in either direction. Ignore the first 22
    // frames and the slow turns. At peak speed the ground moves ~1.18 input pixels/frame.
    let camera = live.cam;
    let mut measure = |amplitude: f32| {
        let mut previous = [0.0_f32; 48 * 4];
        let (mut sum, mut delta) = (0.0_f32, 0.0_f32);
        for frame in 0..72 {
            let x = amplitude * (std::f32::consts::TAU * frame as f32 / 60.0).sin();
            live.set_camera(Camera { pos: camera.pos + Vec3::X * x, ..camera });
            live.render(1, |_, _| {});
            if !(22..=38).contains(&frame) && !(52..=68).contains(&frame) { continue; }
            assert_eq!(live.reconstruction().name(), PROBE);
            let hdr = live.read_hdr().unwrap();
            for (i, last) in previous.iter_mut().enumerate() {
                let (u, v) = (24 + i % 48, 30 + i / 48);
                let green = hdr[3 * ((3 * v + 1) * 288 + 3 * u + 1) + 1];
                if frame != 22 && frame != 52 {
                    sum += green;
                    delta += (green - *last).powi(2);
                }
                *last = green;
            }
        }
        let n = (32 * previous.len()) as f32;
        let energy = sum / n;
        (energy, (delta / n).sqrt() / energy.max(1e-6))
    };
    let (still, still_rms) = measure(0.0);
    let (moving, moving_rms) = measure(0.33);
    eprintln!("joint glossy band still {still:.4}, moving {moving:.4}, relative delta RMS {still_rms:.3} -> {moving_rms:.3}");
    // The static test gives ~0.107 at the centre. Allow 12% for sampling differences
    // over 6144 rays per run. Bound added frame-delta power separately: isolated
    // bright dots can preserve the mean. Allow an extra third of the band mean RMS.
    assert!((0.070..0.150).contains(&still) && (moving / still - 1.0).abs() < 0.12,
        "band radiance {still:.4} -> {moving:.4}");
    assert!(moving_rms < 0.70 && moving_rms.powi(2) < still_rms.powi(2) + 1.0 / 9.0,
        "band relative delta RMS {still_rms:.3} -> {moving_rms:.3}");
}

/// Both halves reflect a white Lambertian panel behind the camera. The left transmits
/// a perfect absorber, the right black sky. Both should return the same reflected light.
#[test]
fn joint_pane_reflects_a_lambertian_panel_lit_by_an_emissive_rectangle() {
    use std::f32::consts::PI;
    let Ok(g) = gpu::Gpu::new() else { return };
    if !g.is_native_tier() { return eprintln!("skipped: joint probe requires Native"); }
    let mut w = window_world(1.0);
    let mesh = |material| Kind::Mesh { geometry: 1, material, materials: vec![], own_blas: false };
    let mut black = w.materials[&2].clone();
    black.specular_intensity = Some(0.0);
    w.set_material(1, black.clone());
    w.set_transform(10, -Vec3::X, glam::Quat::IDENTITY, Vec3::ONE).unwrap();
    let mut white = black.clone();
    white.color = [1.0; 3];
    w.set_material(2, white);
    w.set_object(12, "panel".into(), None, mesh(2), true, false).unwrap();
    w.set_transform(12, Vec3::Z * 2.6, glam::Quat::IDENTITY, Vec3::ONE).unwrap();
    // The green rectangle has unit radiance and sits above all measured rays.
    // A blue point source of 1 cd, one metre from the panel, provides a control.
    black.emissive = [0.0, 1.0, 0.0];
    black.emissive_intensity = 1.0;
    w.set_material(4, black);
    w.set_object(13, "rectangle".into(), None, mesh(4), true, false).unwrap();
    w.set_transform(13, Vec3::new(0.0, 0.68, 2.2), glam::Quat::IDENTITY, Vec3::new(1.2, 0.6, 1.0)).unwrap();
    let point = serde_json::from_value(json!({
        "type": "point", "color": [0, 0, 1], "castShadow": true, "intensity": 1, "radius": 0, "range": 0
    })).unwrap();
    w.set_object(14, "point".into(), None, Kind::Light(point), true, false).unwrap();
    w.set_transform(14, Vec3::Z * 1.6, glam::Quat::IDENTITY, Vec3::ONE).unwrap();

    // Integrate d² / (pi * (d² + u² + v²)²) from (0,0) to (x,y) for parallel planes 0.4 m apart.
    fn corner(x: f32, y: f32) -> f32 {
        let (a, b) = (x.hypot(0.4), y.hypot(0.4));
        (x / a * (y / a).atan() + y / b * (x / b).atan()) / (2.0 * PI)
    }
    // Symmetric 8×6 crops, 2.6 m to the virtual panel. The thin sheet at IOR 1.5
    // reflects 1/13 at normal incidence, within 1% across these pixels.
    let pitch = 2.6 * 2.0 * 25.0_f32.to_radians().tan() / 64.0;
    let mut expected = Vec3::ZERO;
    for i in 4..12 {
        for j in 0..6 {
            let (x, y) = ((i as f32 + 0.5) * pitch, -(j as f32 + 0.5) * pitch);
            let edge = |v| corner(1.2 - x, v - y) - corner(-1.2 - x, v - y);
            let blue = 1.0 / (PI * (1.0 + x * x + y * y).powf(1.5));
            expected += Vec3::new(0.0, edge(1.28) - edge(0.08), blue) / (48.0 * 13.0);
        }
    }
    let mut live = probe(g, &w);
    live.bounces = 2;
    let mut sides = [Vec3::ZERO; 2];
    for _ in 0..64 {
        for row in crop(&mut live, PROBE, 12).chunks_exact(24).skip(12).take(6) {
            sides[0] += mean(&row[..8]) / (6.0 * 64.0);
            sides[1] += mean(&row[16..]) / (6.0 * 64.0);
        }
    }
    eprintln!("pane reflection expected {expected:?}, absorber and sky {sides:?}");
    // 3,072 samples per side give about 3.5% standard error for uniform area sampling.
    for rgb in sides {
        assert!((rgb.z / expected.z - 1.0).abs() < 0.10, "point control {rgb:?} vs {expected:?}");
        assert!((rgb.y / expected.y - 1.0).abs() < 0.20, "emitter {rgb:?} vs {expected:?}");
    }

    // Slide 9 cm either way, up to 0.46 traced pixels per frame on the virtual panel.
    // The right crop stays over sky. Its left edge at the absorber is 4 pixels
    // (11.6 cm) right of centre before translation, even at the limit of jitter.
    let camera = live.cam;
    let mut previous = [0.0_f32; 48];
    let mut moving = Vec3::ZERO;
    let mut delta = 0.0;
    for frame in 0..96 {
        let x = 0.09 * (2.0 * PI * (frame % 32) as f32 / 32.0).sin();
        live.set_camera(Camera { pos: camera.pos + Vec3::X * x, ..camera });
        // Settle for one period. Keep its last sample for the first difference.
        if frame < 31 { live.render(1, |_, _| {}); continue; }
        let pixels = crop(&mut live, PROBE, 12);
        let sky = pixels.chunks_exact(24).skip(12).take(6).flat_map(|row| &row[16..]);
        for (pixel, last) in sky.zip(&mut previous) {
            if frame >= 32 {
                moving += *pixel;
                delta += (pixel.y - *last).powi(2);
            }
            *last = pixel.y;
        }
    }
    let n = 64.0 * 48.0;
    moving /= n;
    let rms = (delta / n).sqrt() / moving.y.max(1e-6);
    eprintln!("moving sky reflection {moving:?}, relative green delta RMS {rms:.4}");
    // Across this slide both analytic means change by <1%. Green's relative
    // frame-difference RMS is about 0.057 with jitter alone. Allow sampling noise.
    assert!((moving.z / expected.z - 1.0).abs() < 0.10, "moving point control {moving:?} vs {expected:?}");
    assert!((moving.y / expected.y - 1.0).abs() < 0.20, "moving emitter {moving:?} vs {expected:?}");
    assert!(rms < 0.50, "moving sky reflection flicker, relative delta RMS {rms}");
}

#[test]
fn joint_narrow_spot_edit_clears_the_glossy_highlight_behind_glass() {
    let Ok(g) = gpu::Gpu::new() else { return };
    if !g.is_native_tier() { return eprintln!("skipped: joint probe requires Native"); }
    let mut w = window_world(1.0);
    // Under white light this dielectric has neutral specular reflection and red
    // diffuse reflection. Green isolates the highlight, red minus green the diffuse.
    let mut wall = w.materials[&1].clone();
    wall.color = [1.0, 0.0, 0.0];
    wall.roughness = 0.20;
    wall.specular_intensity = Some(0.5);
    w.set_material(1, wall);
    // The beam radius on the wall is 0.4*tan(0.065) = 26 mm. A traced pixel is
    // 4*tan(25 degrees)/64 = 29 mm, so every lit patch also has dark neighbours.
    let spot = serde_json::from_value(json!({
        "type": "spot", "color": [1, 1, 1], "castShadow": true, "intensity": 0.1,
        "radius": 0, "range": 0, "angle": 0.065, "penumbra": 0.15, "specularScale": 1
    })).unwrap();
    w.set_object(12, "spot".into(), None, Kind::Light(spot), true, false).unwrap();
    let place = |w: &mut World, z: f32| w.set_transform(12, Vec3::Z * z, glam::Quat::IDENTITY, Vec3::ONE).unwrap();
    place(&mut w, 0.4);
    let mut live = probe(g, &w);
    live.bounces = 2;
    w.take_changes();
    for _ in 0..40 { live.render(1, |_, _| {}); }
    let mut lit = Vec3::ZERO;
    for _ in 0..8 { lit += mean(&crop(&mut live, PROBE, 4)) / 8.0; }
    // Put the only light behind the wall, still pointing away. Every path is dark.
    place(&mut w, -0.4);
    assert!(!live.commit(&mut w).unwrap(), "move the spot in place");
    let after: [Vec3; 8] = std::array::from_fn(|_| mean(&crop(&mut live, PROBE, 4)));
    let spec = after.map(|rgb| rgb.y / lit.y);
    let diffuse = after.map(|rgb| (rgb.x - rgb.y) / (lit.x - lit.y));
    eprintln!("narrow spot lit {lit:?}, residual specular {spec:?}, diffuse {diffuse:?}");
    assert!(lit.y > 0.001 && lit.x - lit.y > 0.0001, "missing reference {lit:?}");
    assert!(diffuse.iter().all(|d| d.abs() < 0.05), "diffuse control {diffuse:?}");
    assert!(spec[0] < 0.75 && spec[3..].iter().all(|&s| s < 0.10), "stale highlight {spec:?}");
}
