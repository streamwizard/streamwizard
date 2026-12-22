package com.streamwizard.irl.overlay

import android.content.Context
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** SWIRL-62: the overlay list survives a restart; at most three shown. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class OverlayPrefsTest {
    private val context: Context = RuntimeEnvironment.getApplication()

    private fun overlay(id: String, shown: Boolean = false, kind: OverlayKind = OverlayKind.CUSTOM) =
        Overlay(id, kind, "Overlay $id", "https://o.example/$id?token=secret", 1920, 1080, shown)

    @Test
    fun `in-memory round trip keeps every field`() {
        val list = listOf(overlay("a", shown = true, kind = OverlayKind.STREAMWIZARD), overlay("b").copy(width = 1280, height = 720))
        val prefs = OverlayPrefs.inMemory()
        prefs.update { list }
        assertEquals(list, prefs.state.value)
        assertEquals(list, OverlayPrefs.decode(OverlayPrefs.encode(list)))
        assertEquals(list, OverlayPrefs.inMemory(list).state.value)
    }

    @Test
    fun `a change is written to the prefs file and a new store loads it`() {
        val list = listOf(overlay("a", shown = true), overlay("b"))
        OverlayPrefs.sharedPreferences(context).update { list }
        val stored = context.getSharedPreferences(OverlayPrefs.FILE, Context.MODE_PRIVATE).getString(OverlayPrefs.KEY_LIST, null)
        assertEquals(list, OverlayPrefs.decode(stored))
        assertEquals(list, OverlayPrefs.sharedPreferences(context).state.value)
    }

    @Test
    fun `broken or missing JSON is an empty list`() {
        assertEquals(emptyList<Overlay>(), OverlayPrefs.decode(null))
        assertEquals(emptyList<Overlay>(), OverlayPrefs.decode("{not json"))
    }

    @Test
    fun `any number of overlays can be switched on`() {
        val list = (1..6).map { overlay("o$it", it <= 5) }
        assertEquals(List(6) { true }, list.withShown("o6", true).map { it.showOnPhone })
    }

    @Test
    fun `switching on one that is already on, or off, always works`() {
        val three = listOf(overlay("a", true), overlay("b", true), overlay("c", true))
        assertEquals(three, three.withShown("a", true))
        assertFalse(three.withShown("b", false)[1].showOnPhone)
    }

    @Test
    fun `saved JSON from before SWIRL-358 decodes with inStream off`() {
        val old = """[{"id":"a","kind":"CUSTOM","name":"A","url":"https://o.example/a","width":1280,"height":720,"showOnPhone":true}]"""
        val list = OverlayPrefs.decode(old)
        assertEquals(1, list.size)
        assertFalse(list[0].inStream)
        assertEquals(true, list[0].showOnPhone)
    }

    @Test
    fun `several overlays in the stream, in list order`() {
        val list = listOf(overlay("a", true), overlay("b", true), overlay("c", true))
        val ac = list.withInStream("c", true).withInStream("a", true)
        assertEquals(listOf(true, false, true), ac.map { it.inStream })
        assertEquals(listOf("a", "c"), ac.streamOverlays().map { it.id })
        // Switching one off leaves the others alone.
        assertEquals(listOf(false, false, true), ac.withInStream("a", false).map { it.inStream })
        assertEquals(ac, ac.withInStream("b", false))
    }

    @Test
    fun `switching an overlay off takes it out of the stream`() {
        val list = listOf(overlay("a", true), overlay("b", true)).withInStream("a", true)
        val off = list.withShown("a", false)
        assertFalse(off[0].inStream)
        assertEquals(emptyList<Overlay>(), off.streamOverlays())
    }

    @Test
    fun `the phone layer leaves out the stream overlays and the switched-off ones`() {
        val list = listOf(overlay("a", true), overlay("b", true), overlay("c"), overlay("d", true)).withInStream("b", true)
        assertEquals(listOf("a", "d"), list.phoneLayer().map { it.id })
        // An overlay marked for the stream but switched off is neither in the stream nor on the phone.
        val marked = listOf(overlay("e").copy(inStream = true))
        assertEquals(emptyList<Overlay>(), marked.streamOverlays())
        assertEquals(emptyList<Overlay>(), marked.phoneLayer())
    }

    @Test
    fun `JSON saved before SWIRL-359 loads with full volume, not muted`() {
        val old = """[{"id":"a","kind":"CUSTOM","name":"A","url":"https://o.example/a","width":1920,"height":1080,"showOnPhone":true}]"""
        val a = OverlayPrefs.decode(old).single()
        assertEquals(1f, a.volume)
        assertFalse(a.muted)
        val changed = listOf(a.copy(volume = 0.35f, muted = true))
        assertEquals(changed, OverlayPrefs.decode(OverlayPrefs.encode(changed)))
    }

    @Test
    fun `volume is clamped and mute set, only on the named overlay`() {
        val list = listOf(overlay("a"), overlay("b"))
        assertEquals(listOf(0f, 1f), list.withVolume("a", -0.5f).map { it.volume })
        assertEquals(listOf(1f, 1f), list.withVolume("a", 7f).map { it.volume })
        assertEquals(listOf(1f, 0.35f), list.withVolume("b", 0.35f).map { it.volume })
        assertEquals(listOf(false, true), list.withMuted("b", true).map { it.muted })
        assertEquals(list, list.withMuted("zzz", true).withVolume("zzz", 0f))
    }

    @Test
    fun `JSON saved before SWIRL-363 loads as stream only at full stream volume, and both round-trip`() {
        val old = """[{"id":"a","kind":"CUSTOM","name":"A","url":"https://o.example/a","width":1920,"height":1080,"showOnPhone":true,"volume":0.5,"muted":true}]"""
        val a = OverlayPrefs.decode(old).single()
        assertEquals(OverlaySoundMode.STREAM_ONLY, a.soundMode)
        assertEquals(1f, a.streamVolume)
        assertEquals(0.5f, a.volume)
        val changed = listOf(a.copy(soundMode = OverlaySoundMode.BOTH, streamVolume = 0.4f), a.copy(id = "b", soundMode = OverlaySoundMode.MIC_ONLY))
        assertEquals(changed, OverlayPrefs.decode(OverlayPrefs.encode(changed)))
    }

    @Test
    fun `JSON saved before SWIRL-387 loads with location off, the switch sets only the named overlay and round-trips`() {
        val old = """[{"id":"a","kind":"CUSTOM","name":"A","url":"https://o.example/a","width":1920,"height":1080,"showOnPhone":true},{"id":"b","kind":"CUSTOM","name":"B","url":"https://o.example/b","width":1920,"height":1080}]"""
        val list = OverlayPrefs.decode(old)
        assertEquals(listOf(false, false), list.map { it.shareLocation })
        val on = list.withShareLocation("b", true)
        assertEquals(listOf(false, true), on.map { it.shareLocation })
        assertEquals(on, OverlayPrefs.decode(OverlayPrefs.encode(on)))
        assertEquals(list, on.withShareLocation("b", false))
        assertEquals(list, list.withShareLocation("zzz", true))
    }

    @Test
    fun `an unknown sound mode from a newer app loads as stream only, the list is kept`() {
        val newer = """[{"id":"a","kind":"CUSTOM","name":"A","url":"https://o.example/a","width":1920,"height":1080,"showOnPhone":true,"soundMode":"FUTURE"},{"id":"b","kind":"CUSTOM","name":"B","url":"https://o.example/b","width":1280,"height":720,"soundMode":"BOTH"}]"""
        assertEquals(listOf(OverlaySoundMode.STREAM_ONLY, OverlaySoundMode.BOTH), OverlayPrefs.decode(newer).map { it.soundMode })
    }

    @Test
    fun `stream volume is clamped and the mode set, only on the named overlay`() {
        val list = listOf(overlay("a"), overlay("b"))
        assertEquals(listOf(0f, 1f), list.withStreamVolume("a", -1f).map { it.streamVolume })
        assertEquals(listOf(1f, 1f), list.withStreamVolume("b", 3f).map { it.streamVolume })
        assertEquals(listOf(0.25f, 1f), list.withStreamVolume("a", 0.25f).map { it.streamVolume })
        assertEquals(listOf(OverlaySoundMode.STREAM_ONLY, OverlaySoundMode.MIC_ONLY), list.withSoundMode("b", OverlaySoundMode.MIC_ONLY).map { it.soundMode })
        assertEquals(list, list.withSoundMode("zzz", OverlaySoundMode.BOTH).withStreamVolume("zzz", 0f))
    }

    @Test
    fun `toString leaves the url out`() {
        assertFalse(overlay("a").toString().contains("secret"))
        assertFalse(OverlayScene("1", "n", "slug-secret", 1, 1).toString().contains("slug-secret"))
    }
}
