package com.streamwizard.irl.media.audio

import android.media.AudioDeviceInfo
import android.media.MediaRecorder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-115: the mic choice, from the setting to the preferred input and the notice. */
class MicChoiceTest {

    private data class Dev(val id: Int, val type: Int, val address: String = "")

    private val phone = Dev(1, AudioDeviceInfo.TYPE_BUILTIN_MIC, "bottom")
    private val back = Dev(6, AudioDeviceInfo.TYPE_BUILTIN_MIC, "back")
    private val usb = Dev(2, AudioDeviceInfo.TYPE_USB_HEADSET)
    private val wired = Dev(3, AudioDeviceInfo.TYPE_WIRED_HEADSET)
    private val sco = Dev(4, AudioDeviceInfo.TYPE_BLUETOOTH_SCO, "AA")
    private val ble = Dev(5, AudioDeviceInfo.TYPE_BLE_HEADSET)

    private fun choose(choice: MicChoice, vararg devices: Dev) = chooseInput(choice, devices.toList(), Dev::type, Dev::address)

    private fun tracker(choice: MicChoice, source: String = "CAMCORDER") = PreferredInputTracker(choice, Dev::type, Dev::id, source, Dev::address)

    @Test
    fun `the preferred input per choice`() {
        assertNull("AUTO leaves Android's routing", choose(MicChoice.AUTO, phone, usb))
        assertEquals(usb, choose(MicChoice.WIRED_USB, phone, wired, usb))
        assertEquals(wired, choose(MicChoice.WIRED_USB, phone, sco, wired))
        assertEquals(sco, choose(MicChoice.BLUETOOTH, phone, ble, sco, usb))
        assertEquals(ble, choose(MicChoice.BLUETOOTH, phone, ble))
        assertNull("absent: Android default, the phone mic", choose(MicChoice.WIRED_USB, phone, sco))
        assertNull(choose(MicChoice.BLUETOOTH, phone, usb))
    }

    @Test
    fun `a phone choice pins a built-in mic only next to an external one, back for camcorder`() {
        assertNull("no external: the platform's pick (back or stereo pair)", choose(MicChoice.PHONE_CAMCORDER, phone, back))
        assertNull(choose(MicChoice.PHONE_UNPROCESSED, phone, back))
        assertNull(choose(MicChoice.PHONE_CAMCORDER))
        assertEquals(back, choose(MicChoice.PHONE_CAMCORDER, usb, phone, back))
        assertEquals(phone, choose(MicChoice.PHONE_CAMCORDER, usb, phone))
        assertEquals(phone, choose(MicChoice.PHONE_UNPROCESSED, sco, phone, back))
    }

    @Test
    fun `choices offered and the audio source`() {
        assertEquals(
            listOf(MicChoice.AUTO, MicChoice.PHONE_CAMCORDER, MicChoice.WIRED_USB),
            availableMicChoices(sdkInt = 30, unprocessedSupported = false),
        )
        assertEquals(MicChoice.entries.toList(), availableMicChoices(sdkInt = 34, unprocessedSupported = true))
        assertEquals(MediaRecorder.AudioSource.UNPROCESSED, audioSourceFor(MicChoice.PHONE_UNPROCESSED, unprocessedSupported = true))
        assertEquals(MediaRecorder.AudioSource.CAMCORDER, audioSourceFor(MicChoice.PHONE_UNPROCESSED, unprocessedSupported = false))
        assertEquals(MediaRecorder.AudioSource.CAMCORDER, audioSourceFor(MicChoice.AUTO, unprocessedSupported = true))
        assertEquals(MediaRecorder.AudioSource.CAMCORDER, audioSourceFor(MicChoice.WIRED_USB, unprocessedSupported = true))
        assertEquals(MediaRecorder.AudioSource.MIC, audioSourceFor(MicChoice.BLUETOOTH, unprocessedSupported = false))
    }

    @Test
    fun `chosen mic removed and added back - preferred device`() {
        val t = tracker(MicChoice.BLUETOOTH, "MIC")
        val start = t.onInputs(listOf(phone, sco))!!
        assertEquals(sco, start.device)
        assertEquals("mic choice BLUETOOTH, source MIC: preferred Bluetooth SCO", start.log)
        assertNull("no change, nothing to do", t.onInputs(listOf(phone, sco, usb)))

        val gone = t.onInputs(listOf(phone, usb))!!
        assertNull(gone.device)
        assertEquals("mic choice BLUETOOTH: preferred none (Android default)", gone.log)
        assertNull(t.onInputs(listOf(phone)))

        val back = t.onInputs(listOf(phone, Dev(9, AudioDeviceInfo.TYPE_BLUETOOTH_SCO)))!!
        assertEquals(9, back.device!!.id)
        assertEquals("mic choice BLUETOOTH: Bluetooth SCO back, preferred again", back.log)
        assertEquals("from SCO to LE is not a return", "mic choice BLUETOOTH: preferred BLE headset", t.onInputs(listOf(phone, ble))!!.log)
    }

