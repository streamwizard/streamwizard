package com.streamwizard.irl.diagnostics

import java.io.ByteArrayInputStream
import java.io.File
import java.nio.file.Files
import java.util.zip.GZIPInputStream
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** SWIRL-497: what a diagnostics bundle holds. */
class DiagnosticsBundleTest {
    private val app = DiagnosticsApp("1.4.0 (140) release", "samsung SM-S928B", "15 (SDK 35)")

    private val secrets = listOf(
        "swl-fake-stream-key-9f8e7d6c5b4a3928",
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJlLXZhbHVl",
        "refreshTok3nAbc123XYZ",
        "pa55phrase0utput",
        "ingestS3cretValue99",
        "203.0.113.7",
        "a1b2c3d4e5f60718293a4b5c6d7e8f90",
    )

    private val secretLines = listOf(
        "stream key streamKey=swl-fake-stream-key-9f8e7d6c5b4a3928 accepted",
        "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJlLXZhbHVl",
        "token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJlLXZhbHVl",
        """{"access_token":"x","refresh_token":"refreshTok3nAbc123XYZ"}""",
        "output srt://203.0.113.7:9000?streamid=#!::r=live,s=abc&passphrase=pa55phrase0utput",
        "srtla://ingest.example.org:5000",
        "ingest_secret=ingestS3cretValue99",
        "key a1b2c3d4e5f60718293a4b5c6d7e8f90 loaded",
    )

    private fun part(name: String, kind: DiagnosticsKind, lines: List<String>, on: Boolean = true) =
        DiagnosticsPart(name, kind, name, "test", 0, 1_000, 2_000, defaultOn = on) { lines.joinToString("\n").reader() }

    private val tmp = Files.createTempDirectory("bundle").toFile()

    private fun gunzip(file: File) = GZIPInputStream(ByteArrayInputStream(file.readBytes())).readBytes().toString(Charsets.UTF_8)

    private fun assertNoSecret(text: String) {
        for (s in secrets) assertFalse("leaked $s in: $text", text.contains(s))
        assertFalse(text.contains("srt://") || text.contains("srtla://"))
    }

    @Test
    fun `no secret is left in any file, the preview or the note`() {
        val parts = listOf(
            part("event-log.txt", DiagnosticsKind.EVENT_LOG, secretLines),
            part("applog-20261218-101500.txt", DiagnosticsKind.APP_LOG, secretLines),
            part("settings.txt", DiagnosticsKind.SETTINGS, SettingsSnapshot.lines(mapOf("stream_settings" to mapOf("stream_key" to "swl-fake-stream-key-9f8e7d6c5b4a3928")))),
            part("location.txt", DiagnosticsKind.LOCATION, secretLines),
        )
        val bundle = DiagnosticsBundleBuilder.build(parts, note = "my key is streamKey=swl-fake-stream-key-9f8e7d6c5b4a3928", app, tmp)
        for ((_, file) in bundle.files) assertNoSecret(gunzip(file))
        for (p in parts) assertNoSecret(DiagnosticsBundleBuilder.preview(p))
        assertNoSecret(bundle.metaJson)
    }

    @Test
    fun `location only when ticked, and only it keeps coordinates`() {
        val route = """{"wall_ms":1,"lat":12.34567891,"lon":1.23456789,"session":"5719000000000001"}"""
        val event = part("event-log.txt", DiagnosticsKind.EVENT_LOG, listOf("at lat=12.3456 lon=1.2345", route))
        val without = DiagnosticsBundleBuilder.build(listOf(event), "", app, tmp)
        assertFalse(without.meta.includesLocation)
        assertTrue(without.meta.files.none { it.kind == "location" })
        val eventText = gunzip(without.files.single().second)
        assertFalse(eventText.contains("12.34"))

        val location = part("location.txt", DiagnosticsKind.LOCATION, listOf("2026-12-18 10:00:00 cell id: LTE 12345678", route), on = false)
        val with = DiagnosticsBundleBuilder.build(listOf(event, location), "", app, tmp)
        assertTrue(with.meta.includesLocation)
        val locText = gunzip(with.files.last().second)
        assertTrue(locText.contains("cell id: LTE 12345678"))
        assertTrue(locText.contains("\"lat\":12.34567891"))
        assertFalse("the session id is still masked", locText.contains("5719000000000001"))
        assertEquals(true, Json.parseToJsonElement(with.metaJson).jsonObject["includes_location"]!!.jsonPrimitive.boolean)
    }

