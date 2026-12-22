package com.streamwizard.irl.diagnostics

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-497: the 100 MiB cap of `files/diagnostics` and turning it off. */
class DiagnosticsFilesTest {
    private val dir = Files.createTempDirectory("diag").toFile()

    private fun file(name: String, bytes: Int, modified: Long) = File(dir, name).apply {
        writeBytes(ByteArray(bytes))
        setLastModified(modified)
    }

    @Test
    fun `prune deletes the oldest app logs first until under the cap`() {
        assertEquals(100L * 1024 * 1024, DiagnosticsFiles.MAX_BYTES)
        val oldest = file("applog-20261201-100000.txt", 400, 1_000_000)
        val middle = file("applog-20261202-100000.txt", 400, 2_000_000)
        val newest = file("applog-20261203-100000.txt", 400, 3_000_000)
        val crash = file("crash-20261201-090000.txt", 100, 500_000)
        val cells = file(DiagnosticsFiles.CELL_IDS, 100, 400_000)
        DiagnosticsFiles.prune(dir, maxBytes = 999)
        assertFalse(oldest.exists())
        assertFalse(middle.exists())
        assertTrue(newest.exists())
        assertTrue("crash traces are not app logs", crash.exists())
        assertTrue(cells.exists())
    }

    @Test
    fun `prune keeps everything under the cap and copes with no folder`() {
        val a = file("applog-20261201-100000.txt", 400, 1_000_000)
        DiagnosticsFiles.prune(dir, maxBytes = 400)
        assertTrue(a.exists())
        DiagnosticsFiles.prune(File(dir, "missing"))
    }

    @Test
    fun `lists newest first and deleteAll removes app logs, crashes and cell ids`() {
        file("applog-20261201-100000.txt", 1, 1_000_000)
        file("applog-20261203-100000.txt", 1, 3_000_000)
        file("crash-20261201-090000.txt", 1, 1_000)
        file(DiagnosticsFiles.CELL_IDS, 1, 1_000)
        assertEquals(listOf("applog-20261203-100000.txt", "applog-20261201-100000.txt"), DiagnosticsFiles.appLogs(dir).map { it.name })
        assertEquals(listOf("crash-20261201-090000.txt"), DiagnosticsFiles.crashes(dir).map { it.name })
        DiagnosticsFiles.deleteAll(dir)
        assertFalse(dir.exists())
    }

    @Test
    fun `prune keeps the newest 20 crash traces and the last 5000 cell id lines`() {
        repeat(25) { file("crash-202612%02d-090000.txt".format(it + 1), 1, 1_000L * (it + 1)) }
        File(dir, DiagnosticsFiles.CELL_IDS).writeText((1..5010).joinToString("\n", postfix = "\n") { "t cell id: LTE $it" })
        DiagnosticsFiles.prune(dir)
        val crashes = DiagnosticsFiles.crashes(dir)
        assertEquals(20, crashes.size)
        assertEquals("crash-20261225-090000.txt", crashes.first().name)
        assertEquals("crash-20261206-090000.txt", crashes.last().name)
        val cells = File(dir, DiagnosticsFiles.CELL_IDS).readLines()
        assertEquals(5000, cells.size)
        assertEquals("t cell id: LTE 11", cells.first())
    }
}
