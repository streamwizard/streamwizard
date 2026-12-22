package com.streamwizard.irl.net

/**
 * One reading of the default data SIM's radio (SWIRL-497). [level]: Android's 0..4 bars;
 * [rsrpDbm], [sinrDb]: LTE or NR when readable; [cellId]: `<type> <id>` of the serving cell, only
 * with the location permission (a cell id is location data).
 */
data class CellSnapshot(val level: Int?, val rsrpDbm: Int? = null, val sinrDb: Int? = null, val cellId: String? = null)

/**
 * Turns readings into the "Record diagnostics" cell lines (SWIRL-497): a signal line when the
 * level changes, at most one per [minGapMs]; a cell id line when the serving cell changes.
 * Pure: the JVM tests run it. One caller thread.
 */
class CellSignalLog(private val minGapMs: Long = MIN_GAP_MS) {
    private var lastLevel: Int? = null
    private var lastAtMs: Long? = null
    private var lastCell: String? = null

    /** `cell: level 3, rsrp -98 dBm, sinr 12 dB`, or null (same level, too soon, nothing read). */
    fun signalLine(s: CellSnapshot, nowMs: Long): String? {
        val level = s.level ?: return null
        if (level == lastLevel) return null
        lastAtMs?.let { if (nowMs - it < minGapMs) return null }
        lastLevel = level
        lastAtMs = nowMs
        return format(s)
    }

    /** `cell id: LTE 12345678` when the serving cell changed, else null. */
    fun cellIdLine(s: CellSnapshot): String? {
        val id = s.cellId ?: return null
        if (id == lastCell) return null
        lastCell = id
        return "cell id: $id"
    }

    companion object {
        const val MIN_GAP_MS = 60_000L

        fun format(s: CellSnapshot): String = buildString {
            append("cell: level ").append(s.level ?: "?")
            s.rsrpDbm?.let { append(", rsrp ").append(it).append(" dBm") }
            s.sinrDb?.let { append(", sinr ").append(it).append(" dB") }
        }
    }
}
