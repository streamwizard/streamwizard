package com.streamwizard.irl.net

import com.streamwizard.irl.media.AudioCodec
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.VideoCodec
import com.streamwizard.irl.media.VideoEncoderControl
import java.nio.ByteBuffer
import java.time.Instant
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class FakeEncoder : VideoEncoderControl {
    val keyframes = CopyOnWriteArrayList<Unit>()
    val bitrates = CopyOnWriteArrayList<Int>()

    override fun requestKeyframe() {
        keyframes += Unit
    }

    override fun setBitrate(bps: Int) {
        bitrates += bps
    }
}
