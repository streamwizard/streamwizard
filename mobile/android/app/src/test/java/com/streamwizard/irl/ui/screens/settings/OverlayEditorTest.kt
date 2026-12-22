package com.streamwizard.irl.ui.screens.settings

import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayKind
import com.streamwizard.irl.overlay.OverlayPrefs
import com.streamwizard.irl.overlay.OverlayScene
import com.streamwizard.irl.overlay.withMuted
import com.streamwizard.irl.overlay.withVolume
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-62: the Overlays tab's add, switch and scene loading. */
class OverlayEditorTest {
    private val prefs = OverlayPrefs.inMemory()
    private val scene = OverlayScene("s1", "Main", "main-0123456789abcdef", 1280, 720)

    @Test
    fun `a scene becomes a StreamWizard overlay at base slash slug, its size, shown`() = runTest {
        val editor = OverlayEditor(prefs, { emptyList() }, this, "https://overlay.example", debug = false)
        editor.addScene(scene)
        val o = prefs.state.value.single()
        assertEquals(OverlayKind.STREAMWIZARD, o.kind)
        assertEquals("https://overlay.example/main-0123456789abcdef", o.url)
        assertEquals(1280 to 720, o.width to o.height)
        assertEquals(true, o.showOnPhone)
    }

    @Test
    fun `a custom url must be https and sized, a fourth is added switched on`() = runTest {
        val editor = OverlayEditor(prefs, { emptyList() }, this, "https://overlay.example", debug = false)
        assertNotNull(editor.addCustom("A", "http://alerts.example.com", 1920, 1080))
        assertNotNull(editor.addCustom("A", "https://alerts.example.com", null, 1080))
        assertNotNull(editor.addCustom("A", "https://alerts.example.com", 0, 1080))
        repeat(4) { assertNull(editor.addCustom(" A$it ", " https://alerts.example.com/w?t=$it ", 1920, 1080)) }
        val list = prefs.state.value
        assertEquals(listOf(true, true, true, true), list.map { it.showOnPhone })
        assertEquals("A0", list[0].name)
        assertEquals("https://alerts.example.com/w?t=0", list[0].url)
    }

    @Test
    fun `switching and removing keep the others' volume and mute`() = runTest {
        val editor = OverlayEditor(prefs, { emptyList() }, this, "https://overlay.example", debug = false)
        repeat(2) { editor.addScene(scene.copy(slug = "s$it")) }
        val (a, b) = prefs.state.value
        prefs.update { it.withVolume(a.id, 0.4f).withMuted(a.id, true).withVolume(b.id, 0.2f) }
        editor.setShown(a.id, false)
        editor.remove(b.id)
        val kept = prefs.state.value.single()
        assertEquals(0.4f to true, kept.volume to kept.muted)
    }

    @Test
    fun `the load warning shows from two overlays on (SWIRL-464)`() {
        fun on(n: Int) = List(n) { Overlay("$it", OverlayKind.CUSTOM, "O", "https://o.example/$it", 1920, 1080, showOnPhone = true) }
        assertNull(overlayLoadWarning(on(1) + on(2).map { it.copy(id = "off$it", showOnPhone = false) }))
        assertEquals("2 overlays on. Each one adds load, heat and battery use on the phone.", overlayLoadWarning(on(2)))
        assertEquals("7 overlays on. Each one adds load, heat and battery use on the phone.", overlayLoadWarning(on(7)))
    }

    @Test
    fun `scenes load, a failure shows Failed, retry loads again`() = runTest(UnconfinedTestDispatcher()) {
        var fail = true
        val gate = CompletableDeferred<Unit>()
        val editor = OverlayEditor(prefs, { gate.await(); if (fail) error("offline") else listOf(scene) }, this, "https://o", debug = false)
        editor.reloadScenes()
        assertEquals(ScenesState.Loading, editor.scenes.value)
        gate.complete(Unit)
        assertEquals(ScenesState.Failed, editor.scenes.value)
        fail = false
        editor.reloadScenes()
        assertEquals(ScenesState.Loaded(listOf(scene)), editor.scenes.value)
    }
}
