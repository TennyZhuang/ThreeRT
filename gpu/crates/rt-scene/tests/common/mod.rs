use threert_gpu::{GpuContext, RAY_QUERY, device_descriptor, select_adapter};

pub fn gpu() -> Option<GpuContext> {
    let Ok((instance, adapter)) = pollster::block_on(select_adapter(
        wgpu::InstanceDescriptor::new_without_display_handle(),
        wgpu::PowerPreference::HighPerformance,
        true,
    )) else {
        return None;
    };
    if !threert_gpu::rays_allowed() || !adapter.features().contains(RAY_QUERY) {
        return None;
    }
    let desc = device_descriptor(
        "scene test",
        RAY_QUERY,
        adapter.limits(),
        Default::default(),
    );
    let gpu = pollster::block_on(GpuContext::request(
        instance,
        adapter,
        desc,
        wgpu::Features::empty(),
        None,
    ))
    .unwrap();
    eprintln!("Building test scene on {}", gpu.adapter_info.name);
    Some(gpu)
}
