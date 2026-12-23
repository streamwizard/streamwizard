package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.stream.InMemoryPrivacyStore
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the streamer is told when privacy is off but OBS stays on the privacy scene. */
@OptIn(ExperimentalCoroutinesApi::class)
class PrivacySceneWayBackTest : PrivacySceneTestFixture() {
    @Test
    fun `off with no way back says OBS is still on the privacy scene`() = runTest {
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        list = listOf(brb, privacy) // the scene from before was deleted
        current = "p"
        r.scenes.load()
        r.cover.value = StreamCover.None
        assertEquals("p", r.program)
        assertEquals(listOf(PRIVACY_NO_WAY_BACK), r.errors)
        assertEquals("the notification says it too", PRIVACY_NO_WAY_BACK, r.scenes.view.value.switchError)
    }

    @Test
    fun `off with the scene from before unknown to OBS says so`() = runTest {
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        current = "p"
        answer = { ObsCommandResult.Failed(ObsCommandError.UNKNOWN_SCENE) }
        r.cover.value = StreamCover.None
        advanceTimeBy(60_000)
        assertEquals(listOf("p", "a"), sent)
        assertEquals(listOf(PRIVACY_NO_WAY_BACK), r.errors)
    }

    @Test
    fun `a way back that fails says once that it is retrying, then nothing more`() = runTest {
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        answer = { ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) }
        r.cover.value = StreamCover.None
        assertEquals(listOf(PRIVACY_BACK_RETRYING), r.errors)
        advanceTimeBy(20_000)
        assertEquals("said once", listOf(PRIVACY_BACK_RETRYING), r.errors)
        answer = { ObsCommandResult.Ok(it) }
        advanceTimeBy(5_001)
        assertEquals("a", r.program)
        assertEquals(1, r.errors.size)
    }

    @Test
    fun `off with the socket down while OBS is on the privacy scene says it goes back later`() = runTest {
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        r.up.value = false
        r.cover.value = StreamCover.None
        assertEquals(listOf(PRIVACY_BACK_RETRYING), r.errors)
        r.up.value = true
        assertEquals("a", r.program)
        assertEquals(1, r.errors.size)
    }

    @Test
    fun `a way back that works, or OBS moved on already, says nothing`() = runTest {
        val r = Rig(this)
        r.scenes.load()
        r.cover.value = StreamCover.Privacy
        r.cover.value = StreamCover.None
        assertEquals("a", r.program)
        current = "b"
        Rig(this, store = InMemoryPrivacyStore(sceneBefore = "a", restoreFrom = "p")).let { assertTrue(it.errors.isEmpty()) }
        assertTrue(r.errors.isEmpty())
    }
}
