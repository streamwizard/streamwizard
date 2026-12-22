package com.streamwizard.irl.diagnostics

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.streamwizard.irl.net.CellSnapshot
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-497: "Record diagnostics" is off on a fresh install, and off means nothing is recorded. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class DiagnosticsRecorderTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val dispatcher = UnconfinedTestDispatcher()
    private val scope = CoroutineScope(dispatcher)
    private val events = mutableListOf<String>()
    private var cellReads = 0
    private val originalHandler = Thread.getDefaultUncaughtExceptionHandler()

    private fun recorder(settings: DiagnosticsSettings) =
        DiagnosticsRecorder(context, settings, { events += it }, scope, cells = { cellReads++; CellSnapshot(3, -98, 12, cellId = "LTE 1234567") }, background = dispatcher)

    @After
    fun tearDown() {
        DiagnosticsCrashHandler.uninstall()
        Thread.setDefaultUncaughtExceptionHandler(originalHandler)
        scope.cancel()
    }

    @Test
    fun `fresh install - off, no app log, no cell lines, no obs lines, no crash handler`() {
        val settings = DiagnosticsSettings.of(context)
        assertFalse(settings.record.value)
        val r = recorder(settings)
        r.start()
        r.obs("obs socket connected")
        r.stop()
        assertEquals(0, cellReads)
        assertTrue(events.isEmpty())
        assertFalse(r.dir.exists())
        assertFalse(Thread.getDefaultUncaughtExceptionHandler() is DiagnosticsCrashHandler)
    }

    @Test
    fun `on - crash handler and obs lines, turned off - both gone and the setting saved`() {
        val settings = DiagnosticsSettings.of(context)
        val r = recorder(settings)
        settings.setRecord(true)
        assertTrue(Thread.getDefaultUncaughtExceptionHandler() is DiagnosticsCrashHandler)
        r.obs("obs socket ended (stable=true)")
        assertEquals(listOf("obs: socket ended (stable=true)"), events)
        r.turnOff()
        assertFalse(settings.record.value)
        assertFalse(DiagnosticsSettings.of(context).record.value)
        assertFalse(Thread.getDefaultUncaughtExceptionHandler() is DiagnosticsCrashHandler)
        r.obs("obs socket connected")
        assertEquals(1, events.size)
    }

    @Test
    fun `on - a stream reads the cell, logs a cell line and keeps the cell id apart`() {
        val settings = DiagnosticsSettings.of(context)
        val r = recorder(settings)
        r.turnOn()
        assertTrue(settings.record.value)
        r.start()
        assertEquals(1, cellReads)
        assertEquals(listOf("cell: level 3, rsrp -98 dBm, sinr 12 dB"), events)
        val ids = java.io.File(r.dir, DiagnosticsFiles.CELL_IDS).readLines()
        assertEquals(1, ids.size)
        assertTrue(ids.single(), ids.single().endsWith(" cell id: LTE 1234567"))
        assertTrue("the cell id stays out of the event log", events.none { "cell id" in it })
        r.stop()
    }
}
