package com.streamwizard.irl.net

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-497: cell lines for "Record diagnostics". */
class CellSignalLogTest {

    @Test
    fun `format names level, rsrp and sinr when read`() {
        assertEquals("cell: level 3, rsrp -98 dBm, sinr 12 dB", CellSignalLog.format(CellSnapshot(3, -98, 12)))
        assertEquals("cell: level 1", CellSignalLog.format(CellSnapshot(1)))
        assertEquals("cell: level 2, rsrp -110 dBm", CellSignalLog.format(CellSnapshot(2, rsrpDbm = -110)))
    }

    @Test
    fun `a line only when the level changes, at most once a minute`() {
        val log = CellSignalLog()
        assertEquals("cell: level 3", log.signalLine(CellSnapshot(3), 0))
        assertNull("same level", log.signalLine(CellSnapshot(3, -90), 120_000))
        assertNull("changed but too soon", log.signalLine(CellSnapshot(2), 30_000))
        assertEquals("cell: level 2", log.signalLine(CellSnapshot(2), 60_000))
        assertNull(log.signalLine(CellSnapshot(4), 119_999))
        assertEquals("cell: level 4", log.signalLine(CellSnapshot(4), 120_000))
        assertNull("nothing read", log.signalLine(CellSnapshot(null), 999_999))
    }

    @Test
    fun `cell id line only when the serving cell changes`() {
        val log = CellSignalLog()
        assertNull(log.cellIdLine(CellSnapshot(3)))
        assertEquals("cell id: LTE 1234567", log.cellIdLine(CellSnapshot(3, cellId = "LTE 1234567")))
        assertNull(log.cellIdLine(CellSnapshot(2, cellId = "LTE 1234567")))
        assertEquals("cell id: NR 68719476735", log.cellIdLine(CellSnapshot(2, cellId = "NR 68719476735")))
    }
}
