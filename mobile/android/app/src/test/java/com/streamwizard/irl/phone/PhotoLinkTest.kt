package com.streamwizard.irl.phone

import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.net.SenderStats
import com.streamwizard.irl.net.UplinkState
import com.streamwizard.irl.stream.RecoveryState
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the stream leaves for a photo, and how large that makes the photo. */
class PhotoLinkTest {
    private fun live(videoKbps: Int, maxKbps: Int = 6_000) = PhotoLink(live = true, videoKbps = videoKbps, maxKbps = maxKbps)

    @Test
    fun `the better the stream goes, the larger the photo`() {
        assertEquals(listOf(PhotoSize.FULL_HD, PhotoSize.FULL_HD, PhotoSize.MEDIUM, PhotoSize.MEDIUM, PhotoSize.SMALL), listOf(6_000, 3_000, 2_999, 1_000, 999).map { live(it).photoSize })
        assertEquals("not known yet", PhotoSize.MEDIUM, live(0).photoSize)
        assertEquals("no stream to spare", PhotoSize.FULL_HD, PhotoLink(live = false).photoSize)
        assertEquals("the streamer's own limit is reached", PhotoSize.FULL_HD, live(2_300, maxKbps = 2_500).photoSize)
    }

    @Test
    fun `a photo takes a tenth of the video's speed`() {
        assertEquals(listOf(75_000, 37_500, 12_500, 4_000), listOf(6_000, 3_000, 1_000, 200).map { live(it).bytesPerSecond })
        assertEquals(listOf(16_000, 16_000, 12_500, 4_000), listOf(6_000, 3_000, 1_000, 200).map { live(it).pieceBytes })
    }

    @Test
    fun `trouble is a lost connection, or video that waits or was thrown away`() {
        fun stats(waitingUs: Long = 0, dropped: Long = 0) = SenderStats.from(LongArray(SenderStats.LEN))!!.copy(bitrateKbps = 2_000, pacerQueueUs = waitingUs, framesDroppedPacer = dropped)
        val fine = StreamState(phase = StreamPhase.STREAMING, uplink = ProtocolUplink.Status(UplinkState.CONNECTED), senderStats = stats(), maxBitrateKbps = 5_000)
        var state = fine
        var nowMs = 0L
        val watch = PhotoLinkWatch({ state }, { nowMs })
        assertEquals(PhotoLink(live = true, videoKbps = 2_000, maxKbps = 5_000), watch.now())

        fun troubled(s: StreamState): Boolean { state = s; return watch.now().struggling }
        assertTrue(troubled(fine.copy(uplink = ProtocolUplink.Status(UplinkState.DISCONNECTED))))
        assertTrue(troubled(fine.copy(recovery = RecoveryState.WAITING_FOR_NETWORK)))
        assertTrue(troubled(fine.copy(senderStats = stats(waitingUs = 150_000))))
        assertFalse(troubled(fine))

        assertTrue(troubled(fine.copy(senderStats = stats(dropped = 4))))
        nowMs = 2_900
        assertTrue("for a moment after", troubled(state))
        nowMs = 3_100
        assertFalse(troubled(state))
        assertFalse("no stream", troubled(StreamState()))
    }

    @Test
    fun `a photo is made smaller, never larger, and keeps its shape`() {
        assertEquals(1280 to 720, fitted(1920, 1080, 720))
        assertEquals(540 to 960, fitted(1080, 1920, 540))
        assertEquals(1280 to 720, fitted(1280, 720, 1080))
    }

    @Test
    fun `a busy picture loses some quality instead of taking longer`() {
        val tried = mutableListOf<Int>()
        fun at(maxBytes: Int) = smallEnough(maxBytes) { quality -> tried += quality; ByteArray(quality * 1_000) }.size
        assertEquals(80_000, at(100_000))
        assertEquals(50_000, at(60_000))
        assertEquals("then this is what it is", 35_000, at(10_000))
        assertEquals(listOf(80, 80, 65, 50, 80, 65, 50, 35), tried)
    }
}