    @Test
    fun `names and kinds match the contract`() {
        val kinds = setOf("info", "event-log", "app-log", "exit-reasons", "crash", "settings", "phone-state", "networks", "location", "frame-trace")
        assertEquals(kinds, DiagnosticsKind.entries.map { it.wire }.toSet())
        val names = listOf(
            "info.txt", "event-log.txt", "applog-20261218-101500.txt", "applog-20261218-101500-2.txt", "exit-reasons.txt", "crashes.txt",
            "settings.txt", "phone-state.txt", "networks.txt", "location.txt", "frame-trace.jsonl",
        )
        for (n in names) assertTrue(n, DiagnosticsBundleBuilder.NAME.matches("$n.gz"))
        for (bad in listOf("Applog.txt", "frames-ab12.bin", "../x.txt", "-x.txt")) assertFalse(bad, DiagnosticsBundleBuilder.NAME.matches("$bad.gz"))
        try {
            DiagnosticsBundleBuilder.build(listOf(part("Bad Name.txt", DiagnosticsKind.INFO, listOf("x"))), "", app, tmp)
            fail("bad name accepted")
        } catch (_: IllegalArgumentException) {
        }
    }

    @Test
    fun `meta follows the contract`() {
        val bundle = DiagnosticsBundleBuilder.build(listOf(part("info.txt", DiagnosticsKind.INFO, listOf("app: 1"))), "  bridge  ", app, tmp)
        val meta = Json.parseToJsonElement(bundle.metaJson).jsonObject
        assertEquals("1.4.0 (140) release", meta["app_version"]!!.jsonPrimitive.content)
        assertEquals("bridge", meta["note"]!!.jsonPrimitive.content)
        val file = meta["files"]!!.jsonArray.single().jsonObject
        assertEquals("info.txt.gz", file["name"]!!.jsonPrimitive.content)
        assertEquals("info", file["kind"]!!.jsonPrimitive.content)
        assertEquals("1000", file["from_ms"]!!.jsonPrimitive.content)
        assertEquals(listOf("info.txt.gz"), bundle.files.map { it.first })
        // No note: the field is left out.
        assertNull(Json.parseToJsonElement(DiagnosticsBundleBuilder.build(listOf(part("info.txt", DiagnosticsKind.INFO, listOf("x"))), " ", app, tmp).metaJson).jsonObject["note"])
    }

    @Test
    fun `preview shows the first and last 200 lines of a long file`() {
        val p = part("event-log.txt", DiagnosticsKind.EVENT_LOG, (1..1000).map { "line $it" })
        val text = DiagnosticsBundleBuilder.preview(p).lines()
        assertEquals("line 1", text.first())
        assertTrue(text.contains("line 200"))
        assertFalse(text.contains("line 201"))
        assertFalse(text.contains("line 800"))
        assertTrue(text.contains("line 801"))
        assertTrue(text.any { it.contains("600 lines not shown") })
        assertEquals("a\nb\n", DiagnosticsBundleBuilder.preview(part("info.txt", DiagnosticsKind.INFO, listOf("a", "b"))))
    }

    @Test
    fun `the note is redacted first, then cut to 500`() {
        // A bare key at the end: cut first, its first 19 characters would match no rule and stay.
        val note = "x".repeat(480) + " swl-fake-stream-key-9f8e7d6c5b4a3928"
        val sent = DiagnosticsBundleBuilder.build(listOf(part("info.txt", DiagnosticsKind.INFO, listOf("x"))), note, app, tmp).meta.note!!
        assertTrue(sent.length <= DiagnosticsBundleBuilder.NOTE_MAX)
        assertFalse(sent, sent.contains("swl-fake"))
        assertTrue(sent.endsWith("<redacted>"))
    }

    @Test
    fun `a part over the input cap is cut with a final line`() {
        val p = part("event-log.txt", DiagnosticsKind.EVENT_LOG, (1..1000).map { "line $it ".padEnd(99, '.') })
        val bundle = DiagnosticsBundleBuilder.build(listOf(p), "", app, tmp, maxInputBytes = 10_000)
        val text = gunzip(bundle.files.single().second)
        assertTrue(text.length <= 10_000)
        assertEquals(DiagnosticsBundleBuilder.CUT_LINE, text.trimEnd().lines().last())
        assertTrue(text.startsWith("line 1 "))
        assertEquals(64L * 1024 * 1024, DiagnosticsBundleBuilder.MAX_INPUT_BYTES)
    }

    @Test
    fun `a part whose file is gone is left out of the files and the meta`() {
        val gone = DiagnosticsPart("applog-20261218-101500.txt", DiagnosticsKind.APP_LOG, "t", "s", 1) { File(tmp, "missing.txt").reader() }
        val bundle = DiagnosticsBundleBuilder.build(listOf(part("info.txt", DiagnosticsKind.INFO, listOf("x")), gone), "", app, tmp)
        assertEquals(listOf("info.txt.gz"), bundle.files.map { it.first })
        assertEquals(listOf("info.txt.gz"), bundle.meta.files.map { it.name })
    }
}
