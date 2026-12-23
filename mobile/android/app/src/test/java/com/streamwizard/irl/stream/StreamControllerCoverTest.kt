package com.streamwizard.irl.stream

import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.media.gl.StreamCover.None
import com.streamwizard.irl.media.gl.StreamCover.Privacy
import com.streamwizard.irl.media.gl.StreamCover.StartingSoon
import com.streamwizard.irl.net.FakeSenderNative
import com.streamwizard.irl.net.ProtocolUplink
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-379: the rail's cover buttons, one at a time, and the mic mute they save and restore. */
class StreamControllerCoverTest {
    private val pipeline = FakePipeline()

    private fun TestScope.controller() = StreamController(
        pipeline = pipeline,
        api = FakeSessionApi(),
        foreground = FakeForeground(),
        scope = backgroundScope,
        control = QueueExecutor(),
        newUplink = { ProtocolUplink(it, FakeSenderNative(), EmptyCoroutineContext, log = {}) },
        clockUs = { 0 },
        log = {},
        cameraAvailability = FakeCameraAvailability(),
    )

    @Test
    fun `a tap turns a cover on, the other switches, the same again off`() {
        assertEquals(Privacy, coverAfterTap(None, Privacy))
        assertEquals(StartingSoon, coverAfterTap(Privacy, StartingSoon))
        assertEquals(None, coverAfterTap(StartingSoon, StartingSoon))
    }

    @Test
    fun `on saves the mute and mutes, a switch keeps the saved one, off restores it`() {
        assertEquals(CoverStep(Privacy, mutedBefore = false, micMuted = true), coverStep(None, false, micMuted = false, next = Privacy))
        assertEquals("another card keeps what is saved and mutes a mic unmuted by hand",
            CoverStep(StartingSoon, mutedBefore = false, micMuted = true), coverStep(Privacy, false, micMuted = false, next = StartingSoon))
        assertEquals(CoverStep(None, mutedBefore = false, micMuted = false), coverStep(StartingSoon, false, micMuted = true, next = None))
        assertEquals("muted by hand before: stays muted",
            CoverStep(None, mutedBefore = false, micMuted = true), coverStep(Privacy, true, micMuted = true, next = None))
        assertEquals("nothing changes", CoverStep(Privacy, true, true), coverStep(Privacy, true, micMuted = true, next = Privacy))
    }

    @Test
    fun `the controller mutes through the one mute path and restores it`() = runTest {
        val c = controller()
        c.toggleStreamCover(Privacy)
        assertEquals(Privacy, c.state.value.cover)
        assertTrue(c.state.value.micMuted)
        assertTrue(pipeline.mutedNow)

        c.toggleStreamCover(StartingSoon)
        assertEquals("one at a time", StartingSoon, c.state.value.cover)
        assertTrue(pipeline.mutedNow)

        c.toggleStreamCover(StartingSoon)
        assertEquals(None, c.state.value.cover)
        assertFalse("unmuted as before the cover", c.state.value.micMuted)
        assertFalse(pipeline.mutedNow)
    }

    @Test
    fun `a mic muted by hand before the cover stays muted after it`() = runTest {
        val c = controller()
        c.setMicMuted(true)
        c.toggleStreamCover(StartingSoon)
        c.toggleStreamCover(StartingSoon)
        assertEquals(None, c.state.value.cover)
        assertTrue(c.state.value.micMuted)
        assertTrue(pipeline.mutedNow)
    }

    @Test
    fun `the last mute or unmute by hand during the cover stays after it`() = runTest {
        val c = controller()
        c.toggleStreamCover(Privacy)
        c.toggleMicMuted() // talking behind the card
        c.toggleMicMuted() // and muted again
        c.toggleStreamCover(Privacy)
        assertEquals(None, c.state.value.cover)
        assertTrue("muted by hand", c.state.value.micMuted)
        assertTrue(pipeline.mutedNow)

        c.toggleStreamCover(Privacy)
        c.toggleMicMuted()
        c.toggleStreamCover(StartingSoon)
        assertTrue("another card mutes again", pipeline.mutedNow)
        c.toggleStreamCover(StartingSoon)
        assertFalse("unmuted by hand", c.state.value.micMuted)
        assertFalse(pipeline.mutedNow)
    }

    @Test
    fun `setting the cover that is on changes nothing`() = runTest {
        val c = controller()
        c.setStreamCover(StreamCover.None)
        assertEquals(None, c.state.value.cover)
        assertFalse(pipeline.calls.any { it.startsWith("muted") })
    }
}
