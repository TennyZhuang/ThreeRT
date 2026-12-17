//! Offline HDR denoising, with optional matched albedo and normal guides.
pub fn oidn(
    w: usize,
    h: usize,
    color: &[f32],
    guides: Option<(&[f32], &[f32])>,
    exposure: f32,
) -> Option<Vec<f32>> {
    let len = w.checked_mul(h)?.checked_mul(3)?;
    if len == 0
        || color.len() != len
        || guides.is_some_and(|(a, n)| a.len() != len || n.len() != len)
    {
        return None;
    }
    thread_local! {
        static DEVICE: Option<oidn::Device> = oidn::Device::new().ok();
    }
    DEVICE.with(|dev| {
        let dev = dev.as_ref()?;
        let mut out = vec![0f32; len];
        let mut f = oidn::RayTracing::try_new(dev).ok()?;
        f.srgb(false)
            .hdr(true)
            .input_scale(exposure)
            .image_dimensions(w, h)
            .filter_quality(oidn::Quality::High);
        if let Some((a, n)) = guides {
            f.albedo_normal(a, n);
        }
        if let Err(e) = f.filter(color, &mut out) {
            eprintln!("oidn failed: {e:?}");
            return None;
        }
        if let Err(e) = dev.get_error() {
            eprintln!("oidn error: {e:?}");
            return None;
        }
        Some(out)
    })
}
