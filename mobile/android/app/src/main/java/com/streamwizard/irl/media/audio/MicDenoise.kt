package com.streamwizard.irl.media.audio

import java.nio.ShortBuffer

/** An in-place PCM filter with a fixed delay (one capture's channels). */
interface PcmFilter {
    /** Input-to-output delay, frames: each output sample is the input this many frames earlier. */
    val delayFrames: Int

    /** Filters [frames] interleaved frames of [pcm] from its position, in place. No allocation. */
    fun process(pcm: ShortBuffer, frames: Int)

    fun close()
}

/** RNNoise in `libphone_ffi` (`crates/phone-ffi/src/denoise.rs`); [open] is null when the library is missing. */
object NativeDenoiser {
    private val loaded: Boolean by lazy { runCatching { System.loadLibrary("phone_ffi") }.isSuccess }

    /** A filter for [channels] (1 or 2) at 48 kHz, or null (no library, unsupported channels). */
    fun open(channels: Int): PcmFilter? {
        if (!loaded) return null
        val handle = runCatching { nativeCreate(channels) }.getOrDefault(0L)
        if (handle == 0L) return null
        val delay = nativeDelayFrames()
        return object : PcmFilter {
            override val delayFrames = delay

            override fun process(pcm: ShortBuffer, frames: Int) {
                nativeProcess(handle, pcm, pcm.position(), frames)
            }

            override fun close() = nativeDestroy(handle)
        }
    }

    @JvmStatic private external fun nativeDelayFrames(): Int

    @JvmStatic private external fun nativeCreate(channels: Int): Long

    @JvmStatic private external fun nativeProcess(handle: Long, pcm: ShortBuffer, offset: Int, frames: Int): Boolean

    @JvmStatic private external fun nativeDestroy(handle: Long)
}

/**
 * Noise reduction (SWIRL-301): RNNoise on the mic PCM before the meters and the encoder, the same
 * on every phone (unlike the platform `NS` effect). Switched from any thread ([set]); runs on the
 * capture thread. Only at 48 kHz (RNNoise's rate); at 44.1 kHz, or without the native library,
 * it stays off and says why once.
 *
 * The filter delays the audio by [PcmFilter.delayFrames]; [prepare] returns that delay so the
 * pump adds it to the mic delay (the samples are older than their read time). Switching on starts
 * a fresh filter (its first output is silence), switching off closes it: the timestamper's mic
 * delay change covers both edges. The pipeline keeps one, like [MicGain].
 */
class MicDenoise(
    private val open: (channels: Int) -> PcmFilter? = NativeDenoiser::open,
    private val log: (String) -> Unit = {},
) {
    @Volatile var enabled = false
        private set

    // Per capture thread: a restart can start a new capture thread before the old one has released
    // (MicrophoneAacEncoder joins it with a timeout), so each keeps and closes its own filter.
    private val filters = ThreadLocal<PcmFilter?>()
    private val filter: PcmFilter? get() = filters.get()
    private var unavailable = false
    private var rateLogged = false

    /** Any thread; takes effect at the next chunk. */
    fun set(on: Boolean) {
        enabled = on
    }

    /**
     * Capture thread, once per chunk before it is stamped: opens or closes the filter as [enabled]
     * says and returns its delay in µs while it runs (0 when off), to add to the mic delay.
     */
    fun prepare(format: PcmFormat): Long {
        if (!enabled) {
            release()
            return 0
        }
        if (format.sampleRate != SAMPLE_RATE) {
            if (!rateLogged) log("noise reduction off: capture runs at ${format.sampleRate} Hz, RNNoise needs $SAMPLE_RATE Hz")
            rateLogged = true
            return 0
        }
        val f = filter ?: openFilter(format.channels) ?: return 0
        return f.delayFrames * 1_000_000L / SAMPLE_RATE
    }

    /** Capture thread, after [prepare]: filters [pcm] from its position to its limit when the filter runs. */
    fun apply(pcm: ShortBuffer, channels: Int) {
        filter?.process(pcm, (pcm.limit() - pcm.position()) / channels)
    }

    /** Capture thread (or after capture ended): closes the filter; the next [prepare] opens a fresh one. */
    fun release() {
        filter?.close()
        filters.set(null)
    }

    private fun openFilter(channels: Int): PcmFilter? {
        if (unavailable) return null
        val f = open(channels)
        if (f == null) {
            unavailable = true
            log("noise reduction off: native denoiser not available for $channels ch")
        } else {
            log("noise reduction on: RNNoise, ${f.delayFrames} frames delay compensated")
        }
        filters.set(f)
        return f
    }

    companion object {
        const val SAMPLE_RATE = 48_000
    }
}
