//! Shared Android and iOS surface acquisition. A timeout can be retried once.
//! An occluded window skips presentation until a future frame.
use wgpu::CurrentSurfaceTexture;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum SurfaceError { Timeout, Occluded, Lost, Outdated, Validation }

impl std::fmt::Display for SurfaceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "{self:?}") }
}

pub(crate) struct Acquired<T> {
    pub(crate) image: T,
    suboptimal: bool,
}

pub(crate) type Acquisition = Result<Acquired<wgpu::SurfaceTexture>, SurfaceError>;

pub(crate) fn next(surface: &wgpu::Surface<'_>) -> Acquisition {
    match surface.get_current_texture() {
        CurrentSurfaceTexture::Success(image) => Ok(Acquired { image, suboptimal: false }),
        CurrentSurfaceTexture::Suboptimal(image) => Ok(Acquired { image, suboptimal: true }),
        CurrentSurfaceTexture::Timeout => Err(SurfaceError::Timeout),
        CurrentSurfaceTexture::Occluded => Err(SurfaceError::Occluded),
        CurrentSurfaceTexture::Outdated => Err(SurfaceError::Outdated),
        CurrentSurfaceTexture::Lost => Err(SurfaceError::Lost),
        CurrentSurfaceTexture::Validation => Err(SurfaceError::Validation),
    }
}

/// Call only after the last image has been presented and any display worker drained.
/// A suboptimal image is still usable. Defer reconfiguration until the next acquire.
pub(crate) fn frame<T>(
    reconfigure_next: &mut bool,
    mut acquire: impl FnMut(bool) -> Result<Acquired<T>, SurfaceError>,
    device_lost: impl Fn() -> bool,
) -> Result<Option<T>, SurfaceError> {
    let mut retried_timeout = false;
    let mut configure = std::mem::take(reconfigure_next);
    let mut reconfigured = configure;
    loop {
        let error = match acquire(configure) {
            Ok(frame) => {
                *reconfigure_next = frame.suboptimal;
                return Ok(Some(frame.image));
            }
            Err(error) => error,
        };
        if device_lost() {
            return Err(error);
        }
        match error {
            SurfaceError::Occluded => return Ok(None),
            SurfaceError::Timeout if !retried_timeout => {
                log::warn!("Surface acquire timed out, retrying once");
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
    ) -> (Vec<bool>, Result<Option<()>, SurfaceError>) {
        let mut calls = Vec::new();
        let mut errors = errors.into_iter();
        let mut pending = false;
        let result = frame(
            &mut pending,
            |configure| {
                calls.push(configure);
                errors.next().map_or(Ok(Acquired { image: (), suboptimal: false }), Err)
            },
            || lost,
        );
        (calls, result)
    }

    #[test]
    fn bounded_retry_preserves_configuration_and_final_error() {
        assert_eq!(simulate([], false), (vec![false], Ok(Some(()))));
        assert_eq!(simulate([Timeout], false), (vec![false, false], Ok(Some(()))));
        assert_eq!(
            simulate([Timeout, Timeout], false),
            (vec![false, false], Err(Timeout))
        );
        assert_eq!(
            simulate([Lost, Timeout], false),
            (vec![false, true, false], Ok(Some(())))
        );
        assert_eq!(
            simulate([Timeout, Outdated], false),
            (vec![false, false, true], Ok(Some(())))
        );
        assert_eq!(simulate([Outdated, Lost], false), (vec![false, true], Err(Lost)));
        assert_eq!(
            simulate([Timeout, Validation], false),
            (vec![false, false], Err(Validation))
        );
    }

    #[test]
    fn occlusion_skips_presentation_without_retrying() {
        assert_eq!(simulate([Occluded], false), (vec![false], Ok(None)));
        assert_eq!(simulate([Outdated, Occluded], false), (vec![false, true], Ok(None)));
    }

    #[test]
    fn use_a_suboptimal_image_then_reconfigure_once_before_the_next_acquire() {
        let mut pending = false;
        let mut calls = Vec::new();
        for (image, suboptimal) in [(1, true), (2, false), (3, false)] {
            let got = frame(
                &mut pending,
                |configure| {
                    calls.push(configure);
                    Ok(Acquired { image, suboptimal })
                },
                || false,
            );
            assert_eq!(got, Ok(Some(image)));
            assert_eq!(pending, suboptimal);
        }
        assert_eq!(calls, [false, true, false]);
    }

    #[test]
    fn never_retry_a_lost_device_or_nonrecoverable_surface() {
        for error in [Lost, Outdated, Timeout, Occluded] {
            assert_eq!(simulate([error.clone()], true), (vec![false], Err(error)));
        }
        assert_eq!(simulate([Validation], false), (vec![false], Err(Validation)));
    }
}
