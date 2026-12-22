package com.streamwizard.irl.media.audio

import android.media.AudioDeviceInfo
import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-197: the per-device mic delay, from the setting to the audio `capture_ts`. */
class MicDelayTest {

    private val arctis = MicDevice(AudioDeviceInfo.TYPE_USB_HEADSET, "Arctis Nova Pro Wireless")
    private val otherUsb = MicDevice(AudioDeviceInfo.TYPE_USB_DEVICE, "Some USB Mic")
    private val phone = MicDevice(AudioDeviceInfo.TYPE_BUILTIN_MIC, "SM-S928B")
    private val bluetooth = MicDevice(AudioDeviceInfo.TYPE_BLUETOOTH_SCO, "Headset")

    // ---- keys, labels, settings ----

    @Test
    fun `the key is device type and product name`() {
        assertEquals("USB headset / Arctis Nova Pro Wireless", arctis.key)
        assertEquals("USB device / Some USB Mic", otherUsb.key)
        assertEquals("wired headset / unnamed", MicDevice(AudioDeviceInfo.TYPE_WIRED_HEADSET, "  ").key)
        assertEquals("USB accessory / X", micDelayKey(AudioDeviceInfo.TYPE_USB_ACCESSORY, " X "))
        // Two devices of one product share the setting; another type of the same name does not.
        assertEquals(arctis.key, MicDevice(AudioDeviceInfo.TYPE_USB_HEADSET, "Arctis Nova Pro Wireless").key)
        assertFalse(arctis.key == MicDevice(AudioDeviceInfo.TYPE_USB_DEVICE, "Arctis Nova Pro Wireless").key)
    }

    @Test
    fun `the built-in mic has no setting, Bluetooth one per type without its name`() {
        assertFalse(phone.external)
        assertNull(phone.key)
        assertEquals("phone", phone.label)
        // SWIRL-115: a Bluetooth name is user-given, so the key and label are the type only.
        assertTrue(bluetooth.external)
        assertEquals("Bluetooth SCO", bluetooth.key)
        assertEquals("Bluetooth SCO", bluetooth.label)
        assertEquals("BLE headset", MicDevice(AudioDeviceInfo.TYPE_BLE_HEADSET, "Jo's buds").key)
        assertEquals("mic delay: 0 ms for Bluetooth SCO", micDelayLogLine(bluetooth, 0))
        assertTrue(arctis.external)
        assertEquals("USB headset / Arctis Nova Pro Wireless", arctis.label)
    }

    @Test
    fun `default 0, clamped to 0 to 500, the built-in mic never delayed`() {
        val s = InMemoryMicDelaySettings()
        assertEquals(0, s.delayMsFor(arctis))
        assertEquals(0, s.delayMsFor(null))
        s.setDelayMs(arctis.key!!, 60)
        assertEquals(60, s.delayMsFor(arctis))
        assertEquals(0, s.delayMsFor(otherUsb))
        s.setDelayMs(otherUsb.key!!, 900)
        assertEquals(500, s.delayMsFor(otherUsb))
        s.setDelayMs(otherUsb.key!!, -5)
        assertEquals(0, s.delayMsFor(otherUsb))
        // Even a stored value under a built-in mic's would-be key is never used.
        s.setDelayMs(micDelayKey(phone.type, phone.productName), 80)
        assertEquals(0, s.delayMsFor(phone))
    }

    @Test
    fun `the field accepts 0 to 500 ms`() {
        assertEquals(0, parseMicDelayMs("0"))
        assertEquals(60, parseMicDelayMs(" 60 "))
        assertEquals(500, parseMicDelayMs("500"))
        assertNull(parseMicDelayMs("501"))
        assertNull(parseMicDelayMs("-1"))
        assertNull(parseMicDelayMs(""))
        assertNull(parseMicDelayMs("6o"))
    }

    @Test
    fun `log lines name type and product only`() {
        assertEquals("mic delay: 60 ms for USB headset / Arctis Nova Pro Wireless", micDelayLogLine(arctis, 60))
        assertEquals("mic delay: 0 ms (phone, no delay setting)", micDelayLogLine(phone, 0))
        assertEquals("mic delay: 0 ms (no routed input)", micDelayLogLine(null, 0))
    }

    @Test
    fun `an external mic is the likely route before the built-in one`() {
        assertEquals(phone, guessInputRoute(listOf(phone)))
        assertEquals(arctis, guessInputRoute(listOf(phone, otherUsb, arctis)))
        assertEquals(otherUsb, guessInputRoute(listOf(bluetooth, phone, otherUsb)))
        assertNull(guessInputRoute(listOf(bluetooth)))
        assertNull(guessInputRoute(emptyList()))
    }

