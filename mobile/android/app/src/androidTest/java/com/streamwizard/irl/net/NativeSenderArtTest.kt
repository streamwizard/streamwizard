package com.streamwizard.irl.net

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.streamwizard.irl.media.AudioCodec
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.VideoCodec
import java.net.DatagramSocket
import java.net.InetAddress
import java.nio.ByteBuffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The real `libphone_ffi.so` on ART (SWIRL-18): `GetDirectBufferAddress` /
 * `GetDirectBufferCapacity` on the read-only, sliced direct buffers that [EncodedFrame.data] hands out (part 1 checked
 * them on HotSpot only), the secret wipe and the handle lifecycle. Nothing answers on the
 * socket, so frames are dropped as "not connected" after passing validation, which the stats
 * tell apart from "rejected".
 */
@RunWith(AndroidJUnit4::class)
class NativeSenderArtTest {

    private val silent = DatagramSocket(0, InetAddress.getLoopbackAddress())
    private val states = java.util.concurrent.CopyOnWriteArrayList<Int>()
    private var handle = 0L

    private val callbacks = object : NativeSender.Callbacks {
        override fun onKeyframeRequest() = Unit
        override fun onBitrateTarget(kbps: Int) = Unit
        override fun onStats(stats: LongArray) = Unit
        override fun onLinkStats(stats: LongArray) = Unit
        override fun onState(state: Int) {
            states += state
        }
    }

    @Before
    fun create() {
        val secret = ByteArray(32) { (it + 1).toByte() }
        handle = NativeSender.nativeCreate("00112233445566ff", secret, "127.0.0.1", silent.localPort, 2_000, 2_500, 500, 6_000, callbacks)
        assertTrue(handle > 0)
        assertTrue("secret zero-filled", secret.all { it == 0.toByte() })
    }

    @After
    fun destroy() {
        NativeSender.nativeDestroy(handle)
        silent.close()
    }

    private fun send(buf: ByteBuffer, type: FrameType = FrameType.AUDIO) =
        NativeSender.nativeSendFrame(handle, type.wireValue, 1_000, buf, buf.position(), buf.remaining())

    @Test
    fun readOnlySlicedDirectBuffersAreAccepted() {
        // Exactly what the encoders build: allocateDirect → asReadOnlyBuffer → EncodedFrame slices it.
        val direct = ByteBuffer.allocateDirect(64).apply { repeat(64) { put(it.toByte()) } }
        direct.position(10).limit(30)
        val audio = EncodedFrame(FrameType.AUDIO, AudioCodec.AAC_LC, 1_000, direct.asReadOnlyBuffer())
        val view = audio.data()
        assertTrue(view.isDirect)
        assertTrue(view.isReadOnly)
        assertFalse("dropped: not connected", send(view))
        // Restamped copies (CaptureOrderMerger's AUDIO_CONFIG) slice the read-only view again.
        assertFalse(send(audio.restamped(2_000).data()))
        val video = EncodedFrame(FrameType.KEY, VideoCodec.HEVC, 1_000, ByteBuffer.allocateDirect(8).asReadOnlyBuffer())
        assertFalse(send(video.data(), FrameType.KEY))

        val stats = SenderStats.from(NativeSender.nativeStats(handle))!!
        assertEquals("all three passed validation", 3L, stats.framesDroppedNotConnected)
        assertEquals(0L, stats.framesRejected)
        assertEquals(0L, stats.framesAccepted)
    }

    @Test
    fun rangeIsCheckedAgainstTheSliceCapacity() {
        val direct = ByteBuffer.allocateDirect(64)
        direct.position(60)
        val slice = direct.slice().asReadOnlyBuffer() // capacity 4
        assertEquals(4, slice.capacity())
        assertThrows(IllegalArgumentException::class.java) {
            NativeSender.nativeSendFrame(handle, FrameType.AUDIO.wireValue, 1, slice, 0, 5)
        }
        assertFalse(NativeSender.nativeSendFrame(handle, FrameType.AUDIO.wireValue, 1, slice, 0, 4))
    }

    @Test
    fun heapBuffersAndBadFramesThrow() {
        assertThrows(IllegalArgumentException::class.java) { send(ByteBuffer.wrap(byteArrayOf(1, 2))) }
        assertThrows(IllegalArgumentException::class.java) { send(ByteBuffer.wrap(byteArrayOf(1)).asReadOnlyBuffer()) }
        assertThrows(IllegalArgumentException::class.java) {
            NativeSender.nativeSendFrame(handle, 9, 1, ByteBuffer.allocateDirect(1), 0, 1)
        }
        assertThrows(IllegalArgumentException::class.java) {
            NativeSender.nativeSendFrame(handle, 4, -1, ByteBuffer.allocateDirect(1), 0, 1)
        }
        assertThrows(IllegalArgumentException::class.java) { send(ByteBuffer.allocateDirect(0)) }
    }

    @Test
    fun destroyedHandlesAreHarmless() {
        NativeSender.nativeDestroy(handle)
        assertTrue("last callback is stopped", states.last() == 3)
        assertFalse(send(ByteBuffer.allocateDirect(4)))
        assertThrows(IllegalStateException::class.java) { NativeSender.nativeStats(handle) }
        NativeSender.nativeDestroy(handle)
    }

    @Test
    fun badArgumentsThrowAndStillWipeTheSecret() {
        val secret = ByteArray(32) { 7 }
        assertThrows(IllegalStateException::class.java) {
            NativeSender.nativeCreate("not-hex", secret, "127.0.0.1", 7000, 2_000, 2_500, 500, 6_000, callbacks)
        }
        assertTrue(secret.all { it == 0.toByte() })
        val short = ByteArray(31) { 7 }
        val e = assertThrows(IllegalStateException::class.java) {
            NativeSender.nativeCreate("00112233445566ff", short, "127.0.0.1", 7000, 2_000, 2_500, 500, 6_000, callbacks)
        }
        assertTrue(e.message!!.contains("32 bytes"))
        assertTrue(short.all { it == 0.toByte() })
        val another = ByteArray(32) { 7 }
        val b = assertThrows(IllegalStateException::class.java) {
            NativeSender.nativeCreate("00112233445566ff", another, "127.0.0.1", 7000, 2_000, 100, 500, 6_000, callbacks)
        }
        assertTrue(b.message!!.contains("bitrate"))
        assertTrue(another.all { it == 0.toByte() })
    }
}
