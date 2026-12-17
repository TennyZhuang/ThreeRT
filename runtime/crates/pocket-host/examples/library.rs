//! Render a bundled Android library with the same JSC guest, PocketJS renderer
//! and host slots as the device. See android/ui/preview.ts for the driver.
use std::fs;
use threert_pocket_host::{HostConfig, UiHost, android_launcher_slots, init_logging};

fn main() -> Result<(), String> {
    init_logging();
    let args: Vec<String> = std::env::args().collect();
    let script = fs::read_to_string(&args[1]).map_err(|e| e.to_string())?;
    let boot: serde_json::Value = serde_json::from_str(&args[2]).map_err(|e| e.to_string())?;
    let logical = [boot["width"].as_u64().unwrap() as u32, boot["height"].as_u64().unwrap() as u32];
    let scale = boot["dpr"].as_f64().unwrap() as f32;
    let (w, h) = ((logical[0] as f32 * scale) as u32, (logical[1] as f32 * scale) as u32);
    let format = wgpu::TextureFormat::Rgba8Unorm;
    let adapter = pollster::block_on(wgpu::Instance::default().request_adapter(&Default::default())).map_err(|e| e.to_string())?;
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default())).map_err(|e| e.to_string())?;
    let mut host = UiHost::new(
        &device,
        &queue,
        HostConfig { host_id: "android".into(), logical, scale, format, slots: android_launcher_slots() },
        move |ctx| {
            let native = ctx.object();
            canvas2d::install(ctx, native);
            ctx.global().set(ctx, "__native", native);
            ctx.global().set(ctx, "__boot", ctx.json(&boot.to_string()));
            Ok(())
        },
    )?;
    host.boot("threert", &script, &[])?;
    host.advance()?;
    for event in &args[4..] {
        let ctx = host.realm().ctx().unwrap();
        let shell = ctx.global().get(ctx, "__shellEvent");
        ctx.call(shell, None, &[ctx.json(event)])?;
        host.advance()?;
    }
    let extent = wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 };
    let tex = device.create_texture(&wgpu::TextureDescriptor {
        texture_binding_view_dimension: None,
        label: None,
        size: extent,
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    host.present(&tex.create_view(&Default::default()), (w, h), Some(wgpu::Color::BLACK))?;
    let pitch = (w * 4).next_multiple_of(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT);
    let buf = device.create_buffer(&wgpu::BufferDescriptor {
        label: None,
        size: (pitch * h) as u64,
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&Default::default());
    encoder.copy_texture_to_buffer(
        tex.as_image_copy(),
        wgpu::TexelCopyBufferInfo {
            buffer: &buf,
            layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(pitch), rows_per_image: Some(h) },
        },
        extent,
    );
    queue.submit([encoder.finish()]);
    buf.slice(..).map_async(wgpu::MapMode::Read, |result| result.expect("map snapshot"));
    device.poll(wgpu::PollType::wait_indefinitely()).map_err(|e| format!("{e:?}"))?;
    let pixels: Vec<u8> = buf.slice(..).get_mapped_range().unwrap().chunks(pitch as usize).flat_map(|row| row[..w as usize * 4].iter().copied()).collect();
    buf.unmap();
    assert!(pixels.chunks_exact(4).filter(|&p| p != &pixels[..4]).count() > pixels.len() / 80, "empty snapshot");
    host.advance()?;
    assert!(!host.changed(), "idle frame invalidated the library");
    fs::write(&args[3], canvas2d::encode_png(w, h, &pixels)).map_err(|e| e.to_string())
}
