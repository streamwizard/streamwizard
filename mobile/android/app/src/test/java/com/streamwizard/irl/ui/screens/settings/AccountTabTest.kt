package com.streamwizard.irl.ui.screens.settings

import android.content.Context
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import com.streamwizard.irl.crash.CrashReportSettings
import com.streamwizard.irl.ui.DevScreens
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-292: the Developer group (the debug screens) shows only when the switch is on; App version taps turn it on. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AccountTabTest {
    @get:Rule
    val rule = createComposeRule()

    private var opened = ""
    private val switched = mutableListOf<Boolean>()

    private val dev = DeveloperActions(
        onCheckApi = { "API OK" },
        onOpenSessionDebug = { opened = "session" },
        onOpenCameraTest = { opened = "camera" },
        onOpenStreamTest = { opened = "stream" },
    )

    private var logOuts = 0
    private var logOut: suspend () -> Unit = { logOuts++ }
    private val messages = mutableListOf<String>()
    private var deletes = 0
    private var deleteAccount: suspend () -> Boolean = { deletes++; true }
    private var streaming = false

    private fun show(developer: DeveloperActions?) = rule.setContent {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            AccountTab(
                user = null,
                resetDone = false,
                actions = AccountActions(
                    onLogOut = { logOut() },
                    onDeleteAccount = { deleteAccount() },
                    streaming = streaming,
                    onOpenEventLog = {},
                    onOpenBatteryHelp = {},
                    onShareEventLog = {},
                    onResetSettings = {},
                    onDeveloperTools = { switched += it },
                    developer = developer,
                ),
                onExport = { "" },
                onImport = { "" },
                onMessage = { messages += it },
            )
        }
    }

    private fun confirmButton() = rule.onNode(hasText("Log out") and hasClickAction() and hasAnyAncestor(isDialog()))

    /** SW-1186. */
    @Test
    fun theCrashReportSwitchIsSaved() {
        show(developer = null)
        val context = ApplicationProvider.getApplicationContext<Context>()
        rule.onNodeWithText("Send crash reports").performScrollTo().assertIsOn().performClick()
        rule.onNodeWithText("Send crash reports").assertIsOff()
        assertEquals(false, CrashReportSettings.isOn(context))
    }

    /** SWIRL-370: log out asks first; Cancel keeps the session. */
    @Test
    fun logOutAsksFirst() {
        show(developer = null)
        rule.onNodeWithText("Log out").performClick()
        rule.onNodeWithText("Your stream key and overlays are removed from this phone.").assertIsDisplayed()
        rule.onNodeWithText("Cancel").performClick()
        assertEquals(0, logOuts)
        rule.onNodeWithText("Log out").performClick()
        confirmButton().performClick()
        rule.waitForIdle()
        assertEquals(1, logOuts)
    }

    @Test
    fun logOutFailureShowsANoteInsteadOfCrashing() {
        logOut = { throw IllegalStateException("clearSession failed") }
        show(developer = null)
        rule.onNodeWithText("Log out").performClick()
        confirmButton().performClick()
        rule.waitForIdle()
        assertEquals(listOf("Could not log out. Try again."), messages)
        rule.onNodeWithText("Log out").assertIsDisplayed() // not stuck on "Logging out…"
    }

    private fun deleteButton() = rule.onNode(hasText("Delete everything") and hasClickAction() and hasAnyAncestor(isDialog()))

    /** SWIRL-429: delete asks first; Cancel deletes nothing. */
    @Test
    fun deleteAccountAsksFirst() {
        show(developer = null)
        rule.onNodeWithText("Delete account").performClick()
        rule.onNodeWithText("This cannot be undone.").assertExists()
        rule.onNodeWithText("•  Clips, clip folders and VODs").assertExists()
        rule.onNodeWithText("Cancel").performClick()
        assertEquals(0, deletes)
        rule.onNodeWithText("Delete account").performClick()
        deleteButton().performClick()
        rule.waitForIdle()
        assertEquals(1, deletes)
        assertEquals(emptyList<String>(), messages)
    }

    @Test
    fun deleteFailureShowsANote() {
        deleteAccount = { false }
        show(developer = null)
        rule.onNodeWithText("Delete account").performClick()
        deleteButton().performClick()
        rule.waitForIdle()
        assertEquals(listOf("Could not delete your account. Try again."), messages)
        rule.onNodeWithText("Delete account").assertIsDisplayed() // not stuck on "Deleting…"
    }

    @Test
    fun deleteThrowingShowsTheSameNote() {
        deleteAccount = { throw IllegalStateException("boom") }
        show(developer = null)
        rule.onNodeWithText("Delete account").performClick()
        deleteButton().performClick()
        rule.waitForIdle()
        assertEquals(listOf("Could not delete your account. Try again."), messages)
    }

    @Test
    fun deleteIsOffWhileStreaming() {
        streaming = true
        show(developer = null)
        rule.onNodeWithText("Delete account").performClick()
        rule.onNodeWithText("This cannot be undone.").assertDoesNotExist()
        assertEquals(0, deletes)
    }

    @Test
    fun sevenTapsOnTheVersionTurnTheSwitchOn() {
        show(developer = null)
        val version = rule.onNodeWithText("App version").performScrollTo()
        repeat(DevScreens.TAPS - 1) { version.performClick() }
        assertEquals(emptyList<Boolean>(), switched)
        version.performClick()
        assertEquals(listOf(true), switched)
    }

    @Test
    fun turnOffRowSavesTheSwitchOff() {
        show(dev)
        rule.onNodeWithText("Test crash").assertExists()
        rule.onNodeWithText("Turn off developer tools").performScrollTo().performClick()
        assertEquals(listOf(false), switched)
    }

    @Test
    fun debugBuildHasNoTurnOffRow() {
        show(DeveloperActions({ "" }, {}, {}, {}, canTurnOff = false))
        rule.onNodeWithText("Turn off developer tools").assertDoesNotExist()
    }

    @Test
    fun switchOffHasNoDeveloperGroup() {
        show(developer = null)
        rule.onNodeWithText("Share event log").performScrollTo().assertIsDisplayed()
        // SWIRL-127: export and import are in every build.
        rule.onNodeWithText("Export settings").assertExists()
        rule.onNodeWithText("Import settings").assertExists()
        for (text in listOf("DEVELOPER", "Check API", "Stream session (debug)", "Camera test", "Stream test")) {
            rule.onNodeWithText(text).assertDoesNotExist()
        }
    }

    @Test
    fun debugBuildShowsTheTestScreens() {
        show(dev)
        rule.onNodeWithText("DEVELOPER").assertExists()
        rule.onNodeWithText("Stream test").performScrollTo().performClick()
        assertEquals("stream", opened)
    }
}
