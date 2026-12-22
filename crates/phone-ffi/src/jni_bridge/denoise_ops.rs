//! JNI exports for `com.streamwizard.irl.media.audio.NativeDenoiser`
//! (SWIRL-301): mic noise reduction on the capture thread. Same rules as
//! the sender exports (no panic crosses JNI, handles are table ids).

use super::*;
use crate::denoise::{DELAY_FRAMES, Denoiser};

static DENOISERS: Handles<Mutex<Denoiser>> = Handles::new();

/// `nativeDelayFrames(): Int`: the fixed input-to-output delay, frames at 48 kHz.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_media_audio_NativeDenoiser_nativeDelayFrames<
    'l,
>(
    _env: JNIEnv<'l>,
    _class: JClass<'l>,
) -> jint {
    DELAY_FRAMES as jint
}

/// `nativeCreate(channels: Int): Long`: a handle (> 0), or 0 for an
/// unsupported channel count (1 and 2 work).
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_media_audio_NativeDenoiser_nativeCreate<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    channels: jint,
) -> jlong {
    guard(&mut env, 0, |_| {
        let d = usize::try_from(channels).ok().and_then(Denoiser::new);
        Ok(d.map_or(0, |d| DENOISERS.insert(Arc::new(Mutex::new(d)))))
    })
}

/// `nativeProcess(handle: Long, pcm: ShortBuffer, offset: Int, frames: Int): Boolean`:
/// denoises `frames` interleaved frames of the direct buffer from `offset`
/// (in shorts) in place. False for an unknown handle (buffer untouched).
/// `IllegalArgumentException` for a non-direct buffer or a bad range.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_media_audio_NativeDenoiser_nativeProcess<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
    pcm: JObject<'l>,
    offset: jint,
    frames: jint,
) -> jboolean {
    guard(&mut env, JNI_FALSE, |env| {
        let Some(entry) = DENOISERS.get(handle) else {
            return Ok(JNI_FALSE);
        };
        let mut d = entry.lock().unwrap_or_else(PoisonError::into_inner);
        if pcm.is_null() {
            return Err(illegal_argument("pcm is null"));
        }
        // The jni crate's direct-buffer calls are typed for ByteBuffer; JNI takes any Buffer.
        let buf = JByteBuffer::from(pcm);
        let (addr, capacity) = match (
            env.get_direct_buffer_address(&buf),
            env.get_direct_buffer_capacity(&buf),
        ) {
            (Ok(a), Ok(c)) if !a.is_null() && a.align_offset(2) == 0 => (a, c),
            _ => {
                return Err(illegal_argument(
                    "pcm must be a direct, aligned ShortBuffer",
                ));
            }
        };
        let shorts = frames.checked_mul(d.channels() as jint);
        let (offset, length) = shorts
            .and_then(|n| buffer_range(capacity, offset, n))
            .ok_or_else(|| illegal_argument("offset/frames outside the buffer"))?;
        // SAFETY: for a ShortBuffer, the address is its first short and the
        // capacity counts shorts (JNI spec), so `offset + length <= capacity`
        // stays inside it; native order, as the Kotlin side allocates it. The
        // local ref keeps the buffer alive; only the capture thread touches
        // these samples during the call.
        let samples =
            unsafe { std::slice::from_raw_parts_mut(addr.cast::<i16>().add(offset), length) };
        d.process(samples);
        Ok(JNI_TRUE)
    })
}

/// `nativeDestroy(handle: Long)`: unknown and already destroyed handles are a no-op.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_media_audio_NativeDenoiser_nativeDestroy<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
) {
    guard(&mut env, (), |_| {
        DENOISERS.remove(handle);
        Ok(())
    });
}
