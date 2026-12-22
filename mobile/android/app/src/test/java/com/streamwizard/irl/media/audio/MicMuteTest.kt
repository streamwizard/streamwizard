package com.streamwizard.irl.media.audio

import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * SWIRL-114: muting turns the PCM handed to the AAC encoder into zeros (digital silence through
 * the same encoder) and touches nothing else: every chunk keeps its capture timestamp, so the
 * audio timeline has no gap and no shift.
 */
class MicMuteTest {

    /** A loud microphone (never a zero sample): a square wave at ±12000. Exact anchors. */
    private class LoudMic(val rate: Int = 48_000, val channels: Int = 2) : PcmSource {
        val t0Us = 2_000_000_000.0
        var read = 0L
        var nowUs = 0L

        fun trueUs(n: Long): Double = t0Us + n * 1e6 / rate

        override fun read(dst: ByteBuffer, bytes: Int): Int {
            val frames = minOf(AAC_FRAME_SAMPLES, bytes / (2 * channels))
            for (i in 0 until frames * channels) {
                dst.putShort(i * 2, if ((read + i / channels) % 48 < 24) 12_000 else -12_000)
            }
            read += frames
            nowUs = (trueUs(read) + 5_000).toLong()
            return frames * 2 * channels
        }

        override fun timestamp(out: MutableAnchor): Boolean {
            out.framePosition = read - 1
            out.timeUs = trueUs(read - 1).toLong()
            return true
        }
    }

    private class Encoded(val captureTsUs: Long, val silent: Boolean)

    /**
     * Capture thread → hand-off → "encoder thread" with the mute applied right before the encoder
     * (as `MicrophoneAacEncoder.feed` does), on a clock the test controls.
     */
    private class Rig {
        val mic = LoudMic()
        val handoff = PcmHandoff(8, AAC_FRAME_SAMPLES, 2)
        val pump = AudioCapturePump(mic, handoff, AudioTimestamper(48_000), PcmFormat(48_000, 2), { mic.nowUs })
        val mute = MicMute { mic.nowUs }
        val encoded = ArrayList<Encoded>()

        fun capture(chunks: Int) = repeat(chunks) { assertTrue(pump.step()) }

        /** Capture and encode in step (the encoder keeps up). */
        fun stream(chunks: Int) = repeat(chunks) {
            capture(1)
            encodeAll()
        }

        fun encodeAll() {
            while (true) {
                val c = handoff.take() ?: return
                mute.apply(c)
                encoded += Encoded(c.captureTsUs, isSilent(c))
                handoff.recycle(c)
            }
        }

        fun isSilent(c: PcmChunk): Boolean = (0 until c.frames * c.bytesPerFrame).all { c.data.get(it) == 0.toByte() }
    }

    @Test
    fun `muted chunks are all zeros and timestamps stay continuous through mute and unmute`() {
        val r = Rig()
        r.stream(50)
        r.mute.set(true)
        r.stream(50)
        r.mute.set(false)
        r.stream(50)

        assertEquals(150, r.encoded.size)
        assertTrue("before mute: the microphone", r.encoded.take(50).none { it.silent })
        assertTrue("while muted: digital silence", r.encoded.subList(50, 100).all { it.silent })
        // The first chunk read after the unmute began before the press (input latency): silent too.
        assertTrue(r.encoded[100].silent)
        assertTrue("after unmute: the microphone again", r.encoded.drop(101).none { it.silent })
        // One AAC access unit (1024 frames at 48 kHz) between every two chunks: no gap, no jump.
        val step = 1024 * 1e6 / 48_000
        for (i in 1 until r.encoded.size) {
            assertEquals("chunk $i", step, (r.encoded[i].captureTsUs - r.encoded[i - 1].captureTsUs).toDouble(), 1.0)
        }
        assertEquals(r.mic.trueUs(0), r.encoded.first().captureTsUs.toDouble(), 3.0)
    }

    @Test
    fun `mute takes effect for chunks already waiting for the encoder`() {
        val r = Rig()
        r.capture(4) // captured before the press, not yet encoded
        r.mute.set(true)
        r.encodeAll()
        assertTrue(r.encoded.all { it.silent })
    }

    @Test
    fun `audio captured while muted stays silent even when it is encoded after the unmute`() {
        val r = Rig()
        r.mute.set(true)
        r.capture(4) // captured while muted; the encoder is behind
        r.mute.set(false)
        r.capture(3)
        r.encodeAll()
        assertEquals(7, r.encoded.size)
        assertTrue("captured while muted", r.encoded.take(4).all { it.silent })
        assertTrue("its first sample is from before the press", r.encoded[4].silent)
        assertTrue("captured after the unmute", r.encoded.drop(5).none { it.silent })
    }

    @Test
    fun `the switch is idempotent and an unmuted chunk is left alone`() {
        var now = 1_000L
        val m = MicMute { now }
        assertFalse(m.isMuted)
        assertFalse(m.silences(0))
        m.set(true)
        m.set(true)
        assertTrue(m.isMuted)
        assertTrue(m.silences(5_000))
        now = 9_000
        m.set(false)
        now = 20_000
        m.set(false) // no new unmute time
        assertTrue("captured before the unmute", m.silences(8_999))
        assertFalse(m.silences(9_000))

        val c = PcmChunk(4, 2)
        c.frames = 4
        c.captureTsUs = 10_000
        for (i in 0 until 16) c.data.put(i, 7)
        assertFalse(m.apply(c))
        assertEquals(7.toByte(), c.data.get(15))
    }

    @Test
    fun `a partial chunk is zeroed up to its frame count`() {
        val m = MicMute()
        m.set(true)
        val c = PcmChunk(1024, 1) // 2 bytes per frame: the tail is not a whole long
        c.frames = 3
        for (i in 0 until c.capacityBytes) c.data.put(i, 9)
        assertTrue(m.apply(c))
        assertTrue((0 until 6).all { c.data.get(it) == 0.toByte() })
        assertEquals("beyond the chunk's frames", 9.toByte(), c.data.get(6))
    }
}
