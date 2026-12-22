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

/** The link calls of [ProtocolUplink] (SWIRL-35). */
class ProtocolUplinkLinksTest {
    private val native = FakeSenderNative()
    private val encoder = FakeEncoder()
    private val logs = CopyOnWriteArrayList<String>()
    private val uplink = ProtocolUplink(encoder, native, Dispatchers.IO, log = { logs += it })
    private val endpoint = IngestEndpoint("10.0.2.2", 7000)

    private fun started() = assertTrue(runBlocking { uplink.start(session(), endpoint) })

    @Test
    fun `without a link the sender starts as before SWIRL-35 with link 0 wifi unbound`() {
        started()
        val c = native.created.single()
        assertEquals(Triple(0, LinkKind.WIFI.wireValue, 0L), Triple(c.linkId, c.linkKind, c.networkHandle))
        assertEquals("10.0.2.2", c.host)
    }

    @Test
    fun `the first link names kind, network and endpoint, links are added, rebound and removed`() {
        val cell = IngestEndpoint("203.0.113.7", 7001)
        val first = LinkSpec(1, LinkKind.CELLULAR, 77, cell)
        assertTrue(runBlocking { uplink.start(session(), endpoint, link = first) })
        val c = native.created.single()
        assertEquals(Triple(1, 2, 77L), Triple(c.linkId, c.linkKind, c.networkHandle))
        assertEquals("203.0.113.7" to 7001, c.host to c.port)
        assertEquals(first, uplink.firstLink)

        assertEquals(LinkResult.OK, uplink.addLink(LinkSpec(0, LinkKind.WIFI, 55, endpoint)))
        assertTrue(uplink.rebindLink(0, 56))
        assertTrue(uplink.removeLink(1))
        val h = native.linkCalls.first().handle
        assertEquals(
            listOf(
                FakeSenderNative.LinkCall("add", h, 0, 1, 55, "10.0.2.2", 7000),
                FakeSenderNative.LinkCall("rebind", h, 0, networkHandle = 56),
                FakeSenderNative.LinkCall("remove", h, 1),
            ),
            native.linkCalls,
        )

        // Per-link stats from the callback, 26 values per link.
        val v = LongArray(2 * SenderLinkStats.LEN)
        val n = SenderLinkStats.LEN
        // Link 0: wifi, alive, primary, srtt 12.3 ms ± 1.5, loss 0.4 %, video 100 %, 31 in flight
        // (36 KiB), 2768 kbit/s delivered; link 1: cellular, dead.
        mapOf(
            1 to 1L, 2 to 1L, 3 to 1L, 4 to 12_300L, 11 to 4L, 12 to 1_000L,
            21 to 1_500L, 22 to 31L, 23 to 37_000L, 24 to 2_768L, 25 to 80_000L, 26 to 100L,
            n to 1L, n + 1 to 2L, n + 26 to 10L, n + 27 to 3L,
        ).forEach { (i, x) -> v[i] = x }
        native.callbacks!!.onLinkStats(v)
        val l = uplink.linkStats.value
        assertEquals(2, l.size)
        assertEquals(SenderLinkStats.listFrom(v), l)
        assertEquals(LinkKind.WIFI, l[0].kind)
        assertTrue(l[0].alive && l[0].primary)
        assertEquals(12_300L, l[0].srttUs)
        assertEquals(1_000L, l[0].videoSharePermille)
        assertEquals(1_500L, l[0].rttvarUs)
        assertEquals(31L, l[0].inflightPackets)
        assertEquals(37_000L, l[0].inflightBytes)
        assertEquals(2_768L, l[0].deliveredKbps)
        assertEquals(80_000L, l[0].ingestAgeUs)
        assertEquals(100, l[0].limitPercent)
        assertEquals(LimitState.FREE, l[0].limitState)
        assertEquals(LinkKind.CELLULAR, l[1].kind)
        assertFalse(l[1].alive)
        assertEquals(10, l[1].limitPercent)
        assertEquals(LimitState.CAPPED, l[1].limitState)

        uplink.close()
        assertEquals(LinkResult.STOPPED, uplink.addLink(LinkSpec(2, LinkKind.ETHERNET, 1, endpoint)))
        assertFalse(uplink.removeLink(0))
        assertFalse(uplink.rebindLink(0, 1))
        assertEquals("no native calls after close", 3, native.linkCalls.size)
    }

