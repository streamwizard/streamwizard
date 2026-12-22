package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.pinch
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.text.TextLayoutResult
import com.streamwizard.irl.chat.ChatConnection
import com.streamwizard.irl.chat.ChatLine
import com.streamwizard.irl.chat.ChatLineKind
import com.streamwizard.irl.chat.ChatNotice
import com.streamwizard.irl.chat.ChatPart
import com.streamwizard.irl.chat.NoticeKind
import coil3.ImageLoader
import coil3.SingletonImageLoader
import coil3.Uri
import coil3.annotation.DelicateCoilApi
import coil3.fetch.Fetcher
import coil3.serviceLoaderEnabled
import com.streamwizard.irl.ui.theme.StreamWizardTheme
import kotlinx.coroutines.CompletableDeferred
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.performClick
import com.streamwizard.irl.chat.ChatSettings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** SWIRL-64, SWIRL-367: the chat panel scrolls, lets camera touches through only while locked, and does not announce every line. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w832dp-h384dp-land")
class LiveChatTest {
    @get:Rule val rule = createComposeRule()

    private val lines = listOf(
        ChatLine("1", ChatLineKind.MESSAGE, "u1", "Alice", 0x1E90FF, "hello"),
        ChatLine("2", ChatLineKind.EVENT, "u2", "Bob", null, "Bob followed", emptyList(), notice = ChatNotice(NoticeKind.FOLLOW, "Bob followed")),
    )

    private var cameraTouches = 0
    private val cameraPointers = mutableSetOf<PointerId>()
    private var cameraTaps = 0

    /** As on the live screen: the camera's gesture layer is a sibling under the panel, not its parent. */
    private fun overCamera(locked: Boolean, lines: List<ChatLine> = this.lines, connection: ChatConnection = ChatConnection.CONNECTED) = rule.setContent {
        StreamWizardTheme(darkTheme = true) {
            Box(Modifier.fillMaxSize()) {
                Box(
                    Modifier.fillMaxSize()
                        .pointerInput(Unit) { awaitPointerEventScope { while (true) { awaitPointerEvent().changes.forEach { cameraPointers += it.id }; cameraTouches++ } } }
                        .clickable { cameraTaps++ },
                )
                LiveChatPanel(lines, connection, locked)
            }
        }
    }

    private val chatList get() = rule.onNodeWithContentDescription("Chat messages")

