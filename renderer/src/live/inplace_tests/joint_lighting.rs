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
