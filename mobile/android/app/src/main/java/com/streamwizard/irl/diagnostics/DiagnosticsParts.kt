package com.streamwizard.irl.diagnostics

import android.content.Context
import com.streamwizard.irl.net.FrameTimingTrace
import com.streamwizard.irl.stream.Diagnostics
import com.streamwizard.irl.stream.EventLogFormat
import java.io.File
import java.io.InputStream
import java.io.Reader
import java.io.SequenceInputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The rows of the confirm screen (SWIRL-497), read when it opens: snapshots (info, exit reasons,
 * settings, phone state, networks) are taken now, files (app logs, crash traces, location, frame
 * trace) are listed now and read at preview and send. Call off the main thread.
 */
class DiagnosticsParts(
    context: Context,
    private val eventLog: () -> List<String>,
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    private val context = context.applicationContext
    private val dir = DiagnosticsFiles.dir(this.context.filesDir)

    fun load(bigFiles: Boolean): List<DiagnosticsPart> = buildList {
        val now = nowMs()
        add(text("info.txt", DiagnosticsKind.INFO, "App and phone info", "App version, phone model and Android version.", Diagnostics.info(), now))
        eventLog().takeIf { it.isNotEmpty() }?.let { lines ->
            val range = EventLogFormat.timeRange(lines, now)
            add(text("event-log.txt", DiagnosticsKind.EVENT_LOG, "Event log", "What the app did: streams, links, errors.", lines, range?.second ?: now, range?.first))
        }
        DiagnosticsFiles.appLogs(dir).take(MAX_APP_LOGS).forEachIndexed { i, f ->
            val start = appLogStartMs(f.name)
            add(
                DiagnosticsPart(
                    f.name, DiagnosticsKind.APP_LOG, if (i == 0) "App log, last stream" else "App log, older stream",
                    "Everything the app wrote during the stream${start?.let { " of ${dateText(it)}" }.orEmpty()}.",
                    f.length(), start, f.lastModified(), defaultOn = i == 0,
                ) { f.reader() },
            )
        }
        DeviceSnapshots.exitReasons(context)?.let {
            add(text("exit-reasons.txt", DiagnosticsKind.EXIT_REASONS, "Why the app stopped", "Android's reasons for the last 10 app exits: crash, freeze, low memory, heat.", it, now))
        }
        DiagnosticsFiles.crashes(dir).take(MAX_CRASHES).takeIf { it.isNotEmpty() }?.let { files ->
            add(
                DiagnosticsPart(
                    "crashes.txt", DiagnosticsKind.CRASH, "Crash reports", "Where the app crashed (${files.size}).",
                    files.sumOf { it.length() }, files.minOf { it.lastModified() }, files.maxOf { it.lastModified() },
                ) { concat(files.map { "crash report" to it }) },
            )
        }
        val settings = SettingsSnapshot.ALLOWED.keys.associateWith { context.getSharedPreferences(it, Context.MODE_PRIVATE).all }
        add(text("settings.txt", DiagnosticsKind.SETTINGS, "Settings", "Bitrate, resolution, codec, delay, region, mic, camera, privacy scene. No keys.", SettingsSnapshot.lines(settings), now))
        add(text("phone-state.txt", DiagnosticsKind.PHONE_STATE, "Phone state", "Battery, heat, power saver, free storage, permissions.", DeviceSnapshots.phoneState(context), now))
        add(text("networks.txt", DiagnosticsKind.NETWORKS, "Networks", "SIMs and carriers, Wi-Fi on or off, VPN, hotspot helper. No network names or addresses.", DeviceSnapshots.networks(context), now))
        location()?.let(::add)
        if (bigFiles) frameTrace()?.let(::add)
    }

    /** Cell ids and the newest GPS route file; off every time the screen opens. */
    private fun location(): DiagnosticsPart? {
        val cells = File(dir, DiagnosticsFiles.CELL_IDS).takeIf { it.isFile }
        val route = newest(FrameTimingTrace.dir(context), "location-", ".jsonl")
        val files = listOfNotNull(cells?.let { "cell ids" to it }, route?.let { "GPS route" to it })
        if (files.isEmpty()) return null
        return DiagnosticsPart(
            "location.txt", DiagnosticsKind.LOCATION, "Location",
            "Mobile cell ids" + (if (route != null) " and the GPS route of a test stream" else "") + ". Shows where you were.",
            files.sumOf { it.second.length() }, null, files.maxOf { it.second.lastModified() }, defaultOn = false,
        ) { concat(files) }
    }

    /** The newest frame timing trace (debug builds write them); only with "Big files in diagnostics". */
    private fun frameTrace(): DiagnosticsPart? {
        val f = newest(FrameTimingTrace.dir(context), "frames-", ".jsonl") ?: return null
        return DiagnosticsPart(
            "frame-trace.jsonl", DiagnosticsKind.FRAME_TRACE, "Frame timing trace (big)", "Timing of every video frame of the last test stream.",
            f.length(), null, f.lastModified(), defaultOn = false,
        ) { f.reader() }
    }

    private fun text(name: String, kind: DiagnosticsKind, title: String, summary: String, lines: List<String>, toMs: Long, fromMs: Long? = toMs): DiagnosticsPart {
        val body = lines.joinToString("\n", postfix = "\n")
        return DiagnosticsPart(name, kind, title, summary, body.toByteArray().size.toLong(), fromMs, toMs) { body.reader() }
    }

    /**
     * Each file after a `# <label>` line: fixed labels, never file names (a route file's name holds
     * the session id). A file deleted since the screen opened reads as empty.
     */
    private fun concat(files: List<Pair<String, File>>): Reader {
        val streams = files.flatMap { (label, f) ->
            listOf<() -> InputStream>({ "# $label\n".byteInputStream() }, { runCatching { f.inputStream() }.getOrElse { ByteArray(0).inputStream() } })
        }
        val lazy = streams.iterator()
        return SequenceInputStream(object : java.util.Enumeration<InputStream> {
            override fun hasMoreElements() = lazy.hasNext()
            override fun nextElement() = lazy.next()()
        }).reader()
    }

    private fun newest(dir: File, prefix: String, suffix: String): File? =
        dir.listFiles { f -> f.isFile && f.name.startsWith(prefix) && f.name.endsWith(suffix) && f.length() > 0 }?.maxByOrNull { it.lastModified() }

    private companion object {
        const val MAX_APP_LOGS = 8
        const val MAX_CRASHES = 10

        fun appLogStartMs(name: String): Long? = runCatching {
            SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).parse(name.removePrefix(DiagnosticsFiles.APP_LOG_PREFIX).take(15))?.time
        }.getOrNull()

        fun dateText(ms: Long): String = SimpleDateFormat("d MMM HH:mm", Locale.US).format(Date(ms))
    }
}