    @Test
    fun `locked, a tap on the panel reaches the camera under it and TalkBack cannot act on it`() {
        overCamera(locked = true)
        chatList.assertHasNoClickAction().performTouchInput { click() }
        assertEquals(1, cameraTaps)
        assert(!chatList.fetchSemanticsNode().config.contains(SemanticsActions.ScrollBy)) { "locked list scrolls for TalkBack" }
        rule.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsActions.OnClick).and(hasAnyAncestor(hasContentDescription("Chat messages"))))
            .assertCountEquals(0)
    }

    @Test
    fun `locked, a pinch on the panel reaches the camera`() {
        overCamera(locked = true)
        chatList.performTouchInput { pinch(center - Offset(20f, 0f), center - Offset(60f, 0f), center + Offset(20f, 0f), center + Offset(60f, 0f)) }
        assertEquals("both fingers reached the camera", 2, cameraPointers.size)
    }

    @Test
    fun `locked, only the newest lines that fit are composed`() {
        overCamera(locked = true, lines = List(50) { ChatLine("m$it", ChatLineKind.MESSAGE, "u", "Alice", null, "message $it") })
        rule.onNodeWithText("Alice: message 49").assertExists()
        // The panel is a third of a 384 dp screen: far fewer than 30 one-line lines fit, the older ones are not there.
        rule.onAllNodesWithText("Alice: message 20").assertCountEquals(0)
        rule.onAllNodesWithText("Alice: message 0").assertCountEquals(0)
    }

    @Test
    fun `unlocked, a tap on the status hint does not reach the camera`() {
        overCamera(locked = false, connection = ChatConnection.CONNECTING)
        rule.onNodeWithText("Connecting to chat…").performTouchInput { click() }
        assertEquals("camera touched", 0, cameraTouches)
    }

    @Test
    fun `unlocked, a drag or a tap on the panel scrolls the chat only, never the camera`() {
        overCamera(locked = false, lines = List(50) { ChatLine("m$it", ChatLineKind.MESSAGE, "u", "Alice", null, "message $it") })
        chatList.performTouchInput { swipeDown() }
        rule.waitForIdle()
        rule.onNodeWithContentDescription("Jump to new messages").assertExists()
        chatList.performTouchInput { click() }
        assertEquals("camera touched", 0, cameraTouches)
    }

    @Test
    fun `unlocked, TalkBack scrolls the list and reads each line on its own, with nothing to click`() {
        overCamera(locked = false)
        chatList.assertHasNoClickAction()
        assertTrue(chatList.fetchSemanticsNode().config.contains(SemanticsActions.ScrollBy))
        rule.onNodeWithText("Alice: hello").assertHasNoClickAction()
        rule.onNodeWithText("➕ Follow  Bob followed").assertHasNoClickAction()
    }

    @Test
    fun `a long line shows in full, and a long name is not cut`() {
        val long = "word ".repeat(80).trim()
        val name = "xX_TheLongestUsernameEver_Xx"
        rule.setContent { StreamWizardTheme(darkTheme = true) { LiveChatPanel(listOf(ChatLine("1", ChatLineKind.MESSAGE, "u1", name, null, long)), ChatConnection.CONNECTED) } }
        val layout = mutableListOf<TextLayoutResult>()
        rule.onNodeWithText("$name: $long").performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layout) }
        assertFalse("cut with an ellipsis", layout.single().hasVisualOverflow)
    }

    @Test
    fun `connecting for more than 10 s says the chat is unavailable`() {
        rule.mainClock.autoAdvance = false
        rule.setContent { StreamWizardTheme(darkTheme = true) { LiveChatPanel(lines, ChatConnection.CONNECTING) } }
        rule.mainClock.advanceTimeBy(9_000)
        rule.onNodeWithText("Connecting to chat…").assertExists()
        rule.mainClock.advanceTimeBy(1_500)
        rule.onNodeWithText("Chat unavailable. Retrying…").assertExists()
    }

    @Test
    fun `connecting again after connected starts its own 10 s`() {
        rule.mainClock.autoAdvance = false
        val connection = mutableStateOf(ChatConnection.CONNECTING)
        rule.setContent { StreamWizardTheme(darkTheme = true) { LiveChatPanel(lines, connection.value) } }
        rule.mainClock.advanceTimeBy(9_000)
        connection.value = ChatConnection.CONNECTED
        Snapshot.sendApplyNotifications()
        rule.mainClock.advanceTimeBy(500)
        connection.value = ChatConnection.CONNECTING
        Snapshot.sendApplyNotifications()
        rule.mainClock.advanceTimeBy(9_000)
        rule.onNodeWithText("Connecting to chat…").assertExists()
        rule.mainClock.advanceTimeBy(1_500)
        rule.onNodeWithText("Chat unavailable. Retrying…").assertExists()
    }

    @Test
    fun `offline never says retrying`() {
        rule.mainClock.autoAdvance = false
        rule.setContent { StreamWizardTheme(darkTheme = true) { LiveChatPanel(lines, ChatConnection.OFFLINE) } }
        rule.mainClock.advanceTimeBy(15_000)
        rule.onNodeWithText("Chat offline: no network").assertExists()
        rule.onAllNodesWithText("Chat unavailable. Retrying…").assertCountEquals(0)
    }

    @Test
    fun `lines and the hint show, with no live region`() {
        rule.setContent { StreamWizardTheme(darkTheme = true) { LiveChatPanel(lines, ChatConnection.CONNECTING) } }
        rule.onNodeWithText("Alice: hello").assertExists()
        rule.onNodeWithText("➕ Follow  Bob followed").assertExists()
        rule.onNodeWithText("Connecting to chat…").assertExists()
        rule.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.LiveRegion)).assertCountEquals(0)
    }

    @Test
    fun `connected with no lines shows nothing`() {
        rule.setContent { StreamWizardTheme(darkTheme = true) { LiveChatPanel(emptyList(), ChatConnection.CONNECTED) } }
        rule.onAllNodesWithText("Connecting to chat…").assertCountEquals(0)
        rule.onAllNodesWithContentDescription("Chat messages").assertCountEquals(0)
    }

    @OptIn(DelicateCoilApi::class)
    // Legacy graphics lays out no inline content, so the image would never be measured or requested.
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    @Test
    fun `an emote reads as its name, and a failed image becomes the name as text`() {
        // No network in a unit test: the image loads until the test lets it fail.
        val offline = CompletableDeferred<Unit>()
        val failing = Fetcher.Factory<Uri> { _, _, _ -> Fetcher { offline.await(); error("offline") } }
        val loader = ImageLoader.Builder(RuntimeEnvironment.getApplication())
            .serviceLoaderEnabled(false)
            .components { add(failing) }
            .build()
        SingletonImageLoader.setUnsafe(loader)
        try {
            val kappa = ChatPart.Emote("Kappa", "https://static-cdn.jtvnw.net/emoticons/v2/25/static/dark/2.0")
            val line = ChatLine("1", ChatLineKind.MESSAGE, "u1", "Alice", null, "hi Kappa", listOf(ChatPart.Text("hi "), kappa))
            rule.setContent { StreamWizardTheme(darkTheme = true) { LiveChatPanel(listOf(line), ChatConnection.CONNECTED) } }
            val node = rule.onNodeWithText("Alice: hi Kappa")
            fun hasImage() = node.fetchSemanticsNode().config[SemanticsProperties.Text].any { t -> t.getStringAnnotations(0, t.length).isNotEmpty() }
            assertTrue("loading: an image in the text", hasImage())
            offline.complete(Unit)
            rule.waitUntil(5_000) { !hasImage() }
            node.assertExists()
        } finally {
            SingletonImageLoader.reset()
        }
    }

    @Test
    fun `the gear opens the chat settings, and is gone while locked (SWIRL-433)`() {
        var opened = 0
        var locked by mutableStateOf(false)
        rule.setContent { StreamWizardTheme(darkTheme = true) { LiveChatPanel(lines, ChatConnection.CONNECTED, locked, onOpenSettings = { opened++ }) } }
        rule.onNodeWithContentDescription("Chat settings").performClick()
        assertEquals(1, opened)
        locked = true
        rule.onNodeWithContentDescription("Chat settings").assertDoesNotExist()
    }

    @Test
    fun `the panel shows the lines the chat settings let through (SWIRL-433)`() {
        val bot = ChatLine("3", ChatLineKind.MESSAGE, "u3", "Nightbot", null, "socials here")
        var settings by mutableStateOf(ChatSettings())
        rule.setContent { StreamWizardTheme(darkTheme = true) { LiveChatPanel(lines + bot, ChatConnection.CONNECTED, settings = settings) } }
        rule.onNodeWithText("Nightbot: socials here").assertDoesNotExist()
        rule.onNodeWithText("➕ Follow  Bob followed").assertExists()
        settings = ChatSettings(hideBots = false, follows = false)
        rule.onNodeWithText("Nightbot: socials here").assertExists()
        rule.onNodeWithText("➕ Follow  Bob followed").assertDoesNotExist()
    }

    @Test
    fun `switched-off images are words, and switched-off tags are gone (SWIRL-433)`() {
        val line = ChatLine(
            "1", ChatLineKind.MESSAGE, "u1", "Alice", null, "catJam dance",
            listOf(ChatPart.Emote("catJam", "https://cdn.7tv.app/emote/01F6ME9FRG0005TFYTWP1H8R42/2x.webp"), ChatPart.Text(" "), ChatPart.Gif("dance", "https://media.giphy.com/media/3o7abKhOpu0NwenH3O/giphy.gif")),
            badges = listOf("https://static-cdn.jtvnw.net/badges/v1/3267646d-33f0-4b17-b3df-f923a41db1d0/2"),
            avatar = "https://static-cdn.jtvnw.net/user-default-pictures-uv/x-profile_image-70x70.png",
        )
        val off = ChatSettings(badges = false, avatars = false, gifs = false, thirdPartyEmotes = false)
        rule.setContent { StreamWizardTheme(darkTheme = true) { LiveChatPanel(listOf(line), ChatConnection.CONNECTED, settings = off) } }
        val text = rule.onNodeWithText("Alice: catJam dance").fetchSemanticsNode().config[SemanticsProperties.Text].single()
        assertTrue("no inline image", text.getStringAnnotations(0, text.length).isEmpty())
    }

    @Test
    fun `animated emotes off, the emotes are still images, not words (SWIRL-433)`() {
        val line = ChatLine(
            "1", ChatLineKind.MESSAGE, "u1", "Alice", null, "Kappa catJam",
            listOf(
                ChatPart.Emote("Kappa", "https://static-cdn.jtvnw.net/emoticons/v2/emotesv2_ab12/animated/dark/2.0"),
                ChatPart.Text(" "),
                ChatPart.Emote("catJam", "https://cdn.7tv.app/emote/01F6ME9FRG0005TFYTWP1H8R42/2x.webp"),
            ),
        )
        rule.setContent { StreamWizardTheme(darkTheme = true) { LiveChatPanel(listOf(line), ChatConnection.CONNECTED, settings = ChatSettings(animatedEmotes = false)) } }
        val text = rule.onNodeWithText("Alice: Kappa catJam").fetchSemanticsNode().config[SemanticsProperties.Text].single()
        assertEquals("two inline images", 2, text.getStringAnnotations(0, text.length).size)
    }

    @Test
    fun `a filter switch changes a paused list at once (SWIRL-433)`() {
        val many = List(60) { i ->
            if (i % 2 == 0) ChatLine("m$i", ChatLineKind.MESSAGE, "u", "Alice", null, "message $i")
            else ChatLine("f$i", ChatLineKind.EVENT, "u$i", "Bob$i", null, "Bob$i followed", emptyList(), notice = ChatNotice(NoticeKind.FOLLOW, "Bob$i followed"))
        }
        var settings by mutableStateOf(ChatSettings())
        rule.setContent { StreamWizardTheme(darkTheme = true) { LiveChatPanel(many, ChatConnection.CONNECTED, settings = settings) } }
        chatList.performTouchInput { swipeDown() }
        rule.waitForIdle()
        rule.onNodeWithContentDescription("Jump to new messages").assertExists()
        assertTrue("follows on screen", rule.onAllNodesWithText("followed", substring = true).fetchSemanticsNodes().isNotEmpty())
        settings = ChatSettings(follows = false)
        rule.waitForIdle()
        rule.onNodeWithContentDescription("Jump to new messages").assertExists()
        rule.onAllNodesWithText("followed", substring = true).assertCountEquals(0)
    }

    @Test
    fun `every line hidden by the settings, the panel and its gear stay (SWIRL-433)`() {
        rule.setContent { StreamWizardTheme(darkTheme = true) { LiveChatPanel(lines, ChatConnection.CONNECTED, settings = ChatSettings(extraBots = listOf("Alice", "Bob")), onOpenSettings = {}) } }
        rule.onNodeWithText("Chat settings hide every line").assertExists()
        rule.onNodeWithContentDescription("Chat settings").assertExists()
    }
}
