package com.streamwizard.irl.media.camera

import android.content.Context
import androidx.core.content.edit
import com.streamwizard.irl.media.gl.PipCorner
import com.streamwizard.irl.media.gl.PipLook
import com.streamwizard.irl.media.gl.PipShape
import com.streamwizard.irl.media.gl.PipSize
import com.streamwizard.irl.overlay.OverlayPlacement
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** SWIRL-347: PiP choices survive a restart and a settings reset clears them. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PipSettingsTest {
    private val context: Context = RuntimeEnvironment.getApplication()

    @Test
    fun `off, back big, bottom right, medium by default`() {
        assertEquals(PipSettings(false, false, PipLook.of(PipCorner.BOTTOM_RIGHT, PipSize.MEDIUM)), SharedPreferencesPipSettings(context).load())
        assertEquals(PipLook(), PipLook.of(PipCorner.BOTTOM_RIGHT, PipSize.MEDIUM))
    }

    @Test
    fun `a saved choice loads in a new store`() {
        val look = PipLook(OverlayPlacement(0.3f, 0.4f, 0.5f, cropLeft = 0.1f, opacity = 0.7f, rotation = 30f), PipShape.CIRCLE, 0xFF123456, 0.01f)
        val s = PipSettings(enabled = true, frontBig = true, look = look)
        SharedPreferencesPipSettings(context).save(s)
        assertEquals(s, SharedPreferencesPipSettings(context).load())
    }

    @Test
    fun `the camera settings save does not touch PiP, a reset clears it`() {
        val s = PipSettings(enabled = true, look = PipLook.of(PipCorner.TOP_RIGHT, PipSize.SMALL))
        SharedPreferencesPipSettings(context).save(s)
        SharedPreferencesCameraSettings(context).save(CameraSettings(volumeKeys = VolumeKeyAction.ZOOM))
        assertEquals(s, SharedPreferencesPipSettings(context).load())
        context.getSharedPreferences(SharedPreferencesCameraSettings.FILE_NAME, Context.MODE_PRIVATE).edit(commit = true) { clear() }
        assertEquals(PipSettings(), SharedPreferencesPipSettings(context).load())
    }

    @Test
    fun `an old corner and size load as the same place (SWIRL-514)`() {
        prefs().edit(commit = true) { putString("pip_corner", "top_left").putString("pip_size", "large") }
        assertEquals(PipLook.of(PipCorner.TOP_LEFT, PipSize.LARGE), SharedPreferencesPipSettings(context).load().look)
    }

    @Test
    fun `a broken look loads the old place, an unknown shape the default shape`() {
        prefs().edit(commit = true) { putString("pip_look", "{oops").putString("pip_corner", "top_right") }
        assertEquals(PipLook.of(PipCorner.TOP_RIGHT, PipSize.MEDIUM), SharedPreferencesPipSettings(context).load().look)
        prefs().edit(commit = true) { putString("pip_look", """{"shape":"STAR","border":4294967295}""") }
        assertEquals(PipLook(border = 0xFFFFFFFF), SharedPreferencesPipSettings(context).load().look)
    }

    private fun prefs() = context.getSharedPreferences(SharedPreferencesCameraSettings.FILE_NAME, Context.MODE_PRIVATE)

    @Test
    fun `SWIRL-515 an old look without corners loads with the shape's radius, a set one round-trips`() {
        val old = SharedPreferencesPipSettings.decodeLook("""{"shape":"ROUNDED_SQUARE","border":4294967295}""")!!
        assertEquals(null, old.cornerRadius)
        assertEquals(PipShape.ROUNDED_SQUARE.radius, old.radius, 1e-6f)
        val set = PipLook(shape = PipShape.ROUNDED, cornerRadius = 0.3f)
        SharedPreferencesPipSettings(context).save(PipSettings(look = set))
        assertEquals(set, SharedPreferencesPipSettings(context).load().look)
    }

    @Test
    fun `SWIRL-515 recent colours newest first, no duplicates, at most 5`() {
        var s = PipSettings()
        for (c in listOf(1L, 2L, 3L, 2L, 4L, 5L, 6L)) s = s.withRecentColour(0xFF000000 + c)
        assertEquals(listOf(6L, 5L, 4L, 2L, 3L).map { 0xFF000000 + it }, s.recentColours)
    }

    @Test
    fun `SWIRL-515 recent colours round-trip, an old save has none, broken ones are left out`() {
        prefs().edit(commit = true) { putString("pip_look", "{}") }
        assertEquals(emptyList<Long>(), SharedPreferencesPipSettings(context).load().recentColours)
        val s = PipSettings(recentColours = listOf(0xFF7F3FD6, 0xFF000000, 0xFFFFFFFF))
        SharedPreferencesPipSettings(context).save(s)
        assertEquals(s, SharedPreferencesPipSettings(context).load())
        assertEquals(listOf(0xFF00FF00), SharedPreferencesPipSettings.decodeColours("zz,ff00ff00,1ffffffff,"))
    }
}
