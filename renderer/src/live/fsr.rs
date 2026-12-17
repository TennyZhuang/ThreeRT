//! FidelityFX Super Resolution 1: EASU upsampling, then RCAS sharpening into the live HDR post target.
use super::{gpu, layout, targets, Targets};

fn source() -> String {
    [targets::live_source(), include_str!("../../shaders/fsr.wgsl"), threert_reconstruction::fsr::KERNEL].concat()
}

pub(super) struct Fsr(threert_reconstruction::fsr::Fsr);

impl Fsr {
    pub(super) fn new(g: &gpu::Gpu, targets: &Targets, output: [u32; 2]) -> Self {
        let entry = |name| wgpu::BindGroupEntry {
            binding: layout::binding(name).binding,
            resource: if name == "L" { targets.params.as_entire_binding() } else { targets.buf(name).binding() },
        };
        Self(threert_reconstruction::fsr::Fsr::new(g, source(), &["L", "fb"].map(entry),
            &["L", "sample_vel", "fa", "sb"].map(entry), output))
    }

    pub(super) fn encode(&self, encoder: &mut wgpu::CommandEncoder) { self.0.encode(encoder) }
}

#[cfg(test)]
mod tests {
    #[test]
    fn fsr_shader_only_binds_composed_hdr_depth_and_post_targets() {
        let src = super::source();
        let module = naga::front::wgsl::parse_str(&src).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&src)));
        let info = naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all())
            .validate(&module).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&src)));
        for (name, expected) in [("fsr_easu", &["fb"][..]), ("fsr_rcas_to_post", &["fa", "sample_vel", "sb"][..])] {
            let k = module.entry_points.iter().position(|e| e.name == name).unwrap();
            let entry = info.get_entry_point(k);
            let mut buffers: Vec<_> = module.global_variables.iter()
                .filter(|(h, v)| matches!(v.space, naga::AddressSpace::Storage { .. }) && !entry[*h].is_empty())
                .map(|(_, v)| v.name.as_deref().unwrap())
                .collect();
            buffers.sort_unstable();
            assert_eq!(buffers, expected, "{name}");
        }
    }
}