    @Test
    fun `the control requests a device's delay only while it is the route`() {
        val s = InMemoryMicDelaySettings().apply { setDelayMs(arctis.key!!, 60) }
        val requested = ArrayList<Long>()
        val logs = ArrayList<String>()
        val published = ArrayList<MicDevice?>()
        val c = MicDelayControl(s, { requested += it }, { published += it }, { logs += it })
        c.onRoute(phone)
        c.onRoute(arctis)
        c.onRoute(otherUsb)
        c.onRoute(bluetooth)
        c.onRoute(arctis)
        c.onRoute(null)
        assertEquals(listOf(0L, 60_000L, 0L, 0L, 60_000L, 0L), requested)
        assertEquals(listOf(phone, arctis, otherUsb, bluetooth, arctis, null), published)
        assertEquals(6, logs.size) // one per route change
        assertTrue(logs[1], logs[1] == "mic delay: 60 ms for USB headset / Arctis Nova Pro Wireless")
        // Closed at the end of capture: no device shown, a late route callback does nothing.
        c.close()
        c.onRoute(arctis)
        c.recheck()
        assertEquals(6, requested.size)
        assertEquals(null, published.last())
    }

    @Test
    fun `a changed setting is requested on recheck for the current device only`() {
        val s = InMemoryMicDelaySettings()
        val requested = ArrayList<Long>()
        val c = MicDelayControl(s, { requested += it })
        c.onRoute(arctis)
        c.recheck()
        assertEquals(listOf(0L), requested)
        s.setDelayMs(otherUsb.key!!, 40) // another device: nothing
        c.recheck()
        assertEquals(listOf(0L), requested)
        s.setDelayMs(arctis.key!!, 70)
        c.recheck()
        c.recheck()
        assertEquals(listOf(0L, 70_000L), requested)
        assertEquals(70, c.currentMs)
        c.onRoute(phone)
        c.recheck()
        assertEquals(listOf(0L, 70_000L, 0L), requested)
    }

    // ---- capture_ts through the pump and the timestamper ----

    /**
     * A fake microphone as in `AudioCapturePumpTest`: frame n was captured at [trueUs], reads of
     * 1024 frames return 5 ms after their newest sample, anchors are exact plus [anchorShiftUs].
     * Each chunk's samples encode its frame index.
     */
    private class FakeMic(val rate: Int = 48_000) : PcmSource {
        val t0Us = 1_000_000_000.0
        var nowUs = 0L
        var read = 0L
        var anchorShiftUs = 0.0

        fun trueUs(n: Long): Double = t0Us + n * 1e6 / rate

        override fun read(dst: ByteBuffer, bytes: Int): Int {
            val frames = minOf(1024, bytes / 4)
            for (f in 0 until frames) {
                val idx = read + f
                dst.putShort(f * 4, (idx % 32_000).toShort())
                dst.putShort(f * 4 + 2, (idx / 32_000).toShort())
            }
            read += frames
            nowUs = (trueUs(read) + 5_000).toLong()
            return frames * 4
        }

        override fun timestamp(out: MutableAnchor): Boolean {
            out.framePosition = read - 1
            out.timeUs = (trueUs(read - 1) + anchorShiftUs).toLong()
            return true
        }
    }

    private class Rig(delays: MicDelaySettings) {
        val mic = FakeMic()
        val handoff = PcmHandoff(16, 1024, 2)
        val t = AudioTimestamper(48_000)
        val pump = AudioCapturePump(mic, handoff, t, PcmFormat(48_000, 2), { mic.nowUs }, LevelMeter())
        val control = MicDelayControl(delays, pump::setMicDelayUs)

        /** (first frame, capture_ts) of every chunk that came out. */
        val out = ArrayList<Pair<Long, Long>>()

        fun steps(n: Int) = repeat(n) {
            assertTrue(pump.step())
            while (true) {
                val c = handoff.take() ?: break
                out += (c.data.getShort(0).toLong() + c.data.getShort(2).toLong() * 32_000) to c.captureTsUs
                handoff.recycle(c)
            }
        }

        /** A route change to [device] before the next read (as `AudioRouteWatcher` reports it). */
        fun route(device: MicDevice?) {
            control.onRoute(device)
            pump.onRouteChanged()
        }

        fun assertStrictlyIncreasing() {
            for (i in 1 until out.size) assertTrue("ts not increasing at chunk $i", out[i].second > out[i - 1].second)
        }

        /** Every chunk whose first frame is in [frames] is stamped [delayUs] before its true time. */
        fun assertDelay(frames: LongRange, delayUs: Long) {
            val sel = out.filter { it.first in frames }
            assertTrue("no chunks in $frames", sel.isNotEmpty())
            for ((f, ts) in sel) assertEquals("chunk at frame $f", mic.trueUs(f) - delayUs, ts.toDouble(), 3.0)
        }
    }

    private val chunkUs = 1024 * 1e6 / 48_000

    private fun settings60() = InMemoryMicDelaySettings().apply { setDelayMs(arctis.key!!, 60) }

    @Test
    fun `without a setting capture_ts is unchanged`() {
        val r = Rig(InMemoryMicDelaySettings())
        r.control.onRoute(arctis)
        r.steps(200)
        r.assertDelay(0L until 200 * 1024L, 0)
        assertEquals(0L, r.t.micDelaySteps)
    }

    @Test
    fun `the built-in mic is never delayed`() {
        val s = settings60().apply { setDelayMs(micDelayKey(phone.type, phone.productName), 80) }
        val r = Rig(s)
        r.control.onRoute(phone)
        r.steps(200)
        r.assertDelay(0L until 200 * 1024L, 0)
    }

