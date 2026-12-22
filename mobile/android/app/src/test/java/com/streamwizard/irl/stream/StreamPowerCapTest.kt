package com.streamwizard.irl.stream

import com.streamwizard.irl.net.FakeSenderNative
import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.settings.InMemoryStreamSettings
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The power guard's video cap (SWIRL-124): under the streamer's maximum, live, never saved. */
class StreamPowerCapTest {
    private val pipeline = FakePipeline()
    private val native = FakeSenderNative()
    private val control = QueueExecutor()
    private val settings = InMemoryStreamSettings()

    private fun TestScope.controller() = StreamController(
        settings = settings,
        pipeline = pipeline,
        api = FakeSessionApi(),
        foreground = FakeForeground(),
        scope = backgroundScope,
        control = control,
        newUplink = { ProtocolUplink(it, native, EmptyCoroutineContext, log = {}) },
        clockUs = { testScheduler.currentTime * 1_000 },
        log = {},
        cameraAvailability = FakeCameraAvailability(),
    )

    private fun TestScope.settle() {
        repeat(5) {
            runCurrent()
            control.runAll()
        }
        runCurrent()
    }

    @Test
    fun `the cap lowers the encoder at once, survives a higher maximum, and lifts again`() = runTest {
        val c = controller()
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        native.callbacks!!.onState(1)
        native.callbacks!!.onBitrateTarget(5_800)
        assertEquals(5_800_000, pipeline.videoBitrateBps)

        val hot = PowerWarning("Phone is hot", "Video limited to 4 Mbps to cool it down.")
        c.setPowerLimits(4_000, hot)
        assertEquals(4_000_000, pipeline.videoBitrateBps)
        assertEquals(hot, c.state.value.powerWarning)
        c.setMaxBitrate(8_000)
        assertEquals("the streamer's maximum is saved", 8_000, settings.loadMaxBitrateKbps())
        assertEquals("but the cap holds", 4_000_000, pipeline.videoBitrateBps)
        native.callbacks!!.onBitrateTarget(7_000)
        assertEquals(4_000_000, pipeline.videoBitrateBps)

        c.setPowerLimits(null, null)
        assertEquals("back to the ingest's target", 7_000_000, pipeline.videoBitrateBps)
        assertTrue("no pipeline restart", pipeline.calls.none { it == "stop" })
        c.stop()
        settle()
    }

    @Test
    fun `a stream that starts hot starts under the cap`() = runTest {
        val c = controller()
        c.setPowerLimits(2_000, null)
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertEquals("start 2500 capped at 2000", 2_000_000, pipeline.lastStartBitrateBps)
        assertEquals(2_000, c.state.value.videoMaxKbps)
        assertEquals(6_000, c.state.value.maxBitrateKbps)
        c.stop()
        settle()
    }
}
