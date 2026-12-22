package com.streamwizard.irl.media.audio

import android.media.AudioDeviceInfo
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-359: which outputs count as earbuds (the overlay mixer's speaker warning, SWIRL-363). */
class EarbudsOutputTest {
    @Test
    fun `headsets, headphones, Bluetooth and hearing aids count as earbuds`() {
        for (type in listOf(
            AudioDeviceInfo.TYPE_WIRED_HEADSET,
            AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
            AudioDeviceInfo.TYPE_USB_HEADSET,
            AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
            AudioDeviceInfo.TYPE_BLE_HEADSET,
            AudioDeviceInfo.TYPE_HEARING_AID,
        )) assertTrue("type $type", isEarbudsOutput(type))
    }

    @Test
    fun `speakers and other outputs do not`() {
        for (type in listOf(
            AudioDeviceInfo.TYPE_BUILTIN_SPEAKER,
            AudioDeviceInfo.TYPE_BUILTIN_EARPIECE,
            AudioDeviceInfo.TYPE_HDMI,
            AudioDeviceInfo.TYPE_USB_DEVICE,
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
        )) assertFalse("type $type", isEarbudsOutput(type))
    }

    @Test
    fun `media counts as on earbuds only when every routed device is earbuds`() {
        assertTrue(earbudsRouted(listOf(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP)))
        assertTrue(earbudsRouted(listOf(AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_BLE_HEADSET)))
        // Buds connected but media switched to the phone, or played on both.
        assertFalse(earbudsRouted(listOf(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)))
        assertFalse(earbudsRouted(listOf(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)))
        assertFalse(earbudsRouted(emptyList()))
    }

    @Test
    fun `becoming noisy holds earbuds off for the hold, then the route counts again`() {
        assertTrue(earbudsAfterNoisy(routed = true, noisyAtMs = null, nowMs = 5))
        assertFalse(earbudsAfterNoisy(routed = true, noisyAtMs = 1_000, nowMs = 1_000 + NOISY_HOLD_MS - 1))
        assertTrue(earbudsAfterNoisy(routed = true, noisyAtMs = 1_000, nowMs = 1_000 + NOISY_HOLD_MS))
        assertFalse(earbudsAfterNoisy(routed = false, noisyAtMs = 1_000, nowMs = 1_000 + NOISY_HOLD_MS))
        assertFalse(earbudsAfterNoisy(routed = false, noisyAtMs = null, nowMs = 5))
    }
}
