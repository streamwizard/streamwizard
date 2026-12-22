package com.streamwizard.irl.ui.screens.settings

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.streamwizard.irl.net.IngestKey
import com.streamwizard.irl.net.KeysResult
import com.streamwizard.irl.settings.IngestKeyText
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-400: the Network tab's Ingest key group for no key, one key and several. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class IngestKeyGroupTest {
    @get:Rule
    val rule = createComposeRule()

    private val picks = mutableListOf<String>()

    private fun show(keys: KeysResult?, keyId: String? = null) = rule.setContent {
        StreamWizardTheme(darkTheme = true) {
            SettingsTabColumn(streamRunning = false) {
                NetworkTab(SettingsState(keys = keys, keyId = keyId), { _, _ -> }, {}, {}, {}, {}, { picks += it })
            }
        }
    }

    @Test
    fun noKeySaysWhereToMakeOne() {
        show(KeysResult.Success(emptyList()))
        rule.onNodeWithText(IngestKeyText.NO_KEY).assertExists()
    }

    @Test
    fun oneKeyIsAReadOnlyRow() {
        show(KeysResult.Success(listOf(IngestKey("k-1", "Main"))))
        rule.onNodeWithText("Main").assertExists()
        rule.onNodeWithText(IngestKeyText.PICK_KEY).assertDoesNotExist()
    }

    @Test
    fun severalKeysAskForAPickAndSaveTheId() {
        show(KeysResult.Success(listOf(IngestKey("k-1", "Main"), IngestKey("k-2", "Backup"))), keyId = "gone")
        rule.onNodeWithText(IngestKeyText.PICK_KEY).assertExists()
        rule.onNodeWithText("Backup").performClick()
        assertEquals(listOf("k-2"), picks)
    }
}
