package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.net.ObsScene
import com.streamwizard.irl.net.ObsScenes
import com.streamwizard.irl.obs.HELLO
import com.streamwizard.irl.obs.IDENTIFIED
import com.streamwizard.irl.obs.ObsRig
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-50: one owner keeps the Cloud OBS socket open while the live view shows or the stream runs. */
@OptIn(ExperimentalCoroutinesApi::class)
class CloudObsLinkTest {

    private class Setup(scope: TestScope) {
        val rig = ObsRig(scope)
        var lists = 0
        val running = MutableStateFlow(true)
        val signedIn = MutableStateFlow(true)
        val scenes = CloudObsScenes(
            { lists++; ObsCommandResult.Ok(ObsScenes("a", listOf(ObsScene("a", "Intro")))) },
            { ObsCommandResult.Ok(it) },
            { ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) },
            { _, _, _ -> ObsCommandResult.Ok(Unit) },
            scope.backgroundScope,
            nowMs = { 0L },
        )
        var polls = 0
        var polling = false
        val link = CloudObsLink({ rig.socket }, scenes, running, signedIn, {
            polls++
            polling = true
            try {
                awaitCancellation()
            } finally {
                polling = false
            }
        }, scope.backgroundScope)

        fun identify() {
            rig.serverSends(HELLO)
            rig.serverSends(IDENTIFIED)
        }
    }

    @Test
    fun `open while the live view shows or the stream runs, closed otherwise`() = runTest {
        val s = Setup(this)
        runCurrent()
        assertEquals("nothing shows, nothing streams", 0, s.rig.sessions)
        s.link.liveViewStarted(true)
        runCurrent()
        s.identify()
        assertTrue(s.rig.socket.connected.first())
        assertEquals("one quiet reload on connect", 1, s.lists)
        // The screen locks while streaming: the same socket stays.
        s.link.streaming(true)
        s.link.liveViewStarted(false)
        runCurrent()
        assertEquals(1, s.rig.sessions)
        assertTrue(s.rig.socket.connected.first())
        s.link.streaming(false)
        runCurrent()
        assertFalse(s.rig.socket.connected.first())
    }

    @Test
    fun `two screens with the scene list, open until both stopped`() = runTest {
        val s = Setup(this)
        // The live view, then the settings' privacy scene row on top (SWIRL-51): their start and stop may cross.
        s.link.liveViewStarted(true)
        s.link.liveViewStarted(true)
        s.link.liveViewStarted(false)
        runCurrent()
        s.identify()
        assertTrue(s.rig.socket.connected.first())
        s.link.liveViewStarted(false)
        runCurrent()
        assertFalse(s.rig.socket.connected.first())
    }

    @Test
    fun `closed while Cloud OBS does not run or nobody is signed in`() = runTest {
        val s = Setup(this)
        s.link.streaming(true)
        runCurrent()
        s.identify()
        s.running.value = false
        runCurrent()
        assertFalse(s.rig.socket.connected.first())
        s.running.value = true
        runCurrent()
        assertEquals(2, s.rig.sessions)
        s.identify()
        assertEquals(2, s.lists)
        s.signedIn.value = false
        runCurrent()
        assertFalse(s.rig.socket.connected.first())
    }

    @Test
    fun `the Cloud OBS state is asked while streaming without the live view, never twice`() = runTest {
        val s = Setup(this)
        s.running.value = false
        s.link.liveViewStarted(true)
        s.link.streaming(true)
        runCurrent()
        assertFalse("the live view asks itself", s.polling)
        // The phone locks before OBS is up: the link asks, and opens once OBS runs.
        s.link.liveViewStarted(false)
        runCurrent()
        assertTrue(s.polling)
        assertEquals(0, s.rig.sessions)
        s.running.value = true
        runCurrent()
        assertEquals(1, s.rig.sessions)
        s.link.liveViewStarted(true)
        runCurrent()
        assertFalse(s.polling)
        s.link.liveViewStarted(false)
        s.link.streaming(false)
        runCurrent()
        assertFalse(s.polling)
        assertEquals(1, s.polls)
    }
}
