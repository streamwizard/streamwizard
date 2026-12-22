package com.streamwizard.irl.ui.screens

import com.streamwizard.irl.media.PipelineSnapshot
import com.streamwizard.irl.media.audio.AudioLevel
import com.streamwizard.irl.media.audio.AudioTimestamper
import com.streamwizard.irl.media.audio.MicrophoneAacEncoder
import java.util.Locale

fun formatBitrate(bps: Long): String = when {
    bps >= 1_000_000 -> String.format(Locale.US, "%.2f Mbit/s", bps / 1_000_000.0)
    else -> String.format(Locale.US, "%d kbit/s", bps / 1_000)
}

/** "1.4 s ago" for a capture timestamp, or "–" if there is none. */
fun formatAgo(tsUs: Long?, nowUs: Long): String =
    if (tsUs == null) "–" else String.format(Locale.US, "%.1f s ago", (nowUs - tsUs) / 1_000_000.0)

/** "-23 / -9 dBFS" (RMS / peak). */
fun formatLevel(level: AudioLevel): String =
    String.format(Locale.US, "%3.0f / %3.0f dBFS", level.rmsDbfs, level.peakDbfs)

/** Meter position for a level: -60 dBFS (empty) to 0 dBFS (full). */
fun levelFraction(dbfs: Double): Float = ((dbfs + 60.0) / 60.0).coerceIn(0.0, 1.0).toFloat()

/** Signed milliseconds with one decimal, "–" for null. */
fun formatMs(us: Long?): String = if (us == null) "–" else String.format(Locale.US, "%+.1f ms", us / 1_000.0)

private fun pathLabel(path: AudioTimestamper.Path) = when (path) {
    AudioTimestamper.Path.WAITING -> "waiting for first timestamp"
    AudioTimestamper.Path.BOOTTIME_TIMESTAMP -> "AudioRecord.getTimestamp (BOOTTIME)"
    AudioTimestamper.Path.READ_TIME_FALLBACK -> "FALLBACK read time − buffered"
}

/** "48000 frames = 1000 ms (min 3840 B)": the AudioRecord buffer as granted. */
fun formatAudioBuffer(a: MicrophoneAacEncoder.Snapshot, sampleRate: Int): String =
    if (a.bufferFrames > 0) {
        "${a.bufferFrames} frames = ${a.bufferFrames * 1_000L / sampleRate} ms (min ${a.minBufferBytes} B)"
    } else {
        "${a.bufferBytes} B (min ${a.minBufferBytes})"
    }

/** "Losses    overruns 0, dropped by us 0 (PCM queue max 2/64)". */
fun audioLossText(a: MicrophoneAacEncoder.Snapshot): String = buildString {
    append("Losses    overruns ${a.overruns}")
    if (a.overruns > 0) append(" (${a.overrunLostUs / 1_000} ms lost)")
    append(", dropped by us ${a.droppedChunks}")
    if (a.pcmQueueCapacity > 0) append(" (PCM queue max ${a.pcmQueueMax}/${a.pcmQueueCapacity})")
}

/** The audio lines of the stats block. */
fun audioStatsText(snap: PipelineSnapshot): String = buildString {
    val a = snap.audio ?: return@buildString
    val fmt = a.format
    val hw = when (a.encoderHardware) {
        true -> "hardware"
        false -> "software"
        null -> "hw/sw unknown"
    }
    appendLine("Audio     ${a.state}${a.encoderName?.let { ", $it ($hw)" } ?: ""}")
    if (fmt != null) {
        appendLine(
            "Format    AAC-LC ${fmt.sampleRate} Hz ${if (fmt.channels == 2) "stereo" else "mono"}, " +
                "target ${formatBitrate(a.targetBitrateBps.toLong())}, CAMCORDER, buffer ${formatAudioBuffer(a, fmt.sampleRate)}",
        )
        a.formatNote?.let { appendLine("          $it") }
    }
    if (a.state == MicrophoneAacEncoder.State.RUNNING || a.frames > 0) {
        appendLine("Measured  ${formatBitrate(a.measuredBitrateBps)}, ${String.format(Locale.US, "%.1f", a.framesPerSecond)} frames/s, ${a.frames} frames")
        appendLine("Audio ts  ${pathLabel(a.timestampPath)}; anchors ${a.anchorsAccepted} ok, ${a.anchorsRejected} rejected")
        appendLine(
            "Drift     ${a.driftPpm?.let { String.format(Locale.US, "%+.1f ppm", it) } ?: "measuring"} vs BOOTTIME, " +
                "last error ${String.format(Locale.US, "%+.2f", a.lastErrorUs / 1_000)} ms, steps ${a.timestampSteps}, input latency ${a.inputLatencyUs?.let { "${it / 1_000} ms" } ?: "–"}",
        )
        appendLine(
            "AAC delay ${a.encoderDelaySamples ?: "–"} samples (${if (a.encoderDelayMeasured) "measured" else "ASSUMED"}), " +
                "encoder pts − capture ts ${formatMs(a.encoderPtsMinusCaptureUs)} (spread ${a.encoderPtsSpreadUs / 1_000} ms)",
        )
        appendLine(audioLossText(a))
        a.captureToOutputUs?.let { appendLine("Capture→encoded (audio)  ${it / 1_000} ms") }
        if (a.timestampsClamped + a.nonIncreasingTimestamps > 0) {
            appendLine("Audio ts problems: clamped ${a.timestampsClamped}, non-increasing ${a.nonIncreasingTimestamps}")
        }
        if (!a.configFromEncoder && a.frames > 0) appendLine("          AudioSpecificConfig built from settings (encoder gave none)")
    }
    snap.avHeadOffsetUs?.let { appendLine("A/V head  newest audio − newest video ${formatMs(it)} (latency difference, not sync)") }
}.trimEnd()

