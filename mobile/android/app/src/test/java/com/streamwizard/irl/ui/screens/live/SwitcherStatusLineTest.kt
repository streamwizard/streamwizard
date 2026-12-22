package com.streamwizard.irl.ui.screens.live

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import com.streamwizard.irl.switcher.AutoSwitcher
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * SWIRL-491: the switcher line's wiring in the live view: Release releases; no button while locked
 * or in clean mode (in the same place); nothing while privacy holds the scene.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w915dp-h412dp-land")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SwitcherStatusLineTest {
    @get:Rule val rule = createComposeRule()
    private val fixture = SwitcherLineTestFixture(rule)

    @Test
    fun `held shows the line and its Release, which releases`() {
        fixture.show()
        rule.onNodeWithText("Release").performClick()
        rule.waitForIdle()
        assertEquals(1, fixture.releases)
    }

    @Test
    fun `locked, the words stay and the button goes`() {
        fixture.show(touchLock = true)
        rule.onNodeWithText("Holding Cam 2", useUnmergedTree = true).assertExists()
        rule.onNodeWithText("Release").assertDoesNotExist()
    }

    @Test
    fun `clean mode, no button to take the tap that wakes the controls`() {
        fixture.show(clean = true)
        rule.onNodeWithText("Holding Cam 2", useUnmergedTree = true).assertExists()
        rule.onNodeWithText("Release").assertDoesNotExist()
    }

    @Test
    fun `nothing while privacy holds the scene`() {
        fixture.scenes.setPrivacy(PrivacyObs.ON_SCENE)
        fixture.show()
        assertEquals(0, rule.onAllNodesWithText("Holding Cam 2", useUnmergedTree = true).fetchSemanticsNodes().size)
    }

    @Test
    fun `without frames the row is read again once a minute, only while the screen is started`() {
        val owner = object : LifecycleOwner {
            val registry = LifecycleRegistry.createUnsafe(this).apply { currentState = Lifecycle.State.RESUMED }
            override val lifecycle: Lifecycle get() = registry
        }
        fixture.show(owner = owner)
        val first = fixture.reads
        rule.mainClock.advanceTimeBy(AutoSwitcher.NO_FRAMES_REFRESH_MS + 1_000)
        rule.waitForIdle()
        assertEquals(first + 1, fixture.reads)
        owner.registry.currentState = Lifecycle.State.CREATED
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(AutoSwitcher.NO_FRAMES_REFRESH_MS * 3)
        rule.waitForIdle()
        assertEquals(first + 1, fixture.reads)
    }
}
