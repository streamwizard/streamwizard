package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.net.FakeSenderNative
import com.streamwizard.irl.net.NetTest
import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.stream.FakeCameraAvailability
import com.streamwizard.irl.stream.FakeForeground
import com.streamwizard.irl.stream.FakeNetwork
import com.streamwizard.irl.stream.FakePipeline
import com.streamwizard.irl.stream.FakeSessionApi
import com.streamwizard.irl.stream.QueueExecutor
import com.streamwizard.irl.stream.StreamController
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import java.time.Instant
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-493: the debug test's choices in Link details (selected state, 48 dp) and its line on the links plate. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
// Tall enough for the plate and the whole sheet content.
@Config(sdk = [35], qualifiers = "w411dp-h2000dp")
class LiveDebugSlotsTest {
    @get:Rule val rule = createComposeRule()

    private val scope = TestScope()
    private val native = FakeSenderNative()
    private val control = QueueExecutor()
    private val controller = StreamController(
        pipeline = FakePipeline(),
        api = FakeSessionApi(),
        foreground = FakeForeground(),
        scope = scope,
        control = control,
        newUplink = { ProtocolUplink(it, native, EmptyCoroutineContext, log = {}) },
        clockUs = { scope.testScheduler.currentTime * 1_000 },
        log = {},
        network = FakeNetwork(),
        tokenHealth = MutableStateFlow<TokenHealth>(TokenHealth.Ok(Instant.parse("2026-11-22T12:00:00Z"))),
        cameraAvailability = FakeCameraAvailability(),
    )

    private fun settle() = repeat(5) {
        scope.runCurrent()
        control.runAll()
    }

    @After
    fun tearDown() {
        controller.stop()
        settle()
        scope.cancel()
    }

    @Test
    fun `choices are radio rows with a selected state, the plate says which test runs`() {
        controller.start(null, allowSoftware = false, withAudio = true)
        settle()
        assertEquals(StreamPhase.STREAMING, controller.state.value.phase)
        rule.setContent {
            StreamWizardTheme(darkTheme = true) {
                CompositionLocalProvider(LocalLiveDebug provides liveDebugSlotsForBuild(controller)) {
                    Column {
                        LinksPlate(FakeLinkHealth.rows)
                        LinkDetails(FakeLinkHealth.rows)
                    }
                }
            }
        }
        rule.onNodeWithText("Test connection").assertExists()
        rule.onNodeWithText("Test:", substring = true).assertDoesNotExist()
        rule.onNodeWithText("Normal").assertIsSelected().assertHeightIsAtLeast(48.dp)
        rule.onNodeWithText("300 kbit/s").assertIsNotSelected().performClick()
        rule.waitForIdle()
        assertEquals(NetTest.KBPS_300, controller.netTest.value)
        assertEquals(listOf(42L to 300), native.netTestCalls.toList())
        rule.onNodeWithText("300 kbit/s").assertIsSelected()
        rule.onNodeWithText("Normal").assertIsNotSelected()
        rule.onNodeWithText("Test: 300 kbit/s").assertExists()
    }
}
