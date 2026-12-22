package com.streamwizard.irl.net

import com.streamwizard.irl.settings.InMemoryIngestRegions
import com.streamwizard.irl.settings.createSessionIn
import com.streamwizard.irl.stream.FakeSessionApi
import java.net.DatagramSocket
import java.net.InetAddress
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * SWIRL-314 two-region check against real ingests (skipped unless both are set):
 * `SWL_REGION_PING_FAST` and `SWL_REGION_PING_SLOW` are `host:port` of two ingests' live UDP ports,
 * the slow one behind a netem delay (`scripts/av-sync/link-shape.sh loss 0 <ms> 0 <s>`). The slow
 * region is listed first, as the server default, so only the pings can pick the fast one.
 */
class RegionPingRigTest {
    private fun endpoint(env: String): IngestEndpoint? =
        System.getenv(env)?.split(':')?.takeIf { it.size == 2 }?.let { (h, p) -> IngestEndpoint(h, p.toInt()) }

    @Test
    fun `Auto picks the faster of two real ingests and falls back when none answers`() = runBlocking {
        val fast = endpoint("SWL_REGION_PING_FAST")
        val slow = endpoint("SWL_REGION_PING_SLOW")
        assumeTrue("SWL_REGION_PING_FAST and _SLOW not set", fast != null && slow != null)
        val pinger = UdpEchoPinger()
        for (target in listOf(slow!!, fast!!)) println("rtt ${target.host}:${target.port}: ${pinger.rtts(target)} us")

        val api = FakeSessionApi()
        api.regions = RegionsResult.Success(listOf(IngestRegion("slow", "Slow", slow), IngestRegion("fast", "Fast", fast)), "slow")
        api.createSessionIn(InMemoryIngestRegions(), pinger)

        val closed = List(2) { DatagramSocket(0, InetAddress.getLoopbackAddress()).use { it.localPort } } // nobody listens after close
        api.regions = RegionsResult.Success(closed.mapIndexed { i, port -> IngestRegion("dead$i", "Dead", IngestEndpoint("127.0.0.1", port)) }, "dead0")
        api.createSessionIn(InMemoryIngestRegions(), pinger)

        assertEquals(listOf("fast", null), api.createRegions)
    }
}