    @Test
    fun `chosen mic absent at start, then plugged in, USB A removed while USB B stays`() {
        val t = tracker(MicChoice.WIRED_USB)
        val start = t.onInputs(listOf(phone))!!
        assertNull(start.device)
        assertEquals("mic choice WIRED_USB, source CAMCORDER: preferred none (Android default)", start.log)
        assertEquals(wired, t.onInputs(listOf(phone, wired))!!.device)
        // A better one by priority moves the preference.
        assertEquals(usb, t.onInputs(listOf(phone, wired, usb))!!.device)
        assertEquals(wired, t.onInputs(listOf(phone, wired))!!.device)
        // Two USB headsets: A removed, B stays and becomes the preference.
        val usbA = Dev(10, AudioDeviceInfo.TYPE_USB_HEADSET)
        val usbB = Dev(11, AudioDeviceInfo.TYPE_USB_HEADSET)
        assertEquals(usbA, t.onInputs(listOf(phone, usbA, usbB))!!.device)
        val update = t.onInputs(listOf(phone, usbB))!!
        assertEquals(usbB, update.device)
        assertEquals("mic choice WIRED_USB: preferred USB headset", update.log)
    }

    @Test
    fun `AUTO and phone choices without an external mic leave the routing`() {
        val auto = tracker(MicChoice.AUTO)
        assertNull(auto.onInputs(listOf(phone, usb))!!.device)
        assertNull(auto.onInputs(listOf(phone)))
        val p = tracker(MicChoice.PHONE_CAMCORDER)
        assertNull(p.onInputs(listOf(phone, back))!!.device)
        assertEquals(back, p.onInputs(listOf(phone, back, usb))!!.device)
        assertNull(p.onInputs(listOf(phone, back))!!.device)
    }

    @Test
    fun `the notice follows the routed input`() {
        val builtIn = AudioDeviceInfo.TYPE_BUILTIN_MIC
        assertNull(micChoiceNotice(MicChoice.AUTO, builtIn, false))
        assertNull(micChoiceNotice(MicChoice.PHONE_CAMCORDER, AudioDeviceInfo.TYPE_USB_HEADSET, false))
        assertNull(micChoiceNotice(MicChoice.BLUETOOTH, AudioDeviceInfo.TYPE_BLE_HEADSET, false))
        assertEquals("Bluetooth mic not connected, using phone mic", micChoiceNotice(MicChoice.BLUETOOTH, builtIn, false))
        assertEquals("Bluetooth mic disconnected, using phone mic", micChoiceNotice(MicChoice.BLUETOOTH, builtIn, true))
        assertEquals("BT chosen, USB routed", "Bluetooth mic not connected, using USB headset mic", micChoiceNotice(MicChoice.BLUETOOTH, AudioDeviceInfo.TYPE_USB_HEADSET, false))
        assertEquals("Wired/USB mic not connected, using no mic", micChoiceNotice(MicChoice.WIRED_USB, null, false))
    }

    @Test
    fun `notice sequence - absent at start, routed, gone, back`() {
        val n = MicNoticeTracker(MicChoice.BLUETOOTH)
        assertEquals("SCO link not up yet", "Bluetooth mic not connected, using phone mic", n.onRoute(AudioDeviceInfo.TYPE_BUILTIN_MIC))
        assertNull(n.onRoute(AudioDeviceInfo.TYPE_BLUETOOTH_SCO))
        assertEquals("Bluetooth mic disconnected, using phone mic", n.onRoute(AudioDeviceInfo.TYPE_BUILTIN_MIC))
        assertNull(n.onRoute(AudioDeviceInfo.TYPE_BLUETOOTH_SCO))
        assertNull(MicNoticeTracker(MicChoice.PHONE_CAMCORDER).onRoute(AudioDeviceInfo.TYPE_USB_HEADSET))
    }

    @Test
    fun `only the newest owner writes`() {
        val owner = CaptureOwnership()
        val old = owner.claim()
        assertTrue(owner.isCurrent(old))
        val new = owner.claim()
        assertFalse("the old run's late stop must not clear the new run's state", owner.isCurrent(old))
        assertTrue(owner.isCurrent(new))
    }

    @Test
    fun `the communication device - type and address, none, refused then retried`() {
        val sco = AudioDeviceInfo.TYPE_BLUETOOTH_SCO
        val outA = Dev(20, sco, "AA")
        val outB = Dev(21, sco, "BB")
        val speaker = Dev(22, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
        fun target(candidates: List<Dev>, current: Int?, set: Boolean) = communicationTarget(sco, "AA", candidates, Dev::type, Dev::address, current, set)
        assertEquals("same address first", outA, target(listOf(speaker, outB, outA), null, false))
        assertEquals("else the first of the type", outB, target(listOf(speaker, outB), null, false))
        assertNull("no candidate yet", target(listOf(speaker), null, false))
        // Refused: ourSet stays false, so the next refresh tries again even with the same candidates.
        assertEquals(outA, target(listOf(outA), AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, false))
        assertNull("holds: nothing to do", target(listOf(outA), sco, true))
        assertEquals("set earlier but lost (another app, link reset)", outA, target(listOf(outA), AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, true))
    }

    @Test
    fun `settings default AUTO`() {
        val s = InMemoryMicChoiceSettings()
        assertEquals(MicChoice.AUTO, s.choice)
        s.choice = MicChoice.BLUETOOTH
        assertEquals(MicChoice.BLUETOOTH, s.choice)
    }
}
