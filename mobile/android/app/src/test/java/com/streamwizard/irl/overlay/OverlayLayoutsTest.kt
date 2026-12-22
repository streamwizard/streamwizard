package com.streamwizard.irl.overlay

import android.content.Context
import com.streamwizard.irl.media.gl.PipLook
import com.streamwizard.irl.media.gl.PipShape
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** SWIRL-65: saved overlay layouts. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class OverlayLayoutsTest {
    private val context: Context = RuntimeEnvironment.getApplication()

    private fun overlay(id: String, shown: Boolean = false, inStream: Boolean = false) =
        Overlay(id, OverlayKind.CUSTOM, "Overlay $id", "https://o.example/$id?token=secret", 1920, 1080, shown, inStream = inStream)

    private val prefs = OverlayPrefs.inMemory(listOf(overlay("a", shown = true, inStream = true), overlay("b", shown = true), overlay("c")))
    private val layouts = OverlayLayouts.inMemory(prefs)

    private fun shown() = prefs.state.value.filter { it.showOnPhone }.map { it.id }

    @Test
    fun `first load makes Layout 1 from the current list`() {
        val l = layouts.state.value
        assertEquals(listOf("Layout 1"), l.list.map { it.name })
        assertEquals(l.list.single().id, l.activeId)
        assertEquals(layoutEntries(prefs.state.value), l.active.entries)
        assertTrue(l.active.entries.getValue("a").inStream)
    }

    @Test
    fun `a new layout starts empty, switching back brings the old set with its changes`() {
        val first = layouts.state.value.activeId
        // Auto-save: a change in the active layout needs no save button.
        prefs.update { it.withPlacement("b", OverlayPlacement(0.2f, 0.2f, 0.5f)).withShown("c", true) }
        val second = layouts.create()
        assertEquals("Layout 2", layouts.state.value.active.name)
        assertEquals(emptyList<String>(), shown())
        prefs.update { it.withShown("c", true).withPlacement("c", OverlayPlacement(0.9f, 0.9f, 0.2f)) }
        layouts.switchTo(first)
        assertEquals(listOf("a", "b", "c"), shown())
        assertTrue(prefs.state.value.first { it.id == "a" }.inStream)
        assertEquals(OverlayPlacement(0.2f, 0.2f, 0.5f), prefs.state.value.first { it.id == "b" }.placement)
        layouts.switchTo(second)
        assertEquals(listOf("c"), shown())
        assertEquals(OverlayPlacement(0.9f, 0.9f, 0.2f), prefs.state.value.first { it.id == "c" }.placement)
    }

    @Test
    fun `duplicate copies the active one and keeps the list, rename ignores blanks`() {
        val before = prefs.state.value
        layouts.duplicate()
        val l = layouts.state.value
        assertEquals(listOf("Layout 1", "Layout 1 copy"), l.list.map { it.name })
        assertEquals(l.list[1].id, l.activeId)
        assertEquals(before, prefs.state.value)
        assertEquals(l.list[0].entries, l.list[1].entries)
        layouts.rename(l.activeId, "  Bike  ")
        layouts.rename(l.activeId, "   ")
        assertEquals("Bike", layouts.state.value.active.name)
        layouts.rename(l.activeId, "x".repeat(99))
        assertEquals(OverlayLayouts.MAX_NAME, layouts.state.value.active.name.length)
    }

    @Test
    fun `the last layout is never deleted, the active one hands over first`() {
        val first = layouts.state.value.activeId
        assertFalse(layouts.delete(first))
        val second = layouts.create()
        assertTrue(layouts.delete(second))
        assertEquals(listOf(first), layouts.state.value.list.map { it.id })
        assertEquals(first, layouts.state.value.activeId)
        // The first layout's overlays are back on.
        assertEquals(listOf("a", "b"), shown())
        assertFalse(layouts.delete("zzz"))
    }

    @Test
    fun `a removed overlay leaves every layout`() {
        val first = layouts.state.value.activeId
        layouts.duplicate()
        layouts.switchTo(first)
        prefs.update { list -> list.filterNot { it.id == "b" } }
        layouts.create()
        assertTrue(layouts.state.value.list.none { "b" in it.entries })
    }

    @Test
    fun `sign-out resets to one empty Layout 1, on disk too`() {
        context.getSharedPreferences(OverlayPrefs.FILE, Context.MODE_PRIVATE).edit().clear().commit()
        val p = OverlayPrefs.sharedPreferences(context)
        p.update { listOf(overlay("a", shown = true)) }
        val l = OverlayLayouts.sharedPreferences(context, p)
        l.create()
        l.rename(l.state.value.activeId, "Walking")
        forgetOverlays(p, resetLayouts = l::reset, clearWebData = {})
        val fresh = l.state.value
        assertEquals(listOf("Layout 1"), fresh.list.map { it.name })
        assertEquals(emptyMap<String, LayoutEntry>(), fresh.active.entries)
        assertEquals(fresh, OverlayLayouts.sharedPreferences(context, OverlayPrefs.sharedPreferences(context)).state.value)
    }

    @Test
    fun `a switch writes the list and the layout in use in one write`() {
        val writes = mutableListOf<Pair<String, List<String>?>>()
        val l = OverlayLayouts(prefs, { null }, { s, list -> writes += s.active.name to list?.filter { it.showOnPhone }?.map { it.id } })
        val first = l.state.value.activeId
        writes.clear()
        l.create()
        l.switchTo(first)
        l.delete(l.state.value.list.last().id)
        assertEquals(listOf("Layout 2" to emptyList<String>(), "Layout 1" to listOf("a", "b"), "Layout 1" to null), writes)
    }

    @Test
    fun `next name takes the lowest free number`() {
        assertEquals("Layout 1", OverlayLayouts.nextName(emptyList()))
        assertEquals("Layout 2", OverlayLayouts.nextName(listOf(Layout("x", "Layout 1"), Layout("y", "Layout 3"))))
    }

    @Test
    fun `saved in the overlays file, a new store loads them, old files without layouts get one`() {
        context.getSharedPreferences(OverlayPrefs.FILE, Context.MODE_PRIVATE).edit().clear().commit()
        val p = OverlayPrefs.sharedPreferences(context)
        p.update { listOf(overlay("a", shown = true)) }
        val l = OverlayLayouts.sharedPreferences(context, p)
        assertEquals(listOf("Layout 1"), l.state.value.list.map { it.name })
        l.create()
        l.rename(l.state.value.activeId, "Walking")
        val reloaded = OverlayPrefs.sharedPreferences(context)
        val again = OverlayLayouts.sharedPreferences(context, reloaded)
        assertEquals(l.state.value, again.state.value)
        // The new layout's list (all off) was written with it.
        assertEquals(p.state.value, reloaded.state.value)
        assertFalse(reloaded.state.value.single().showOnPhone)
        assertEquals("Walking", again.state.value.active.name)
        val raw = context.getSharedPreferences(OverlayPrefs.FILE, Context.MODE_PRIVATE).getString(OverlayLayouts.KEY_LAYOUTS, null)
        assertFalse(raw!!.contains("o.example"))
    }

    @Test
    fun `broken saved layouts or an unknown active id still load`() {
        assertEquals(null, OverlayLayouts.decode("{broken", "x"))
        var saved: Layouts? = Layouts(listOf(Layout("x", "One"), Layout("y", "Two")), "gone")
        val l = OverlayLayouts(prefs, { saved }, { s, _ -> saved = s })
        assertEquals("x", l.state.value.activeId)
        assertNotEquals(null, saved)
    }

    @Test
    fun `each layout keeps its own PiP look, an old layout keeps the one in use (SWIRL-514)`() {
        var pip = PipLook()
        val l = OverlayLayouts.inMemory(prefs, pipNow = { pip }, pipApply = { pip = it })
        val first = l.state.value.activeId
        val round = PipLook(OverlayPlacement(0.2f, 0.3f, 0.25f), PipShape.CIRCLE, 0xFFFAFAFA)
        pip = round
        val second = l.create()
        // A new layout has none yet: the look in use stays.
        assertEquals(round, pip)
        val square = PipLook(OverlayPlacement(0.7f, 0.7f, 0.4f))
        pip = square
        l.switchTo(first)
        assertEquals(round, pip)
        assertEquals(round, l.state.value.list.first { it.id == first }.pip)
        l.switchTo(second)
        assertEquals(square, pip)
        l.duplicate()
        assertEquals(square, l.state.value.active.pip)
    }

    @Test
    fun `a layout's PiP look survives a save and load`() {
        val look = PipLook(OverlayPlacement(0.2f, 0.3f, 0.25f, rotation = 45f), PipShape.ROUNDED_SQUARE, 0xFF9E7AFF, 0.01f)
        val text = OverlayLayouts.encode(listOf(Layout("x", "Bike", pip = look), Layout("y", "Walk")))
        val back = OverlayLayouts.decode(text, "x")!!
        assertEquals(look, back.list[0].pip)
        assertEquals(null, back.list[1].pip)
    }
}
