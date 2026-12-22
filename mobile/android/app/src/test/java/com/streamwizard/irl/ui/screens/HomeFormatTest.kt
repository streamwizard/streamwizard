package com.streamwizard.irl.ui.screens

import android.os.PowerManager
import com.streamwizard.irl.settings.KeyStatus
import com.streamwizard.irl.ui.screens.HomeTransport.CELLULAR
import com.streamwizard.irl.ui.screens.HomeTransport.WIFI
import com.streamwizard.irl.ui.screens.MissingItem.NETWORK
import com.streamwizard.irl.ui.screens.MissingItem.SIGN_IN
import com.streamwizard.irl.ui.screens.MissingItem.NO_KEY
import com.streamwizard.irl.ui.screens.MissingItem.PICK_KEY
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HomeFormatTest {

    @Test
    fun `rows merge networks per transport, Wi-Fi first`() {
        val rows = connectionRows(
            listOf(NetworkSeen(CELLULAR, true), NetworkSeen(WIFI, false), NetworkSeen(WIFI, true)),
        )
        assertEquals(listOf(ConnectionRow(WIFI, true), ConnectionRow(CELLULAR, true)), rows)
        assertEquals(emptyList<ConnectionRow>(), connectionRows(emptyList()))
        assertEquals(listOf(ConnectionRow(CELLULAR, false)), connectionRows(listOf(NetworkSeen(CELLULAR, false))))
    }

    @Test
    fun `summary counts validated rows`() {
        assertEquals("No connection yet.", summaryText(emptyList()))
        assertEquals("No connection yet.", summaryText(listOf(ConnectionRow(WIFI, false))))
        assertEquals("1 connection ready.", summaryText(listOf(ConnectionRow(WIFI, true), ConnectionRow(CELLULAR, false))))
        assertEquals("2 connections ready.", summaryText(listOf(ConnectionRow(WIFI, true), ConnectionRow(CELLULAR, true))))
    }

    @Test
    fun `ready only when network, ingest key and sign-in are all there`() {
        assertEquals(HomeReadiness("Ready to go live", emptyList()), homeReadiness(networkOk = true, keyStatus = KeyStatus.READY, signedIn = true))
        assertEquals(HomeReadiness("Almost ready", listOf(NETWORK)), homeReadiness(networkOk = false, keyStatus = KeyStatus.READY, signedIn = true))
        assertEquals(HomeReadiness("Almost ready", listOf(NO_KEY)), homeReadiness(networkOk = true, keyStatus = KeyStatus.NONE, signedIn = true))
        assertEquals(HomeReadiness("Almost ready", listOf(PICK_KEY)), homeReadiness(networkOk = true, keyStatus = KeyStatus.PICK, signedIn = true))
        assertEquals(HomeReadiness("Almost ready", listOf(SIGN_IN)), homeReadiness(networkOk = true, keyStatus = KeyStatus.READY, signedIn = false))
        assertEquals(listOf(NETWORK, NO_KEY, SIGN_IN), homeReadiness(networkOk = false, keyStatus = KeyStatus.NONE, signedIn = false).missing)
    }

    @Test
    fun `an unchecked or unreadable key list is not missing`() {
        assertEquals(emptyList<MissingItem>(), homeReadiness(networkOk = true, keyStatus = null, signedIn = true).missing)
        assertEquals(emptyList<MissingItem>(), homeReadiness(networkOk = true, keyStatus = KeyStatus.UNKNOWN, signedIn = true).missing)
    }

    @Test
    fun cloudObsOffOrStartingIsNotReady() {
        val ready = { obs: com.streamwizard.irl.net.CloudObsState? -> homeReadiness(networkOk = true, keyStatus = KeyStatus.READY, signedIn = true, cloudObs = obs) }
        assertEquals(HomeReadiness("Your Cloud OBS is off", listOf(MissingItem.CLOUD_OBS_OFF)), ready(com.streamwizard.irl.net.CloudObsState.OFF))
        assertEquals(HomeReadiness("Your Cloud OBS is starting…", emptyList()), ready(com.streamwizard.irl.net.CloudObsState.STARTING))
        assertEquals(
            HomeReadiness("Almost ready", listOf(NETWORK, MissingItem.CLOUD_OBS_STARTING)),
            homeReadiness(networkOk = false, keyStatus = KeyStatus.READY, signedIn = true, cloudObs = com.streamwizard.irl.net.CloudObsState.STARTING),
        )
        assertEquals("Ready to go live", ready(com.streamwizard.irl.net.CloudObsState.RUNNING).headline)
        assertEquals("Ready to go live", ready(com.streamwizard.irl.net.CloudObsState.NONE).headline)
        assertEquals("Ready to go live", ready(null).headline)
    }

    @Test
    fun `battery is low at 20 percent or less, hot only from Android's CRITICAL thermal status`() {
        assertTrue(batteryLow(20))
        assertFalse(batteryLow(21))
        assertEquals("15 % · Low", batteryText(15))
        assertEquals("21 %", batteryText(21))
        // SWIRL-350: a hot battery alone is no warning; below CRITICAL the tile stays plain.
        assertEquals("43 °C", temperatureText(431))
        assertNull(homeHeatWord(PowerManager.THERMAL_STATUS_MODERATE))
        assertNull(homeHeatWord(PowerManager.THERMAL_STATUS_SEVERE))
        assertEquals("46 °C", temperatureText(461, thermalStatus = PowerManager.THERMAL_STATUS_SEVERE))
        assertEquals("too hot", homeHeatWord(PowerManager.THERMAL_STATUS_CRITICAL))
        assertEquals("46 °C · too hot", temperatureText(461, thermalStatus = PowerManager.THERMAL_STATUS_CRITICAL))
        assertEquals("115 °F · too hot", temperatureText(461, fahrenheit = true, thermalStatus = PowerManager.THERMAL_STATUS_CRITICAL))
    }

    @Test
    fun `numbers use a non-breaking space`() {
        assertEquals("6 Mbit/s", bitrateText(6_000))
        assertEquals("2.5 Mbit/s", bitrateText(2_500))
        assertEquals("0.8 Mbit/s", bitrateText(800))
        assertEquals("12 Mbit/s", bitrateText(12_000))
        assertEquals("1 Mbit/s", bitrateText(990))
        assertEquals("1080p · 30 fps", videoText(1080, 30))
        assertEquals("82 %", batteryText(82))
        assertEquals("31 °C", temperatureText(312))
        assertEquals("32 °C", temperatureText(315))
        assertEquals("-2 °C", temperatureText(-21))
        assertEquals("88 °F", temperatureText(312, fahrenheit = true))
        assertEquals("28 °F", temperatureText(-21, fahrenheit = true))
    }
}
