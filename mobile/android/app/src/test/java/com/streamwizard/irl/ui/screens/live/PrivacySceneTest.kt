package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.net.ObsScene
import com.streamwizard.irl.net.ObsScenes
import com.streamwizard.irl.obs.ObsSceneChange
import com.streamwizard.irl.settings.PrivacySceneChoice
import com.streamwizard.irl.stream.InMemoryPrivacyStore
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-51: the privacy button's OBS side (§7.2 layer 2). */
@OptIn(ExperimentalCoroutinesApi::class)
class PrivacySceneTest {

    private val live = ObsScene("a", "Live")
    private val brb = ObsScene("b", "BRB")
    private val privacy = ObsScene("p", "Privacy")

    /** What OBS answers to a scene list: its program scene and scenes. */
    private var current = "a"
    private var list = listOf(live, brb, privacy)

    /** This many scene lists fail (socket just up, OBS not answering yet). */
    private var listFails = 0

    /** Every switch sent to OBS, in order. */
    private val sent = mutableListOf<String>()
    private var answer: suspend (String) -> ObsCommandResult<String> = { ObsCommandResult.Ok(it) }

    private inner class Rig(
        test: TestScope,
        choice: PrivacySceneChoice? = PrivacySceneChoice("p", "Privacy"),
        feedDelayMs: Long = 0,
        /** The cover at process start, and what the process before saved (SWIRL-441). */
        cover: StreamCover = StreamCover.None,
        val store: InMemoryPrivacyStore = InMemoryPrivacyStore(),
        up: Boolean = true,
    ) {
        /** Unconfined on the test's clock: each step runs to its next real wait at once; delays are virtual. */
        val scope = test.backgroundScope + UnconfinedTestDispatcher(test.testScheduler)
        val scenes = CloudObsScenes(
            { if (listFails-- > 0) ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) else ObsCommandResult.Ok(ObsScenes(current, list)) },
            { sent += it; answer(it) },
            { ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) },
            { _, _, _ -> ObsCommandResult.Ok(Unit) },
            scope,
            nowMs = { test.testScheduler.currentTime },
        )
        val cover = MutableStateFlow(cover)
        val up = MutableStateFlow(up)
        val choice = MutableStateFlow(choice)
        val errors = mutableListOf<String>()

        init {
            PrivacyScene(scenes, this.cover, this.choice, this.up, scope, { feedDelayMs }, store)
            scope.launch { scenes.errors.collect { errors += it } }
        }

        val privacyObs get() = scenes.view.value.privacy
        val program get() = scenes.view.value.currentUuid
    }

    @Test
    fun `a lost answer (timeout) is retried with backoff until confirmed`() = runTest {
        var calls = 0
        // The socket's request timeout: no answer for 10 s is UNREACHABLE.
        answer = { if (++calls <= 2) { delay(10_000); ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) } else ObsCommandResult.Ok(it) }
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        assertEquals(listOf("p"), sent)
        assertEquals(PrivacyObs.SWITCHING, r.privacyObs)
        advanceTimeBy(10_001)
        assertEquals("not confirmed, waiting 1 s", PrivacyObs.UNCONFIRMED, r.privacyObs)
        advanceTimeBy(1_000)
        assertEquals(listOf("p", "p"), sent)
        advanceTimeBy(10_000 + 1_999)
        assertEquals("then 2 s", 2, sent.size)
        advanceTimeBy(2)
        assertEquals(listOf("p", "p", "p"), sent)
        assertEquals(PrivacyObs.ON_SCENE, r.privacyObs)
        assertEquals("p", r.program)
        assertTrue("retries are quiet", r.errors.isEmpty())
    }

    @Test
    fun `RATE_LIMITED waits and tries again, the wait doubles up to 5 s`() = runTest {
        var calls = 0
        answer = { if (++calls <= 4) ObsCommandResult.Failed(ObsCommandError.RATE_LIMITED) else ObsCommandResult.Ok(it) }
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        // Tries at 0, 1, 3, 7 s; the fifth 5 s later (capped, not 8).
        advanceTimeBy(7_001)
        assertEquals(4, sent.size)
        advanceTimeBy(4_998)
        assertEquals(4, sent.size)
        advanceTimeBy(2)
        assertEquals(5, sent.size)
        assertEquals(PrivacyObs.ON_SCENE, r.privacyObs)
    }

    @Test
    fun `a slow OBS gets no second switch while the first is on its way`() = runTest {
        answer = { delay(8_000); ObsCommandResult.Ok(it) }
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        advanceTimeBy(7_000)
        assertEquals(listOf("p"), sent)
        assertEquals(PrivacyObs.SWITCHING, r.privacyObs)
        advanceTimeBy(1_001)
        assertEquals(listOf("p"), sent)
        assertEquals(PrivacyObs.ON_SCENE, r.privacyObs)
        assertEquals("p", r.program)
    }

    @Test
    fun `switched elsewhere while privacy is on is switched back`() = runTest {
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        advanceTimeBy(6_000)
        r.scenes.onSceneChanged(ObsSceneChange("b", "BRB"))
        assertEquals(listOf("p", "p"), sent)
        assertEquals("p", r.program)
        assertEquals(PrivacyObs.ON_SCENE, r.privacyObs)
    }

    @Test
    fun `switched away again soon is answered after 1, 2, 4, 5 s, at once again after a calm hold`() = runTest {
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        r.scenes.onSceneChanged(ObsSceneChange("b", "BRB"))
        assertEquals("the first switch away: back at once", 2, sent.size)
        for ((n, spacing) in listOf(1_000L, 2_000L, 4_000L, 5_000L).withIndex()) {
            r.scenes.onSceneChanged(ObsSceneChange("b", "BRB"))
            advanceTimeBy(spacing - 1)
            assertEquals(3 + n - 1, sent.size)
            advanceTimeBy(2)
            assertEquals(3 + n, sent.size)
        }
        advanceTimeBy(PRIVACY_CALM_MS + 1)
        r.scenes.onSceneChanged(ObsSceneChange("b", "BRB"))
        assertEquals(7, sent.size)
        assertEquals("p", r.program)
    }

    @Test
    fun `privacy on before the first scene list still knows the way back`() = runTest {
        val r = Rig(this)
        r.cover.value = StreamCover.Privacy
        assertEquals(listOf("p"), sent)
        r.cover.value = StreamCover.None
        assertEquals(listOf("p", "a"), sent)
    }

    @Test
    fun `on again while the way back is still pending keeps the scene from before`() = runTest {
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        r.up.value = false
        r.cover.value = StreamCover.None
        r.cover.value = StreamCover.Privacy
        r.up.value = true
        r.cover.value = StreamCover.None
        assertEquals(listOf("p", "a"), sent)
    }

    @Test
    fun `the way back starts from the scene held, even with the setting cleared or changed`() = runTest {
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        r.choice.value = null
        assertEquals(PrivacyObs.NO_SCENE, r.privacyObs)
        r.cover.value = StreamCover.None
        assertEquals(listOf("p", "a"), sent)
        // Changed to BRB while held: BRB is held, off goes back from BRB.
        r.choice.value = PrivacySceneChoice("p", "Privacy")
        r.cover.value = StreamCover.Privacy
        r.choice.value = PrivacySceneChoice("b", "BRB")
        r.cover.value = StreamCover.None
        assertEquals(listOf("p", "a", "p", "b", "a"), sent)
    }

    @Test
    fun `privacy off goes back to the scene from before`() = runTest {
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        r.cover.value = StreamCover.None
        assertEquals(listOf("p", "a"), sent)
        assertEquals("a", r.program)
        assertEquals(PrivacyObs.OFF, r.privacyObs)
        // Starting soon from privacy also leaves the privacy scene.
        r.cover.value = StreamCover.Privacy
        r.cover.value = StreamCover.StartingSoon
        assertEquals(listOf("p", "a", "p", "a"), sent)
    }

    @Test
    fun `privacy off holds the privacy scene until the delayed feed shows the camera`() = runTest {
        val r = Rig(this, feedDelayMs = 2_500)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        r.cover.value = StreamCover.None
        advanceTimeBy(2_499)
        assertEquals(listOf("p"), sent)
        advanceTimeBy(2)
        assertEquals(listOf("p", "a"), sent)
        // On again during the wait: no way back at all.
        r.cover.value = StreamCover.Privacy
        r.cover.value = StreamCover.None
        advanceTimeBy(1_000)
        r.cover.value = StreamCover.Privacy
        advanceTimeBy(5_000)
        assertEquals(listOf("p", "a", "p"), sent)
        assertEquals("p", r.program)
    }

    @Test
    fun `privacy off while the switch is on its way still goes back once it lands`() = runTest {
        answer = { delay(3_000); ObsCommandResult.Ok(it) }
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        advanceTimeBy(1_000)
        r.cover.value = StreamCover.None
        advanceTimeBy(2_001)
        assertEquals(listOf("p", "a"), sent)
        advanceTimeBy(3_000)
        assertEquals("a", r.program)
    }

    @Test
    fun `privacy off with no scene from before (gone, or none) switches nothing`() = runTest {
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        current = "p"
        list = listOf(brb, privacy)
        r.scenes.load()
        r.cover.value = StreamCover.None
        assertEquals(listOf("p"), sent)
        assertEquals("p", r.program)
        // On while OBS is on the privacy scene already: nothing from before, so off leaves it there.
        r.cover.value = StreamCover.Privacy
        r.cover.value = StreamCover.None
        assertEquals(listOf("p"), sent)
    }

    @Test
    fun `a scene tap while privacy holds is refused with a notice, also for the notification`() = runTest {
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        assertNull(r.scenes.switch("b"))
        assertEquals(listOf("p"), sent)
        assertEquals(listOf(PRIVACY_HOLDS_SCENE), r.errors)
        assertEquals(PRIVACY_HOLDS_SCENE, r.scenes.view.value.switchError)
        // Off again: taps switch.
        r.cover.value = StreamCover.None
        assertNotNull(r.scenes.switch("b"))
    }

    @Test
    fun `a socket reconnect while privacy is on re-checks and switches back`() = runTest {
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        r.up.value = false
        assertEquals(PrivacyObs.UNCONFIRMED, r.privacyObs)
        // Meanwhile someone switched to BRB; the event is lost with the socket.
        current = "b"
        r.up.value = true
        // The link reloads on connect (CloudObsScenes.reloadOnConnect).
        r.scenes.load(quiet = true)
        assertEquals(listOf("p", "p"), sent)
        assertEquals(PrivacyObs.ON_SCENE, r.privacyObs)
        // Off goes back to the scene from before privacy, not to BRB.
        r.cover.value = StreamCover.None
        assertEquals(listOf("p", "p", "a"), sent)
    }

    @Test
    fun `an unknown privacy scene stops the tries and says so`() = runTest {
        answer = { ObsCommandResult.Failed(ObsCommandError.UNKNOWN_SCENE) }
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        advanceTimeBy(60_000)
        assertEquals(listOf("p"), sent)
        assertEquals(PrivacyObs.GONE, r.privacyObs)
        assertEquals(listOf(obsCommandMessage(ObsCommandError.UNKNOWN_SCENE)), r.errors)
        // A reconnect does not try again; a tap on a scene works.
        r.up.value = false
        r.up.value = true
        assertEquals(listOf("p"), sent)
        assertNotNull(r.scenes.switch("b"))
    }

    @Test
    fun `no privacy scene set is only the cover`() = runTest {
        val r = Rig(this, choice = null)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        assertEquals(PrivacyObs.NO_SCENE, r.privacyObs)
        assertNotNull(r.scenes.switch("b"))
        assertEquals(listOf("b"), sent)
    }

    @Test
    fun `the scene from before is saved when privacy goes on, cleared on the next on`() = runTest {
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        assertEquals("a", r.store.sceneBefore)
        r.cover.value = StreamCover.None
        current = "b"
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        assertEquals("b", r.store.sceneBefore)
        r.cover.value = StreamCover.None
        current = "p"
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        assertEquals("OBS on the privacy scene at the tap: nothing", null, r.store.sceneBefore)
    }

    @Test
    fun `after a restart with privacy on, OBS already on the privacy scene, held, off goes back to the saved scene`() = runTest {
        current = "p"
        val r = Rig(this, cover = StreamCover.Privacy, store = InMemoryPrivacyStore(sceneBefore = "b"))
        assertEquals("held without a switch", PrivacyObs.ON_SCENE, r.privacyObs)
        assertEquals(emptyList<String>(), sent)
        assertEquals("b", r.store.sceneBefore)
        r.cover.value = StreamCover.None
        assertEquals(listOf("b"), sent)
        assertEquals("b", r.program)
    }

    @Test
    fun `after a restart with privacy on, OBS elsewhere, switched to the privacy scene and back to the saved scene, not where it was`() = runTest {
        current = "a"
        val r = Rig(this, cover = StreamCover.Privacy, store = InMemoryPrivacyStore(sceneBefore = "b"))
        assertEquals(listOf("p"), sent)
        assertEquals(PrivacyObs.ON_SCENE, r.privacyObs)
        assertEquals("b", r.store.sceneBefore)
        r.cover.value = StreamCover.None
        assertEquals(listOf("p", "b"), sent)
    }

    @Test
    fun `after a restart the socket down until privacy goes off still goes back to the saved scene`() = runTest {
        current = "p"
        val r = Rig(this, cover = StreamCover.Privacy, store = InMemoryPrivacyStore(sceneBefore = "b"), up = false)
        assertEquals(PrivacyObs.UNCONFIRMED, r.privacyObs)
        r.cover.value = StreamCover.None
        r.scenes.load()
        r.up.value = true
        assertEquals(listOf("b"), sent)
    }

    @Test
    fun `after a restart a saved scene that no longer exists leaves OBS as it is`() = runTest {
        current = "p"
        list = listOf(live, privacy)
        val r = Rig(this, cover = StreamCover.Privacy, store = InMemoryPrivacyStore(sceneBefore = "b"))
        r.cover.value = StreamCover.None
        assertEquals(emptyList<String>(), sent)
        assertEquals("p", r.program)
    }

    @Test
    fun `a saved scene is not used when privacy is off at start`() = runTest {
        current = "p"
        val r = Rig(this, store = InMemoryPrivacyStore(sceneBefore = "b"))
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        r.cover.value = StreamCover.None
        assertEquals("OBS was on the privacy scene when it went on: nothing to go back to", emptyList<String>(), sent)
    }

    @Test
    fun `socket down at the tap, the ingest backup switches OBS, the socket returns, off goes back`() = runTest {
        val r = Rig(this)
        r.scenes.load()
        r.up.value = false
        r.cover.value = StreamCover.Privacy
        assertEquals("the way back from the last known scene", "a", r.store.sceneBefore)
        current = "p" // the ingest's backup switch
        r.scenes.load()
        r.up.value = true
        assertEquals(PrivacyObs.ON_SCENE, r.privacyObs)
        r.cover.value = StreamCover.None
        assertEquals(listOf("a"), sent)
    }

    /** Case B: the socket down the whole privacy time, the backup's switch to "p" never seen; then the socket returns. */
    private suspend fun TestScope.offWhileDown(): Rig {
        val r = Rig(this)
        r.scenes.load()
        r.up.value = false
        r.cover.value = StreamCover.Privacy
        current = "p" // the ingest's backup switch, its event lost
        r.cover.value = StreamCover.None
        assertEquals("pending, saved", "p", r.store.restoreFrom)
        assertEquals("the view is stale", "a", r.program)
        return r
    }

    @Test
    fun `socket down the whole privacy time, off goes back once it returns, the stale view not trusted`() = runTest {
        val r = offWhileDown()
        r.up.value = true
        assertEquals(listOf("a"), sent)
        assertEquals("a", r.program)
        current = "a"
        r.scenes.load() // the reconnect's own reload, after
        assertEquals(listOf("a"), sent)
        assertEquals(null, r.store.restoreFrom)
    }

    @Test
    fun `socket down the whole privacy time, the reconnect's reload first, goes back too`() = runTest {
        val r = offWhileDown()
        r.scenes.load()
        r.up.value = true
        assertEquals(listOf("a"), sent)
        assertEquals(null, r.store.restoreFrom)
    }

    @Test
    fun `a way back after a reconnect waits for OBS to answer, never cleared on a guess`() = runTest {
        val r = offWhileDown()
        listFails = 2
        r.up.value = true
        assertEquals(emptyList<String>(), sent)
        assertEquals("still pending", "p", r.store.restoreFrom)
        advanceTimeBy(1_001)
        assertEquals("second answer failed too", emptyList<String>(), sent)
        advanceTimeBy(2_000)
        assertEquals(listOf("a"), sent)
        assertEquals(null, r.store.restoreFrom)
    }

    @Test
    fun `a way back with OBS not answering stays pending across a socket drop`() = runTest {
        val r = offWhileDown()
        listFails = 1
        r.up.value = true
        r.up.value = false
        advanceTimeBy(10_000)
        assertEquals("p", r.store.restoreFrom)
        r.up.value = true
        assertEquals(listOf("a"), sent)
    }

    @Test
    fun `a scene tap still on its way at the privacy tap is the scene from before`() = runTest {
        answer = { delay(500); ObsCommandResult.Ok(it) }
        val r = Rig(this)
        r.scenes.load()
        r.scenes.switch("b")
        r.cover.value = StreamCover.Privacy
        advanceTimeBy(1_100)
        assertEquals("p", r.program)
        r.cover.value = StreamCover.None
        advanceTimeBy(600)
        assertEquals(listOf("b", "p", "b"), sent)
        assertEquals("b", r.program)
    }

    @Test
    fun `nothing known before the tap with the socket down, OBS stays as it is`() = runTest {
        val r = Rig(this, up = false)
        r.cover.value = StreamCover.Privacy
        current = "p"
        r.cover.value = StreamCover.None
        r.up.value = true
        assertEquals(emptyList<String>(), sent)
    }

    @Test
    fun `off with the socket down, then a restart, goes back once the socket is up`() = runTest {
        val store = InMemoryPrivacyStore()
        val r = Rig(this, store = store)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        r.up.value = false
        r.cover.value = StreamCover.None
        assertEquals(listOf("p"), sent)
        assertEquals("p", store.restoreFrom)
        assertEquals("a", store.sceneBefore)

        // The app is killed; the next process starts with privacy off and the socket down.
        sent.clear()
        current = "p"
        val again = Rig(this, store = store, up = false)
        assertEquals(emptyList<String>(), sent)
        again.up.value = true
        assertEquals("the scene list asked first, then back", listOf("a"), sent)
        assertEquals(null, store.restoreFrom)
    }

    @Test
    fun `a pending way back after a restart with OBS moved elsewhere switches nothing`() = runTest {
        current = "b"
        val r = Rig(this, store = InMemoryPrivacyStore(sceneBefore = "a", restoreFrom = "p"))
        assertEquals(emptyList<String>(), sent)
        assertEquals("b", r.program)
        assertEquals(null, r.store.restoreFrom)
    }

    @Test
    fun `on again while a way back from before a restart is pending keeps the scene from before`() = runTest {
        current = "p"
        val r = Rig(this, store = InMemoryPrivacyStore(sceneBefore = "a", restoreFrom = "p"), up = false)
        r.cover.value = StreamCover.Privacy
        assertEquals(null, r.store.restoreFrom)
        r.up.value = true
        r.scenes.load() // the reconnect's reload
        // Before the reload the stale (empty) view gets one switch to the privacy scene OBS is on already: harmless.
        assertEquals(emptyList<String>(), sent.filter { it != "p" })
        r.cover.value = StreamCover.None
        assertEquals(listOf("a"), sent.filter { it != "p" })
        assertEquals("a", r.program)
    }
}
