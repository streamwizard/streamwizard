package com.streamwizard.irl.ui.screens.settings

import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayKind
import com.streamwizard.irl.overlay.OverlayPrefs
import com.streamwizard.irl.overlay.OverlayScene
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

/** SWIRL-370: the Overlays tab says what it did (snackbar), Undo puts a removed overlay back, a scene is added once. */
@OptIn(ExperimentalCoroutinesApi::class)
class OverlayEditorFeedbackTest {
    private val got = mutableListOf<SettingsMessage>()
    private val texts get() = got.map { it.text }

    private fun overlay(id: String, shown: Boolean = false, inStream: Boolean = false) =
        Overlay(id, OverlayKind.CUSTOM, "O$id", "https://alerts.example.com/$id", 1920, 1080, showOnPhone = shown, inStream = inStream)

    private fun TestScope.editor(vararg initial: Overlay): Pair<OverlayEditor, OverlayPrefs> {
        val prefs = OverlayPrefs.inMemory(initial.toList())
        val editor = OverlayEditor(prefs, { emptyList() }, backgroundScope, "https://overlay.example", debug = false)
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { editor.messages.flow.toList(got) }
        return editor to prefs
    }

    private fun undoLast() = got.last().action!!.invoke()

    @Test
    fun `remove says so and Undo puts it back at its place with its switches`() = runTest {
        val (editor, prefs) = editor(overlay("a"), overlay("b", shown = true, inStream = true), overlay("c"))
        editor.remove("b")
        assertEquals(listOf("a", "c"), prefs.state.value.map { it.id })
        assertEquals("Removed Ob", got.last().text)
        assertEquals("Undo", got.last().actionLabel)
        undoLast()
        assertEquals(listOf(overlay("a"), overlay("b", shown = true, inStream = true), overlay("c")), prefs.state.value)
        undoLast() // a second tap does not add it twice
        assertEquals(3, prefs.state.value.size)
    }

    @Test
    fun `Undo does not duplicate a scene that was added again after the remove`() = runTest {
        val (editor, prefs) = editor()
        val scene = OverlayScene("s", "Main", "main", 1920, 1080)
        editor.addScene(scene)
        editor.remove(prefs.state.value.single().id)
        val undo = got.last().action!!
        editor.addScene(scene)
        undo()
        assertEquals(1, prefs.state.value.size)
    }

    @Test
    fun `add switches it on, however many are on already`() = runTest {
        val (editor, prefs) = editor(overlay("a", shown = true), overlay("b", shown = true), overlay("c", shown = true))
        editor.addScene(OverlayScene("s", "Main", "main", 1280, 720))
        editor.addCustom(" Alerts ", "https://alerts.example.com/x", 1920, 1080)
        assertEquals(listOf("Added Main.", "Added Alerts."), texts)
        assertEquals(List(5) { true }, prefs.state.value.map { it.showOnPhone })
    }

    @Test
    fun `a scene already in the list is not added again`() = runTest {
        val (editor, prefs) = editor()
        val scene = OverlayScene("s", "Main", "main", 1280, 720)
        editor.addScene(scene)
        editor.addScene(scene.copy(id = "other-id"))
        assertEquals(1, prefs.state.value.size)
        assertEquals("Main is already in the list.", texts.last())
        assertEquals(prefs.state.value.single().url, editor.sceneUrl(scene))
    }

    @Test
    fun `sending another overlay with the stream keeps the first one in`() = runTest {
        val (editor, prefs) = editor(overlay("a", shown = true, inStream = true), overlay("b", shown = true))
        editor.setInStream("b", true)
        assertEquals(listOf(true, true), prefs.state.value.map { it.inStream })
        assertEquals(emptyList<String>(), texts)
    }

    @Test
    fun `Undo puts it back with its switches, whatever else is on or in the stream`() = runTest {
        val (editor, prefs) = editor(overlay("a", shown = true, inStream = true), overlay("b", shown = true), overlay("c", shown = true))
        editor.remove("a")
        editor.setInStream("b", true)
        editor.addCustom("D", "https://alerts.example.com/d", 1920, 1080)
        got.first().action!!.invoke()
        assertEquals(listOf(true to true, true to true, true to false, true to false), prefs.state.value.map { it.showOnPhone to it.inStream })
    }

    @Test
    fun `switching off the stream overlay says it is no longer sent`() = runTest {
        val (editor, prefs) = editor(overlay("a", shown = true, inStream = true), overlay("b", shown = true))
        editor.setShown("b", false)
        assertEquals(emptyList<String>(), texts)
        editor.setShown("a", false)
        assertEquals(listOf("Oa is no longer sent with the stream."), texts)
        assertEquals(false, prefs.state.value.first().inStream)
    }

    @Test
    fun `a StreamWizard overlay's subtitle has no host, a custom one only its host`() {
        val sw = Overlay("1", OverlayKind.STREAMWIZARD, "Main", "https://overlay.example/secret-slug", 1920, 1080)
        assertEquals("StreamWizard scene · 1920×1080", overlaySubtitle(sw))
        assertEquals("Custom URL · alerts.example.com · 1920×1080", overlaySubtitle(overlay("x")))
    }
}
