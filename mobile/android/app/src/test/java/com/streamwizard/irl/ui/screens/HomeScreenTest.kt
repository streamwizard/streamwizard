package com.streamwizard.irl.ui.screens

import com.streamwizard.irl.settings.IngestKeyText
import com.streamwizard.irl.settings.KeyStatus
import android.os.PowerManager
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-365: Home says what is missing, and while live it leads back to the stream. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class HomeScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val taps = mutableListOf<String>()

    private fun show(name: String?, rows: List<ConnectionRow>, keyStatus: KeyStatus, live: Boolean) = rule.setContent {
        StreamWizardTheme {
            HomeContent(
                name = name,
                rows = rows,
                maxBitrate = bitrateText(6_000),
                video = videoText(1080, 30),
                battery = BatteryInfo(15, 461, PowerManager.THERMAL_STATUS_CRITICAL),
                keyStatus = keyStatus,
                live = live,
                onOpenSettings = { taps += "settings" },
                onGoLive = { taps += "camera" },
                onBackToStream = { taps += "stream" },
                onConnect = { taps += "connect" },
                onOpenIngestKey = { taps += "ingest key" },
            )
        }
    }

    @Test
    fun `not ready lists what is missing, each with its way to fix it`() {
        show(name = null, rows = listOf(ConnectionRow(HomeTransport.CELLULAR, false)), keyStatus = KeyStatus.NONE, live = false)
        rule.onNodeWithText("Almost ready").assertExists()
        rule.onNodeWithText("Connect to the internet").performScrollTo().performClick()
        rule.onNodeWithText(IngestKeyText.NO_KEY).performScrollTo().performClick()
        rule.onNodeWithText("Signing in again…").assertExists()
        rule.onNodeWithText("15 % · Low").performScrollTo().assertExists()
        rule.onNodeWithText("46 °C · too hot").performScrollTo().assertExists()
        rule.onNodeWithText("Open camera").performClick()
        assertEquals(listOf("connect", "ingest key", "camera"), taps)
    }

    @Test
    fun `while live the bar and the button lead back to the stream`() {
        show(name = "Streamer", rows = listOf(ConnectionRow(HomeTransport.WIFI, true)), keyStatus = KeyStatus.READY, live = true)
        rule.onNodeWithText("Twitch · live").assertExists()
        rule.onNodeWithText("Open camera").assertDoesNotExist()
        val back = rule.onAllNodesWithText("Back to stream")
        back[0].performClick()
        back[1].performClick()
        assertEquals(listOf("stream", "stream"), taps)
        assertEquals("the bar and the headline", 2, rule.onAllNodesWithText("You're live").fetchSemanticsNodes().size)
    }
}