    @Test
    fun `an external mic routed at start is delayed from the first chunk`() {
        val r = Rig(settings60())
        r.control.onRoute(arctis)
        r.steps(300)
        assertEquals(300, r.out.size)
        r.assertDelay(0L until 300 * 1024L, 60_000)
        r.assertStrictlyIncreasing()
        assertEquals(0L, r.t.micDelaySteps) // set before the first stamp: no step
        assertEquals(0L, r.pump.micDelayDroppedChunks)
    }

    @Test
    fun `phone to external mic - the delay is a step back done by dropping, capture_ts stays monotonic`() {
        val r = Rig(settings60())
        r.route(phone)
        r.steps(300)
        r.route(arctis)
        r.steps(300)
        val switch = 300 * 1024L
        r.assertDelay(0L until switch, 0)
        // 60 ms of the new mic cover time the phone mic already covered: 3 chunks (64 ms) dropped.
        assertEquals(3L, r.pump.micDelayDroppedChunks)
        assertEquals(3L * 1024, r.t.micDelayDroppedFrames)
        assertEquals(switch + 3 * 1024, r.out[300].first)
        r.assertDelay(switch + 3 * 1024 until 600 * 1024L, 60_000)
        r.assertStrictlyIncreasing()
        // No overlap: the first new chunk starts after the last old one ended (a 4 ms gap).
        val gap = r.out[300].second - r.out[299].second
        assertEquals(64_000 - 60_000 + chunkUs, gap.toDouble(), 3.0)
        // The model never saw the delay: no step, hold or clamp.
        assertEquals(1L, r.t.micDelaySteps)
        assertEquals(0L, r.t.steps)
        assertEquals(0L, r.t.heldSteps)
        assertEquals(0L, r.t.clamped)
        r.pump.copyStats()
        assertEquals(60_000L, r.pump.micDelayUs)
    }

    @Test
    fun `external mic to phone - the delay is taken off as a forward step`() {
        val r = Rig(settings60())
        r.route(arctis)
        r.steps(300)
        r.route(phone)
        r.steps(300)
        val switch = 300 * 1024L
        r.assertDelay(0L until switch, 60_000)
        r.assertDelay(switch until 600 * 1024L, 0)
        assertEquals(600, r.out.size) // nothing dropped
        assertEquals(0L, r.pump.micDelayDroppedChunks)
        r.assertStrictlyIncreasing()
        val gap = r.out[300].second - r.out[299].second
        assertEquals(60_000 + chunkUs, gap.toDouble(), 3.0)
        assertEquals(1L, r.t.micDelaySteps)
        assertEquals(0L, r.t.steps)
        assertEquals(0L, r.t.clamped)
    }

    @Test
    fun `the delay follows the route both ways several times`() {
        val r = Rig(settings60().apply { setDelayMs(otherUsb.key!!, 20) })
        val plan = listOf(phone to 0L, arctis to 60_000L, phone to 0L, otherUsb to 20_000L, arctis to 60_000L, bluetooth to 0L)
        for ((device, _) in plan) {
            r.route(device)
            r.steps(100)
        }
        r.assertStrictlyIncreasing()
        // Each segment: after its drops (at most 3 chunks), stamped with its own device's delay.
        for ((i, p) in plan.withIndex()) r.assertDelay(i * 100 * 1024L + 3 * 1024 until (i + 1) * 100 * 1024L, p.second)
        assertEquals(0L, r.t.steps)
        assertEquals(0L, r.t.clamped)
    }

    @Test
    fun `a changed setting during a stream applies as a step`() {
        val s = InMemoryMicDelaySettings()
        val r = Rig(s)
        r.route(arctis)
        r.steps(100)
        s.setDelayMs(arctis.key!!, 40)
        r.control.recheck()
        r.steps(100)
        r.assertStrictlyIncreasing()
        r.assertDelay(0L until 100 * 1024L, 0)
        r.assertDelay(102 * 1024L until 200 * 1024L, 40_000) // 2 chunks (43 ms) dropped
        assertEquals(2L, r.pump.micDelayDroppedChunks)
    }

    @Test
    fun `a delay at a route change that also moves the anchors stays monotonic and converges`() {
        // The new route also reports its anchors 30 ms earlier (slewed by the timestamper, SWIRL-191)
        // and has a 60 ms mic delay (stepped here): both together, nothing goes backwards.
        val r = Rig(settings60())
        r.route(phone)
        r.steps(10 * 47)
        r.route(arctis)
        r.mic.anchorShiftUs = -30_000.0
        r.steps(30 * 47)
        r.assertStrictlyIncreasing()
        assertEquals(0L, r.t.steps)
        assertEquals(0L, r.t.clamped)
        // In the end: the anchors' 30 ms shift is followed, the 60 ms delay is taken off.
        val (f, ts) = r.out.last()
        assertEquals(r.mic.trueUs(f) - 30_000 - 60_000, ts.toDouble(), 1_000.0)
    }
}
