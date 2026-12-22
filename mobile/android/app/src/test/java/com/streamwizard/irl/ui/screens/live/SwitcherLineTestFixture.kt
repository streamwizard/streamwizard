package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.net.ObsScenes
import com.streamwizard.irl.switcher.AutoSwitcher
import com.streamwizard.irl.switcher.SwitcherBackend
import com.streamwizard.irl.switcher.SwitcherChange
import com.streamwizard.irl.switcher.SwitcherHold
import com.streamwizard.irl.switcher.SwitcherResult
import com.streamwizard.irl.switcher.SwitcherSettingsTest
import com.streamwizard.irl.switcher.parseSwitcherSettings
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher

/** The chat as the live view has it: on the left small or large, hidden, or on the right. */
enum class TestChat { SMALL, LARGE, HIDDEN, RIGHT }

/**
 * The live view with the switcher line (SWIRL-491), as in the app: a held scene ("Holding Cam 2"
 * with Release), the real mic meter, and a chat box the size LiveChat takes (40 % or 50 % wide, a
 * third or half the screen high).
 */
internal class SwitcherLineTestFixture(private val rule: ComposeContentTestRule) {
    val held = parseSwitcherSettings(SwitcherSettingsTest.FULL)!!.copy(hold = SwitcherHold("s-cam", "Cam 2", null))
    private val scope = CoroutineScope(UnconfinedTestDispatcher())
    var releases = 0
    var reads = 0
    val switcher = AutoSwitcher(
        object : SwitcherBackend {
            override suspend fun read(): SwitcherResult {
                reads++
                return SwitcherResult.Ok(held)
            }
            override suspend fun change(change: SwitcherChange) = SwitcherResult.Failure
            override suspend fun hold(sceneUuid: String, sceneName: String?) = SwitcherResult.Failure
            override suspend fun release(): SwitcherResult {
                releases++
                return SwitcherResult.Failure
            }
        },
        scope, { null }, {},
        elapsedMs = { rule.mainClock.currentTime },
    )
    @Suppress("UNCHECKED_CAST")
    val scenes = CloudObsScenes(
        { ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) as ObsCommandResult<ObsScenes> },
        { ObsCommandResult.Ok(it) },
        { ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) },
        { _, _, _ -> ObsCommandResult.Ok(Unit) },
        scope,
    )
    val slot = LiveSwitcherSlot { calm, live, key -> SwitcherStatusLine(switcher, scenes, calm, live, key) }

    fun show(chat: TestChat = TestChat.SMALL, fontScale: Float = 1f, touchLock: Boolean = false, clean: Boolean = false, owner: LifecycleOwner? = null) {
        val state = previewState(trouble = false)
        rule.setContent {
            CompositionLocalProvider(
                LocalDensity provides Density(LocalDensity.current.density, fontScale = fontScale),
                LocalLiveSwitcher provides slot,
                LocalLifecycleOwner provides (owner ?: LocalLifecycleOwner.current),
            ) {
                StreamWizardTheme {
                    val screenH = LocalConfiguration.current.screenHeightDp
                    LiveLayout(
                        state = state,
                        health = PhoneHealth(64, 38.0),
                        canFlip = true, onFlip = {}, torchSupported = true, torchOn = false, onToggleTorch = {},
                        onGoLive = {}, onStop = {}, onToggleMute = {}, onOpenSettings = {},
                        overlay = { LiveAudioOverlay(state.stream, LiveAudioActions(level = { null }, setGainDb = {}, setNoiseReduction = {})) },
                        chat = { _, large ->
                            Box(Modifier.fillMaxWidth(if (large) 0.5f else 0.4f).height((screenH / if (large) 2 else 3).dp).background(Color(0x553D7BFF)).testTag("chat"))
                        },
                        chatRight = chat == TestChat.RIGHT,
                        touchLock = touchLock,
                        startClean = clean,
                        hideControlsAfterMs = if (clean) CLEAN_AFTER_MS else 0,
                    ) {}
                }
            }
        }
        rule.waitForIdle()
        // The rail's chat button: small, then large, then hidden.
        val taps = when (chat) {
            TestChat.LARGE -> 1
            TestChat.HIDDEN -> 2
            else -> 0
        }
        repeat(taps) { rule.onNodeWithContentDescription("Chat", substring = true).performClick() }
        rule.waitForIdle()
    }

    /** A marked part of the live view, in dp. */
    fun mark(key: String, density: Float): Rect? = slot.rects[key]?.let { Rect(it.left / density, it.top / density, it.right / density, it.bottom / density) }
}
