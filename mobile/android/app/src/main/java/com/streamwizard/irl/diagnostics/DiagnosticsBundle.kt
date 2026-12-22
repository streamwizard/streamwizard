package com.streamwizard.irl.diagnostics

import com.streamwizard.irl.stream.AppLogFormat
import java.io.File
import java.io.FileNotFoundException
import java.io.Reader
import java.util.zip.GZIPOutputStream
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** The `kind` of a bundle file (`docs/live/dev/diagnostics-upload-contract.md`). */
enum class DiagnosticsKind(val wire: String) {
    INFO("info"),
    EVENT_LOG("event-log"),
    APP_LOG("app-log"),
    EXIT_REASONS("exit-reasons"),
    CRASH("crash"),
    SETTINGS("settings"),
    PHONE_STATE("phone-state"),
    NETWORKS("networks"),
    LOCATION("location"),
    FRAME_TRACE("frame-trace"),
}

/**
 * One row of the confirm screen and one file of the bundle (SWIRL-497). [name]: the file name
 * sent, without `.gz`; [open]: the raw text, read again for the preview and the send (big files
 * are never held in memory whole). Redaction happens in [DiagnosticsBundleBuilder], not here.
 */
class DiagnosticsPart(
    val name: String,
    val kind: DiagnosticsKind,
    val title: String,
    /** One line on what is inside. */
    val summary: String,
    val sizeBytes: Long,
    val fromMs: Long? = null,
    val toMs: Long? = null,
    /** On when the confirm screen opens; Location, older app logs and frame traces are off every time. */
    val defaultOn: Boolean = true,
    val open: () -> Reader,
) {
    val fileName: String get() = "$name.gz"
}

@Serializable
data class DiagnosticsFileMeta(
    val name: String,
    val kind: String,
    @SerialName("from_ms") val fromMs: Long? = null,
    @SerialName("to_ms") val toMs: Long? = null,
)

@Serializable
data class DiagnosticsMeta(
    @SerialName("app_version") val appVersion: String,
    val device: String,
    val android: String,
    val note: String? = null,
    @SerialName("includes_location") val includesLocation: Boolean,
    val files: List<DiagnosticsFileMeta>,
)

/** What the upload sends: the `meta` part and one gzip file per part, in the same order (temp files, deleted after the send). */
class DiagnosticsBundle(val meta: DiagnosticsMeta, val files: List<Pair<String, File>>) {
    val metaJson: String get() = json.encodeToString(DiagnosticsMeta.serializer(), meta)

    /** Sum of the gzip files. */
    val gzipBytes: Long get() = files.sumOf { it.second.length() }

    private companion object {
        val json = Json { explicitNulls = false }
    }
}

/** The app, device and Android lines of the meta (contract limits applied in [DiagnosticsBundleBuilder.build]). */
data class DiagnosticsApp(val appVersion: String, val device: String, val android: String)

/**
 * Builds the bundle from the parts the user left on (SWIRL-497). Pure: no Android types. Every line
 * of every file goes through [AppLogFormat.redact] before gzip; the Location part keeps its
 * coordinates (the user ticked it for this send), everything else in it is still redacted.
 */
object DiagnosticsBundleBuilder {
    const val MAX_FILES = 20
    const val NOTE_MAX = 500
    const val PREVIEW_LINES = 200

    /** The server reads at most 64 MiB of text per file. */
    const val MAX_INPUT_BYTES: Long = 64L * 1024 * 1024

    /** The request body cap is 25 MiB; this leaves room for the meta and the multipart framing. */
    const val MAX_UPLOAD_BYTES: Long = 25L * 1024 * 1024 - 256 * 1024
    const val CUT_LINE = "# cut at 64 MiB"
    val NAME = Regex("""^[a-z0-9][a-z0-9._-]{0,80}\.(txt|jsonl)\.gz$""")

