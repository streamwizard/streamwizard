package com.streamwizard.irl.media

import android.os.SystemClock

/**
 * The phone-wide capture clock: CLOCK_BOOTTIME (`SystemClock.elapsedRealtimeNanos()`) in µs.
 *
 * Every media frame and metadata sample carries a capture timestamp on this clock, so video,
 * audio (SWIRL-17) and metadata line up. BOOTTIME keeps counting in deep sleep and is what
 * Camera2 uses for sensor timestamps when `SENSOR_INFO_TIMESTAMP_SOURCE` is REALTIME. The server
 * maps it onto its own clock with the probe-based offset (§4.8).
 */
object CaptureClock {
    fun nowUs(): Long = SystemClock.elapsedRealtimeNanos() / 1_000

    /**
     * Current offset from CLOCK_MONOTONIC (`System.nanoTime()`) to the capture clock, in ns.
     * Only valid until the device next suspends (MONOTONIC stops in suspend, BOOTTIME doesn't).
     */
    fun monotonicToCaptureOffsetNs(): Long =
        measureClockOffsetNs(target = SystemClock::elapsedRealtimeNanos, reference = System::nanoTime)
}

/**
 * Offset `target - reference` in ns, read between two reference reads; the tightest of
 * [samples] brackets wins, which bounds the error by half that bracket.
 */
fun measureClockOffsetNs(target: () -> Long, reference: () -> Long, samples: Int = 7): Long {
    require(samples > 0)
    var bestSpan = Long.MAX_VALUE
    var best = 0L
    repeat(samples) {
        val r0 = reference()
        val t = target()
        val r1 = reference()
        val span = r1 - r0
        if (span < bestSpan) {
            bestSpan = span
            best = t - (r0 + span / 2)
        }
    }
    return best
}

/** Camera2 `SENSOR_INFO_TIMESTAMP_SOURCE`. */
enum class SensorTimestampSource {
    /** Sensor timestamps are on CLOCK_BOOTTIME already. */
    REALTIME,

    /** Sensor timestamps are monotonic, roughly on `SystemClock.uptimeMillis()`'s timebase. */
    UNKNOWN,
}

/** The clock an encoder's output `presentationTimeUs` is on. */
enum class PtsClock { BOOTTIME, MONOTONIC }

/**
 * Maps encoder output timestamps (µs) to the capture clock (BOOTTIME).
 *
 * With surface input the pts is the camera frame timestamp (the GL stage passes it on with
 * `eglPresentationTimeANDROID`, SWIRL-113), but which clock that is varies: by default the
 * camera service picks the base by consumer (MONOTONIC for a video encoder on many devices,
 * measured on a Galaxy S24 even though the sensor reports REALTIME; the GL stage's SurfaceTexture
 * is a GPU consumer), unless the output uses `TIMESTAMP_BASE_REALTIME` (API 33+). So the
 * domain is detected from the first frames instead of being assumed:
 *
 * 1. A plausible pts is slightly in the past (encode latency, [-[FUTURE_SLACK_US], [MAX_AGE_US]]
 *    ms) on exactly one of BOOTTIME and MONOTONIC "now". That decides.
 * 2. If both fit (clocks within seconds of each other, device never slept), the camera's sensor
 *    timestamps decide: pts equal to a BOOTTIME sensor timestamp means BOOTTIME; pts plus the
 *    MONOTONIC to BOOTTIME offset equal to one means MONOTONIC.
 * 3. Still ambiguous after [AMBIGUOUS_LIMIT] frames: [fallback] (MONOTONIC unless the
 *    REALTIME timestamp base was requested).
 * 4. Once decided, a pts that fits only the other clock (clocks far apart) switches to it ([recheck]).
 *
 * MONOTONIC pts get the measured offset added, re-measured every [REMEASURE_US]; if that makes
 * the offset shrink, output is held strictly increasing until pts catches up. Called from the
 * encoder callback thread only; [offsetUs] and [domain] may be read from anywhere.
 */
