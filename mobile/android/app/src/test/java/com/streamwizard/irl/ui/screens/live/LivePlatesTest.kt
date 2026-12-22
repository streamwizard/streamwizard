package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.ui.screens.LOCK_BADGE_EDGE
import com.streamwizard.irl.net.CloudObsState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LivePlatesTest {
    @Test
    fun lockBadgeOnLiveViewSitsUnderTheStatusPlate() {
        val plateBottom = LIVE_EDGE.value + STATUS_PLATE_MIN_HEIGHT.value
        assertTrue(LOCK_BADGE_TOP_ON_LIVE.value >= plateBottom + 8f)
        assertEquals(128f, LOCK_BADGE_TOP_ON_LIVE.value, 0f)
    }

    @Test
    fun lockBadgeOnLiveViewIsLowerThanTheTestScreenDefault() {
        assertTrue(LOCK_BADGE_TOP_ON_LIVE.value > LOCK_BADGE_EDGE.value)
    }

    @Test
    fun cloudObsChipWordsAndNoChipWithoutAnInstance() {
        assertEquals("OBS on", cloudObsText(CloudObsState.RUNNING))
        assertEquals("OBS starting", cloudObsText(CloudObsState.STARTING))
        assertEquals("OBS off", cloudObsText(CloudObsState.OFF))
        assertNull(cloudObsText(CloudObsState.NONE))
        assertNull(cloudObsText(null))
    }
}
