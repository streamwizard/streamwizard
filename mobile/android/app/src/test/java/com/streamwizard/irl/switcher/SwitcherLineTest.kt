package com.streamwizard.irl.switcher

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-491: the live view's calm switcher line, with the website's words. */
class SwitcherLineTest {
    private val settings = parseSwitcherSettings(SwitcherSettingsTest.FULL)!!.copy(hold = null)
    private val obs = mapOf("s-irl" to "IRL", "s-brb" to "BRB", "s-cam" to "Cam 2")
    private val now = 1_000_000L

    private fun line(
        frame: SwitcherStatus?,
        age: Long = 0,
        s: SwitcherSettings? = settings,
        current: String? = "s-irl",
        acted: Long? = null,
        privacy: Boolean = false,
    ) = switcherLine(SwitcherLineInput(s, frame, age, now, acted, obs, current, privacy))

    @Test
    fun `nothing while all is well, off, or without settings`() {
        assertNull(line(SwitcherStatus("live")))
        assertNull(line(SwitcherStatus("idle")))
        assertNull(line(SwitcherStatus("blind")))
        assertNull(line(SwitcherStatus("live"), s = null))
        assertNull(line(SwitcherStatus("degraded"), s = settings.copy(setup = SwitcherSetup.OFF)))
        assertNull(line(SwitcherStatus("live", mode = "obs_unavailable")))
        assertNull(line(SwitcherStatus("future_state", mode = "future_mode")))
        // No frame, OBS on one of the switcher's own scenes.
        assertNull(line(null))
    }

    @Test
    fun `a switch building up counts down`() {
        val bad = SwitcherStatus("live", progress = SwitcherProgress("fallback", 1_200, 4_000))
        assertEquals(SwitcherLine(SwitcherLineKind.DEGRADED, "Bad connection", "OBS switches scene in 3 s."), line(bad))
        val gone = SwitcherStatus("live", progress = SwitcherProgress("offline", 1_000, 4_000))
        // Toward the connection-lost scene the time runs on without frames.
        assertEquals("OBS switches scene in 1 s.", line(gone, age = 2_500)!!.detail)
        assertEquals(SwitcherLineKind.OFFLINE, line(gone)!!.kind)
        assertEquals("No picture coming in", line(gone)!!.title)
    }

    @Test
    fun `switched shows until the way back counts down`() {
        assertEquals(
            SwitcherLine(SwitcherLineKind.OFFLINE, "Connection lost", "OBS shows the connection-lost scene until your stream is back."),
            line(SwitcherStatus("offline")),
        )
        assertEquals(
            "OBS shows another scene until your connection is good again.",
            line(SwitcherStatus("degraded"))!!.detail,
        )
        assertEquals("Back to live in 2 s.", line(SwitcherStatus("degraded", progress = SwitcherProgress("recover", 4_100, 6_000)))!!.detail)
        assertEquals("Back to live in 4 s.", line(SwitcherStatus("startup", progress = SwitcherProgress("recover", 0, 4_000)))!!.detail)
        assertNull(line(SwitcherStatus("startup", progress = SwitcherProgress("fallback", 0, 4_000))))
    }

    @Test
    fun `no countdown back while the connection is still bad`() {
        val bad = SwitcherStatus("degraded", progress = SwitcherProgress("recover", 0, 6_000))
        assertEquals("OBS shows another scene until your connection is good again.", line(bad)!!.detail)
    }

    @Test
    fun `not streaming only a hold or a pause shows`() {
        fun off(frame: SwitcherStatus, s: SwitcherSettings = settings) =
            switcherLine(SwitcherLineInput(s, frame, 0, now, null, obs, "s-cam", live = false))
        assertNull(off(SwitcherStatus("offline")))
        assertNull(off(SwitcherStatus("degraded")))
        assertEquals(SwitcherLineKind.PAUSED, off(SwitcherStatus("paused", pauseReason = "unmanaged_scene"))!!.kind)
        val held = parseSwitcherSettings(SwitcherSettingsTest.FULL)!!.copy(hold = SwitcherHold("s-cam", "Cam 2", null))
        assertEquals(SwitcherLineKind.HOLD, switcherLine(SwitcherLineInput(held, null, 0, now, null, obs, "s-cam", live = false))!!.kind)
    }

    @Test
    fun `paused on a scene of your own offers the way back`() {
        val paused = SwitcherStatus("paused", mode = "paused", pauseReason = "unmanaged_scene", actualScene = SwitcherOnAir("s-cam", "old name", "other"))
        assertEquals(
            SwitcherLine(
                SwitcherLineKind.PAUSED,
                "Paused, you picked the scene Cam 2",
                "It starts again when you go to one of its own scenes.",
                SwitcherAction.GoBack("s-irl", "IRL"),
            ),
            line(paused, current = "s-cam"),
        )
        // OBS does not list the first live scene: no button.
        assertNull(switcherLine(SwitcherLineInput(settings, paused, 0, now, null, mapOf("s-cam" to "Cam 2"), "s-cam"))!!.action)
        val manual = line(SwitcherStatus("paused", pauseReason = "manual_change"))!!
        assertEquals("You changed the scene yourself" to null, manual.title to manual.action)
    }

    @Test
    fun `without status for 15 s the pause comes from OBS and the hold from the saved row`() {
        val old = SwitcherStatus("live")
        val picked = line(old, age = SWITCHER_STATUS_STALE_MS, current = "s-cam")!!
        assertEquals("Paused, you picked the scene Cam 2", picked.title)
        assertEquals(SwitcherAction.GoBack("s-irl", "IRL"), picked.action)
        assertEquals("Paused, you picked another scene", line(null, current = "s-unknown")!!.title)
        val held = line(null, s = settings.copy(hold = SwitcherHold("s-cam", "Cam 2", null)), current = "s-cam")!!
        assertEquals(SwitcherLine(SwitcherLineKind.HOLD, "Holding Cam 2", "The switcher waits until you release it.", SwitcherAction.Release), held)
        // An expired hold is none.
        assertNull(line(null, s = settings.copy(hold = SwitcherHold("s-irl", "IRL", now - 1))))
    }

    @Test
    fun `a frame decides the hold, except just after a hold or release here`() {
        val heldFrame = SwitcherStatus("override", mode = "hold", override = SwitcherHold("s-cam", "Cam 2", now + 125_000))
        assertEquals("The switcher takes over again in 2m 5s.", line(heldFrame)!!.detail)
        val savedHold = settings.copy(hold = SwitcherHold("s-cam", "Cam 2", null))
        // The frame from before the tap says no hold: the saved row wins for 10 s.
        assertEquals("Holding Cam 2", line(SwitcherStatus("live"), s = savedHold, acted = 2_000)!!.title)
        assertNull(line(SwitcherStatus("live"), s = savedHold, acted = SWITCHER_ROW_WINS_MS))
    }

    @Test
    fun `privacy comes first`() {
        assertNull(line(SwitcherStatus("paused", pauseReason = "unmanaged_scene"), privacy = true))
        assertNull(line(SwitcherStatus("privacy")))
    }

    @Test
    fun `remaining time like the website`() {
        assertEquals("45s", formatRemaining(45_000))
        assertEquals("1m 0s", formatRemaining(59_600))
        assertEquals("0s", formatRemaining(-5))
    }
}