/** The stats block of the Camera test screen. */
fun cameraTestStatsText(state: CameraTestState): String = buildString {
    val snap = state.snapshot ?: return@buildString
    snap.encoder?.let { enc ->
        val s = enc.settings
        appendLine("Encoder   ${enc.name} (${if (enc.hardware) "hardware" else "SOFTWARE"})")
        appendLine("Codec     ${s.codec.label} ${s.profileName}, ${s.width}x${s.height}@${s.frameRate}")
        appendLine("Mode      ${s.bitrateMode}, GOP ${s.keyframeIntervalSec} s, B-frames ${s.maxBFrames}, low-latency ${if (s.lowLatency) "on" else "n/a"}")
        appendLine("Target    ${snap.targetBitrateBps?.let { formatBitrate(it.toLong()) } ?: "–"}")
    }
    snap.stats?.let { st ->
        appendLine("Measured  ${String.format(Locale.US, "%.1f", st.fps)} fps, ${formatBitrate(st.bitrateBps)} (1 s)")
        appendLine("Frames    ${st.frames} (${st.keyframes} key, ${st.configs} config)")
        appendLine("Last key  ${formatAgo(st.lastKeyframeTsUs, state.nowUs)}")
    }
    snap.captureToOutputUs?.let { appendLine("Capture→encoded  ${it / 1_000} ms") }
    if (snap.timestampsChecked > 0) {
        appendLine("Timestamps ${snap.timestampsMatched}/${snap.timestampsChecked} frames = camera sensor ts")
    }
    snap.sensorLeadUs?.let { appendLine("Sensor ts − now at exposure start  ${it / 1_000} ms") }
    snap.camera?.let { c ->
        appendLine(
            "Camera    ${c.cameraId}: ${c.size}, fps ${c.fpsRange ?: "default"}, " +
                "${snap.cameraProcessing ?: "eis/ois/nr –"}, sensor ${c.sensorOrientation}°",
        )
        appendLine("Clock     sensor ${c.timestampSource}, encoder pts ${snap.ptsClock ?: "undecided"} → BOOTTIME")
    }
    if (snap.malformedBuffers + snap.nonIncreasingTimestamps + snap.keyframesWithoutConfig > 0) {
        appendLine(
            "Problems  malformed ${snap.malformedBuffers}, non-increasing ts ${snap.nonIncreasingTimestamps}, " +
                "key w/o config ${snap.keyframesWithoutConfig}",
        )
    }
    audioStatsText(snap).takeIf { it.isNotEmpty() }?.let { appendLine(it) }
    snap.recordingDir?.let {
        appendLine("Recording ${snap.recordingFrames} video + ${snap.recordingAudioFrames} audio frames written")
        snap.recordingAvStartOffsetUs?.let { off -> appendLine("  A/V start: first audio − first video ${formatMs(off)}") }
        appendLine("  ${it.absolutePath}")
    }
    snap.recordingError?.let { appendLine("Recording error: $it") }
    state.lastRecording?.let { r ->
        appendLine(
            "Last rec  ${r.videoFrames} frames, ${r.configFrames} config, ${r.audioFrames} audio, ${r.bytes / 1024} KiB, " +
                "mp4 ${if (r.mp4HasAudio) "video + audio" else "video only"}, A/V start ${formatMs(r.avStartOffsetUs)}",
        )
        appendLine("  ${r.dir.absolutePath}")
        r.error?.let { appendLine("  error: $it") }
    }
    if (snap.encoders.isNotEmpty()) {
        appendLine("Encoders on this device:")
        snap.encoders.forEach { appendLine("  $it") }
    }
}.trimEnd()
