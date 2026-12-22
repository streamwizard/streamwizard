package com.streamwizard.irl.stream

import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HeadsetMuteKeyTest {

    @Test
    fun `the hook and play-pause toggle, play unmutes, pause mutes`() {
        val down = KeyEvent.ACTION_DOWN
        assertEquals(true, headsetKeyMute(KeyEvent.KEYCODE_HEADSETHOOK, down, 0, muted = false))
        assertEquals(false, headsetKeyMute(KeyEvent.KEYCODE_HEADSETHOOK, down, 0, muted = true))
        assertEquals(true, headsetKeyMute(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, down, 0, muted = false))
        assertEquals(false, headsetKeyMute(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, down, 0, muted = true))
        assertEquals(false, headsetKeyMute(KeyEvent.KEYCODE_MEDIA_PLAY, down, 0, muted = true))
        assertEquals(false, headsetKeyMute(KeyEvent.KEYCODE_MEDIA_PLAY, down, 0, muted = false))
        assertEquals(true, headsetKeyMute(KeyEvent.KEYCODE_MEDIA_PAUSE, down, 0, muted = false))
    }

    @Test
    fun `key-up, repeats and other keys do nothing`() {
        assertNull("one press toggles once", headsetKeyMute(KeyEvent.KEYCODE_HEADSETHOOK, KeyEvent.ACTION_UP, 0, muted = false))
        assertNull(headsetKeyMute(KeyEvent.KEYCODE_HEADSETHOOK, KeyEvent.ACTION_DOWN, 1, muted = false))
        assertNull(headsetKeyMute(KeyEvent.KEYCODE_MEDIA_NEXT, KeyEvent.ACTION_DOWN, 0, muted = false))
        assertNull(headsetKeyMute(KeyEvent.KEYCODE_VOLUME_DOWN, KeyEvent.ACTION_DOWN, 0, muted = false))
    }
}
