package com.streamwizard.irl.media.encoder

import android.graphics.SurfaceTexture
import android.media.MediaCodec
import android.view.Surface
import com.streamwizard.irl.media.CaptureTimestampMapper
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.PtsClock
import com.streamwizard.irl.media.VideoCodec
import java.nio.ByteBuffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowMediaCodec

/** A codec that fails while its output is read is a video fault the watchdog restarts, never a crash. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], shadows = [MediaCodecVideoEncoderTest.FailingCodec::class])
class MediaCodecVideoEncoderTest {
    /** An encoder with an input surface whose output buffers cannot be read. */
    @Implements(MediaCodec::class)
    class FailingCodec : ShadowMediaCodec() {
        @Implementation
        protected fun createInputSurface(): Surface = Surface(SurfaceTexture(0))

        @Implementation
        override fun getBuffer(input: Boolean, index: Int): ByteBuffer = throw IllegalStateException("codec is in the error state")
    }

    private val errors = ArrayList<String>()
    private val frames = ArrayList<EncodedFrame>()
    private lateinit var codec: MediaCodec
    private val encoder = MediaCodecVideoEncoder(
        "c2.test.hevc.encoder",
        EncoderSettings(VideoCodec.HEVC, 1280, 720, 30, 4_000_000, BitrateMode.CBR, 2, null, "encoder default", lowLatency = false),
        CaptureTimestampMapper(PtsClock.BOOTTIME, { 0 }, { 0 }, { 0 }),
        { frames += it },
        createCodec = { MediaCodec.createEncoderByType(MIME).also { codec = it } },
        onError = { errors += it },
    )

    @Before
    fun codecs() = ShadowMediaCodec.addEncoder(MIME, ShadowMediaCodec.CodecConfig(8_192, 8_192) { _, _ -> })

    @After
    fun clear() {
        encoder.stop()
        ShadowMediaCodec.clearCodecs()
    }

    @Test
    fun `an output buffer that cannot be read is one encoder error, later callbacks do nothing`() {
        encoder.start()
        val info = MediaCodec.BufferInfo().apply { set(0, 16, 1_000, 0) }
        // Both were queued on the codec thread before its error callback.
        encoder.callback.onOutputBufferAvailable(codec, 0, info)
        encoder.callback.onOutputBufferAvailable(codec, 1, info)
        assertEquals(listOf("Encoder error: IllegalStateException"), errors)
        assertTrue(frames.isEmpty())
    }

    private companion object {
        const val MIME = "video/hevc"
    }
}
