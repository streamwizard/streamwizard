package com.streamwizard.irl.stream

import android.annotation.SuppressLint
import android.content.pm.ServiceInfo
import java.io.IOException
import java.io.OutputStream

/**
 * The pure part of the field-test location log (SWIRL-198, [LocationRecorder]): file name, line
 * format and size cap, plain values only (no `android.location.Location`), so the JVM tests can
 * check them.
 *
 * One JSON object per line. The first line is a header:
 * ```
 * {"log":"swl-location","version":1,"session":"5719000000000001","wall_ms":1764072000123,"boot_us":81234567}
 * {"wall_ms":1764072001130,"boot_us":81241000,"lat":12.34567891,"lon":1.23456789,"acc_m":3.9,"speed_mps":1.42,"provider":"gps"}
 * {"truncated":true}
 * ```
 * - `wall_ms`: `System.currentTimeMillis()` when the header was written / the fix arrived.
 * - `boot_us`: CLOCK_BOOTTIME in µs. On a fix it is the fix's own time
 *   (`Location.elapsedRealtimeNanos / 1000`), in the header the time of the header. It is the clock
 *   of the frame trace's `t_us` and `capture_ts` ([com.streamwizard.irl.media.CaptureClock],
 *   `SystemClock.elapsedRealtimeNanos() / 1000`), so a fix lines up with frames by `boot_us`
 *   directly, without the wall clock.
 * - `lat`, `lon`: degrees, full double precision; `acc_m`, `speed_mps`: only when the fix has
 *   them; `provider`: `gps` or `fused`.
 * - `{"truncated":true}`: the file reached its size cap; no fix after it.
 *
 * Coordinates go into this file only: never logcat, the network, crash reports or the frame trace.
 */
const val LOCATION_LOG_VERSION = 1

/** Size cap of one file: about 100 000 fixes, many hours at two providers and one fix a second. */
const val LOCATION_LOG_MAX_BYTES = 16L * 1024 * 1024

private const val TRUNCATED_LINE = "{\"truncated\":true}\n"

/** `location-<session>-<unix ms>.jsonl` like the frame trace's `frames-…`; without a session `location-<unix ms>.jsonl`. */
fun locationLogFileName(sessionIdHex: String?, wallMs: Long): String {
    val session = sessionIdHex?.filter { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }?.lowercase()?.take(32)
    return if (session.isNullOrEmpty()) "location-$wallMs.jsonl" else "location-$session-$wallMs.jsonl"
}

fun locationLogHeader(sessionIdHex: String?, wallMs: Long, bootUs: Long): String {
    val session = sessionIdHex?.let { "\"${jsonEscape(it)}\"" } ?: "null"
    return "{\"log\":\"swl-location\",\"version\":$LOCATION_LOG_VERSION,\"session\":$session,\"wall_ms\":$wallMs,\"boot_us\":$bootUs}"
}

fun locationFixLine(
    wallMs: Long,
    bootUs: Long,
    lat: Double,
    lon: Double,
    accM: Float?,
    speedMps: Float?,
    provider: String?,
): String = buildString(160) {
    append("{\"wall_ms\":").append(wallMs)
    append(",\"boot_us\":").append(bootUs)
    append(",\"lat\":").append(jsonNumber(lat))
    append(",\"lon\":").append(jsonNumber(lon))
    if (accM != null) append(",\"acc_m\":").append(jsonNumber(accM))
    if (speedMps != null) append(",\"speed_mps\":").append(jsonNumber(speedMps))
    append(",\"provider\":").append(provider?.let { "\"${jsonEscape(it)}\"" } ?: "null")
    append('}')
}

/** Shortest round-trip form (full precision); NaN and infinities are not JSON, so null. */
private fun jsonNumber(v: Double): String = if (v.isFinite()) v.toString() else "null"

private fun jsonNumber(v: Float): String = if (v.isFinite()) v.toString() else "null"

private fun jsonEscape(s: String): String = buildString(s.length) {
    for (c in s) {
        when {
            c == '"' -> append("\\\"")
            c == '\\' -> append("\\\\")
            c < ' ' -> append("\\u%04x".format(c.code))
            else -> append(c)
        }
    }
}

/**
 * Writes the lines to [out], flushed after each line (a fix a second, so a killed process loses
 * nothing), and stops at [maxBytes]: the line that would not fit (with room for the marker) is
 * replaced by `{"truncated":true}`, and nothing follows. An I/O error ends the writing too.
 * One thread at a time; [close] closes [out].
 */
class LocationLogSink(private val out: OutputStream, private val maxBytes: Long = LOCATION_LOG_MAX_BYTES) {
    var bytes = 0L
        private set
    var fixes = 0
        private set
    var truncated = false
        private set
    var failed = false
        private set
    private var closed = false

    fun header(line: String) {
        put(line.toByteArray(Charsets.UTF_8) + NEWLINE)
    }

    /** False when the line was not written (cap reached, error or closed). */
    fun fix(line: String): Boolean {
        if (closed || truncated || failed) return false
        val data = line.toByteArray(Charsets.UTF_8) + NEWLINE
        if (bytes + data.size + TRUNCATED.size > maxBytes) {
            truncated = true
            put(TRUNCATED)
            return false
        }
        if (!put(data)) return false
        fixes++
        return true
    }

    fun close() {
        if (closed) return
        closed = true
        try {
            out.close()
        } catch (_: IOException) {
            failed = true
        }
    }

    private fun put(data: ByteArray): Boolean {
        if (closed || failed) return false
        return try {
            out.write(data)
            out.flush()
            bytes += data.size
            true
        } catch (_: IOException) {
            failed = true
            false
        }
    }

    private companion object {
        val NEWLINE = byteArrayOf('\n'.code.toByte())
        val TRUNCATED = TRUNCATED_LINE.toByteArray(Charsets.UTF_8)
    }
}

/**
 * The streaming service's `startForeground` types: CAMERA, MICROPHONE when RECORD_AUDIO is
 * granted (both as before SWIRL-198), and LOCATION only when location is wanted
 * ([streamLocationWanted]) AND a location permission is granted: Android 14+ throws a
 * SecurityException for the LOCATION type without it.
 */
@SuppressLint("InlinedApi") // ServiceCompat masks the types per API level (none before 29)
fun streamForegroundTypes(micGranted: Boolean, locationWanted: Boolean, locationGranted: Boolean): Int {
    var types = ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
    if (micGranted) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    if (locationWanted && locationGranted) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
    return types
}

/**
 * SWIRL-390: the LOCATION type is wanted only for the location log (a debug build with its switch
 * on) or while the overlay drawn into the stream shares location. Never for a release log switch.
 */
fun streamLocationWanted(debugBuild: Boolean, locationLogOn: Boolean, streamOverlayShares: Boolean): Boolean =
    (debugBuild && locationLogOn) || streamOverlayShares

/** SWIRL-390: the types to try in order: [types], then without LOCATION, so a refused LOCATION never costs the stream. */
@SuppressLint("InlinedApi") // only masked
fun foregroundTypeTries(types: Int): List<Int> =
    listOf(types, types and ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION.inv()).distinct()
