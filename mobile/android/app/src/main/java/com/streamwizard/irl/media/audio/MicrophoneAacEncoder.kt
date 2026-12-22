package com.streamwizard.irl.media.audio

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTimestamp
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build
import android.os.HandlerThread
import android.os.Process
import android.util.Log
import androidx.core.content.ContextCompat
import com.streamwizard.irl.media.AudioCodec
import com.streamwizard.irl.media.AudioStreamInfo
import com.streamwizard.irl.media.CaptureClock
import com.streamwizard.irl.media.EncodedFrameSink
import java.io.File
import java.nio.ByteBuffer

/**
 * Microphone → AAC-LC encoder → [sink], on two threads (architecture §3.4, audio).
 *
 * - **Capture thread** (`swirl-audio`, `THREAD_PRIORITY_URGENT_AUDIO`): only [AudioCapturePump]:
 *   blocking `AudioRecord` reads of 1024 frames (one AAC access unit) into a pool of
 *   preallocated chunks, the capture timestamp of each ([AudioTimestamper]: BOOTTIME
 *   `getTimestamp`, read-time fallback, drift slewing, overrun detection, route changes from
 *   [AudioRouteWatcher]) and the hand-off to the
 *   encoder thread ([PcmHandoff]). It never waits for the encoder and allocates nothing per read,
 *   so encoder stalls, GC pauses elsewhere and file I/O cannot overrun `AudioRecord`.
 *   `AudioRecord` itself is `CAMCORDER` (the source tuned for video recording) or the source of
 *   the [MicChoice] (SWIRL-115, [MicChoiceRouting]), 16-bit PCM, the first of [PCM_FORMAT_PREFERENCE] the device accepts, with a 1 s
 *   buffer (else 500 or 200 ms) for stalls of the capture thread itself.
 * - **Encoder thread** (`swirl-aac`, a HandlerThread at `THREAD_PRIORITY_AUDIO`): MediaCodec
 *   `audio/mp4a-latm` AAC-LC at [bitrateBps], same rate and channels, in async mode (SWIRL-480,
 *   callbacks on this thread; software encoders are
 *   fine; the platform's choice is used). The encoder delay is measured once per encoder by
 *   [AacDelayCalibration]. Output goes through [AacOutputProcessor]: `AUDIO_CONFIG`
 *   (AudioSpecificConfig) first, then one raw access unit per `AUDIO` frame, on the capture
 *   clock; the sink runs here too. If it falls a whole pool (~1.4 s) behind, the oldest queued
 *   PCM is dropped and counted; the output then has a hole, with correct timestamps around it.
 *   The loop is [AacEncoderLoop]; it alone creates and releases the codec.
 * - **Meter only** (SWIRL-383, before Go Live: `encode` false, [setEncoding]): capture, stamps,
 *   gain, noise reduction and both meters run as above, but no PCM is handed off and no
 *   MediaCodec exists; the encoder thread only runs its housekeeping (every 250 ms). Switched on,
 *   it starts a codec (the delay comes from [AacDelayCalibration]'s cache, measured at the start)
 *   and the output starts with a fresh `AUDIO_CONFIG`.
 *
 * Errors (no permission, microphone busy, encoder failure) end both threads and show in
 * [snapshot]; the caller's video keeps running. [start] and [stop] come from one control thread;
 * [snapshot] is safe from any thread.
 */
