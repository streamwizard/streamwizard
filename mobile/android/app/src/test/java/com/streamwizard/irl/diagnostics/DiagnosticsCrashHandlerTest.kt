package com.streamwizard.irl.diagnostics

import java.nio.file.Files
import java.util.TimeZone
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-497: crash traces while "Record diagnostics" is on. */
class DiagnosticsCrashHandlerTest {
    private val original = Thread.getDefaultUncaughtExceptionHandler()

    @After
    fun tearDown() {
        DiagnosticsCrashHandler.uninstall()
        Thread.setDefaultUncaughtExceptionHandler(original)
    }

    @Test
    fun `writes a redacted trace, then hands on to the previous handler`() {
        val dir = Files.createTempDirectory("crash").toFile()
        val handedOn = mutableListOf<Throwable>()
        val handler = DiagnosticsCrashHandler(dir, { _, e -> handedOn += e }, nowMs = { 0L })
        val boom = IllegalStateException("bad streamKey=swl-fake-stream-key-9f8e7d6c5b4a3928 to srt://203.0.113.7:9000")
        handler.uncaughtException(Thread.currentThread(), boom)
        assertEquals(listOf<Throwable>(boom), handedOn)
        val file = dir.listFiles()!!.single()
        assertTrue(file.name.matches(Regex("""crash-\d{8}-\d{6}\.txt""")))
        val text = file.readText()
        assertTrue(text.contains("IllegalStateException"))
        assertTrue(text.contains("DiagnosticsCrashHandlerTest"))
        assertFalse(text.contains("swl-fake-stream-key-9f8e7d6c5b4a3928"))
        assertFalse(text.contains("203.0.113.7"))
    }

    @Test
    fun `file names are unique per second`() {
        val utc = TimeZone.getTimeZone("UTC")
        assertEquals("crash-19700101-000000.txt", DiagnosticsCrashHandler.fileName(0, utc))
        assertEquals("crash-19700101-000000-2.txt", DiagnosticsCrashHandler.fileName(0, utc) { it == "crash-19700101-000000.txt" })
    }

    @Test
    fun `install puts it in front once, uninstall restores the previous handler`() {
        val previous = Thread.UncaughtExceptionHandler { _, _ -> }
        Thread.setDefaultUncaughtExceptionHandler(previous)
        val dir = Files.createTempDirectory("crash").toFile()
        DiagnosticsCrashHandler.install(dir)
        val installed = Thread.getDefaultUncaughtExceptionHandler() as DiagnosticsCrashHandler
        assertSame(previous, installed.previous)
        DiagnosticsCrashHandler.install(dir)
        assertSame(installed, Thread.getDefaultUncaughtExceptionHandler())
        DiagnosticsCrashHandler.uninstall()
        assertSame(previous, Thread.getDefaultUncaughtExceptionHandler())
    }

    @Test
    fun `uninstall with another handler above ours - it stays in the chain, writes nothing, hands on`() {
        val bottom = mutableListOf<Throwable>()
        Thread.setDefaultUncaughtExceptionHandler { _, e -> bottom += e }
        val dir = Files.createTempDirectory("crash").toFile()
        DiagnosticsCrashHandler.install(dir)
        val ours = Thread.getDefaultUncaughtExceptionHandler() as DiagnosticsCrashHandler
        // Another library wraps the default handler after ours.
        val top = Thread.UncaughtExceptionHandler { t, e -> ours.uncaughtException(t, e) }
        Thread.setDefaultUncaughtExceptionHandler(top)
        DiagnosticsCrashHandler.uninstall()
        assertSame("the other handler stays the default", top, Thread.getDefaultUncaughtExceptionHandler())
        val boom = IllegalStateException("x")
        top.uncaughtException(Thread.currentThread(), boom)
        assertEquals(listOf<Throwable>(boom), bottom)
        assertTrue("off: no crash file", dir.listFiles().isNullOrEmpty())
        // On again: the same handler writes again, no second one is stacked.
        DiagnosticsCrashHandler.install(dir)
        assertSame(top, Thread.getDefaultUncaughtExceptionHandler())
        top.uncaughtException(Thread.currentThread(), boom)
        assertEquals(1, dir.listFiles()!!.size)
        assertEquals(2, bottom.size)
        // Leave no installed handler behind for the other tests.
        Thread.setDefaultUncaughtExceptionHandler(ours)
        DiagnosticsCrashHandler.uninstall()
    }
}
