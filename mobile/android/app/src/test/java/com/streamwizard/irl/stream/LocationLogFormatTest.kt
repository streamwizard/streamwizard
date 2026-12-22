package com.streamwizard.irl.stream

import android.content.pm.ServiceInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream

class LocationLogFormatTest {

    @Test
    fun `a fix line has every field with full precision`() {
        assertEquals(
            """{"wall_ms":1764072001130,"boot_us":81241000,"lat":12.34567891,"lon":-1.23456789,""" +
                """"acc_m":3.9,"speed_mps":1.42,"provider":"gps"}""",
            locationFixLine(1_764_072_001_130, 81_241_000, 12.34567891, -1.23456789, 3.9f, 1.42f, "gps"),
        )
        // Every bit of the double survives the text.
        val lat = Math.nextUp(12.345678912345)
        val lon = Math.nextDown(-1.234567890000001)
        val line = locationFixLine(1, 2, lat, lon, null, null, "gps")
        val fields = Regex(""""lat":([^,]+),"lon":([^,]+),""").find(line)!!.groupValues
        assertEquals(lat.toRawBits(), fields[1].toDouble().toRawBits())
        assertEquals(lon.toRawBits(), fields[2].toDouble().toRawBits())
    }

    @Test
    fun `a fix line leaves out accuracy and speed the fix does not have`() {
        assertEquals(
            """{"wall_ms":1,"boot_us":2,"lat":0.0,"lon":1.0E-7,"provider":"fused"}""",
            locationFixLine(1, 2, 0.0, 1.0E-7, null, null, "fused"),
        )
    }

    @Test
    fun `a fix line never writes NaN, and escapes the provider`() {
        assertEquals(
            """{"wall_ms":1,"boot_us":2,"lat":null,"lon":null,"acc_m":null,"provider":"a\"b\\c\u0001"}""",
            locationFixLine(1, 2, Double.NaN, Double.POSITIVE_INFINITY, Float.NaN, null, "a\"b\\c\u0001"),
        )
        assertEquals(
            """{"wall_ms":1,"boot_us":2,"lat":1.5,"lon":2.5,"provider":null}""",
            locationFixLine(1, 2, 1.5, 2.5, null, null, null),
        )
    }

    @Test
    fun `the header names the log, its version, the session and both clocks`() {
        assertEquals(
            """{"log":"swl-location","version":1,"session":"5719000000000001","wall_ms":1764072000123,"boot_us":81234567}""",
            locationLogHeader("5719000000000001", 1_764_072_000_123, 81_234_567),
        )
        assertEquals(
            """{"log":"swl-location","version":1,"session":null,"wall_ms":5,"boot_us":6}""",
            locationLogHeader(null, 5, 6),
        )
    }

    @Test
    fun `the file name follows the frame trace's, with a timestamp only without a session`() {
        assertEquals("location-5719000000000001-1764072000123.jsonl", locationLogFileName("5719000000000001", 1_764_072_000_123))
        assertEquals("location-abcdef-7.jsonl", locationLogFileName("AB/../cdEF", 7))
        assertEquals("location-7.jsonl", locationLogFileName(null, 7))
        assertEquals("location-7.jsonl", locationLogFileName("../", 7))
    }

    @Test
    fun `the sink writes the header and one line per fix`() {
        val out = ByteArrayOutputStream()
        val sink = LocationLogSink(out)
        sink.header("H")
        assertTrue(sink.fix("A"))
        assertTrue(sink.fix("B"))
        sink.close()
        assertEquals("H\nA\nB\n", out.toString(Charsets.UTF_8.name()))
        assertEquals(2, sink.fixes)
        assertEquals(6L, sink.bytes)
        assertFalse(sink.truncated)
        assertFalse(sink.fix("C"))
    }

    @Test
    fun `the sink stops at the size cap with one truncated line`() {
        val truncated = "{\"truncated\":true}\n"
        val line = "x".repeat(9) // 10 bytes with the newline
        val cap = 2L + 3 * 10 + truncated.length // header "H\n", three fixes, the marker
        val out = ByteArrayOutputStream()
        val sink = LocationLogSink(out, maxBytes = cap)
        sink.header("H")
        repeat(3) { assertTrue(sink.fix(line)) }
        assertFalse(sink.fix(line))
        assertFalse(sink.fix(line))
        assertTrue(sink.truncated)
        assertEquals(3, sink.fixes)
        val text = out.toString(Charsets.UTF_8.name())
        assertEquals("H\n" + "$line\n".repeat(3) + truncated, text)
        assertEquals(cap, text.length.toLong())
        assertEquals(cap, sink.bytes)
    }

    @Test
    fun `the default cap is 16 MiB`() {
        assertEquals(16L * 1024 * 1024, LOCATION_LOG_MAX_BYTES)
    }

    @Test
    fun `an I-O error ends the writing without an exception`() {
        val broken = object : OutputStream() {
            override fun write(b: Int) = throw IOException("disk full")
        }
        val sink = LocationLogSink(broken)
        sink.header("H")
        assertTrue(sink.failed)
        assertFalse(sink.fix("A"))
        sink.close()
    }

    @Test
    fun `without the location log or its permission the service types are today's`() {
        val camera = ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
        val mic = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        // Today's values: camera 64, microphone 128.
        assertEquals(64, camera)
        assertEquals(128, mic)
        for (granted in listOf(false, true)) {
            assertEquals(camera or mic, streamForegroundTypes(micGranted = true, locationWanted = false, locationGranted = granted))
            assertEquals(camera, streamForegroundTypes(micGranted = false, locationWanted = false, locationGranted = granted))
        }
        assertEquals(camera or mic, streamForegroundTypes(micGranted = true, locationWanted = true, locationGranted = false))
        assertEquals(camera, streamForegroundTypes(micGranted = false, locationWanted = true, locationGranted = false))
    }

    @Test
    fun `with location wanted and the permission granted the location type is added`() {
        val location = ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
        assertEquals(8, location)
        assertEquals(64 or 128 or 8, streamForegroundTypes(micGranted = true, locationWanted = true, locationGranted = true))
        assertEquals(64 or 8, streamForegroundTypes(micGranted = false, locationWanted = true, locationGranted = true))
    }

    @Test
    fun `location is wanted only for the debug log switch or a sharing stream overlay`() {
        // Release: the log switch never counts; only the stream overlay's shareLocation does.
        assertFalse(streamLocationWanted(debugBuild = false, locationLogOn = true, streamOverlayShares = false))
        assertTrue(streamLocationWanted(debugBuild = false, locationLogOn = false, streamOverlayShares = true))
        assertFalse(streamLocationWanted(debugBuild = false, locationLogOn = false, streamOverlayShares = false))
        // Debug: either one.
        assertTrue(streamLocationWanted(debugBuild = true, locationLogOn = true, streamOverlayShares = false))
        assertTrue(streamLocationWanted(debugBuild = true, locationLogOn = false, streamOverlayShares = true))
        assertFalse(streamLocationWanted(debugBuild = true, locationLogOn = false, streamOverlayShares = false))
    }

    @Test
    fun `a refused location type is retried without it, other types only once`() {
        // 64 camera, 128 microphone, 8 location.
        assertEquals(listOf(64 or 128 or 8, 64 or 128), foregroundTypeTries(64 or 128 or 8))
        assertEquals(listOf(64 or 128), foregroundTypeTries(64 or 128))
        assertEquals(listOf(64), foregroundTypeTries(64))
    }
}
