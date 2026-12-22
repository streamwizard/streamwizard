package com.streamwizard.irl.stream

import android.app.Application
import android.content.ComponentCallbacks2
import android.content.Intent
import android.os.BatteryManager
import android.os.Looper
import android.os.PowerManager
import androidx.test.core.app.ApplicationProvider
import com.streamwizard.irl.media.recording.StreamRecordingLayout
import com.streamwizard.irl.net.FakeSenderNative
import com.streamwizard.irl.net.ProtocolUplink
import java.io.File
import java.time.Duration
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** [PowerGuard]'s Android wiring (SWIRL-124): battery broadcast, thermal listener and trim memory reach the stream. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PowerGuardTest {
    private val app = ApplicationProvider.getApplicationContext<Application>()
    private val control = QueueExecutor()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val events = mutableListOf<String>()
    private var recordingStops = 0
    private val controller = StreamController(
        pipeline = FakePipeline(),
        api = FakeSessionApi(),
        foreground = FakeForeground(),
        scope = scope,
        control = control,
        newUplink = { ProtocolUplink(it, FakeSenderNative(), EmptyCoroutineContext, log = {}) },
        log = {},
        cameraAvailability = FakeCameraAvailability(),
    )
    private val guard = PowerGuard(app, controller, { recordingStops++; true }, { events += it })

    @After
    fun tearDown() = scope.cancel()

    private fun settle() = repeat(5) {
        shadowOf(Looper.getMainLooper()).idle()
        control.runAll()
    }

    private fun battery(percent: Int, status: Int, plugged: Int = 0, present: Boolean = true, tenths: Int = 300) = app.sendStickyBroadcast(
        Intent(Intent.ACTION_BATTERY_CHANGED)
            .putExtra(BatteryManager.EXTRA_LEVEL, percent)
            .putExtra(BatteryManager.EXTRA_TEMPERATURE, tenths)
            .putExtra(BatteryManager.EXTRA_SCALE, 100)
            .putExtra(BatteryManager.EXTRA_STATUS, status)
            .putExtra(BatteryManager.EXTRA_PLUGGED, plugged)
            .putExtra(BatteryManager.EXTRA_PRESENT, present),
    )

    private fun live() {
        guard.watch()
        controller.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals(StreamPhase.STREAMING, controller.state.value.phase)
    }

    @Test
    fun `readings reach the stream only while live, and the stream stops last`() {
        // A weak power bank: plugged in, but the battery still loses ground.
        battery(4, BatteryManager.BATTERY_STATUS_DISCHARGING, plugged = BatteryManager.BATTERY_PLUGGED_USB)
        guard.watch()
        settle()
        assertNull("not live: nothing watched", controller.state.value.powerWarning)

        controller.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals(StreamPhase.STREAMING, controller.state.value.phase)
        assertEquals("the sticky battery level", "Battery very low", controller.state.value.powerWarning?.title)

        battery(50, BatteryManager.BATTERY_STATUS_CHARGING, plugged = BatteryManager.BATTERY_PLUGGED_USB)
        shadowOf(app.getSystemService(PowerManager::class.java)).setCurrentThermalStatus(PowerManager.THERMAL_STATUS_SEVERE)
        settle()
        assertEquals("SEVERE: nothing (SWIRL-350)", 0, recordingStops)
        assertEquals(PowerManager.THERMAL_STATUS_NONE, controller.state.value.powerHeat)
        assertNull(controller.state.value.powerWarning)
        shadowOf(app.getSystemService(PowerManager::class.java)).setCurrentThermalStatus(PowerManager.THERMAL_STATUS_CRITICAL)
        settle()
        assertNull("heat never caps the video", controller.state.value.powerCapKbps)
        assertEquals("the chip's heat", PowerManager.THERMAL_STATUS_CRITICAL, controller.state.value.powerHeat)
        assertEquals("Phone is too hot", controller.state.value.powerWarning?.title)
        assertEquals(1, recordingStops)
        assertFalse(guard.allowsRecording)

        app.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_COMPLETE)
        settle()
        assertEquals("Phone out of memory. Stream stopped.", controller.state.value.message)
        assertFalse(controller.state.value.isLive)
        assertNull("cleared with the stream", controller.state.value.powerCapKbps)
        assertNull(controller.state.value.powerWarning)
        assertEquals(PowerManager.THERMAL_STATUS_NONE, controller.state.value.powerHeat)
        assertTrue(guard.allowsRecording)
        assertEquals("power: Phone out of memory. Stream stopped.", events.last())
    }

    @Test
    fun `PiP goes off at critical and back with the stream's end`() {
        val heat = mutableListOf<Boolean>()
        val guard = PowerGuard(app, controller, { true }, { events += it }) { tooHot -> heat += tooHot; "Second camera off.".takeIf { tooHot } }
        guard.watch()
        controller.start(null, allowSoftware = false, withAudio = true)
        settle()
        shadowOf(app.getSystemService(PowerManager::class.java)).setCurrentThermalStatus(PowerManager.THERMAL_STATUS_SEVERE)
        settle()
        assertFalse("SEVERE leaves PiP alone", true in heat)
        shadowOf(app.getSystemService(PowerManager::class.java)).setCurrentThermalStatus(PowerManager.THERMAL_STATUS_CRITICAL)
        settle()
        assertTrue(heat.last())
        assertTrue("the note is in the heat banner", controller.state.value.powerWarning!!.body.endsWith(" Second camera off."))
        controller.stop()
        settle()
        assertFalse("a cool start for the next stream", heat.last())
    }

    @Test
    fun `emergency heat stops the stream on the next poll, not the first reading`() {
        live()
        shadowOf(app.getSystemService(PowerManager::class.java)).setCurrentThermalStatus(PowerManager.THERMAL_STATUS_EMERGENCY)
        settle()
        assertNull(controller.state.value.powerCapKbps)
        assertEquals(StreamPhase.STREAMING, controller.state.value.phase)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(10))
        settle()
        assertEquals("Phone too hot. Stream stopped.", controller.state.value.message)
        assertFalse(controller.state.value.isLive)
    }

    @Test
    fun `heat protection ends the phone recording through the recorder's stop`() {
        var started: Pair<File, StreamRecordingLayout>? = null
        val stopped = LinkedBlockingQueue<Pair<File, StreamRecordingLayout>>()
        val recorder = PhoneStreamRecorder(
            app,
            startRecording = { dir, _, layout -> started = dir to layout; true },
            stopRecording = { dir, layout -> stopped += dir to layout },
            debugEnabled = { false },
            userEnabled = { true },
            store = null,
            freeBytes = { Long.MAX_VALUE },
        )
        // As AppContainer wires it (SWIRL-122 with SWIRL-124).
        val guard = PowerGuard(app, controller, recorder::stop, { events += it })
        guard.watch()
        controller.start(null, allowSoftware = false, withAudio = true)
        settle()
        recorder.onPipelineStarted(6_000_000)
        assertTrue(started?.second is StreamRecordingLayout.Mp4)

        shadowOf(app.getSystemService(PowerManager::class.java)).setCurrentThermalStatus(PowerManager.THERMAL_STATUS_CRITICAL)
        settle()
        assertEquals("the MP4 recording it started is stopped", started, stopped.poll(5, TimeUnit.SECONDS))
        assertFalse(guard.allowsRecording)
        assertFalse("nothing left to stop", recorder.stop())
    }

    @Test
    fun `a hot battery while charging gives no warning, each poll logs one heat line`() {
        battery(80, BatteryManager.BATTERY_STATUS_CHARGING, plugged = BatteryManager.BATTERY_PLUGGED_USB, tenths = 435)
        live()
        // SWIRL-350: no fixed battery temperature; only CRITICAL acts.
        assertNull(controller.state.value.powerWarning)
        assertNull("no cap", controller.state.value.powerCapKbps)
        assertEquals(PowerManager.THERMAL_STATUS_NONE, controller.state.value.powerHeat)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(5))
        settle()
        val polls = events.count { it.startsWith("heat:") }
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(5))
        settle()
        assertEquals("one line per 10 s poll", polls + 1, events.count { it.startsWith("heat:") })
        assertTrue(events.any { it.startsWith("heat: status 0, forecast ") && it.endsWith(" (10 s), battery 43.5 °C") })
    }

    @Test
    fun `the heat line says n-a for a value not read`() {
        assertEquals("heat: status 2, forecast 0.85 (10 s), battery 41.5 °C", PowerGuard.heatLine(2, 0.85f, 41.5))
        assertEquals("heat: status n/a, forecast n/a (10 s), battery n/a", PowerGuard.heatLine(null, Float.NaN, null))
        assertEquals("heat: status 0, forecast n/a (10 s), battery n/a", PowerGuard.heatLine(0, null, null))
    }

    @Test
    fun `no battery present, no battery warning`() {
        battery(1, BatteryManager.BATTERY_STATUS_DISCHARGING, present = false)
        live()
        battery(1, BatteryManager.BATTERY_STATUS_DISCHARGING, present = false)
        settle()
        assertNull(controller.state.value.powerWarning)
        assertEquals(StreamPhase.STREAMING, controller.state.value.phase)
    }
}