class MicrophoneAacEncoder(
    context: Context,
    private val sink: EncodedFrameSink,
    private val bitrateBps: Int = DEFAULT_BITRATE_BPS,
    private val calibrationDumpDir: File? = null,
    /** Mute switch (SWIRL-114): muted chunks are encoded as silence, on the same timestamps. */
    private val mute: MicMute? = null,
    /** Per-device mic delay (SWIRL-197), subtracted from `capture_ts` while that device is the route. */
    micDelays: MicDelaySettings? = null,
    /** Mic choice (SWIRL-115), read at every start. */
    micChoices: MicChoiceSettings? = null,
    /** Input gain (SWIRL-116), applied on the capture thread before the meters and the encoder. */
    private val gain: MicGain? = null,
    /** Noise reduction (SWIRL-301), on the capture thread after the gain; released when capture ends. */
    private val denoise: MicDenoise? = null,
    /** Overlay sound in the stream (SWIRL-363), added on the encoder thread after [mute]. */
    private val overlayMix: OverlayStreamMix? = null,
    /** SWIRL-383: false starts meter-only (capture and meters, no AAC encoder) until [setEncoding]. */
    encode: Boolean = true,
) {
    enum class State { STARTING, RUNNING, FAILED, STOPPED }

    data class Snapshot(
        val state: State,
        val error: String?,
        val format: PcmFormat?,
        val formatNote: String?,
        val bufferBytes: Int,
        val minBufferBytes: Int,
        val encoderName: String?,
        val encoderHardware: Boolean?,
        val targetBitrateBps: Int,
        val measuredBitrateBps: Long,
        val framesPerSecond: Double,
        val frames: Long,
        val bytes: Long,
        val timestampPath: AudioTimestamper.Path,
        val anchorsAccepted: Long,
        val anchorsRejected: Long,
        val timestampSteps: Long,
        val timestampsClamped: Long,
        val driftPpm: Double?,
        val lastErrorUs: Double,
        val inputLatencyUs: Long?,
        val encoderDelaySamples: Int?,
        val encoderDelayMeasured: Boolean,
        val encoderPtsMinusCaptureUs: Long?,
        val encoderPtsSpreadUs: Long,
        val captureToOutputUs: Long?,
        val lastFrameTsUs: Long?,
        val level: AudioLevel,
        val silenced: Boolean,
        val configFromEncoder: Boolean,
        val nonIncreasingTimestamps: Long,
        /** `AudioRecord.getBufferSizeInFrames()` as granted (0 before it opens). */
        val bufferFrames: Int = 0,
        /** Overruns seen in the `getTimestamp` anchors: samples the device lost. */
        val overruns: Long = 0,
        val overrunLostUs: Long = 0,
        /** PCM chunks dropped by us (encoder thread too far behind, or no timestamp in time). */
        val droppedChunks: Long = 0,
        val pcmQueueMax: Int = 0,
        val pcmQueueCapacity: Int = 0,
        /** Microphone route changes seen (headset plugged in or out). */
        val routeChanges: Long = 0,
        /** The mic delay subtracted from `capture_ts` now (SWIRL-197), µs. */
        val micDelayUs: Long = 0,
        /** PCM chunks dropped at mic delay increases (their time was already covered). */
        val micDelayDroppedChunks: Long = 0,
    )

    private val appContext = context.applicationContext
    private val micDelays: MicDelaySettings = micDelays ?: SharedPreferencesMicDelaySettings(appContext)
    private val micChoices: MicChoiceSettings = micChoices ?: SharedPreferencesMicChoiceSettings(appContext)
    private val level = LevelMeter()
    private val fastMeter = LevelMeter()

    @Volatile private var running = false

    @Volatile private var failed = false

    @Volatile private var thread: Thread? = null

    private val encodingSwitch = EncodingSwitch(encode)

    // The capture side while it runs, for [lastAudioUs].
    @Volatile private var pump: AudioCapturePump? = null

    @Volatile private var published = initialSnapshot(State.STOPPED, null)

    // The mic delay of the route while capture runs (SWIRL-197).
    @Volatile private var micDelay: MicDelayControl? = null

    /** The stream format once the encoder runs (for sinks that need it up front); null before or on failure. */
    @Volatile var streamInfo: AudioStreamInfo? = null
        private set

    val isActive: Boolean get() = running && published.state != State.FAILED

    /** Why capture ended with an error, or null (cheap: no snapshot; for the health check, SWIRL-123). */
    val failure: String? get() = published.takeIf { it.state == State.FAILED }?.let { it.error ?: "audio failed" }

    /** The system silences the microphone for another app or a call (Android 10+), checked every second. */
    val isSilenced: Boolean get() = published.silenced

    fun start() {
        if (thread != null) return
        running = true
        failed = false
        published = initialSnapshot(State.STARTING, null)
        thread = Thread(::run, "swirl-audio").also { it.start() }
    }

    /** Stops capture and encoder; blocks until the audio threads have released them (up to 2 s). */
    fun stop() {
        running = false
        thread?.let {
            it.join(2_000)
            if (it.isAlive) Log.w(TAG, "audio thread did not stop in time")
        }
        thread = null
        streamInfo = null
        if (published.state != State.FAILED) published = published.copy(state = State.STOPPED)
    }

    /**
     * SWIRL-383 (control thread): on, the encoder thread starts an AAC encoder (fresh `AUDIO_CONFIG`
     * first) and gets the PCM; off, it releases the encoder and only capture and the meters run.
     */
    fun setEncoding(on: Boolean) = encodingSwitch.set(on, CaptureClock.nowUs())

    /** The newest sign of live audio given the newest encoded frame (for the health check, [EncodingSwitch.newestUs]). */
    fun lastAudioUs(lastFrameUs: Long?): Long? = pump?.let { encodingSwitch.newestUs(it.lastReadUs, lastFrameUs) } ?: lastFrameUs

    fun snapshot(): Snapshot = published.copy(level = level.take())

    /** The level since the previous call, for the screen's fast meter (~15 Hz); separate from [snapshot]'s. */
    fun fastLevel(): AudioLevel = fastMeter.take()

    private fun initialSnapshot(state: State, error: String?) = Snapshot(
        state, error, null, null, 0, 0, null, null, bitrateBps, 0, 0.0, 0, 0, AudioTimestamper.Path.WAITING,
        0, 0, 0, 0, null, 0.0, null, null, false, null, 0, null, null, AudioLevel(LevelMeter.FLOOR_DBFS, LevelMeter.FLOOR_DBFS),
        false, false, 0,
    )

    private fun fail(message: String, e: Throwable? = null) {
        Log.e(TAG, message, e)
        publish {
            if (failed) return@publish it // keep the first error
            failed = true
            it.copy(state = State.FAILED, error = message)
        }
    }

    /** Updates [published] (the encoder thread and errors on the capture thread both write it). */
    @Synchronized
    private fun publish(update: (Snapshot) -> Snapshot) {
        published = update(published)
    }

    // ---- capture thread (also sets up and tears down) ----

    private fun run() {
        Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
        if (ContextCompat.checkSelfPermission(appContext, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            fail("Microphone permission not granted")
            return
        }
        var record: AudioRecord? = null
        var encoder: AacEncoderLoop? = null
        var encoderThread: HandlerThread? = null
        var routes: AudioRouteWatcher? = null
        var choiceRouting: MicChoiceRouting? = null
        try {
            val choice = micChoices.choice
            val source = audioSourceFor(appContext, choice) { Log.i(TAG, it) }
            val opened = openRecord(source) ?: return
            record = opened.record
            val routing = MicChoiceRouting(appContext, record, choice, source, TAG)
            choiceRouting = routing // assigned before start: finally always stops it
            routing.start()
            val format = opened.format
            val aacFormat = MediaFormat.createAudioFormat(AudioCodec.AAC_LC.mime, format.sampleRate, format.channels).apply {
                setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
                setInteger(MediaFormat.KEY_BIT_RATE, bitrateBps)
                setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, CHUNK_FRAMES * format.bytesPerFrame * 2)
            }
            val list = MediaCodecList(MediaCodecList.REGULAR_CODECS)
            val encoderName = list.findEncoderForFormat(aacFormat) ?: run {
                fail("No AAC encoder for ${format.sampleRate} Hz ${format.channels} ch")
                return
            }
            val hardware = if (Build.VERSION.SDK_INT >= 29) {
                list.codecInfos.firstOrNull { it.name == encoderName }?.let { it.isHardwareAccelerated && !it.isSoftwareOnly }
            } else {
                null
            }
            published = published.copy(encoderName = encoderName, encoderHardware = hardware)
            val delay = AacDelayCalibration.delayOf(encoderName, aacFormat, calibrationDumpDir)
            published = published.copy(encoderDelaySamples = delay.delaySamples, encoderDelayMeasured = delay.measured)
            val handoff = PcmHandoff(PCM_POOL_CHUNKS, CHUNK_FRAMES, format.channels)
            // A full AudioRecord buffer of backlog (after a stall) is still a plausible anchor.
            val bufferUs = opened.bufferFrames * 1_000_000L / format.sampleRate
            val timestamper = AudioTimestamper(format.sampleRate, maxLatencyUs = maxOf(1_000_000L, bufferUs + 500_000L), log = { Log.i(TAG, it) })
            val pump = AudioCapturePump(RecordSource(record), handoff, timestamper, format, { CaptureClock.nowUs() }, level, gain, fastMeter, denoise)
            pump.handOff = false // until there is a codec
            this.pump = pump
            val delayControl = MicDelayControl(micDelays, pump::setMicDelayUs, ActiveMic::set) { Log.i(TAG, it) }
            micDelay = delayControl
            val r = record
            val silencedCheck = if (Build.VERSION.SDK_INT >= 29) ({ r.activeRecordingConfiguration?.isClientSilenced == true }) else null
            // SWIRL-480: the encoder runs as MediaCodec callbacks on this looper (thread name kept for PipePower).
            val aacThread = HandlerThread("swirl-aac", Process.THREAD_PRIORITY_AUDIO).also { it.start() }
            encoderThread = aacThread
            encoder = AacEncoderLoop(
                encoderName, aacFormat, format, delay.delaySamples, handoff, pump, sink, encodingSwitch,
                active = { running && !failed }, fail = { m, e -> fail(m, e) }, publish = ::publish, looper = aacThread.looper,
                mute = mute, overlayMix = overlayMix, micDelay = delayControl, silencedCheck = silencedCheck,
            )
            // A run that encodes from the start has its codec before the mic starts (as before SWIRL-383).
            if (encodingSwitch.wanted) encoder.startNow()
            published = published.copy(pcmQueueCapacity = handoff.chunks)
            Log.i(TAG, "audio: $encoderName (${if (hardware == true) "hw" else "sw"}), ${format.sampleRate} Hz ${format.channels} ch, delay ${delay.delaySamples} samples")

            record.startRecording()
            if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                fail("Microphone could not start (in use by another app?)")
                return
            }
            // A headset plugged in or out changes the input latency: the timestamper re-learns its
            // anchor offset without a step (SWIRL-191). Optional: audio runs on without it.
            routes = try {
                AudioRouteWatcher(record, TAG, onDevice = { delayControl.onRoute(it); routing.onRoute(it) }, onChange = pump::onRouteChanged).also { it.start() }
            } catch (e: Exception) {
                Log.w(TAG, "audio route changes not watched: ${e.javaClass.simpleName}")
                null
            }
            streamInfo = AudioStreamInfo(AudioCodec.AAC_LC, format.sampleRate, format.channels, bitrateBps)
            published = published.copy(state = State.RUNNING)
            encoder.start()
            if (!encodingSwitch.wanted) Log.i(TAG, "audio: meter only until going live (no AAC encoder)")

            while (running && !failed) {
                if (!pump.step()) {
                    fail("Microphone read failed (error ${pump.readError})")
                    break
                }
            }
        } catch (e: Exception) {
            fail("Audio failed: ${e.javaClass.simpleName}: ${e.message}", e)
        } finally {
            streamInfo = null
            encoder?.stop() // its looper releases the codec before it quits
            encoderThread?.let { t ->
                t.quitSafely()
                t.join(1_500)
                if (t.isAlive) Log.w(TAG, "AAC encoder thread did not stop in time")
            }
            routes?.let { runCatching { it.stop() } }
            choiceRouting?.let { runCatching { it.stop() } }
            micDelay?.close()
            micDelay = null
            pump = null
            denoise?.release()
            record?.let { r ->
                runCatching { if (r.recordingState == AudioRecord.RECORDSTATE_RECORDING) r.stop() }
                r.release()
            }
        }
    }

    private class Opened(val record: AudioRecord, val format: PcmFormat, val bufferFrames: Int)

    @SuppressLint("MissingPermission") // checked in run()
    private fun openRecord(source: Int): Opened? {
        var lastProblem = "no format accepted"
        for ((i, format) in PCM_FORMAT_PREFERENCE.withIndex()) {
            val mask = if (format.channels == 2) AudioFormat.CHANNEL_IN_STEREO else AudioFormat.CHANNEL_IN_MONO
            val min = AudioRecord.getMinBufferSize(format.sampleRate, mask, AudioFormat.ENCODING_PCM_16BIT)
            if (min <= 0) {
                lastProblem = "getMinBufferSize ${format.sampleRate}/${format.channels} = $min"
                continue
            }
            for (ms in AUDIO_RECORD_BUFFER_MS) {
                val size = audioRecordBufferBytes(min, format, minMs = ms)
                val record = try {
                    AudioRecord.Builder()
                        .setAudioSource(source)
                        .setAudioFormat(
                            AudioFormat.Builder()
                                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                                .setSampleRate(format.sampleRate)
                                .setChannelMask(mask)
                                .build(),
                        )
                        .setBufferSizeInBytes(size)
                        .build()
                } catch (e: Exception) {
                    lastProblem = "${format.sampleRate}/${format.channels} ${size} B: ${e.message}"
                    continue
                }
                if (record.state != AudioRecord.STATE_INITIALIZED || record.sampleRate != format.sampleRate || record.channelCount != format.channels) {
                    lastProblem = "${format.sampleRate}/${format.channels}: state ${record.state}, got ${record.sampleRate}/${record.channelCount}"
                    record.release()
                    continue
                }
                val frames = record.bufferSizeInFrames
                val note = if (i == 0) null else "fallback (preferred ${PCM_FORMAT_PREFERENCE[0].sampleRate} Hz stereo not available)"
                Log.i(
                    TAG,
                    "AudioRecord ${audioSourceName(source)} ${format.sampleRate} Hz ${format.channels} ch, buffer $size B requested, " +
                        "$frames frames (${frames * 1000L / format.sampleRate} ms) granted (min $min B)${note?.let { ", $it" } ?: ""}",
                )
                published = published.copy(format = format, formatNote = note, bufferBytes = size, minBufferBytes = min, bufferFrames = frames)
                return Opened(record, format, frames)
            }
        }
        fail("Microphone unavailable: $lastProblem")
        return null
    }

    /** [PcmSource] over an `AudioRecord` (capture thread). */
    private class RecordSource(private val record: AudioRecord) : PcmSource {
        private val ts = AudioTimestamp()

        override fun read(dst: ByteBuffer, bytes: Int): Int = record.read(dst, bytes, AudioRecord.READ_BLOCKING)

        override fun timestamp(out: MutableAnchor): Boolean {
            if (record.getTimestamp(ts, AudioTimestamp.TIMEBASE_BOOTTIME) != AudioRecord.SUCCESS) return false
            out.framePosition = ts.framePosition
            out.timeUs = ts.nanoTime / 1_000
            return true
        }
    }

    companion object {
        const val DEFAULT_BITRATE_BPS = 128_000
        private const val TAG = "SwirlAudio"
        private const val CHUNK_FRAMES = AAC_FRAME_SAMPLES

        /** PCM chunks between the threads: 64 × 1024 frames ≈ 1.4 s at 48 kHz. */
        const val PCM_POOL_CHUNKS = 64
    }
}
