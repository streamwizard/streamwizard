package com.streamwizard.irl.switcher

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-491: the app's switcher: read model, holds from scene taps, release, order, sign-out. */
class AutoSwitcherTest {
    private val on = parseSwitcherSettings(SwitcherSettingsTest.FULL)!!.copy(hold = null)
    private val said = mutableListOf<String>()

    private class FakeBackend(var read: SwitcherResult) : SwitcherBackend {
        /** Every hold ("hold:uuid") and release in the order they went out. */
        val sent = mutableListOf<String>()
        var holdAnswer: SwitcherResult = SwitcherResult.Failure
        var releaseAnswer: SwitcherResult = SwitcherResult.Failure
        var changeAnswer: SwitcherResult = SwitcherResult.Failure
        /** When set, the next call of that kind waits for it. */
        var readGate: CompletableDeferred<Unit>? = null
        var writeGate: CompletableDeferred<Unit>? = null

        override suspend fun read(): SwitcherResult {
            readGate?.also { readGate = null }?.await()
            return read
        }
        override suspend fun change(change: SwitcherChange): SwitcherResult {
            writeGate?.also { writeGate = null }?.await()
            return changeAnswer
        }
        override suspend fun hold(sceneUuid: String, sceneName: String?): SwitcherResult {
            sent += "hold:$sceneUuid"
            writeGate?.also { writeGate = null }?.await()
            return holdAnswer
        }
        override suspend fun release(): SwitcherResult {
            sent += "release"
            writeGate?.also { writeGate = null }?.await()
            return releaseAnswer
        }
    }

    private var clock = 100L
    private fun TestScope.switcher(b: FakeBackend) = AutoSwitcher(b, backgroundScope, { null }, { said += it }, elapsedMs = { clock })

    private fun TestScope.ready(b: FakeBackend) = switcher(b).also {
        it.refresh()
        runCurrent()
    }

    private fun held(uuid: String) = SwitcherResult.Ok(on.copy(hold = SwitcherHold(uuid, null, null)))

    @Test
    fun `a scene tap holds only while the switcher is on`() = runTest {
        val b = FakeBackend(SwitcherResult.Ok(on.copy(setup = SwitcherSetup.OFF)))
        val s = switcher(b)
        s.holdTapped("s-cam", "Cam 2")
        s.refresh()
        runCurrent()
        s.holdTapped("s-cam", "Cam 2")
        runCurrent()
        assertEquals(emptyList<String>(), b.sent)

        b.read = SwitcherResult.Ok(on)
        b.holdAnswer = held("s-cam")
        clock = 200
        s.refresh()
        runCurrent()
        s.holdTapped("s-cam", "Cam 2")
        runCurrent()
        assertEquals(listOf("hold:s-cam"), b.sent)
        assertEquals("s-cam", s.settings.value!!.hold!!.sceneUuid)
        assertEquals(200L, s.actedAtMs.value)
    }

    @Test
    fun `a hold that does not stick says so, as switched only when it switched`() = runTest {
        val s = ready(FakeBackend(SwitcherResult.Ok(on)))
        s.holdTapped("s-cam", null, switched = true)
        runCurrent()
        s.holdTapped("s-irl", null, switched = false)
        runCurrent()
        assertEquals(listOf(AutoSwitcher.HOLD_FAILED, AutoSwitcher.HOLD_NOT_SET), said)
    }

    @Test
    fun `without a plan a refused hold says why, a refused change keeps the settings, and a release works`() = runTest {
        val hold = SwitcherHold("s-old", null, null)
        val b = FakeBackend(SwitcherResult.Ok(on.copy(hold = hold)))
        b.holdAnswer = SwitcherResult.NoPlan
        b.changeAnswer = SwitcherResult.NoPlan
        b.releaseAnswer = SwitcherResult.Ok(on)
        val s = ready(b)
        s.holdTapped("s-cam", null, switched = true)
        runCurrent()
        s.holdTapped("s-irl", null, switched = false)
        runCurrent()
        assertEquals(
            listOf(
                "Scene switched, but not held. A hold needs an active Cloud OBS plan.",
                "Scene not held. A hold needs an active Cloud OBS plan.",
            ),
            said,
        )
        s.editor.pickPlace("remote")
        runCurrent()
        assertEquals(on.copy(hold = hold), s.settings.value)
        assertEquals(on.place, s.editor.shown()!!.place)

        s.release()
        runCurrent()
        assertNull(s.settings.value!!.hold)
        assertEquals(2, said.size)
    }