    /** Calls [line] with each redacted line of [part]. */
    fun forEachLine(part: DiagnosticsPart, line: (String) -> Unit) {
        val keepLocation = part.kind == DiagnosticsKind.LOCATION
        part.open().buffered().useLines { lines -> lines.forEach { line(AppLogFormat.redact(it, keepLocation)) } }
    }

    /** The exact redacted text the send holds: all of it, or the first and last [PREVIEW_LINES] lines of a long one. */
    fun preview(part: DiagnosticsPart): String {
        val head = ArrayList<String>(PREVIEW_LINES)
        val tail = ArrayDeque<String>(PREVIEW_LINES)
        var count = 0
        forEachLine(part) {
            count++
            if (head.size < PREVIEW_LINES) {
                head += it
            } else {
                if (tail.size == PREVIEW_LINES) tail.removeFirst()
                tail.addLast(it)
            }
        }
        val hidden = count - head.size - tail.size
        return buildString {
            head.forEach { append(it).append('\n') }
            if (hidden > 0) append("\n... $hidden lines not shown here (they are sent) ...\n\n")
            tail.forEach { append(it).append('\n') }
        }
    }

    /**
     * Writes [part] redacted and gzipped to [out]. Stops at [maxInputBytes] of (redacted) text with a
     * final `# cut at 64 MiB` line (the server reads at most 64 MiB per file).
     */
    fun gzip(part: DiagnosticsPart, out: File, maxInputBytes: Long = MAX_INPUT_BYTES) {
        GZIPOutputStream(out.outputStream().buffered()).bufferedWriter(Charsets.UTF_8).use { w ->
            var written = 0L
            var cut = false
            forEachLine(part) {
                if (cut) return@forEachLine
                val bytes = utf8Length(it) + 1
                if (written + bytes > maxInputBytes - CUT_LINE.length - 1) {
                    w.write(CUT_LINE)
                    w.write("\n")
                    cut = true
                    return@forEachLine
                }
                w.write(it)
                w.write("\n")
                written += bytes
            }
        }
    }

    /**
     * The bundle of [parts] (the ones switched on), one gzip file each in [tmpDir]. A part whose file
     * is gone by now is left out (and out of the meta). Call off the main thread.
     */
    fun build(parts: List<DiagnosticsPart>, note: String, app: DiagnosticsApp, tmpDir: File, maxInputBytes: Long = MAX_INPUT_BYTES): DiagnosticsBundle {
        require(parts.size <= MAX_FILES) { "at most $MAX_FILES files" }
        require(parts.map { it.fileName }.toSet().size == parts.size) { "file names must be unique" }
        parts.forEach { require(NAME.matches(it.fileName)) { "bad file name ${it.fileName}" } }
        tmpDir.mkdirs()
        val kept = parts.mapNotNull { p ->
            val out = File(tmpDir, p.fileName)
            try {
                gzip(p, out, maxInputBytes)
                p to out
            } catch (e: FileNotFoundException) {
                out.delete()
                null
            }
        }
        require(kept.isNotEmpty()) { "nothing to send" }
        val meta = DiagnosticsMeta(
            appVersion = app.appVersion.take(60),
            device = app.device.take(80),
            android = app.android.take(40),
            note = AppLogFormat.redact(note.trim()).take(NOTE_MAX).ifEmpty { null },
            includesLocation = kept.any { it.first.kind == DiagnosticsKind.LOCATION },
            files = kept.map { (p, _) -> DiagnosticsFileMeta(p.fileName, p.kind.wire, p.fromMs, p.toMs) },
        )
        return DiagnosticsBundle(meta, kept.map { (p, f) -> p.fileName to f })
    }

    private fun utf8Length(s: String): Int {
        var n = 0
        for (c in s) n += when {
            c.code < 0x80 -> 1
            c.code < 0x800 -> 2
            Character.isSurrogate(c) -> 2 // a pair is 4 bytes, 2 per half
            else -> 3
        }
        return n
    }
}
