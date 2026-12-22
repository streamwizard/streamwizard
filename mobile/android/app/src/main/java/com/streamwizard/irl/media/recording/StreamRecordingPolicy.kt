package com.streamwizard.irl.media.recording

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * The rules of the phone-side recording (SWIRL-199, debug switch "Record on the phone for the next
 * stream (debug)") and of [LocalRecorder]'s bounded queue, as plain Kotlin so they run on the JVM.
 * Nothing here touches Android or the disk; callers pass the numbers in.
 *
 * Disk use: the debug recording writes every frame twice (the raw Annex B / ADTS files and
 * `video.mp4`), so a minute costs `2 × (video + audio) bits / 8 × 60` bytes: about 92 MB at
 * 6 Mbit/s video and 128 kbit/s audio. The streamer's recording (SWIRL-122, "Record on the phone")
 * writes the MP4 only: [copies] 1, half that.
 *
 * - **Start**: only with at least [minMinutes] at the stream's highest video bitrate (the
 *   streamer's maximum, which the ingest's targets never exceed) plus [reserveBytes] free; else no
 *   recording and a note on the Stream test screen.
 * - **During**: the recording ends (the stream goes on) when free space drops under
 *   [reserveBytes], checked about every [spaceCheckEveryBytes] of frames.
 * - **Queue**: the encoder threads only queue frames; a frame that would take the queue past
 *   [maxPendingBytes] or [maxPendingFrames] ends the recording instead of waiting (the disk is too
 *   slow or stuck).
 * - **Video restart** (camera switch to another camera id, watchdog restart): the MP4 cannot
 *   go on across a new encoder, so the recording continues in a new part, unless it had already
 *   ended on its own ([continuesAfterVideoRestart]).
 */
