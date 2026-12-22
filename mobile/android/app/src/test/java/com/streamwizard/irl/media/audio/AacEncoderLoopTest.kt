package com.streamwizard.irl.media.audio

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCrypto
import android.media.MediaFormat
import android.os.Looper
import android.view.Surface
import com.streamwizard.irl.media.AudioCodec
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.stream.MediaWatchdog
import java.nio.ByteBuffer
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowMediaCodec

/** SWIRL-383: the AAC encoder exists only while switched on; capture and stamps run on regardless. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AacEncoderLoopTest {
    /** A microphone with exact anchors: frame n captured at [T0_US] + n / rate. */
    private class FakeMic : PcmSource {
        var read = 0L
        var nowUs = T0_US

        override fun read(dst: ByteBuffer, bytes: Int): Int {
            val frames = minOf(1024, bytes / 4)
            for (i in 0 until frames * 2) dst.putShort(i * 2, ((i % 64) * 200).toShort())
            read += frames
            nowUs = T0_US + read * 1_000_000 / RATE + 5_000
            return frames * 4
        }

        override fun timestamp(out: MutableAnchor): Boolean {
            out.framePosition = read - 1
            out.timeUs = T0_US + (read - 1) * 1_000_000 / RATE
            return true
        }
    }

    private val mic = FakeMic()
    private val format = PcmFormat(RATE, 2)
    private val handoff = PcmHandoff(16, 1024, 2)
    private val level = LevelMeter()
    private val pump = AudioCapturePump(mic, handoff, AudioTimestamper(RATE), format, { mic.nowUs }, level).also { it.handOff = false }
    private val switch = EncodingSwitch(on = false)
    private val frames = ArrayList<EncodedFrame>()
    private val aacFormat = MediaFormat.createAudioFormat(MIME, RATE, 2).apply {
        setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
    }
    private var failure: String? = null
    private val codecs = ArrayList<MediaCodec>()

    // The encoder looper is the test's main looper: [idle] runs its callbacks here, deterministically.
    private fun loop(start: Boolean = true) = AacEncoderLoop(
        NAME, aacFormat, format, delaySamples = 0, handoff, pump, { frames += it }, switch,
        active = { failure == null }, fail = { m, _ -> failure = m }, publish = {}, looper = Looper.getMainLooper(),
        createCodec = { MediaCodec.createEncoderByType(MIME).also { codecs += it } }, // the shadow codec registered for the type
    ).also { if (start) it.start() }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    @Before
    fun codecs() {
        // One small "access unit" per PCM buffer: AU k presents chunk k (delay 0).
        ShadowMediaCodec.addEncoder(MIME, ShadowMediaCodec.CodecConfig(8_192, 64) { input, output ->
            input.position(input.limit())
            repeat(16) { output.put(0x21) }
        })
    }

    @After
    fun clear() {
        ShadowMediaCodec.clearCodecs()
    }

    /** [n] capture reads, each followed by the encoder looper running what is due. */
    private fun run(n: Int) = repeat(n) {
        assertTrue(pump.step())
        idle()
    }

    @Test
    fun `off - no codec, no PCM, no frames, the meter moves - on and off again give fresh configs and increasing stamps`() {
        val loop = loop()
        run(50)
        assertFalse(loop.encoding)
        assertEquals(0, handoff.queued)
        assertTrue(frames.isEmpty())
        assertTrue(level.take().rmsDbfs > LevelMeter.FLOOR_DBFS)
        assertEquals(mic.nowUs, pump.lastReadUs)

        val segments = ArrayList<List<EncodedFrame>>()
        repeat(2) {
            switch.set(true, mic.nowUs)
            idle() // the codec starts here, before any PCM is handed off
            assertTrue(loop.encoding)
            val firstCaptured = mic.read // frame index of the first chunk after the switch
            run(30)
            segments += frames.toList()
            // The first output after a switch on is a fresh AUDIO_CONFIG, then the first access
            // unit presents the first chunk read after the switch.
            assertEquals(FrameType.AUDIO_CONFIG, frames[0].type)
            assertEquals(AudioCodec.AAC_LC, frames[0].codec)
            assertEquals((T0_US + firstCaptured * 1_000_000 / RATE).toDouble(), frames[1].captureTsUs.toDouble(), 3.0)
            assertEquals(30, frames.count { it.type == FrameType.AUDIO })
            frames.clear()

            switch.set(false, mic.nowUs)
            run(50)
            assertFalse(loop.encoding)
            assertEquals(0, handoff.queued)
            assertTrue(frames.isEmpty())
        }
        val stamps = segments.flatten().filter { it.type == FrameType.AUDIO }.map { it.captureTsUs }
        assertTrue(stamps.zipWithNext().all { (a, b) -> b > a })
        // The off stretch between the two is a hole of 50 chunks plus the chunk of the switch pass.
        val gap = segments[1].first { it.type == FrameType.AUDIO }.captureTsUs - segments[0].last().captureTsUs
        assertEquals(51 * 1024 * 1_000_000.0 / RATE, gap.toDouble(), 3.0)
        assertNull(failure)
    }

    @Test
    fun `stop releases the codec on the looper, no chunk is lost from the pool, no wakes after it`() {
        val loop = loop()
        switch.set(true, mic.nowUs)
        run(10)
        repeat(3) { assertTrue(pump.step()) } // queued, the looper not run yet
        loop.stop()
        idle()
        assertFalse(loop.encoding)
        assertNull(handoff.onPublish)
        val free = generateSequence { handoff.acquire() }.count()
        assertEquals(handoff.chunks, free + handoff.queued)
        assertNull(failure)
    }

    @Test
    fun `a run that encodes from the start has its codec before the first read, no audio lost`() {
        val loop = loop(start = false)
        switch.set(true, mic.nowUs)
        loop.startNow() // capture thread, before the mic starts
        assertTrue(loop.encoding)
        assertTrue(pump.handOff)
        loop.start()
        run(5)
        assertEquals(FrameType.AUDIO_CONFIG, frames[0].type)
        assertEquals("the very first chunk is encoded", T0_US.toDouble(), frames[1].captureTsUs.toDouble(), 3.0)
        assertEquals(5, frames.count { it.type == FrameType.AUDIO })
    }

    @Test
    fun `health - off the newest read, after a switch on the start grace until its first frame, on from the start the frames`() {
        assertEquals(42L, EncodingSwitch(on = true).newestUs(lastReadUs = 123, lastFrameUs = 42))
        assertNull(EncodingSwitch(on = true).newestUs(lastReadUs = 123, lastFrameUs = null))
        val s = EncodingSwitch(on = false)
        assertNull("no read yet", s.newestUs(lastReadUs = 0, lastFrameUs = null))
        assertEquals("off: the read, not an old frame", 123L, s.newestUs(lastReadUs = 123, lastFrameUs = 50))
        s.set(true, nowUs = 500)
        val grace = 500 + EncodingSwitch.SWITCH_ON_GRACE_US
        assertEquals("no frame yet", grace, s.newestUs(lastReadUs = 600, lastFrameUs = null))
        assertEquals("a frame from before the switch", grace, s.newestUs(lastReadUs = 600, lastFrameUs = 400))
        assertEquals("the first frame ends the grace", 650L, s.newestUs(lastReadUs = 700, lastFrameUs = 650))
        s.set(true, nowUs = 700) // already on: the switch time stays
        assertEquals(650L, s.newestUs(lastReadUs = 800, lastFrameUs = 650))
        s.set(false, nowUs = 900)
        assertEquals(1_000L, s.newestUs(lastReadUs = 1_000, lastFrameUs = 650))
    }

    @Test
    fun `the switch-on grace makes a slow codec start count like a new mic run for the watchdog`() {
        assertEquals(MediaWatchdog.AUDIO_START_GRACE_US - MediaWatchdog.AUDIO_STALL_US, EncodingSwitch.SWITCH_ON_GRACE_US)
        // No frame 4.5 s after the switch: still fine; 5.5 s: a stall.
        val s = EncodingSwitch(on = false).apply { set(true, nowUs = 0) }
        val last = s.newestUs(lastReadUs = 1, lastFrameUs = null)!!
        assertTrue(4_500_000 - last <= MediaWatchdog.AUDIO_STALL_US)
        assertFalse(5_500_000 - last <= MediaWatchdog.AUDIO_STALL_US)
    }

    @Test
    fun `a codec that fails at switch on fails audio, the loop ends`() {
        ShadowMediaCodec.clearCodecs()
        ShadowMediaCodec.addEncoder(
            MIME,
            ShadowMediaCodec.CodecConfig(
                8_192, 64,
                object : ShadowMediaCodec.CodecConfig.Codec {
                    override fun process(input: ByteBuffer, output: ByteBuffer) = Unit
                    override fun onConfigured(format: MediaFormat?, surface: Surface?, crypto: MediaCrypto?, flags: Int) =
                        throw IllegalStateException("no codec")
                },
            ),
        )
        val loop = loop()
        switch.set(true, mic.nowUs)
        idle()
        assertTrue(failure!!.startsWith("Audio encoder failed"))
        assertFalse(loop.encoding)
        assertFalse(pump.handOff)
        // Ended: a later switch makes no new codec.
        switch.set(false, mic.nowUs)
        switch.set(true, mic.nowUs)
        idle()
        assertEquals(1, codecs.size)
        assertFalse(loop.encoding)
    }

    @Test
    fun `every published chunk gives one AUDIO frame, in order, timestamps strictly increasing`() {
        val loop = loop()
        switch.set(true, mic.nowUs)
        idle()
        // Several chunks queued before the looper runs: all fed as input buffers come back.
        repeat(5) { assertTrue(pump.step()) }
        idle()
        run(95)
        val audio = frames.filter { it.type == FrameType.AUDIO }
        assertEquals(100, audio.size)
        audio.forEachIndexed { k, f -> assertEquals((T0_US + k * 1024L * 1_000_000 / RATE).toDouble(), f.captureTsUs.toDouble(), 3.0) }
        assertTrue(audio.zipWithNext().all { (a, b) -> b.captureTsUs > a.captureTsUs })
        assertEquals(0, handoff.queued)
        assertTrue(loop.encoding)
        assertNull(failure)
    }

    @Test
    fun `a codec that returns no input buffer for 2 s fails audio`() {
        val loop = loop() // started: housekeeping checks for a stall
        switch.set(true, mic.nowUs)
        idle()
        // From here the codec's callbacks go nowhere: the inputs it holds never come back.
        codecs.single().setCallback(object : MediaCodec.Callback() {
            override fun onInputBufferAvailable(codec: MediaCodec, index: Int) = Unit
            override fun onOutputBufferAvailable(codec: MediaCodec, index: Int, info: MediaCodec.BufferInfo) = Unit
            override fun onError(codec: MediaCodec, e: MediaCodec.CodecException) = Unit
            override fun onOutputFormatChanged(codec: MediaCodec, format: MediaFormat) = Unit
        }, null)
        run(20) // the shadow has 10 input buffers: the rest of the PCM waits
        assertTrue(handoff.queued > 0)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(1_500))
        assertNull("not yet", failure)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(1_000))
        assertEquals("Audio encoder failed: IllegalStateException: AAC encoder takes no input", failure)
        assertFalse(loop.encoding)
        assertFalse(pump.handOff)
    }

    @Test
    fun `callbacks of a codec released at a switch off are ignored after the switch on`() {
        val loop = loop()
        switch.set(true, mic.nowUs)
        idle()
        run(3)
        switch.set(false, mic.nowUs)
        idle()
        switch.set(true, mic.nowUs)
        idle()
        assertEquals(2, codecs.size)
        val old = codecs[0]
        frames.clear()
        // Not ignored, this one would read a released codec and fail audio.
        loop.callback.onOutputBufferAvailable(old, 0, MediaCodec.BufferInfo().apply { set(0, 16, T0_US, 0) })
        // An input index the new codec has given us too: taken twice, the new codec would refuse it
        // once all its 10 buffers are in use (12 chunks queued at once).
        loop.callback.onInputBufferAvailable(old, 0)
        loop.callback.onOutputFormatChanged(old, aacFormat)
        assertTrue(frames.isEmpty())
        repeat(12) { assertTrue(pump.step()) }
        idle()
        run(8)
        assertEquals(20, frames.count { it.type == FrameType.AUDIO })
        assertTrue(loop.encoding)
        assertNull(failure)
    }

    private companion object {
        const val RATE = 48_000
        const val MIME = "audio/mp4a-latm"
        const val NAME = "c2.test.aac.encoder"
        const val T0_US = 1_000_000_000L
    }
}
