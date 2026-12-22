package com.streamwizard.irl.stream

import java.io.BufferedReader
import java.io.IOException
import java.io.OutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The pure parts of the debug app log (SWIRL-200, [AppLog]): file name, redaction and the
 * bounded copy from logcat's output to the file. No Android types, so the JVM tests run them.
 */
object AppLogFormat {
    /** Upper bound of one stream's file, the final line included. */
    const val CAP_BYTES: Long = 32L * 1024 * 1024

    /** Room kept below [CAP_BYTES] for the final line. */
    const val FINAL_LINE_RESERVE: Int = 512

    /** Lines the reader may be ahead of the writer before the disk counts as too slow. */
    const val QUEUE_LINES: Int = 8_192

    /** Longer lines are cut (logcat's own payload limit is about 4 KB). */
    const val MAX_LINE_CHARS: Int = 8_192

    /** What every masked part of a line becomes. */
    const val PLACEHOLDER = "<redacted>"

    const val CAP_REACHED = "log cap reached"

    /** `applog-<yyyyMMdd-HHmmss>.txt` in local time; `-2`, `-3`, ... when [exists] says it is taken. */
    fun fileName(epochMs: Long, zone: TimeZone = TimeZone.getDefault(), exists: (String) -> Boolean = { false }): String {
        val base = "applog-" + SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).apply { timeZone = zone }.format(Date(epochMs))
        if (!exists("$base.txt")) return "$base.txt"
        var n = 2
        while (exists("$base-$n.txt")) n++
        return "$base-$n.txt"
    }

    /** logcat's `-T` argument for [epochMs]: `<seconds>.<millis>` (the wall clock logcat uses). */
    fun logcatSince(epochMs: Long): String = String.format(Locale.US, "%d.%03d", epochMs / 1_000, epochMs % 1_000)

    fun bytesText(bytes: Long): String = String.format(Locale.US, "%.1f MiB", bytes / (1024.0 * 1024.0))

    // --- Redaction -------------------------------------------------------------------------

    private const val HEX = "[0-9A-Fa-f]"
    private const val H4 = "$HEX{1,4}"

    private val namedCoordinates = Regex("""(?i)\b(lat|lng|lon|latitude|longitude)\b("?\s*[=:]?\s*"?)-?\d+(?:\.\d+)?""")
    private val coordinatePairs = Regex("""(?<![\d.])-?\d{1,3}\.\d{3,}\s*[,;/]\s*-?\d{1,3}\.\d{3,}(?![\d.])""")

    private val rules: List<Pair<Regex, (MatchResult) -> String>> = listOf(
        // srt:// and srtla:// URLs as a whole: host, port, streamid, passphrase.
        Regex("""(?i)\bsrt(?:la)?://[^\s"'<>]+""") to { _ -> PLACEHOLDER },
        // http(s):// and ws(s):// URLs (SWIRL-497): the query and fragment go (tickets, tokens), and so do
        // path segments that look like a token (16+ characters with a digit, or 32+); the rest of the path stays.
        Regex("""(?i)\b((?:https?|wss?)://[^/\s"'<>?#]+)([^\s"'<>?#]*)([?#][^\s"'<>]*)?""") to { m ->
            val path = m.groupValues[2].split('/').joinToString("/") { seg ->
                if ((seg.length >= 16 && seg.any(Char::isDigit)) || seg.length >= 32) PLACEHOLDER else seg
            }
            m.groupValues[1] + path + (if (m.groupValues[3].isNotEmpty()) "?$PLACEHOLDER" else "")
        },
        // HTTP auth schemes with their credential.
        Regex("""(?i)\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+""") to { m -> "${m.groupValues[1]} $PLACEHOLDER" },
        // JWT-like tokens: a JSON header in base64url always starts with "eyJ".
        Regex("""\beyJ[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*){0,2}""") to { _ -> PLACEHOLDER },
        // SRT stream ids carry `s=<session>` after commas: everything up to a space, quote or `&`.
        Regex("""(?i)\b(stream_?id)("?\s*[=:]\s*"?)[^\s"'&]+""") to { m -> "${m.groupValues[1]}${m.groupValues[2]}$PLACEHOLDER" },
        // name=value / name: value / "name":"value" where the name ends in key, token, secret,
        // passphrase or password (streamKey, access_token, apiKey, ...).
        Regex("""(?i)\b([A-Za-z0-9_.-]*(?:key|token|secret|passphrase|password|passwd))("?\s*[=:]\s*"?)[^\s"',;&)}\]]+""") to
            { m -> "${m.groupValues[1]}${m.groupValues[2]}$PLACEHOLDER" },
        // Session ids by name: session=, session_id=, "sessionId":"...".
        Regex("""(?i)\b(session_?id|session)("?\s*[=:]\s*"?)[^\s"',;&)}\]]+""") to
            { m -> "${m.groupValues[1]}${m.groupValues[2]}$PLACEHOLDER" },
        // UUIDs (session ids), any case.
        Regex("""(?<![0-9A-Za-z_-])$HEX{8}-$HEX{4}-$HEX{4}-$HEX{4}-$HEX{12}(?![0-9A-Za-z_-])""") to { _ -> PLACEHOLDER },
        // Named coordinates: lat=52.1, "lon":4.2, latitude 52.1, longitude: -4.2.
        namedCoordinates to
            { m -> "${m.groupValues[1]}${m.groupValues[2]}$PLACEHOLDER" },
        // Coordinate pairs: two decimals with 3+ fraction digits, joined by a comma, semicolon or slash.
        coordinatePairs to { _ -> PLACEHOLDER },
        // IPv4 (also inside IPv4-mapped IPv6), before IPv6.
        Regex("""(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])""") to { _ -> PLACEHOLDER },
        // IPv6: eight groups, or a "::" form with at least one hex digit; optional zone. Timestamps
        // (hh:mm:ss) and MAC addresses have neither, and `Foo::bar` has a word next to it.
        Regex(
            """(?<![\w:.])(?:(?:$H4:){7}$H4|(?=[0-9A-Fa-f:]*$HEX)(?:$H4(?::$H4){0,6})?::(?:$H4(?::$H4){0,6})?)(?:%[\w.]+)?(?![\w:])""",
        ) to { _ -> PLACEHOLDER },
        // Wire session ids (SWIRL-200 device check: `session <16 hex>: ...`): hex runs of
        // 16 to 23 characters with a letter and a digit. Shorter ones (object hashes) stay.
        Regex("""(?<![A-Za-z0-9+/_-])(?=$HEX*[A-Fa-f])(?=$HEX*\d)$HEX{16,23}(?![A-Za-z0-9+/_-])""") to { _ -> PLACEHOLDER },
        // Long hex runs (keys, hashes, salts).
        Regex("""(?<![A-Za-z0-9+/_-])$HEX{24,}(?![A-Za-z0-9+/_-])""") to { _ -> PLACEHOLDER },
        // Bare keys (SWIRL-497): runs of 24+ letters, digits, `-` and `_` with a letter and 4+ digits
        // (class and thread names have fewer digits).
        Regex("""(?<![A-Za-z0-9+/_-])(?=[A-Za-z0-9_-]*[A-Za-z])(?=(?:[A-Za-z_-]*\d){4})[A-Za-z0-9_-]{24,}(?![A-Za-z0-9+/_-])""") to { _ -> PLACEHOLDER },
        // Long base64/base64url runs with a digit, an upper- and a lower-case letter (so class
        // names like ForegroundServiceStartNotAllowedException and lower-case paths stay).
        Regex("""(?<![A-Za-z0-9+/_-])(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Z])(?=[A-Za-z0-9+/_-]*[a-z])[A-Za-z0-9+/_-]{24,}={0,2}""") to
            { _ -> PLACEHOLDER },
    )

    /**
     * [line] with every address, URL, secret, token, session id, long hex/base64 run and coordinate
     * masked. [keepLocation]: coordinates stay (the diagnostics "Location" part the user ticked, SWIRL-497).
     */
    fun redact(line: String, keepLocation: Boolean = false): String {
        var text = if (line.length > MAX_LINE_CHARS) line.substring(0, MAX_LINE_CHARS) + " [cut]" else line
        for ((regex, replace) in rules) {
            if (keepLocation && (regex === namedCoordinates || regex === coordinatePairs)) continue
            text = regex.replace(text, replace)
        }
        return text
    }
}

