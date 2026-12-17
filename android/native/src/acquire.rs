//! Android's Vulkan swapchain can time out while the previous frame is
//! exceptionally expensive. A timeout does not consume an image or advance
//! the Vulkan semaphore. Retry once without reconfiguring the surface.
use wgpu::CurrentSurfaceTexture;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum SurfaceError { Timeout, Occluded, Lost, Outdated, Validation }

impl std::fmt::Display for SurfaceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "{self:?}") }
}

pub(crate) fn next(surface: &wgpu::Surface<'_>) -> Result<wgpu::SurfaceTexture, SurfaceError> {
    match surface.get_current_texture() {
        CurrentSurfaceTexture::Success(frame) | CurrentSurfaceTexture::Suboptimal(frame) => Ok(frame),
        CurrentSurfaceTexture::Timeout => Err(SurfaceError::Timeout),
        CurrentSurfaceTexture::Occluded => Err(SurfaceError::Occluded),
        CurrentSurfaceTexture::Outdated => Err(SurfaceError::Outdated),
        CurrentSurfaceTexture::Lost => Err(SurfaceError::Lost),
        CurrentSurfaceTexture::Validation => Err(SurfaceError::Validation),
    }
}

pub(crate) fn frame<T>(
    mut acquire: impl FnMut(bool) -> Result<T, SurfaceError>,
    device_lost: impl Fn() -> bool,
) -> Result<T, SurfaceError> {
    let mut retried_timeout = false;
    let mut reconfigured = false;
    let mut configure = false;
    loop {
        let error = match acquire(configure) {
            Ok(frame) => return Ok(frame),
            Err(error) => error,
        };
        if device_lost() {
            return Err(error);
        }
        match error {
            SurfaceError::Timeout if !retried_timeout => {
                log::warn!("Vulkan surface acquire timed out, retrying once");
                retried_timeout = true;
                configure = false;
            }
            SurfaceError::Lost | SurfaceError::Outdated if !reconfigured => {
                reconfigured = true;
                configure = true;
            }
            _ => return Err(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use SurfaceError::*;

    fn simulate<const N: usize>(
        errors: [SurfaceError; N],
        lost: bool,
    ) -> (Vec<bool>, Result<(), SurfaceError>) {
        let mut calls = Vec::new();
        let mut errors = errors.into_iter();
        let result = frame(
            |configure| {
                calls.push(configure);
                errors.next().map_or(Ok(()), Err)
            },
            || lost,
        );
        (calls, result)
    }

    #[test]
    fn bounded_retry_preserves_configuration_and_final_error() {
        assert_eq!(simulate([], false), (vec![false], Ok(())));
        assert_eq!(simulate([Timeout], false), (vec![false, false], Ok(())));
        assert_eq!(
            simulate([Timeout, Timeout], false),
            (vec![false, false], Err(Timeout))
        );
        assert_eq!(
            simulate([Lost, Timeout], false),
            (vec![false, true, false], Ok(()))
        );
        assert_eq!(
            simulate([Timeout, Outdated], false),
            (vec![false, false, true], Ok(()))
        );
        assert_eq!(simulate([Outdated, Lost], false), (vec![false, true], Err(Lost)));
        assert_eq!(
            simulate([Timeout, Validation], false),
            (vec![false, false], Err(Validation))
        );
    }

    #[test]
    fn never_retry_a_lost_device_or_nonrecoverable_surface() {
        for error in [Lost, Outdated, Timeout] {
            assert_eq!(simulate([error.clone()], true), (vec![false], Err(error)));
        }
        for error in [Validation, Occluded] {
            assert_eq!(simulate([error.clone()], false), (vec![false], Err(error)));
        }
    }
}