class CaptureTimestampMapper(
    private val fallback: PtsClock,
    private val boottimeNowUs: () -> Long,
    private val monotonicNowUs: () -> Long,
    private val monotonicToCaptureOffsetNs: () -> Long,
    private val sensorBoottimeUs: TimestampRing? = null,
    private val log: (String) -> Unit = {},
    preset: PtsClock? = null,
    presetOffsetUs: Long = 0,
) {
    /** The detected domain; null until decided. */
    @Volatile var domain: PtsClock? = preset
        private set

    /** Offset added to pts (µs): 0 for BOOTTIME. */
    @Volatile var offsetUs: Long = if (preset == PtsClock.MONOTONIC) presetOffsetUs else 0L
        private set

    private var ambiguousFrames = 0
    private var lastMeasureUs = Long.MIN_VALUE
    private var lastOutUs = Long.MIN_VALUE
    private var holdIncreasing = false
    private var rawLogged = 0
    private var lastChangeLogUs = Long.MIN_VALUE
    private var changesNotLogged = 0

    fun toCaptureUs(encoderPtsUs: Long): Long {
        if (rawLogged < RAW_LOG_FRAMES) logRaw(encoderPtsUs)
        if (domain == null) decide(encoderPtsUs) else recheck(encoderPtsUs)
        if (changesNotLogged > 0) logChangesIfDue()
        if (domain == PtsClock.BOOTTIME) return encoderPtsUs.also { lastOutUs = it }
        remeasureIfDue()
        var out = encoderPtsUs + offsetUs
        if (holdIncreasing) {
            if (out <= lastOutUs) out = lastOutUs + 1 else holdIncreasing = false
        }
        lastOutUs = out
        return out
    }

    /** SWIRL-384: the first frames of each encoder, raw, to see which producer gives which clock. */
    private fun logRaw(pts: Long) {
        rawLogged++
        val bootAgeMs = (boottimeNowUs() - pts) / 1_000
        val monoAgeMs = (monotonicNowUs() - pts) / 1_000
        val offset = monotonicToCaptureOffsetNs() / 1_000
        // Nearest, not exact: the camera service converts with its own offset, a few µs off ours.
        val ring = sensorBoottimeUs?.let { r ->
            r.nearestDistance(pts)?.let { "pts nearest $it us, pts+offset nearest ${r.nearestDistance(pts + offset)} us" }
                ?: "ring empty"
        } ?: "ring n/a"
        log("encoder raw pts #$rawLogged $pts us, age boottime $bootAgeMs ms, age monotonic $monoAgeMs ms, in sensor ring: $ring")
    }

    /** Changes [recheck] did not log: once their window is over, say which clock it ended on. */
    private fun logChangesIfDue() {
        val now = boottimeNowUs()
        if (now - lastChangeLogUs < CHANGE_LOG_WINDOW_US) return
        log("encoder pts clock is ${domain?.name}, offset ${offsetUs / 1_000} ms ($changesNotLogged changes not logged since the last line)")
        lastChangeLogUs = now
        changesNotLogged = 0
    }

    private fun plausible(ageUs: Long) = ageUs in -FUTURE_SLACK_US..MAX_AGE_US

    private fun decide(pts: Long) {
        val onBoot = plausible(boottimeNowUs() - pts)
        val onMono = plausible(monotonicNowUs() - pts)
        val offsetNs = monotonicToCaptureOffsetNs()
        val chosen: PtsClock? = when {
            onBoot && !onMono -> PtsClock.BOOTTIME
            onMono && !onBoot -> PtsClock.MONOTONIC
            else -> sensorBoottimeUs?.let { ring ->
                when {
                    pts in ring -> PtsClock.BOOTTIME
                    pts + offsetNs / 1_000 in ring -> PtsClock.MONOTONIC
                    else -> null
                }
            }
        }
        if (chosen == null && ++ambiguousFrames < AMBIGUOUS_LIMIT) {
            // Not decided yet: map with the fallback for this frame, without committing.
            if (fallback == PtsClock.MONOTONIC) {
                offsetUs = offsetNs / 1_000
                lastMeasureUs = boottimeNowUs()
            }
            tentative = fallback
            return
        }
        val final = chosen ?: fallback
        if (tentative != null && tentative != final) lastOutUs = Long.MIN_VALUE
        tentative = null
        domain = final
        offsetUs = if (final == PtsClock.MONOTONIC) offsetNs / 1_000 else 0L
        lastMeasureUs = boottimeNowUs()
        log(
            "encoder pts clock ${final.name} (${if (chosen != null) "detected" else "ambiguous, fallback"}), " +
                "offset ${offsetUs / 1_000} ms",
        )
    }

    private var tentative: PtsClock? = null

    /**
     * A decided clock is followed when the pts move to the other one (SWIRL-373: a new encoder
     * behind the GL stage decided MONOTONIC on its first frame, then got BOOTTIME pts, and every
     * frame went out 93 h ahead). Only while the clocks are [SWITCH_MIN_GAP_US] apart: then a pts
     * that is plausible on the other clock alone cannot be a late frame on this one.
     */
    private fun recheck(pts: Long) {
        val bootNow = boottimeNowUs()
        val monoNow = monotonicNowUs()
        if (kotlin.math.abs(bootNow - monoNow) < SWITCH_MIN_GAP_US) return
        val other = when (domain) {
            PtsClock.BOOTTIME -> PtsClock.MONOTONIC.takeIf { plausible(monoNow - pts) }
            else -> PtsClock.BOOTTIME.takeIf { plausible(bootNow - pts) }
        } ?: return
        domain = other
        offsetUs = if (other == PtsClock.MONOTONIC) monotonicToCaptureOffsetNs() / 1_000 else 0L
        lastMeasureUs = bootNow
        holdIncreasing = false
        // Two producers that alternate would print this every frame: one line per window, with a count.
        if (lastChangeLogUs != Long.MIN_VALUE && bootNow - lastChangeLogUs < CHANGE_LOG_WINDOW_US) {
            changesNotLogged++
            return
        }
        val notLogged = if (changesNotLogged > 0) " ($changesNotLogged more changes not logged since the last line)" else ""
        log("encoder pts clock changed to ${other.name}, offset ${offsetUs / 1_000} ms$notLogged")
        lastChangeLogUs = bootNow
        changesNotLogged = 0
    }

    private fun remeasureIfDue() {
        val now = boottimeNowUs()
        if (lastMeasureUs == Long.MIN_VALUE) lastMeasureUs = now
        if (now - lastMeasureUs < REMEASURE_US) return
        lastMeasureUs = now
        val fresh = monotonicToCaptureOffsetNs() / 1_000
        val delta = fresh - offsetUs
        if (kotlin.math.abs(delta) > LOG_DRIFT_US) log("pts offset moved ${delta / 1_000} ms to ${fresh / 1_000} ms")
        if (delta < 0) holdIncreasing = true
        offsetUs = fresh
    }

    companion object {
        const val FUTURE_SLACK_US = 200_000L
        const val MAX_AGE_US = 2_000_000L
        const val AMBIGUOUS_LIMIT = 10
        const val REMEASURE_US = 2_000_000L
        const val LOG_DRIFT_US = 3_000L
        const val SWITCH_MIN_GAP_US = 10_000_000L
        const val RAW_LOG_FRAMES = 3
        const val CHANGE_LOG_WINDOW_US = 10_000_000L

        /**
         * Detecting mapper on the real clocks. [timestampBaseRealtime] says the encoder output
         * was configured with `TIMESTAMP_BASE_REALTIME`, which makes BOOTTIME the fallback.
         */
        fun detecting(
            timestampBaseRealtime: Boolean,
            sensorBoottimeUs: TimestampRing?,
            log: (String) -> Unit,
        ) = CaptureTimestampMapper(
            fallback = if (timestampBaseRealtime) PtsClock.BOOTTIME else PtsClock.MONOTONIC,
            boottimeNowUs = CaptureClock::nowUs,
            monotonicNowUs = { System.nanoTime() / 1_000 },
            monotonicToCaptureOffsetNs = CaptureClock::monotonicToCaptureOffsetNs,
            sensorBoottimeUs = sensorBoottimeUs,
            log = log,
        )

        /** A mapper with a known domain and no detection or re-measuring (tests, passthrough). */
        fun fixed(domain: PtsClock, offsetUs: Long = 0) = CaptureTimestampMapper(
            fallback = domain,
            boottimeNowUs = { 0 },
            monotonicNowUs = { 0 },
            monotonicToCaptureOffsetNs = { offsetUs * 1_000 },
            preset = domain,
            presetOffsetUs = offsetUs,
        )
    }
}
