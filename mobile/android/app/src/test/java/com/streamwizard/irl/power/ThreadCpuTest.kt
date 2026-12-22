package com.streamwizard.irl.power

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ThreadCpuTest {
    // Fields 14/15 (utime/stime) are 120 and 30.
    // Field 22 (starttime) is [start].
    private fun stat(tid: Int, comm: String, utime: Long, stime: Long, start: Long = 12345) =
        "$tid ($comm) S 1 1 0 0 -1 4194624 100 0 0 0 $utime $stime 0 0 20 0 40 0 $start 100000 2000 18446744073709551615\n"

    @Test
    fun `parser - comm with spaces and parentheses, utime plus stime`() {
        assertEquals(StatLine("swirl-gl", 150L, 12345), parseStat(stat(7, "swirl-gl", 120, 30)))
        assertEquals(StatLine("Signal Catcher", 3L, 99), parseStat(stat(8, "Signal Catcher", 1, 2, start = 99)))
        assertEquals(StatLine("a) (b", 11L, 12345), parseStat(stat(9, "a) (b", 5, 6)))
        assertEquals(StatLine("", 0L, 12345), parseStat(stat(9, "", 0, 0)))
    }

    @Test
    fun `parser - malformed lines are null`() {
        assertNull(parseStat(""))
        assertNull(parseStat("12 swirl-gl S 1 2 3"))
        assertNull(parseStat("12 (swirl-gl) S 1 2 3"))
        assertNull(parseStat("12 (swirl-gl) S 1 1 0 0 -1 4194624 100 0 0 0 x 30"))
    }

    @Test
    fun `sampler - first pass is the baseline, then ms per name, top and other`() {
        val proc = Files.createTempDirectory("proc").toFile()
        fun write(tid: Int, comm: String, u: Long, s: Long, start: Long = 12345) =
            File(proc, "task/$tid").apply { mkdirs() }.resolve("stat").writeText(stat(tid, comm, u, s, start))
        fun total(u: Long) = File(proc, "stat").writeText(stat(1, "streamwizard.irl", u, 0))
        write(1, "main", 100, 0); write(2, "swirl-gl", 50, 0); write(3, "Binder:1_1", 10, 0)
        total(1000)
        val sampler = ThreadCpuSampler(proc, clockTicksPerS = 100)
        assertNull(sampler.sample())

        write(1, "main", 110, 5) // +15 ticks
        write(2, "swirl-gl", 90, 10) // +50
        File(proc, "task/3").deleteRecursively() // ended
        write(4, "Binder:1_1", 2, 0) // new thread, same name: +2
        write(5, "idle thread", 0, 0)
        total(1100)
        val i = sampler.sample()!!
        assertEquals(1000L, i.totalMs)
        assertEquals(listOf("swirl-gl" to 500L, "main" to 150L, "Binder:1_1" to 20L), i.byName)
        assertEquals("total=1000 swirl-gl=500 main=150 other=20", i.line(top = 2))

        // tid 2 ended and the kernel reused it for a new thread: counted in full, not as old minus new.
        write(2, "swirl-audio", 7, 0, start = 99_999)
        total(1107)
        assertEquals(listOf("swirl-audio" to 70L), sampler.sample()!!.byName)
        proc.deleteRecursively()
    }

    @Test
    fun `key-safe names`() {
        assertEquals("Signal_Catcher", keySafe("Signal Catcher"))
        assertEquals("a_b", keySafe("a=b"))
        assertEquals("?", keySafe(""))
    }
}
