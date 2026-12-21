//! Windows Vulkan integration for the shared HDR/motion provider contract.
use crate::{Context, Prepared, ReconstructionFrame, ReconstructionSize, UpscaleProvider};
use anyhow::{Context as _, Result, ensure};
use ash::vk;
use std::{
    ffi::{CStr, c_char, c_void},
    os::windows::ffi::OsStrExt,
    ptr::NonNull,
    sync::Arc,
    time::Instant,
};
use wgpu::{CommandBuffer, CommandEncoder, TextureTransition, TextureUses, hal::api::Vulkan};

unsafe extern "C" {
    fn threert_fsr_create(
        path: *const u16,
        device: vk::Device,
        physical: vk::PhysicalDevice,
        lookup: vk::PFN_vkGetDeviceProcAddr,
        width: u32,
        height: u32,
        result: *mut *mut c_void,
        provider: *mut *const c_char,
    ) -> u32;
    fn threert_fsr_dispatch(
        view: *mut c_void,
        commands: vk::CommandBuffer,
        images: *const vk::Image,
        width: u32,
        height: u32,
        dx: f32,
        dy: f32,
        fov: f32,
        elapsed_ms: f32,
        reset: bool,
    ) -> u32;
    fn threert_fsr_destroy(view: *mut c_void);
}

struct Native {
    ptr: NonNull<c_void>,
    _device: wgpu::Device,
}

// SAFETY: only the owning view records commands and does so under &mut self.
// Submission callbacks hold lifetime references only. The last one may run
// on a polling thread, after the GPU is done with the context.
unsafe impl Send for Native {}
unsafe impl Sync for Native {}

impl Drop for Native {
    fn drop(&mut self) {
        // SAFETY: the device is still live and there are no outstanding frames.
        unsafe { threert_fsr_destroy(self.ptr.as_ptr()) };
    }
}

#[derive(Default)]
pub(crate) struct Fsr {
    native: Option<Arc<Native>>,
    version: String,
    last: Option<Instant>,
    output: Option<wgpu::Texture>,
}

impl UpscaleProvider for Fsr {
    fn resize_input(&mut self, _: ReconstructionSize) -> bool {
        // The dynamic context reserves the full output extent.
        self.native.is_some()
    }

    fn version(&self) -> Option<&str> {
        Some(&self.version)
    }

    fn prepare(&mut self, gpu: &Context, size: ReconstructionSize) -> Result<Prepared> {
        let exe = std::env::current_exe()?;
        let dir = exe.parent().context("no application directory")?;
        let loader = dir.join("amd_fidelityfx_loader_vk.dll");
        ensure!(
            loader.is_file() && dir.join("amd_fidelityfx_upscaler_vk.dll").is_file(),
            "missing FSR Vulkan runtime beside the executable"
        );
        let path: Vec<u16> = loader.as_os_str().encode_wide().chain([0]).collect();
        // SAFETY: handles belong to the same wgpu device. The SDK borrows them
        // until destruction, which is ordered before the retained device drop.
        let device = unsafe { gpu.device.as_hal::<Vulkan>() }.context("FSR needs Vulkan")?;
        let instance = device.shared_instance().raw_instance();
        let mut ptr = std::ptr::null_mut();
        let mut provider = std::ptr::null();
        let [w, h] = size.output;
        let code = unsafe {
            threert_fsr_create(
                path.as_ptr(),
                device.raw_device().handle(),
                device.raw_physical_device(),
                instance.fp_v1_0().get_device_proc_addr,
                w,
                h,
                &mut ptr,
                &mut provider,
            )
        };
        ensure!(
            code == 0,
            "FSR Vulkan context creation failed (code {code})"
        );
        self.native = Some(Arc::new(Native {
            ptr: NonNull::new(ptr).context("FSR returned no context")?,
            _device: gpu.device.clone(),
        }));
        // SAFETY: the bridge checked the provider name and its SDK is loaded.
        self.version = unsafe { CStr::from_ptr(provider) }
            .to_string_lossy()
            .into_owned();
        self.output = None;
        self.last = None;
        Ok(Prepared::ready(size))
    }

    fn encode(
        &mut self,
        frame: ReconstructionFrame<'_>,
        encoder: &mut CommandEncoder,
    ) -> Result<Option<CommandBuffer>> {
        let native = self
            .native
            .as_ref()
            .context("FSR was not prepared")?
            .clone();
        let views = [frame.color, frame.depth, frame.motion, frame.output];
        let mut images = [vk::Image::null(); 4];
        for (image, view) in images.iter_mut().zip(views) {
            // SAFETY: the packed inputs and output are single-level 2D images.
            // wgpu tracks them through submission via the transitions below.
            let texture =
                unsafe { view.texture().as_hal::<Vulkan>() }.context("non-Vulkan FSR image")?;
            *image = unsafe { texture.raw_handle() };
        }
        let fov = 2.0 * frame.view_to_clip[5].recip().atan();
        ensure!(fov.is_finite() && fov > 0., "invalid FSR field of view");
        let now = Instant::now();
        let ms = self
            .last
            .map_or(1000. / 60., |t| (now - t).as_secs_f32() * 1000.);
        let [w, h] = frame.size.input;
        let [dx, dy] = frame.jitter;
        // wgpu cannot see an external storage write. Register a partial copy
        // before first use to trigger its lazy clear here, not at first sampling.
        // This also keeps initialization safe if the caller drops the commands.
        let output = frame.output.texture();
        if self.output.as_ref() != Some(output) {
            let zero = frame.gpu.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("FSR output initialization"),
                size: 8,
                usage: wgpu::BufferUsages::COPY_SRC,
                mapped_at_creation: false,
            });
            encoder.copy_buffer_to_texture(
                wgpu::TexelCopyBufferInfo {
                    buffer: &zero,
                    layout: Default::default(),
                },
                output.as_image_copy(),
                wgpu::Extent3d {
                    width: 1,
                    height: 1,
                    depth_or_array_layers: 1,
                },
            );
            self.output = Some(output.clone());
        }
        encoder.transition_resources(
            std::iter::empty(),
            views
                .into_iter()
                .enumerate()
                .map(|(i, view)| TextureTransition {
                    texture: view.texture(),
                    selector: None,
                    state: if i == 3 {
                        TextureUses::STORAGE_WRITE_ONLY
                    } else {
                        TextureUses::RESOURCE
                    },
                }),
        );
        // Isolate native recording so a failed dispatch can be discarded.
        // The caller submits this immediately after the transitions, on the same queue.
        let mut commands = frame.gpu.device.create_command_encoder(&Default::default());
        // SAFETY: the SDK only records on the borrowed command buffer. It never
        // ends or submits it, and restores external resources to their input states.
        let result = unsafe {
            commands.as_hal_mut::<Vulkan, _, _>(|cmd| {
                cmd.map(|cmd| {
                    threert_fsr_dispatch(
                        native.ptr.as_ptr(),
                        cmd.raw_handle(),
                        // The SDK expects image displacement, opposite to our sample offset.
                        images.as_ptr(),
                        w,
                        h,
                        -dx,
                        -dy,
                        fov,
                        ms,
                        frame.reset || self.last.is_none(),
                    )
                })
            })
        }
        .context("missing Vulkan command buffer")?;
        ensure!(result == 0, "FSR Vulkan dispatch failed (code {result})");
        commands.on_submitted_work_done(move || drop(native));
        self.last = Some(now);
        Ok(Some(commands.finish()))
    }
}