/**
 * Copies logcat's output ([input]) into [out] for one stream (SWIRL-200): a reader thread
 * ([readLoop]) only reads lines and queues them; a writer thread ([writeLoop]) redacts and writes
 * them, so neither ever runs on a media thread and logcat is never held up by the disk.
 *
 * - Bounded: the file stays at or below [capBytes]; the line that would cross it is not written,
 *   a final "log cap reached" line is, and the copy ends.
 * - Disk too slow (the writer [queueLines] lines behind) or a failed write: the copy ends with a
 *   final line if it can still be written, and one [log] line.
 * - [finish] (the stream ended): the queued lines are still written, then a final line.
 * - [onEnded] runs once on the writer thread after the file is closed (stop logcat there).
 */
class AppLogCopier(
    private val input: BufferedReader,
    private val out: OutputStream,
    private val capBytes: Long = AppLogFormat.CAP_BYTES,
    queueLines: Int = AppLogFormat.QUEUE_LINES,
    private val redact: (String) -> String = AppLogFormat::redact,
    private val log: (String) -> Unit = {},
    private val onEnded: (reason: String) -> Unit = {},
) {
    private val queue = ArrayBlockingQueue<String>(queueLines)

    @Volatile
    private var endReason: String? = null
    private val stopping = AtomicBoolean(false)
    private val ended = AtomicBoolean(false)

    @Volatile
    var bytesWritten: Long = 0
        private set

    @Volatile
    var linesWritten: Long = 0
        private set

    /** Writes a first line (before the threads start). */
    fun header(text: String) {
        writeRaw("# $text\n".toByteArray(Charsets.UTF_8))
    }

    /** The stream ended: write what is queued, then the final line. Any thread; returns at once. */
    fun finish(reason: String = "stream ended") {
        if (stopping.compareAndSet(false, true)) endWith(reason)
    }

    val isEnded: Boolean get() = ended.get()

    /** Reader thread: until EOF, an error, [finish] or an overflow. */
    fun readLoop() {
        try {
            while (endReason == null) {
                val line = input.readLine() ?: break
                if (!queue.offer(line)) {
                    endWith("disk too slow: the app log stops here (the stream goes on)")
                    break
                }
            }
            endWith(if (stopping.get()) "stream ended" else "logcat ended")
        } catch (e: IOException) {
            endWith(if (stopping.get()) "stream ended" else "logcat read failed (${e.javaClass.simpleName})")
        }
    }

    /** Writer thread: until the end, then closes [out] and calls [onEnded]. */
    fun writeLoop() {
        var dirty = false
        var reason: String? = null
        try {
            while (true) {
                val line = queue.poll(200, TimeUnit.MILLISECONDS)
                if (line == null) {
                    if (dirty) {
                        out.flush()
                        dirty = false
                    }
                    reason = endReason
                    if (reason != null && queue.isEmpty()) break
                    continue
                }
                val bytes = (redact(line) + "\n").toByteArray(Charsets.UTF_8)
                if (bytesWritten + bytes.size > capBytes - AppLogFormat.FINAL_LINE_RESERVE) {
                    reason = "${AppLogFormat.CAP_REACHED} (${AppLogFormat.bytesText(capBytes)}): no more lines for this stream"
                    endReason = reason
                    break
                }
                writeRaw(bytes)
                linesWritten++
                dirty = true
            }
            writeRaw("# app log end: $reason ($linesWritten lines)\n".toByteArray(Charsets.UTF_8))
            out.flush()
            if (reason != null && !reason.startsWith("stream ended")) log("app log ended early: $reason")
        } catch (e: IOException) {
            reason = "write failed (${e.javaClass.simpleName})"
            endReason = reason
            runCatching { writeRaw("# app log end: $reason ($linesWritten lines)\n".toByteArray(Charsets.UTF_8)) }
            log("app log ended early: $reason; the stream goes on")
        } catch (e: InterruptedException) {
            reason = "interrupted"
            endReason = reason
            Thread.currentThread().interrupt()
        } finally {
            runCatching { out.close() }
            queue.clear()
            if (ended.compareAndSet(false, true)) onEnded(reason ?: "ended")
        }
    }

    private fun endWith(reason: String) {
        if (endReason == null) endReason = reason
    }

    private fun writeRaw(bytes: ByteArray) {
        out.write(bytes)
        bytesWritten += bytes.size
    }
}
