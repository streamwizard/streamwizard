package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.net.ObsScene
import com.streamwizard.irl.net.ObsScenes
import com.streamwizard.irl.switcher.AutoSwitcher
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** SWIRL-516: the sheet covers the rail hint, so why a hold was refused shows beside the sheet. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w832dp-h384dp-land")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class CloudObsScenesSheetTest {
    @get:Rule val rule = createComposeRule()

    private val open = mutableStateOf(true)
    private val scenes: CloudObsScenes = CloudObsScenes(
        { ObsCommandResult.Ok(ObsScenes("a", listOf(ObsScene("a", "IRL"), ObsScene("b", "Cam 2")))) },
        { ObsCommandResult.Ok(it) },
        { ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) },
        { _, _, _ -> ObsCommandResult.Ok(Unit) },
        CoroutineScope(UnconfinedTestDispatcher()),
        nowMs = { 0 },
        onTap = { _, _, _ -> refuse() },
    )

    private fun refuse() = scenes.say(AutoSwitcher.HOLD_NO_PLAN)

    private fun show() = rule.setContent {
        StreamWizardTheme(darkTheme = true) { Box(Modifier.fillMaxSize()) { CloudObsScenesSheet(open.value, true, scenes, {}, {}) } }
    }

    @Test
    fun `a refused hold says why beside the open sheet, and no scene moves`() {
        show()
        val before = rule.onNodeWithText("Cam 2").getUnclippedBoundsInRoot()
        rule.onNodeWithText("Cam 2").performClick()
        rule.onNodeWithText(AutoSwitcher.HOLD_NO_PLAN).assertIsDisplayed()
        val tile = rule.onNodeWithText("Cam 2").getUnclippedBoundsInRoot()
        assertEquals(before.top, tile.top)
        assertTrue(rule.onNodeWithText(AutoSwitcher.HOLD_NO_PLAN).getUnclippedBoundsInRoot().right <= tile.left)
    }

    @Test
    @Config(qualifiers = "w690dp-h320dp-land")
    fun `on a narrow screen it stays off the sheet`() {
        show()
        rule.onNodeWithText("Cam 2").performClick()
        val sheetLeft = rule.onNodeWithText("Scenes").getUnclippedBoundsInRoot().left
        assertTrue(rule.onNodeWithText(AutoSwitcher.HOLD_NO_PLAN).assertIsDisplayed().getUnclippedBoundsInRoot().right < sheetLeft)
    }

    @Test
    fun `the privacy notice stays in the sheet, also just after privacy`() {
        show()
        scenes.setPrivacy(PrivacyObs.ON_SCENE)
        rule.onNodeWithText("Cam 2").performClick()
        rule.onNodeWithText(PRIVACY_HOLDS_SCENE).assertIsDisplayed()
        scenes.setPrivacy(PrivacyObs.OFF)
        rule.waitForIdle()
        rule.onNodeWithText(PRIVACY_HOLDS_SCENE).assertDoesNotExist()
    }

    @Test
    fun `not with the sheet closed, the rail hint says it then`() {
        open.value = false
        show()
        refuse()
        rule.waitForIdle()
        rule.onNodeWithText(AutoSwitcher.HOLD_NO_PLAN).assertDoesNotExist()
    }
}
