package com.streamwizard.irl.ui.screens

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import com.streamwizard.irl.auth.SignInStatus
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

private const val S21_LAND = "w915dp-h412dp-land"

// The S24 at its default display size (2340x1080 px at 450 dpi).
private const val S24_LAND = "w832dp-h384dp-land"
private const val PORTRAIT = "w412dp-h915dp-port"

// Robolectric draws no system bars; the phone has a status bar and a gesture bar.
private val TopBar = 28.dp
private val BottomBar = 20.dp

/** SWIRL-343: sign in and home fit at landscape and portrait sizes, font scale 1.0 and 1.3, dark and light. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
// Real text measuring: the default mode makes every letter 1 px wide.
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SignInHomeFitTest {
    @get:Rule val rule = createComposeRule()

    private data class Case(val fontScale: Float, val dark: Boolean)

    private val cases = listOf(1f, 1.3f).flatMap { f -> listOf(true, false).map { Case(f, it) } }

    /** Shows [content] once per case, each time fresh (scroll at the top), and runs [check]. */
    private fun eachCase(content: @Composable () -> Unit, check: (Case) -> Unit) {
        var case by mutableStateOf(cases.first())
        rule.setContent {
            key(case) {
                CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, case.fontScale)) {
                    StreamWizardTheme(darkTheme = case.dark) {
                        Box(Modifier.padding(top = TopBar, bottom = BottomBar)) { content() }
                    }
                }
            }
        }
        for (c in cases) {
            case = c
            rule.waitForIdle()
            check(c)
        }
    }

    private fun screen(): DpRect = rule.onRoot().getUnclippedBoundsInRoot().let {
        DpRect(it.left, it.top + TopBar, it.right, it.bottom - BottomBar)
    }

    /** Scrolls [node] into view where the screen scrolls, then checks it is whole and on screen. */
    private fun reach(case: Case, what: String, node: SemanticsNodeInteraction): DpRect {
        if (generateSequence(node.fetchSemanticsNode().parent) { it.parent }.any { hasScrollAction().matches(it) }) node.performScrollTo()
        val whole = node.getUnclippedBoundsInRoot()
        val shown = node.getBoundsInRoot()
        val s = screen()
        val tol = 0.5.dp
        assertTrue("$case: $what is cut off: $shown of $whole", shown.top - whole.top < tol && whole.bottom - shown.bottom < tol)
        assertTrue(
            "$case: $what is off screen: $whole in $s",
            whole.top >= s.top - tol && whole.bottom <= s.bottom + tol && whole.left >= s.left - tol && whole.right <= s.right + tol,
        )
        return whole
    }

    /** A text squeezed by a fixed-height parent keeps whole bounds but draws cut off: check every text's own layout. */
    private fun assertNoTextCut(case: Case) {
        val texts = rule.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsActions.GetTextLayoutResult), useUnmergedTree = true)
        for (n in texts.fetchSemanticsNodes()) {
            val layout = mutableListOf<TextLayoutResult>()
            n.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layout)
            // Height only: this re-layout reports the paragraph at full width, so width overflow is noise.
            assertTrue("$case: text cut off: ${layout.map { it.layoutInput.text }}", layout.none { it.didOverflowHeight })
        }
    }

    private fun overlaps(a: DpRect, b: DpRect) = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

    private fun signIn() = eachCase({ LoginScreen(SignInStatus.Idle, onSignIn = {}, onTokenSignIn = {}) }) { case ->
        assertNoTextCut(case)
        // Logo and name are one merged node.
        val brand = reach(case, "logo and name", rule.onNodeWithText("StreamWizard"))
        assertTrue("$case: the logo is part of the brand box", brand.height >= 96.dp)
        val controls = listOf(
            "token field" to rule.onNode(hasSetTextAction()),
            "token button" to rule.onNodeWithText("Sign in with token (debug)"),
            "Twitch" to rule.onNodeWithText("Continue with Twitch"),
            "guest" to rule.onNodeWithText("Continue without logging in"),
        )
        for ((what, node) in controls) {
            assertTrue("$case: $what covers the logo", !overlaps(reach(case, what, node), brand))
        }
    }

    private fun home(landscape: Boolean) = eachCase({
        HomeContent(
            name = "Streamer",
            rows = listOf(ConnectionRow(HomeTransport.WIFI, true), ConnectionRow(HomeTransport.CELLULAR, false)),
            maxBitrate = bitrateText(6_000),
            video = videoText(1080, 30),
            battery = BatteryInfo(82, 312),
            onOpenSettings = {},
            onGoLive = {},
        )
    }) { case ->
        assertNoTextCut(case)
        // SWIRL-365: landscape is stacked like portrait, the cards scroll above the button.
        val hint = rule.onNodeWithText("Turn the phone sideways", substring = true)
        if (landscape) hint.assertDoesNotExist() else reach(case, "hint", hint)
        val goLive = reach(case, "Open camera", rule.onNodeWithText("Open camera"))
        val parts = listOf(
            "name" to rule.onNodeWithText("Streamer"),
            "account line" to rule.onNodeWithText("Twitch · offline"),
            "title" to rule.onNodeWithText("Ready to go live"),
            "Connections" to rule.onNodeWithText("Connections"),
            "Wi-Fi" to rule.onNodeWithText("Wi-Fi"),
            "Mobile data" to rule.onNodeWithText("Mobile data"),
            "Stream" to rule.onNodeWithText("Stream"),
            "Max bitrate" to rule.onNodeWithText("Max bitrate"),
            "battery" to rule.onNodeWithContentDescription("Battery"),
            "temperature" to rule.onNodeWithContentDescription("Temperature"),
        )
        for ((what, node) in parts) {
            assertTrue("$case: $what is under Open camera", !overlaps(reach(case, what, node), goLive))
        }
    }

    @Test @Config(qualifiers = S21_LAND)
    fun `sign in fits sideways on the S21`() = signIn()

    @Test @Config(qualifiers = S24_LAND)
    fun `sign in fits sideways on the S24`() = signIn()

    @Test @Config(qualifiers = PORTRAIT)
    fun `sign in fits upright`() = signIn()

    @Test @Config(qualifiers = S21_LAND)
    fun `home fits sideways on the S21, no sideways hint`() = home(landscape = true)

    @Test @Config(qualifiers = S24_LAND)
    fun `home fits sideways on the S24, no sideways hint`() = home(landscape = true)

    @Test @Config(qualifiers = PORTRAIT)
    fun `home fits upright with the sideways hint`() = home(landscape = false)
}