    @Test
    fun `holds and releases go out in order, of several waiting only the newest`() = runTest {
        val b = FakeBackend(SwitcherResult.Ok(on))
        val s = ready(b)
        val gateA = CompletableDeferred<Unit>().also { b.writeGate = it }
        b.holdAnswer = held("s-a")
        s.holdTapped("s-a", null)
        runCurrent()
        // A is on its way; B and then C wait: only C goes after A.
        s.holdTapped("s-b", null)
        s.holdTapped("s-c", null)
        runCurrent()
        assertEquals(listOf("hold:s-a"), b.sent)
        b.holdAnswer = held("s-c")
        gateA.complete(Unit)
        runCurrent()
        assertEquals(listOf("hold:s-a", "hold:s-c"), b.sent)
        assertEquals("s-c", s.settings.value!!.hold!!.sceneUuid)

        // Release, then a tap: the tap comes after the release.
        val gateR = CompletableDeferred<Unit>().also { b.writeGate = it }
        b.releaseAnswer = SwitcherResult.Ok(on)
        s.release()
        runCurrent()
        s.holdTapped("s-d", null)
        b.holdAnswer = held("s-d")
        gateR.complete(Unit)
        runCurrent()
        assertEquals(listOf("hold:s-a", "hold:s-c", "release", "hold:s-d"), b.sent)
        assertEquals("s-d", s.settings.value!!.hold!!.sceneUuid)
        assertFalse(s.releasing.value)
    }

    @Test
    fun `a read that started before a write does not overwrite it`() = runTest {
        val b = FakeBackend(SwitcherResult.Ok(on))
        val s = ready(b)
        val readGate = CompletableDeferred<Unit>().also { b.readGate = it }
        clock = 1_000
        s.refresh()
        runCurrent()
        b.holdAnswer = held("s-cam")
        s.holdTapped("s-cam", null)
        runCurrent()
        // The read answers late, from before the hold: dropped, and read once more (the server has the hold now).
        b.read = SwitcherResult.Ok(on.copy(hold = SwitcherHold("s-cam", "Cam 2", null)))
        readGate.complete(Unit)
        runCurrent()
        assertEquals(SwitcherHold("s-cam", "Cam 2", null), s.settings.value!!.hold)
        assertEquals(SwitcherReach.OK, s.reach.value)
    }

    @Test
    fun `a hold or release refused as off or not set up reads again, and the next tap sends nothing`() = runTest {
        val b = FakeBackend(SwitcherResult.Ok(on))
        val s = ready(b)
        b.holdAnswer = SwitcherResult.Off
        b.read = SwitcherResult.Ok(on.copy(setup = SwitcherSetup.OFF))
        s.holdTapped("s-cam", null)
        runCurrent()
        assertEquals(SwitcherSetup.OFF, s.settings.value!!.setup)
        s.holdTapped("s-cam", null)
        runCurrent()
        assertEquals(listOf("hold:s-cam"), b.sent)

        val c = FakeBackend(SwitcherResult.Ok(on.copy(hold = SwitcherHold("s-cam", null, null))))
        val t = ready(c)
        c.releaseAnswer = SwitcherResult.NoSetup
        c.read = SwitcherResult.Ok(on.copy(setup = SwitcherSetup.NONE))
        t.release()
        runCurrent()
        assertEquals(SwitcherSetup.NONE, t.settings.value!!.setup)
        t.holdTapped("s-cam", null)
        runCurrent()
        assertEquals(listOf("release"), c.sent)
        assertEquals(emptyList<String>(), said)
    }

