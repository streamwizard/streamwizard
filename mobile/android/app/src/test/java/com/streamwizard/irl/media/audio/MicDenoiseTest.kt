package com.streamwizard.irl.media.audio

import java.nio.ByteBuffer
import java.nio.ShortBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MicDenoiseTest {

    /** Exact-anchor mic as in AudioCapturePumpTest: 1024-frame reads, 5 ms after the newest sample. */
    private class FakeMic(val rate: Int) : PcmSource {
        var nowUs = 0L
        var read = 0L

        fun trueUs(n: Long): Long = 1_000_000_000L + n * 1_000_000L / rate

        override fun read(dst: ByteBuffer, bytes: Int): Int {
            val frames = minOf(1024, bytes / 4)
            read += frames
            nowUs = trueUs(read) + 5_000
            return frames * 4
        }

        override fun timestamp(out: MutableAnchor): Boolean {
            out.framePosition = read - 1
            out.timeUs = trueUs(read - 1)
            return true
        }
    }

    private class FakeFilter : PcmFilter {
        override val delayFrames = 960
        var frames = 0L
        var closed = false

        override fun process(pcm: ShortBuffer, frames: Int) {
            this.frames += frames
        }

        override fun close() {
            closed = true
        }
    }

    private class Rig(rate: Int = 48_000, open: (Int) -> PcmFilter? = { FakeFilter() }) {
        val logs = mutableListOf<String>()
        val opened = mutableListOf<PcmFilter>()
        val denoise = MicDenoise({ ch -> open(ch)?.also { opened += it } }, { logs += it })
        val mic = FakeMic(rate)
        val handoff = PcmHandoff(8, 1024, 2)
        val timestamper = AudioTimestamper(rate)
        val pump = AudioCapturePump(mic, handoff, timestamper, PcmFormat(rate, 2), { mic.nowUs }, denoise = denoise)

        fun stamps(n: Int): List<Long> = buildList {
            repeat(n) {
                pump.step()
                while (true) {
                    val c = handoff.take() ?: break
                    add(c.captureTsUs)
                    handoff.recycle(c)
                }
            }
        }
    }

    @Test
    fun `on adds exactly the filter delay to the requested mic delay, off takes it away`() {
        val r = Rig()
        r.pump.setMicDelayUs(60_000)
        r.stamps(50)
        assertEquals(60_000L, r.timestamper.micDelayUs)
        r.denoise.set(true)
        r.stamps(50)
        assertEquals(60_000L + 20_000L, r.timestamper.micDelayUs) // 960 frames at 48 kHz
        r.denoise.set(false)
        r.stamps(50)
        assertEquals(60_000L, r.timestamper.micDelayUs)
        assertTrue((r.opened.single() as FakeFilter).closed)
    }

    @Test
    fun `denoised samples are stamped older by the filter delay`() {
        val plain = Rig().stamps(200)
        val on = Rig().apply { denoise.set(true) }
        val stamps = on.stamps(200)
        assertEquals(plain.size, stamps.size)
        assertEquals(plain.map { it - 20_000 }, stamps)
        assertEquals(200 * 1024L, (on.opened.single() as FakeFilter).frames)
    }

    @Test
    fun `at 44_1 kHz it stays off and says why once`() {
        val r = Rig(rate = 44_100).apply { denoise.set(true) }
        r.stamps(20)
        assertEquals(0L, r.timestamper.micDelayUs)
        assertTrue(r.opened.isEmpty())
        assertEquals(1, r.logs.count { "44100 Hz" in it })
    }

    @Test
    fun `without the native library it stays off and capture runs on`() {
        val r = Rig(open = { null }).apply { denoise.set(true) }
        assertEquals(20, r.stamps(20).size)
        assertEquals(0L, r.timestamper.micDelayUs)
        assertEquals(1, r.logs.size)
    }
}
