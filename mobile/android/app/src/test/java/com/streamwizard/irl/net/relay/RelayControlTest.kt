package com.streamwizard.irl.net.relay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class RelayControlTest {
    private val status = RelayStatus(
        cellularUp = true, forwarding = true, carrier = "KPN", signal = 3,
        upPackets = 10, upBytes = 12_000, downPackets = 4, downBytes = 400, drops = 2,
    )

    @Test
    fun `setup round trip, with and without an ingest`() {
        for (s in listOf(RelaySetup("ingest.example.org", 7000), RelaySetup("2001:db8::1", 65535), RelaySetup("", 0))) {
            assertEquals(s, RelayControl.decodeSetup(RelayControl.encodeSetup(s)))
        }
        // A port with no host means nothing.
        val b = RelayControl.encodeSetup(RelaySetup("", 0))
        assertEquals(RelaySetup("", 0), RelayControl.decodeSetup(b))
    }

    @Test
    fun `status round trip, unknown signal and empty carrier`() {
        assertEquals(status, RelayControl.decodeStatus(RelayControl.encodeStatus(status)))
        val bare = RelayStatus(cellularUp = false, forwarding = false, carrier = "", signal = null)
        assertEquals(bare, RelayControl.decodeStatus(RelayControl.encodeStatus(bare)))
    }

    @Test
    fun `a long carrier name is cut on a character boundary`() {
        val s = status.copy(carrier = "é".repeat(100))
        val back = RelayControl.decodeStatus(RelayControl.encodeStatus(s))!!
        assertEquals("é".repeat(32), back.carrier)
    }

    @Test
    fun `truncated, oversized, bad magic, version or type are rejected`() {
        val setup = RelayControl.encodeSetup(RelaySetup("ingest.example", 7000))
        for (n in 0 until setup.size) assertNull("cut at $n", RelayControl.decodeSetup(setup.copyOf(n)))
        assertNull(RelayControl.decodeSetup(setup + 0))
        assertNull(RelayControl.decodeSetup(ByteArray(RelayControl.MAX_SIZE + 1)))
        assertNull(RelayControl.decodeSetup(setup.copyOf().also { it[0] = 'X'.code.toByte() }))
        assertNull(RelayControl.decodeSetup(setup.copyOf().also { it[4] = 2 }))
        // A STATUS is no SETUP and back.
        assertNull(RelayControl.decodeSetup(RelayControl.encodeStatus(status)))
        assertNull(RelayControl.decodeStatus(setup))

        val st = RelayControl.encodeStatus(status)
        for (n in 0 until st.size) assertNull("cut at $n", RelayControl.decodeStatus(st.copyOf(n)))
        assertNull(RelayControl.decodeStatus(st + 0))
        // The length passed in counts, not the buffer's.
        assertEquals(status, RelayControl.decodeStatus(st + ByteArray(20), st.size))
    }

    @Test
    fun `bad fields are rejected`() {
        val setup = RelayControl.encodeSetup(RelaySetup("ab", 7000))
        // Host with a space, a NUL, or port 0 with a host.
        assertNull(RelayControl.decodeSetup(setup.copyOf().also { it[it.size - 1] = ' '.code.toByte() }))
        assertNull(RelayControl.decodeSetup(setup.copyOf().also { it[it.size - 1] = 0 }))
        assertNull(RelayControl.decodeSetup(setup.copyOf().also { it[6] = 0; it[7] = 0 }))
        // Host length longer than the datagram.
        assertNull(RelayControl.decodeSetup(setup.copyOf().also { it[8] = 3 }))

        val st = RelayControl.encodeStatus(status)
        assertNull(RelayControl.decodeStatus(st.copyOf().also { it[6] = 4 })) // unknown flag
        assertNull(RelayControl.decodeStatus(st.copyOf().also { it[7] = 5 })) // signal 5
        assertNull(RelayControl.decodeStatus(st.copyOf().also { it[8] = 0x80.toByte() })) // negative counter
        assertNull(RelayControl.decodeStatus(st.copyOf().also { it[48] = 65 })) // carrier over the max
    }

    @Test
    fun `encode refuses what decode would refuse`() {
        assertThrows(IllegalArgumentException::class.java) { RelayControl.encodeSetup(RelaySetup("a b", 7000)) }
        assertThrows(IllegalArgumentException::class.java) { RelayControl.encodeSetup(RelaySetup("a", 0)) }
        assertThrows(IllegalArgumentException::class.java) { RelayControl.encodeSetup(RelaySetup("a".repeat(254), 7000)) }
        assertTrue(RelayControl.encodeSetup(RelaySetup("a".repeat(253), 7000)).size <= RelayControl.MAX_SIZE)
    }

    @Test
    fun `toString hides the ingest`() {
        assertEquals("RelaySetup(ingest set)", RelaySetup("ingest.example", 7000).toString())
    }
}