    @Test
    fun `after sign-out a new sign-in reads and holds again`() = runTest {
        val b = FakeBackend(SwitcherResult.Ok(on))
        val s = ready(b)
        s.clear()
        runCurrent()
        assertNull(s.settings.value)
        b.holdAnswer = held("s-cam")
        s.refresh()
        runCurrent()
        assertEquals(on, s.settings.value)
        s.holdTapped("s-cam", null)
        runCurrent()
        assertEquals("s-cam", s.settings.value!!.hold!!.sceneUuid)
    }

    @Test
    fun `nothing of the old account lands after sign-out`() = runTest {
        val b = FakeBackend(SwitcherResult.Ok(on))
        val s = ready(b)
        b.writeGate = CompletableDeferred()
        b.holdAnswer = held("s-cam")
        s.holdTapped("s-cam", null)
        runCurrent()
        b.readGate = CompletableDeferred()
        clock = 1_000
        s.refresh()
        runCurrent()
        s.clear()
        b.writeGate?.complete(Unit)
        b.readGate?.complete(Unit)
        runCurrent()
        assertNull(s.settings.value)
        assertEquals(SwitcherReach.UNKNOWN, s.reach.value)
        assertEquals(emptyList<String>(), said)

        // An editor save on its way is cancelled too.
        val t = ready(FakeBackend(SwitcherResult.Ok(on)).also { it.writeGate = CompletableDeferred(); it.changeAnswer = SwitcherResult.Ok(on.withPlace("remote")) })
        t.editor.pickPlace("remote")
        runCurrent()
        t.clear()
        runCurrent()
        assertNull(t.settings.value)
        assertNull(t.editor.state.value.pending)
    }

    @Test
    fun `release clears the hold or says it failed`() = runTest {
        val b = FakeBackend(SwitcherResult.Ok(on.copy(hold = SwitcherHold("s-cam", null, null))))
        val s = ready(b)
        s.release()
        runCurrent()
        assertEquals(listOf(AutoSwitcher.RELEASE_FAILED), said)
        b.releaseAnswer = SwitcherResult.Ok(on)
        s.release()
        runCurrent()
        assertNull(s.settings.value!!.hold)
    }

    @Test
    fun `offline keeps the last values, an older server has none`() = runTest {
        val b = FakeBackend(SwitcherResult.Ok(on))
        val s = ready(b)
        b.read = SwitcherResult.Failure
        s.refresh()
        runCurrent()
        assertEquals(SwitcherReach.OFFLINE, s.reach.value)
        assertEquals(on, s.settings.value)
        b.read = SwitcherResult.Unsupported
        s.refresh()
        runCurrent()
        assertEquals(SwitcherReach.UNSUPPORTED, s.reach.value)
        assertNull(s.settings.value)
    }

    @Test
    fun `without frames the row is read again at most once a minute`() = runTest {
        var reads = 0
        val b = object : SwitcherBackend by FakeBackend(SwitcherResult.Ok(on)) {
            override suspend fun read(): SwitcherResult {
                reads++
                return SwitcherResult.Ok(on)
            }
        }
        val s = AutoSwitcher(b, backgroundScope, { null }, {}, elapsedMs = { testScheduler.currentTime })
        s.refresh()
        runCurrent()
        s.refresh(maxAgeMs = AutoSwitcher.NO_FRAMES_REFRESH_MS)
        runCurrent()
        assertEquals(1, reads)
        val job = backgroundScope.launch { s.refreshWhileNoFrames() }
        testScheduler.advanceTimeBy(AutoSwitcher.NO_FRAMES_REFRESH_MS * 2 + 1)
        runCurrent()
        assertEquals(3, reads)
        job.cancel()
    }

    @Test
    fun `frames carry their arrival time, sign-out forgets everything`() = runTest {
        val s = ready(FakeBackend(SwitcherResult.Ok(on)))
        clock = 500
        s.onStatus(SwitcherStatus("live"))
        assertEquals(SwitcherFrame(SwitcherStatus("live"), 500), s.frame.value)
        s.clear()
        assertNull(s.frame.value)
        assertNull(s.settings.value)
        assertEquals(SwitcherReach.UNKNOWN, s.reach.value)
    }
}
