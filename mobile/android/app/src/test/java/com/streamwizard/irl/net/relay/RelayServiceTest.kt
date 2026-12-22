package com.streamwizard.irl.net.relay

import android.net.NetworkCapabilities
import org.junit.Assert.assertEquals
import org.junit.Test

class RelayServiceTest {
    @Test
    fun `the upstream is Wi-Fi only when a debug build asks for it`() {
        assertEquals(NetworkCapabilities.TRANSPORT_CELLULAR, upstreamTransport(wifiAsked = false, debugBuild = true))
        assertEquals(NetworkCapabilities.TRANSPORT_CELLULAR, upstreamTransport(wifiAsked = true, debugBuild = false))
        assertEquals(NetworkCapabilities.TRANSPORT_CELLULAR, upstreamTransport(wifiAsked = false, debugBuild = false))
        assertEquals(NetworkCapabilities.TRANSPORT_WIFI, upstreamTransport(wifiAsked = true, debugBuild = true))
    }
}
