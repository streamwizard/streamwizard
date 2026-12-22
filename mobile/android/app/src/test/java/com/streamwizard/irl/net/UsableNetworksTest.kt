package com.streamwizard.irl.net

import com.streamwizard.irl.stream.SessionRecovery
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** [UsableNetworks] with a fake clock in ms (status times in µs). */
class UsableNetworksTest {

    private var nowMs = 0L
    private val n = UsableNetworks<String> { nowMs * 1_000 }

    @Test
    fun `usable while any network is validated, since the last change of that set`() {
        assertFalse(n.status.usable)
        nowMs = 100
        n.onCapabilities("wifi", isValidated = true)
        assertEquals(NetworkStatus(true, 100_000), n.status)
        nowMs = 200
        n.onCapabilities("wifi", isValidated = true) // signal strength update: no change
        assertEquals(NetworkStatus(true, 100_000), n.status)
        nowMs = 300
        n.onCapabilities("cell", isValidated = true)
        assertEquals(NetworkStatus(true, 300_000), n.status)
        nowMs = 400
        n.onLost("wifi")
        assertEquals(NetworkStatus(true, 400_000), n.status) // cellular left, timer restarts
        nowMs = 500
        n.onCapabilities("cell", isValidated = false)
        assertEquals(NetworkStatus(false, 500_000), n.status)
        nowMs = 600
        n.onLost("cell")
        assertEquals(NetworkStatus(false, 500_000), n.status)
    }

    /**
     * SWIRL-273: aeroplane mode + Wi-Fi off for 20 s. The VPN (the app's default network) never
     * reaches the tracker (the request asks for NOT_VPN), so the outage shows as "not usable" and
     * the silent ingest causes no new session request. The old session answers when it is back.
     */
    @Test
    fun `no network means no new session request`() {
        val r = SessionRecovery()
        n.onCapabilities("wifi", isValidated = true)
        n.onCapabilities("cell", isValidated = true)
        r.reset(0)
        r.onUplink(UplinkState.CONNECTED, nowMs)
        nowMs = 10_000
        val requests = mutableListOf<Long>()
        while (nowMs < 40_000) {
            nowMs += 100
            when (nowMs) {
                10_100L -> { n.onLost("cell"); n.onLost("wifi") }
                13_100L -> r.onUplink(UplinkState.DISCONNECTED, nowMs)
                30_100L -> n.onCapabilities("wifi", isValidated = true)
                31_100L -> r.onUplink(UplinkState.CONNECTED, nowMs)
            }
            r.onNetwork(n.status)
            if (r.poll(nowMs)) requests += nowMs
        }
        assertEquals(emptyList<Long>(), requests)
        assertTrue(n.status.usable)
    }
}