class StreamRecordingPolicy(
    val minMinutes: Int = MIN_MINUTES,
    val reserveBytes: Long = RESERVE_BYTES,
    val maxPendingBytes: Long = MAX_PENDING_BYTES,
    val maxPendingFrames: Int = MAX_PENDING_FRAMES,
    val spaceCheckEveryBytes: Long = SPACE_CHECK_EVERY_BYTES,
    /** How many times each frame is written: [COPIES] (debug), 1 (MP4 only). */
    val copies: Long = COPIES,
) {
    init {
        require(minMinutes >= 0 && reserveBytes >= 0 && maxPendingBytes > 0 && maxPendingFrames > 0 && spaceCheckEveryBytes > 0 && copies > 0)
    }

    sealed interface StartDecision {
        /** Record; [neededBytes] was free. */
        data class Record(val freeBytes: Long, val neededBytes: Long) : StartDecision

        /** The switch is off (or not a debug build): nothing to do, no note. */
        data object Off : StartDecision

        /** Not enough free space: no recording, [note] goes on the screen and in the log. */
        data class NotEnoughSpace(val freeBytes: Long, val neededBytes: Long, val note: String) : StartDecision
    }

    /** Why a recording ended before its stream did. */
    enum class EndReason(val text: String) {
        QUEUE_FULL("the disk did not keep up (write queue full)"),
        WRITE_FAILED("a write failed"),
        LOW_SPACE("free space fell under the reserve"),
        CANNOT_CREATE("the recording files could not be created"),
    }

    /** Bytes one minute of recording takes at [videoBps] + [audioBps] (every copy). */
    fun bytesPerMinute(videoBps: Int, audioBps: Int): Long {
        val bps = videoBps.coerceAtLeast(0).toLong() + audioBps.coerceAtLeast(0).toLong()
        return copies * bps * 60 / 8
    }

    /** Free bytes a recording needs at the start: [minMinutes] at the given bitrates plus the reserve. */
    fun neededToStart(videoBps: Int, audioBps: Int): Long = minMinutes * bytesPerMinute(videoBps, audioBps) + reserveBytes

    /**
     * Whether to record the stream that just started: [enabled] is the debug switch,
     * [maxVideoBps] the highest video bitrate the stream can reach, [freeBytes] what the
     * recordings' file system has free for the app.
     */
    fun decideStart(enabled: Boolean, freeBytes: Long, maxVideoBps: Int, audioBps: Int): StartDecision {
        if (!enabled) return StartDecision.Off
        val needed = neededToStart(maxVideoBps, audioBps)
        if (freeBytes >= needed) return StartDecision.Record(freeBytes, needed)
        val note = "Not recording on the phone: ${formatBytes(freeBytes)} free, needs ${formatBytes(needed)} " +
            "($minMinutes min at ${formatMbps(maxVideoBps.toLong() + audioBps)} plus ${formatBytes(reserveBytes)} reserve)"
        return StartDecision.NotEnoughSpace(freeBytes, needed, note)
    }

    /** During a recording: end it (free space under the reserve). */
    fun spaceTooLow(freeBytes: Long): Boolean = freeBytes < reserveBytes

    /** Whether the writer should look at the free space again, [bytesSinceCheck] after the last look. */
    fun spaceCheckDue(bytesSinceCheck: Long): Boolean = bytesSinceCheck >= spaceCheckEveryBytes

    /**
     * Whether a frame of [frameBytes] may join a queue holding [pendingFrames] frames of
     * [pendingBytes]. False ends the recording. An empty queue always takes one frame, so a single
     * keyframe bigger than the limit does not end it.
     */
    fun admit(pendingBytes: Long, pendingFrames: Int, frameBytes: Int): Boolean {
        if (pendingFrames == 0) return true
        return pendingFrames < maxPendingFrames && pendingBytes + frameBytes <= maxPendingBytes
    }

    /** After a video restart: start the next part, unless the recording had ended for [endedBecause]. */
    fun continuesAfterVideoRestart(endedBecause: EndReason?): Boolean = endedBecause == null

    /** The screen's note when a recording ended before its stream. */
    fun endedNote(reason: EndReason): String = "Phone recording ended early: ${reason.text}; the stream goes on"

    companion object {
        /** Raw files plus `video.mp4`. */
        const val COPIES = 2L
        const val MIN_MINUTES = 10

        /** Kept free for the phone itself (Android warns about low storage under about 500 MB). */
        const val RESERVE_BYTES = 1_000_000_000L
        const val MAX_PENDING_BYTES = 16L * 1024 * 1024

        /** About 10 s of video plus audio frames at 60 fps. */
        const val MAX_PENDING_FRAMES = 1_024
        const val SPACE_CHECK_EVERY_BYTES = 4L * 1024 * 1024

        /** Directory under `files/` for the stream recordings. */
        const val DIR_NAME = "stream-recordings"

        /**
         * One stream's directory name: the local start time, `yyyyMMdd-HHmmss` (no session id, no
         * key, no address), with `-2`, `-3`, … when [exists] says the name is taken.
         */
        fun dirName(epochMs: Long, zone: TimeZone = TimeZone.getDefault(), exists: (String) -> Boolean = { false }): String {
            val base = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).apply { timeZone = zone }.format(Date(epochMs))
            if (!exists(base)) return base
            var n = 2
            while (exists("$base-$n")) n++
            return "$base-$n"
        }

        /** Part [n] (1-based) of a stream's recording: part 1 is the stream directory itself. */
        fun partDirName(n: Int): String? = if (n <= 1) null else "part-$n"

        /**
         * The streamer's recording (SWIRL-122) starts a new MP4 at the first keyframe after this
         * long: a killed app loses the open part (its index is written at close), so 10 minutes at most.
         */
        const val PART_US = 10L * 60 * 1_000_000

        /** Folder of the streamer's recordings and snapshots, under Movies and Pictures (SWIRL-122). */
        const val USER_DIR_NAME = "StreamWizard"

        /** MP4 part [n] of the streamer's recording [stem]: `<stem>-01.mp4`, `-02`, … (sorts by name). */
        fun mp4PartName(stem: String, n: Int): String = String.format(Locale.US, "%s-%02d.mp4", stem, n)

        fun formatBytes(bytes: Long): String = when {
            bytes >= 1_000_000_000 -> String.format(Locale.US, "%.1f GB", bytes / 1e9)
            else -> "${bytes / 1_000_000} MB"
        }

        fun formatMbps(bps: Long): String = String.format(Locale.US, "%.1f Mbit/s", bps / 1e6)
    }
}
