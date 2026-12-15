//! AAudio owns its callback thread. Only the existing audio helper opens/closes
//! the stream, including when a headset disconnects mid-buffer.
use super::*;
use ndk::audio::{
    AudioCallbackResult, AudioFormat, AudioPerformanceMode, AudioStream, AudioStreamBuilder, AudioUsage,
};

thread_local! {
    static STREAM: RefCell<Option<AudioStream>> = const { RefCell::new(None) };
}

pub fn default_rate() -> Option<f64> {
    Some(48_000.0)
}

pub fn start() -> bool {
    let Ok(builder) = AudioStreamBuilder::new() else {
        return false;
    };
    let stream = builder
        .usage(AudioUsage::Game)
        .performance_mode(AudioPerformanceMode::LowLatency)
        .format(AudioFormat::PCM_Float)
        .sample_rate(sample_rate() as i32)
        .channel_count(2)
        .data_callback(Box::new(|_, data, frames| {
            if frames <= 0 || data.is_null() {
                return AudioCallbackResult::Stop;
            }
            // SAFETY: AAudio grants the callback exclusive write access to exactly
            // frames stereo PCM_Float samples. No pointer escapes the callback.
            let dst = unsafe { std::slice::from_raw_parts_mut(data.cast::<[f32; 2]>(), frames as usize) };
            render_into(dst.len(), |offset, left, right| {
                for (i, frame) in dst[offset..offset + left.len()].iter_mut().enumerate() {
                    *frame = [left[i].clamp(-1., 1.), right[i].clamp(-1., 1.)];
                }
            });
            AudioCallbackResult::Continue
        }))
        .error_callback(Box::new(|_, _| {
            // A route can disappear before the first data callback. Use the
            // frozen clock to finish that transition and let the helper retry.
            if STATE.load(Ordering::SeqCst) == STARTING {
                DEV_BASE.store(FROZEN_BASE.load(Ordering::SeqCst), Ordering::SeqCst);
                FRAMES.store(0, Ordering::SeqCst);
                STATE.store(RUNNING, Ordering::SeqCst);
            }
            STOP_REQUESTED.store(true, Ordering::SeqCst);
            if let Ok(guard) = HELPER.try_lock() {
                if let Some(helper) = guard.as_ref() {
                    helper.unpark();
                }
            }
        }))
        .open_stream();
    let Ok(stream) = stream else { return false };
    if stream.request_start().is_err() {
        return false;
    }
    STREAM.set(Some(stream));
    true
}

pub fn stop() {
    if let Some(stream) = STREAM.take() {
        let _ = stream.request_stop();
        // Dropping the stream closes AAudio before the helper drains mixer state.
    }
}
