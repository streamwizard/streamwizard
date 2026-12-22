package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.net.LinkKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LinkHealthScreenTest {
    private val fake = FakeLinkHealth.rows

    @Test fun fakeHasTwoOrThreeRowsWithOneDown() {
        assertTrue(fake.size in 2..3)
        val down = fake.single { it.state == LinkHealthState.DOWN }
        assertNotNull(down.downText)
        assertEquals(1, fake.count { it.primary })
    }

    @Test fun stateWords() {
        assertEquals(listOf("Up", "Weak", "Down 0:42"), fake.map(::stateText))
        assertEquals(CONNECTING, stateText(fake[2].copy(downText = CONNECTING)))
    }

    @Test fun preLiveRowsShowTheirWordInTheDetail() {
        val rows = preLiveLinkRows(setOf(LinkKind.WIFI), cellularStandby = true)
        assertEquals(listOf(READY, STANDBY), rows.map(::stateText))
        assertEquals(NO_NETWORK, stateText(preLiveLinkRows(emptySet())[0]))
    }

    @Test fun idleBackupShowsIdleNotARate() {
        val idle = fake[0].copy(primary = false, sharePct = 0.0)
        assertEquals("Idle", stateText(idle))
        assertEquals("Idle", sentText(idle))
        assertEquals(kbpsText(4_800), sentText(fake[0]))
        // A primary at 0 % share is not idle: it is the link the stream starts on.
        assertEquals("Up", stateText(fake[0].copy(sharePct = 0.0)))
    }

    @Test fun fieldFormats() {
        assertEquals("38 ms", rttText(38))
        assertEquals("—", rttText(null))
        assertEquals("3.1 %", percentText(3.1))
        assertEquals("62.0 %", percentText(62.0))
    }
}
