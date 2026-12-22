package com.streamwizard.irl.stream

import com.streamwizard.irl.stream.AppLogFormat.PLACEHOLDER
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.io.PipedInputStream
import java.io.PipedOutputStream
import java.io.StringReader
import java.util.Collections
import java.util.TimeZone
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class AppLogFormatTest {

    private fun r(line: String) = AppLogFormat.redact(line)

    // --- File name and logcat argument ---------------------------------------------------

    @Test
    fun `the file name is the local start time`() {
        val ms = 1_764_072_001_130L // 2025-11-25 12:00:01.130 UTC
        assertEquals("applog-20251125-120001.txt", AppLogFormat.fileName(ms, TimeZone.getTimeZone("UTC")))
        assertEquals("applog-20251125-130001.txt", AppLogFormat.fileName(ms, TimeZone.getTimeZone("Europe/Amsterdam")))
        val taken = setOf("applog-20251125-120001.txt", "applog-20251125-120001-2.txt")
        assertEquals("applog-20251125-120001-3.txt", AppLogFormat.fileName(ms, TimeZone.getTimeZone("UTC")) { it in taken })
    }

    @Test
    fun `logcat gets the start as seconds dot millis`() {
        assertEquals("1764072001.130", AppLogFormat.logcatSince(1_764_072_001_130L))
        assertEquals("1764072001.005", AppLogFormat.logcatSince(1_764_072_001_005L))
    }

    // --- Redaction ---------------------------------------------------------------------------

    @Test
    fun `a plain threadtime line stays as it is`() {
        val lines = listOf(
            "11-26 14:03:12.345  1234  5678 I SwirlStream: session started, 6000 kbit/s, rtt 12.5 ms",
            "11-26 14:03:12.345  1234  5678 W SwirlAppLog: app log into frame-traces/applog-20261126-140312.txt",
            "11-26 14:03:12.345  1234  5678 E AndroidRuntime: android.app.ForegroundServiceStartNotAllowedException: x",
            "11-26 14:03:12.345  1234  5678 D Camera: at androidx.lifecycle.viewmodel.CreationExtras.get(CreationExtras.kt:42)",
            "11-26 14:03:12.345  1234  5678 I Wifi: bssid aa:bb:cc:dd:ee:ff, latency 40 ms, fps 29.97",
            "11-26 14:03:12.345  1234  5678 I Kotlin: String::length and tokenHealth=Fine, maxKbps=6000",
        )
        for (line in lines) assertEquals(line, r(line))
    }

    @Test
    fun `IPv4 and IPv6 addresses are masked, the port stays`() {
        assertEquals("sending to $PLACEHOLDER:7000 now", r("sending to 192.168.1.20:7000 now"))
        assertEquals("from $PLACEHOLDER", r("from 10.0.0.1"))
        assertEquals("peer [$PLACEHOLDER]:7000", r("peer [2001:db8:85a3::8a2e:370:7334]:7000"))
        assertEquals("peer $PLACEHOLDER up", r("peer 2001:0db8:85a3:0000:0000:8a2e:0370:7334 up"))
        assertEquals("lo $PLACEHOLDER, link $PLACEHOLDER", r("lo ::1, link fe80::1%wlan0"))
        val mapped = r("mapped ::ffff:192.0.2.1")
        assertFalse(mapped, mapped.contains("192"))
    }

    @Test
    fun `srt URLs are masked as a whole`() {
        assertEquals(
            "open $PLACEHOLDER done",
            r("open srt://203.0.113.5:7000?streamid=#!::r=live/abc,m=publish&passphrase=hunter2hunter2 done"),
        )
        assertEquals("open $PLACEHOLDER", r("open SRTLA://ingest.example.com:5000"))
    }

    @Test
    fun `secret values are masked, the name stays`() {
        assertEquals("streamid=$PLACEHOLDER m", r("streamid=#!::r=live/abc,s=sess123,m=publish m"))
        assertEquals("key=$PLACEHOLDER, next", r("key=live_abc123, next"))
        assertEquals("streamKey: $PLACEHOLDER", r("streamKey: live_abc123"))
        assertEquals("""{"access_token":"$PLACEHOLDER","x":1}""", r("""{"access_token":"abc.def","x":1}"""))
        assertEquals("secret=$PLACEHOLDER&token=$PLACEHOLDER", r("secret=s3cr3t&token=t0k"))
        assertEquals("passphrase = $PLACEHOLDER)", r("passphrase = hunter2)"))
        assertEquals("PASSWORD=$PLACEHOLDER", r("PASSWORD=x"))
    }

    @Test
    fun `session ids are masked`() {
        assertEquals(
            "11-26 14:03:12.345  1234  5678 I SwirlStream: session $PLACEHOLDER: renewed",
            r("11-26 14:03:12.345  1234  5678 I SwirlStream: session 550e8400-e29b-41d4-a716-446655440000: renewed"),
        )
        assertEquals("id $PLACEHOLDER.", r("id 550E8400-E29B-41D4-A716-446655440000."))
        assertEquals("session=$PLACEHOLDER, x", r("session=abc123, x"))
        assertEquals("session_id: $PLACEHOLDER", r("session_id: s-42"))
        assertEquals("""{"sessionId":"$PLACEHOLDER"}""", r("""{"sessionId":"abc"}"""))
        assertEquals("sessionid=$PLACEHOLDER", r("sessionid=00112233445566778899aabbccddeeff"))
        // The wire session id the stream controller logs (16 hex).
        assertEquals(
            "11-26 15:27:52.074 27538 27538 I SwirlStream: session $PLACEHOLDER: sending to $PLACEHOLDER:7000, latency 2000 ms",
            r("11-26 15:27:52.074 27538 27538 I SwirlStream: session 0a1b2c3d4e5f6789: sending to 10.1.2.3:7000, latency 2000 ms"),
        )
        assertEquals("pid 27538 hash 1e05225 ok", r("pid 27538 hash 1e05225 ok"))
    }

    @Test
    fun `bearer and JWT-like tokens are masked`() {
        assertEquals("Authorization: Bearer $PLACEHOLDER", r("Authorization: Bearer abc.def-ghi_jkl"))
        val jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"
        assertEquals("got $PLACEHOLDER ok", r("got $jwt ok"))
    }

    @Test
    fun `long hex and base64 runs are masked, shorter ones stay`() {
        assertEquals("salt $PLACEHOLDER", r("salt 00112233445566778899aabbccddeeff"))
        assertEquals("id 00112233445566a", r("id 00112233445566a")) // 15 hex chars
        assertEquals("id $PLACEHOLDER", r("id 0011223344556677889900a")) // 23 hex chars: a session-id-like run (16..23)
        assertEquals("blob $PLACEHOLDER end", r("blob dGhpcyBpcyBhIHNlY3JldCBrZXkgdmFsdWU1== end"))
        assertEquals("u $PLACEHOLDER", r("u Ab3_x-Y9zQ7pLm2Nk8Rt4Vw6"))
    }

    @Test
    fun `coordinates are masked`() {
        assertEquals("fix $PLACEHOLDER acc 4", r("fix 12.34567,1.23456 acc 4"))
        assertEquals("Location[fused $PLACEHOLDER hAcc=3]", r("Location[fused 12.345678,-1.234567 hAcc=3]"))
        assertEquals("lat=$PLACEHOLDER lon=$PLACEHOLDER", r("lat=12.34 lon=1.23"))
        assertEquals("""{"lat":$PLACEHOLDER,"lon":$PLACEHOLDER}""", r("""{"lat":12.34567891,"lon":-1.23456789}"""))
        assertEquals("latitude $PLACEHOLDER, longitude: $PLACEHOLDER", r("latitude 12.3, longitude: -1.2"))
    }

    @Test
    fun `an overlong line is cut`() {
        val out = r("x".repeat(AppLogFormat.MAX_LINE_CHARS + 100))
        assertEquals(AppLogFormat.MAX_LINE_CHARS + " [cut]".length, out.length)
    }

    // --- Copier ------------------------------------------------------------------------------

    private fun lines(n: Int, width: Int = 60): String =
        (1..n).joinToString("") { i -> "line $i ".padEnd(width, 'x') + "\n" }

    private fun runCopier(c: AppLogCopier) {
        val w = thread { c.writeLoop() }
        c.readLoop()
        w.join(10_000)
        assertFalse("writer still running", w.isAlive)
    }

    @Test
    fun `lines are redacted and copied, then a final line at the end`() {
        val out = ByteArrayOutputStream()
        val logs = Collections.synchronizedList(mutableListOf<String>())
        var ended: String? = null
        val c = AppLogCopier(
            BufferedReader(StringReader("a 10.0.0.1\nb key=abc\n")),
            out,
            log = { logs += it },
            onEnded = { ended = it },
        )
        c.header("hello")
        runCopier(c)
        val text = out.toString(Charsets.UTF_8)
        assertEquals("# hello\na $PLACEHOLDER\nb key=$PLACEHOLDER\n# app log end: logcat ended (2 lines)\n", text)
        assertEquals("logcat ended", ended)
        assertEquals(listOf("app log ended early: logcat ended"), logs)
        assertEquals(text.toByteArray().size.toLong(), c.bytesWritten)
    }

    @Test
    fun `the file stops at the cap with a final line`() {
        val out = ByteArrayOutputStream()
        val cap = 4_096L
        var ended: String? = null
        val c = AppLogCopier(BufferedReader(StringReader(lines(1_000))), out, capBytes = cap, onEnded = { ended = it })
        runCopier(c)
        val bytes = out.toByteArray()
        assertTrue("${bytes.size} bytes", bytes.size <= cap)
        val text = bytes.toString(Charsets.UTF_8)
        val last = text.trimEnd('\n').lines().last()
        assertTrue(last, last.startsWith("# app log end: ${AppLogFormat.CAP_REACHED} (0.0 MiB)"))
        assertTrue(ended!!.startsWith(AppLogFormat.CAP_REACHED))
        // Only whole lines before the final one.
        text.trimEnd('\n').lines().dropLast(1).forEach { assertEquals(60, it.length) }
    }

    @Test
    fun `the real cap is 32 MiB`() {
        assertEquals(32L * 1024 * 1024, AppLogFormat.CAP_BYTES)
    }

    @Test
    fun `a failed write ends the file with one log line and no exception`() {
        val logs = Collections.synchronizedList(mutableListOf<String>())
        var ended: String? = null
        var closed = false
        val failing = object : OutputStream() {
            var n = 0
            override fun write(b: Int) {
                if (++n > 500) throw IOException("disk full")
            }

            override fun close() {
                closed = true
            }
        }
        val c = AppLogCopier(BufferedReader(StringReader(lines(100))), failing, log = { logs += it }, onEnded = { ended = it })
        runCopier(c)
        assertEquals(1, logs.size)
        assertTrue(logs[0], logs[0].contains("write failed (IOException)"))
        assertEquals("write failed (IOException)", ended)
        assertTrue(closed)
    }

    @Test
    fun `a disk that does not keep up ends the copy without blocking the reader`() {
        val release = CountDownLatch(1)
        val out = object : OutputStream() {
            val buf = ByteArrayOutputStream()
            override fun write(b: Int) {
                release.await()
                buf.write(b)
            }
        }
        val logs = Collections.synchronizedList(mutableListOf<String>())
        val c = AppLogCopier(BufferedReader(StringReader(lines(1_000))), out, queueLines = 4, log = { logs += it })
        val w = thread { c.writeLoop() }
        val reader = thread { c.readLoop() }
        reader.join(5_000)
        assertFalse("the reader waited for the disk", reader.isAlive)
        release.countDown()
        w.join(10_000)
        assertFalse(w.isAlive)
        val text = out.buf.toString(Charsets.UTF_8)
        assertTrue(text, text.trimEnd('\n').lines().last().startsWith("# app log end: disk too slow"))
        assertEquals(1, logs.size)
        assertTrue(text.lines().size < 20)
    }

    @Test
    fun `finish writes the queued lines and a stream-ended line, then ends logcat`() {
        val pipeOut = PipedOutputStream()
        val pipeIn = PipedInputStream(pipeOut, 64 * 1024)
        val out = ByteArrayOutputStream()
        val logs = Collections.synchronizedList(mutableListOf<String>())
        val done = CountDownLatch(1)
        val c = AppLogCopier(
            BufferedReader(pipeIn.reader()),
            out,
            log = { logs += it },
            onEnded = {
                pipeOut.close() // what destroying logcat does
                done.countDown()
            },
        )
        val w = thread { c.writeLoop() }
        val reader = thread { c.readLoop() }
        pipeOut.write("one\ntwo\n".toByteArray())
        pipeOut.flush()
        Thread.sleep(300)
        c.finish()
        assertTrue(done.await(5, TimeUnit.SECONDS))
        w.join(5_000)
        reader.join(5_000)
        assertFalse(reader.isAlive)
        assertEquals("one\ntwo\n# app log end: stream ended (2 lines)\n", out.toString(Charsets.UTF_8))
        assertTrue(logs.isEmpty())
        assertTrue(c.isEnded)
    }
}
