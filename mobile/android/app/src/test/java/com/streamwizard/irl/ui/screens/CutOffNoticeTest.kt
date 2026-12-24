package com.streamwizard.irl.ui.screens

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.streamwizard.irl.stream.EventLog
import com.streamwizard.irl.stream.EventLogFormat
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SW-876: Home says once that the last stream was cut off. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class CutOffNoticeTest {
    @get:Rule
    val rule = createComposeRule()

    private val file = File(Files.createTempDirectory("eventlog").toFile(), EventLog.FILE_NAME)
    private var batteryHelp = 0

    private fun start() = EventLog(file, io = Runnable::run)

    private fun showHome(log: EventLog) = rule.setContent {
        StreamWizardTheme {
            HomeContent(
                name = "Streamer",
                rows = listOf(ConnectionRow(HomeTransport.WIFI, true)),
                maxBitrate = bitrateText(6_000),
                video = videoText(1080, 30),
                battery = null,
                onOpenSettings = {},
                onGoLive = {},
                notice = { CutOffNotice(log, onOpenBatteryHelp = { batteryHelp++ }) },
            )
        }
    }

    @Test
    fun `the first start after a cut off stream shows it, the next one does not`() {
        start().add(EventLogFormat.phaseLine(StreamPhase.STREAMING))
        showHome(start())
        rule.onNodeWithText(TITLE).assertExists()
        rule.onNodeWithText("Battery help").performScrollTo().performClick()
        assertEquals(1, batteryHelp)
        assertFalse(start().lastStreamCutOff.value)
        rule.onNodeWithText("OK").performScrollTo().performClick()
        rule.onNodeWithText(TITLE).assertDoesNotExist()
    }

    @Test
    fun `nothing after a stream that was stopped`() {
        start().run {
            add(EventLogFormat.phaseLine(StreamPhase.STREAMING))
            add(EventLogFormat.phaseLine(StreamPhase.STOPPING))
        }
        showHome(start())
        rule.onNodeWithText(TITLE).assertDoesNotExist()
    }

    private companion object {
        const val TITLE = "Your last stream was cut off"
    }
}
