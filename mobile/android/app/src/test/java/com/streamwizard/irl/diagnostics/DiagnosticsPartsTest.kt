package com.streamwizard.irl.diagnostics

import android.content.Context
import androidx.core.content.edit
import androidx.test.core.app.ApplicationProvider
import com.streamwizard.irl.net.FrameTimingTrace
import java.io.ByteArrayInputStream
import java.io.File
import java.nio.file.Files
import java.util.zip.GZIPInputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-497: the confirm screen's rows from real files, and what they send. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class DiagnosticsPartsTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val session = "5719abcd00000001"
    private val bareKey = "swl-fake-stream-key-9f8e7d6c5b4a3928"
    private val secrets = listOf(
        bareKey, "t1ck3tS3cret", "0verlayT0kenInPath42", "eyJhbGciOiJIUzI1NiJ9", session, "203.0.113.7",
    )
    private val secretLines = listOf(
        "key in use $bareKey",
        "obs socket wss://node.example/obs/instances/i1/ws?ticket=t1ck3tS3cret",
        "overlay https://overlay.streamwizard.org/o/0verlayT0kenInPath42/ loaded",
        "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJlLXZhbHVl",
        "sender to srt://203.0.113.7:7000 session $session",
    )

    private fun setUpFiles() {
        val diag = DiagnosticsFiles.dir(context.filesDir).apply { mkdirs() }
        File(diag, DiagnosticsFiles.CELL_IDS).writeText("2026-12-18 10:00:00 cell id: LTE 1234567\n")
        File(diag, "applog-20261218-101500.txt").writeText(secretLines.joinToString("\n"))
        File(diag, "crash-20261218-101600.txt").writeText("# crash at x\njava.lang.IllegalStateException: $bareKey\n")
        val traces = FrameTimingTrace.dir(context).apply { mkdirs() }
        File(traces, "location-$session-1766000000000.jsonl").writeText(
            """{"log":"swl-location","version":1,"session":"$session","wall_ms":1}""" + "\n" +
                """{"wall_ms":2,"lat":12.34567891,"lon":1.23456789,"provider":"gps"}""" + "\n",
        )
        File(traces, "frames-$session-1766000000000.jsonl").writeText("""{"t_us":1,"session":"$session"}""" + "\n")
        context.getSharedPreferences("stream_settings", Context.MODE_PRIVATE).edit(commit = true) {
            putString("stream_key", bareKey)
            putString("video_resolution", "1080p")
        }
    }

    private fun gunzip(f: File) = GZIPInputStream(ByteArrayInputStream(f.readBytes())).readBytes().toString(Charsets.UTF_8)

    @Test
    fun `location off by default, frame trace only with big files, no session id in any header`() {
        setUpFiles()
        val parts = DiagnosticsParts(context, { secretLines })
        val normal = parts.load(bigFiles = false)
        val location = normal.single { it.kind == DiagnosticsKind.LOCATION }
        assertFalse(location.defaultOn)
        assertNull(normal.find { it.kind == DiagnosticsKind.FRAME_TRACE })
        val big = parts.load(bigFiles = true)
        val trace = big.single { it.kind == DiagnosticsKind.FRAME_TRACE }
        assertFalse(trace.defaultOn)
        assertEquals("frame-trace.jsonl", trace.name)

        val text = DiagnosticsBundleBuilder.preview(location)
        assertTrue(text, text.contains("# cell ids"))
        assertTrue(text, text.contains("# GPS route"))
        assertTrue(text.contains("cell id: LTE 1234567"))
        assertTrue("the user ticked location: coordinates stay", text.contains("12.34567891"))
        for (p in big) {
            val lines = DiagnosticsBundleBuilder.preview(p).lines()
            lines.filter { it.startsWith("#") }.forEach { assertFalse(it, it.contains(session)) }
        }
    }

    @Test
    fun `no secret in anything the real parts send`() {
        setUpFiles()
        val parts = DiagnosticsParts(context, { secretLines }).load(bigFiles = true)
        assertNotNull(parts.find { it.kind == DiagnosticsKind.APP_LOG })
        assertNotNull(parts.find { it.kind == DiagnosticsKind.CRASH })
        val tmp = Files.createTempDirectory("send").toFile()
        val bundle = DiagnosticsBundleBuilder.build(parts, "", DiagnosticsApp("1", "d", "a"), tmp)
        assertEquals(parts.size, bundle.files.size)
        assertTrue(bundle.meta.includesLocation)
        for ((name, f) in bundle.files) {
            val text = gunzip(f)
            for (s in secrets) assertFalse("$name leaked $s:\n$text", text.contains(s))
        }
        for (p in parts) {
            val text = DiagnosticsBundleBuilder.preview(p)
            for (s in secrets) assertFalse("${p.name} preview leaked $s", text.contains(s))
        }
        val settings = gunzip(bundle.files.first { it.first == "settings.txt.gz" }.second)
        assertTrue(settings.contains("video_resolution = 1080p"))
    }
}
