package com.streamwizard.irl.ui.screens.live

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveAudioTest {
    @Test
    fun meterFractionMapsFloorToFullScale() {
        assertEquals(0f, meterFraction(-90.0), 0f)
        assertEquals(0f, meterFraction(METER_FLOOR_DBFS), 0f)
        assertEquals(0.5f, meterFraction(-30.0), 1e-6f)
        assertEquals(1f, meterFraction(0.0), 0f)
        assertEquals(1f, meterFraction(3.0), 0f)
    }

    @Test
    fun gainLabelShowsSignAndRounds() {
        assertEquals("+3 dB", gainLabel(3f))
        assertEquals("0 dB", gainLabel(0.2f))
        assertEquals("-6 dB", gainLabel(-6f))
    }

    @Test
    fun evRowOnLiveViewSitsAboveTheMeterPlate() {
        val meterTop = MIC_PLATE_BOTTOM.value + MIC_PLATE_MIN_HEIGHT.value
        assertTrue(EV_ROW_BOTTOM_ON_LIVE.value >= meterTop + 8f)
    }
}