    @Test
    fun `link shares go to native sorted by link id, nothing before start or after close`() {
        assertFalse(uplink.setLinkShares(mapOf(0 to 90)))
        started()
        assertTrue(uplink.setLinkShares(mapOf(1 to 10, 0 to 90, 2 to 100)))
        assertTrue(uplink.setLinkShares(emptyMap()))
        val h = native.shareCalls.first().first
        assertEquals(
            listOf(Triple(h, listOf(0, 1, 2), listOf(90, 10, 100)), Triple(h, emptyList<Int>(), emptyList<Int>())),
            native.shareCalls,
        )
        uplink.close()
        assertFalse(uplink.setLinkShares(mapOf(0 to 1)))
        assertEquals(2, native.shareCalls.size)
    }

    @Test
    fun `link limits go to native sorted by link id with the when-alone code`() {
        assertFalse(uplink.setLinkLimits(mapOf(0 to 10), WhenAlone.USE_FULLY))
        started()
        assertTrue(uplink.setLinkLimits(mapOf(1 to 10, 0 to 100, 2 to 0), WhenAlone.KEEP_LIMIT))
        val h = native.limitCalls.first().handle
        assertEquals(listOf(FakeSenderNative.LimitCall(h, listOf(0, 1, 2), listOf(100, 10, 0), 1)), native.limitCalls)
        uplink.close()
        assertFalse(uplink.setLinkLimits(emptyMap(), WhenAlone.USE_FULLY))
        assertEquals(1, native.limitCalls.size)
    }

    @Test
    fun `a refused link is logged without its endpoint`() {
        started()
        val refusing = object : SenderNative by native {
            override fun addLink(handle: Long, linkId: Int, linkKind: Int, networkHandle: Long, host: String?, port: Int): Int =
                throw IllegalArgumentException("unknown link kind $linkKind")
        }
        val u = ProtocolUplink(encoder, refusing, Dispatchers.IO, log = { logs += it })
        assertTrue(runBlocking { u.start(session("0123456789abcdef"), endpoint) })
        assertEquals(LinkResult.INVALID, u.addLink(LinkSpec(0, LinkKind.OTHER, 0, IngestEndpoint("secret-host.example", 1))))
        assertTrue(logs.any { it.contains("refused") })
        assertFalse(logs.any { it.contains("secret-host") })
    }

    @Test
    fun `link stats ignore a partial block`() {
        assertEquals(1, SenderLinkStats.listFrom(LongArray(SenderLinkStats.LEN + 5)).size)
        assertTrue(SenderLinkStats.listFrom(LongArray(0)).isEmpty())
        assertEquals(LinkKind.OTHER, LinkKind.fromWire(99))
    }

    /** SWIRL-476: the power counters at L28..L34 (crates/phone-ffi README), per link block. */
    @Test
    fun `link stats read the power counters of each link`() {
        val n = SenderLinkStats.LEN
        val l = SenderLinkStats.listFrom(LongArray(2 * n) { (it % n).toLong() + 100 * (it / n) })[1]
        assertEquals(
            listOf(128L, 129L, 130L, 131L, 132L, 133L, 134L),
            listOf(l.probesSent, l.keepalivesSent, l.audioCopies, l.fecRepairs, l.sendSyscalls, l.rxWakes, l.rxDatagrams),
        )
    }

    @Test
    fun `the uplink passes the normal power switches by default`() {
        started()
        assertEquals(NativeSender.PowerSwitches(100, true, 2_000, standbySilent = false), native.created.single().power)
        assertEquals(false, NativeSender.PowerSwitches().standbySilent)
    }
}
