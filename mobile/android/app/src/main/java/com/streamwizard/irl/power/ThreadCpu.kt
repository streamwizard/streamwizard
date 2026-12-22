package com.streamwizard.irl.power

import java.io.File
import java.io.FileInputStream
import java.io.IOException

/** One `/proc/<pid>[/task/<tid>]/stat` line: `comm`, utime+stime and starttime (field 22), in clock ticks. */
internal data class StatLine(val name: String, val ticks: Long, val startTime: Long)

/**
 * [StatLine] of a stat line, or null when malformed. `comm` sits in parentheses and may hold
 * spaces and parentheses itself: it runs from the first `(` to the LAST `)`; utime and stime are
 * fields 14 and 15.
 */
internal fun parseStat(line: String): StatLine? {
    val open = line.indexOf('(')
    val close = line.lastIndexOf(')')
    if (open < 0 || close < open || close + 2 > line.length) return null
    val rest = line.substring(close + 2).trim().split(' ')
    // rest[0] is field 3 (state): field n is rest[n - 3].
    val utime = rest.getOrNull(11)?.toLongOrNull() ?: return null
    val stime = rest.getOrNull(12)?.toLongOrNull() ?: return null
    val start = rest.getOrNull(19)?.toLongOrNull() ?: return null
    return StatLine(line.substring(open + 1, close), utime + stime, start)
}

/** One interval of [ThreadCpuSampler]: CPU ms per thread name, biggest first, and the process total. */
internal class CpuInterval(val totalMs: Long, val byName: List<Pair<String, Long>>) {
    /** `total=… name=ms …` for the top [top] names, the rest summed as `other`; names made space-free. */
    fun line(top: Int = 15): String = buildString {
        append("total=").append(totalMs)
        for ((name, ms) in byName.take(top)) append(' ').append(keySafe(name)).append('=').append(ms)
        append(" other=").append(byName.drop(top).sumOf { it.second })
    }
}

/** A thread name as a `key=` key: no spaces or `=` (parsed by scripts). */
internal fun keySafe(name: String): String = name.ifEmpty { "?" }.replace(' ', '_').replace('=', '_')

/**
 * CPU time per thread of a process from `/proc` (SWIRL-476): each [sample] is one pass over
 * [proc]`/task`, the deltas since the last pass grouped by thread name. The first pass is the
 * baseline (returns null). A thread that ended between passes loses its last part (the process
 * total still has it); one that started counts in full.
 */
internal class ThreadCpuSampler(private val proc: File, private val clockTicksPerS: Long) {
    // Keyed by tid and start time: a tid the kernel reuses is a new thread, not the old one going backwards.
    private var prevByTid = HashMap<Long, Long>()
    private var nextByTid = HashMap<Long, Long>()
    private val byName = HashMap<String, Long>()
    private var prevTotal = -1L
    private val buf = ByteArray(1024)

    fun sample(): CpuInterval? {
        val first = prevTotal < 0
        byName.clear()
        nextByTid.clear()
        for (tid in File(proc, "task").list().orEmpty()) {
            val id = tid.toIntOrNull() ?: continue
            val (name, ticks, start) = read(File(proc, "task/$tid/stat"))?.let(::parseStat) ?: continue
            // tid < 2^22 (pid_max), start time < 2^41 ticks: one Long.
            val key = (start shl 22) or id.toLong()
            nextByTid[key] = ticks
            val delta = ticks - (prevByTid[key] ?: 0L)
            if (delta > 0) byName[name] = (byName[name] ?: 0L) + delta
        }
        val total = read(File(proc, "stat"))?.let(::parseStat)?.ticks ?: prevTotal
        val totalDelta = total - prevTotal
        prevTotal = total
        prevByTid = nextByTid.also { nextByTid = prevByTid }
        if (first) return null
        return CpuInterval(
            ms(totalDelta),
            byName.entries.map { it.key to ms(it.value) }.sortedByDescending { it.second },
        )
    }

    private fun ms(ticks: Long) = if (clockTicksPerS > 0) ticks * 1000 / clockTicksPerS else 0L

    /** The file's first [buf] bytes as text, reusing [buf]; null when gone (a thread that ended). */
    private fun read(f: File): String? = try {
        FileInputStream(f).use { input ->
            var n = 0
            while (n < buf.size) {
                val r = input.read(buf, n, buf.size - n)
                if (r < 0) break
                n += r
            }
            String(buf, 0, n, Charsets.UTF_8).trimEnd()
        }
    } catch (e: IOException) {
        null
    }
}
