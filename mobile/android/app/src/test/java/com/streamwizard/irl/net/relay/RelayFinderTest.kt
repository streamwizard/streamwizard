package com.streamwizard.irl.net.relay

import com.streamwizard.irl.net.relay.RelayFinder.Companion.dropReason
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RelayFinderTest {
    @Test
    fun `a relay's PTR and TXT answers are kept, others are dropped with a reason`() {
        // The PTR's registration type as Android reports it, in any case.
        assertNull(dropReason("_swlrelay._udp.local.", "aa:bb:cc:dd:ee:ff"))
        assertNull(dropReason("_SWLRELAY._UDP.local.", "aa:bb:cc:dd:ee:ff"))
        assertEquals("other service type", dropReason("_ipp._tcp.local.", "aa:bb:cc:dd:ee:ff"))
        assertEquals("no service type", dropReason(null, "aa:bb:cc:dd:ee:ff"))
        assertEquals("no device address", dropReason("_swlrelay._udp.local.", null))
        assertEquals("no device address", dropReason("_swlrelay._udp.local.", " "))
    }
}
