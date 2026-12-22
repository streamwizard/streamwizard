package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.net.ObsScene
import com.streamwizard.irl.net.ObsScenes
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * SWIRL-491: a scene tap also holds the scene for the auto switcher, once it is on air; a failed
 * switch, privacy and "Go back" make no hold.
 */
class CloudObsScenesHoldTest {
    private val taps = mutableListOf<Triple<String, String?, Boolean>>()
    private val switched = mutableListOf<String>()
    private var switchAnswer: (String) -> ObsCommandResult<String> = { ObsCommandResult.Ok(it) }
    private val scenes = CloudObsScenes(
        { ObsCommandResult.Ok(ObsScenes("a", listOf(ObsScene("a", "IRL"), ObsScene("b", "Cam 2")))) },
        { switched += it; switchAnswer(it) },
        { ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) },
        { _, _, _ -> ObsCommandResult.Ok(Unit) },
        CoroutineScope(UnconfinedTestDispatcher()),
        nowMs = { 0 },
        onTap = { uuid, name, didSwitch -> taps += Triple(uuid, name, didSwitch) },
    )

    @Test
    fun `a tap holds once it switched, the current scene without a switch`() = runTest {
        scenes.load()
        scenes.switch("b")
        assertEquals(listOf("b"), switched)
        assertEquals(listOf(Triple("b", "Cam 2", true)), taps)
        scenes.switch("b")
        assertEquals(listOf(Triple("b", "Cam 2", true), Triple("b", "Cam 2", false)), taps)
        assertEquals(listOf("b"), switched)
    }

    @Test
    fun `a failed switch makes no hold`() = runTest {
        scenes.load()
        switchAnswer = { ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) }
        scenes.switch("b")
        assertEquals(listOf("b"), switched)
        assertEquals(emptyList<Triple<String, String?, Boolean>>(), taps)
    }

    @Test
    fun `go back switches without a hold`() = runTest {
        scenes.load()
        scenes.switch("b", hold = false)
        assertEquals(listOf("b"), switched)
        assertEquals(emptyList<Triple<String, String?, Boolean>>(), taps)
    }

    @Test
    fun `while privacy holds a tap neither switches nor holds`() = runTest {
        scenes.load()
        scenes.setPrivacy(PrivacyObs.ON_SCENE)
        assertNull(scenes.switch("b"))
        assertNull(scenes.switch("a"))
        assertEquals(emptyList<Triple<String, String?, Boolean>>(), taps)
        assertEquals(emptyList<String>(), switched)
        // Privacy's own switch is not a tap.
        scenes.switchForPrivacy("b")
        assertEquals(emptyList<Triple<String, String?, Boolean>>(), taps)
    }
}
