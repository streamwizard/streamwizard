package com.streamwizard.irl.stream

import android.content.ComponentCallbacks2
import android.os.PowerManager
import com.streamwizard.irl.ui.screens.live.PhoneHealth
import com.streamwizard.irl.ui.screens.live.heatStatus
import com.streamwizard.irl.ui.screens.live.heatWord
import com.streamwizard.irl.ui.screens.live.withPowerHeat
import com.streamwizard.irl.ui.theme.Status
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Heat (SWIRL-350 policy: act only at CRITICAL), memory and battery steps (SWIRL-124) with a fake clock and fake actions. */
@Suppress("DEPRECATION")
class PowerProtectionTest {
    private var nowMs = 0L
    private val steps = mutableListOf<String>()
    private var recordingRuns = true
    private var warning: PowerWarning? = null
    private var heat = PowerManager.THERMAL_STATUS_NONE

    private val p = PowerProtection(
        object : PowerProtection.Actions {
            override fun stopRecording(): Boolean = recordingRuns.also { steps += "stop recording" }

            override fun setWarning(warning: PowerWarning?) {
                steps += "banner"
                this@PowerProtectionTest.warning = warning
            }

            override fun setHeat(status: Int) {
                heat = status
                steps += "heat $status"
            }

            override fun stopStream(message: String) {
                steps += "stop stream: $message"
            }

            override fun log(line: String) = Unit
        },
        clockMs = { nowMs },
    )

    private val tooHot = PowerWarning(
        "Phone is too hot",
        "Recording stopped. Put it in the shade. The stream stops if it gets hotter.",
        urgent = true,
    )

    private fun take(): List<String> = steps.toList().also { steps.clear() }

    private fun thermal(status: Int, atMs: Long = nowMs) {
        nowMs = atMs
        p.onThermalStatus(status)
    }

    private fun tick(atMs: Long) {
        nowMs = atMs
        p.tick()
    }

    /** A device's headroom thresholds: SEVERE at 1.0, CRITICAL at 1.1. */
    private val thresholds = mapOf(2 to 0.85f, 3 to 1.0f, 4 to 1.1f)

    private fun headroom(value: Float, atMs: Long = nowMs) {
        nowMs = atMs
        p.onHeadroom(value, thresholds)
    }

    @Test
    fun `nothing below critical - no banner, no chip, the recording keeps running`() {
        val cool = listOf(
            PowerManager.THERMAL_STATUS_NONE,
            PowerManager.THERMAL_STATUS_LIGHT,
            PowerManager.THERMAL_STATUS_MODERATE,
            PowerManager.THERMAL_STATUS_SEVERE,
        )
        for (status in cool) thermal(status)
        // SEVERE held long, with a SEVERE forecast on every poll.
        for (t in 0L..1_200_000L step 10_000L) headroom(1.05f, atMs = t)
        assertEquals(emptyList<String>(), take())
        assertNull(warning)
        assertEquals(PowerManager.THERMAL_STATUS_NONE, heat)
        assertTrue(p.allowsRecording)
    }

    @Test
    fun `critical status - urgent banner, red chip, the recording stops once`() {
        thermal(PowerManager.THERMAL_STATUS_CRITICAL)
        assertEquals(listOf("stop recording", "heat 4", "banner"), take())
        assertEquals(tooHot, warning)
        assertFalse(p.allowsRecording)
        val chip = PhoneHealth(80, 35.0).withPowerHeat(heat)
        assertEquals("Phone is ${heatWord(chip.heat)}", warning?.title)
        assertEquals(Status.Bad, heatStatus(chip.heat))
        thermal(PowerManager.THERMAL_STATUS_CRITICAL)
        tick(600_000)
        assertEquals("no second stop, nothing new", emptyList<String>(), take())
    }

    @Test
    fun `no recording ran - the banner leaves that part out`() {
        recordingRuns = false
        thermal(PowerManager.THERMAL_STATUS_CRITICAL)
        assertEquals("Put it in the shade. The stream stops if it gets hotter.", warning?.body)
    }

    @Test
    fun `while charging the banner says to unplug`() {
        recordingRuns = false
        p.onBattery(80, charging = true)
        thermal(PowerManager.THERMAL_STATUS_CRITICAL)
        assertEquals("Unplug the charger and put it in the shade. The stream stops if it gets hotter.", warning?.body)
    }

    @Test
    fun `a critical forecast needs 2 polls in a row`() {
        headroom(1.2f)
        assertEquals("one poll is not enough", emptyList<String>(), take())
        headroom(0.5f) // a cool poll: the count starts again
        headroom(1.2f)
        assertEquals(emptyList<String>(), take())
        headroom(1.1f)
        assertEquals(listOf("stop recording", "heat 4", "banner"), take())
        assertEquals(tooHot, warning)
    }

    @Test
    fun `cool-down - critical ends only after a minute below, up again at once`() {
        thermal(PowerManager.THERMAL_STATUS_CRITICAL)
        take()
        thermal(PowerManager.THERMAL_STATUS_SEVERE, atMs = 1_000)
        tick(60_999)
        assertEquals("held", emptyList<String>(), take())
        thermal(PowerManager.THERMAL_STATUS_CRITICAL, atMs = 30_000)
        thermal(PowerManager.THERMAL_STATUS_NONE, atMs = 31_000)
        tick(90_999)
        assertEquals("a hot reading restarts the hold", emptyList<String>(), take())
        tick(91_000)
        assertEquals(listOf("heat 0", "banner"), take())
        assertNull(warning)
        thermal(PowerManager.THERMAL_STATUS_CRITICAL, atMs = 100_000)
        assertEquals("the banner again at once", listOf("heat 4", "banner"), take())
        assertFalse("the recording stays stopped", p.allowsRecording)
    }

    @Test
    fun `the hold waits for the forecast too`() {
        thermal(PowerManager.THERMAL_STATUS_CRITICAL)
        repeat(2) { headroom(1.2f) }
        take()
        thermal(PowerManager.THERMAL_STATUS_NONE, atMs = 1_000)
        tick(100_000)
        assertEquals("the forecast holds CRITICAL", emptyList<String>(), take())
        headroom(0.5f)
        tick(159_999)
        assertEquals(emptyList<String>(), take())
        tick(160_000)
        assertEquals(listOf("heat 0", "banner"), take())
    }

    @Test
    fun `emergency stops the stream on the second reading in a row`() {
        thermal(PowerManager.THERMAL_STATUS_EMERGENCY)
        assertEquals(listOf("stop recording", "heat 4", "banner"), take())
        thermal(PowerManager.THERMAL_STATUS_SEVERE) // a glitch: the count starts again
        thermal(PowerManager.THERMAL_STATUS_EMERGENCY)
        assertEquals(emptyList<String>(), take())
        thermal(PowerManager.THERMAL_STATUS_SHUTDOWN)
        assertEquals(listOf("stop stream: Phone too hot. Stream stopped."), take())
        thermal(PowerManager.THERMAL_STATUS_SHUTDOWN)
        p.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_COMPLETE)
        assertEquals("one stop only", emptyList<String>(), take())
    }

    @Test
    fun `the forecast maps to a status and never stops the stream`() {
        val all = mapOf(1 to 0.7f, 2 to 0.85f, 3 to 1.0f, 4 to 1.1f, 5 to 1.2f, 6 to 1.3f)
        assertEquals(0, PowerProtection.headroomStatus(0.5f, all))
        assertEquals(2, PowerProtection.headroomStatus(0.9f, all))
        assertEquals(3, PowerProtection.headroomStatus(1.0f, all))
        assertEquals("at most critical", 4, PowerProtection.headroomStatus(1.5f, all))
        assertEquals("NaN: called too often", 0, PowerProtection.headroomStatus(Float.NaN, all))
        assertEquals("no thresholds (API < 35)", 0, PowerProtection.headroomStatus(0.9f, emptyMap()))
        repeat(5) { p.onHeadroom(1.5f, all) }
        assertEquals(listOf("stop recording", "heat 4", "banner"), take())
    }

    @Test
    fun `memory pressure - recording first, the stream only when the process is next to be killed`() {
        recordingRuns = false
        assertEquals(0, PowerProtection.memoryLevel(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN))
        p.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN)
        assertEquals("screen off is no pressure", emptyList<String>(), take())
        assertEquals(0, PowerProtection.memoryLevel(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND))
        p.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND)
        assertEquals("joining the background list is no pressure", emptyList<String>(), take())
        assertEquals(1, PowerProtection.memoryLevel(ComponentCallbacks2.TRIM_MEMORY_MODERATE))

        p.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE)
        assertEquals(listOf("banner"), take())
        assertEquals(PowerWarning("Memory low", "Close other apps."), warning)
        p.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW)
        assertEquals(listOf("stop recording"), take())
        p.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
        assertEquals(listOf("banner"), take())
        assertEquals("Memory very low", warning?.title)
        p.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_COMPLETE)
        assertEquals(listOf("stop stream: Phone out of memory. Stream stopped."), take())
    }

    @Test
    fun `memory warnings clear a minute after the last report`() {
        p.onLowMemory()
        assertEquals(listOf("stop recording", "banner"), take())
        assertEquals(PowerWarning("Memory low", "Recording stopped. Close other apps."), warning)
        nowMs = 30_000
        p.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE) // lower: the level stays, the hold restarts
        nowMs = 89_999
        p.tick()
        assertEquals("Memory low", warning?.title)
        nowMs = 90_000
        p.tick()
        assertNull(warning)
    }

    @Test
    fun `battery - warnings when not charging, the stream stops at 2 percent on the second reading`() {
        p.onBattery(20, charging = false)
        assertEquals(emptyList<String>(), take())
        p.onBattery(15, charging = false)
        assertEquals(PowerWarning("Battery low", "15 % left. Plug in a charger."), warning)
        p.onBattery(5, charging = false)
        assertEquals(PowerWarning("Battery very low", "5 % left. The stream stops at 2 %.", urgent = true), warning)
        p.onBattery(5, charging = true)
        assertNull("charging", warning)
        p.onBattery(1, charging = true)
        p.onBattery(1, charging = true)
        assertNull(warning)
        take()
        p.onBattery(2, charging = false)
        p.onBattery(3, charging = false) // a glitch: the count starts again
        assertEquals("banner updates only", listOf("banner", "banner"), take())
        p.onBattery(2, charging = false)
        assertEquals("one reading is not enough", listOf("banner"), take())
        p.onBattery(1, charging = false)
        assertEquals(listOf("stop recording", "banner", "stop stream: Battery empty. Stream stopped."), take())
    }

    @Test
    fun `no battery present, no battery steps`() {
        repeat(3) { p.onBattery(null, charging = false) }
        assertEquals(emptyList<String>(), take())
    }

    @Test
    fun `the most serious banner shows`() {
        p.onBattery(4, charging = false)
        assertEquals("Battery very low", warning?.title)
        assertTrue("the stream may stop soon", warning!!.urgent)
        thermal(PowerManager.THERMAL_STATUS_CRITICAL)
        assertEquals("a tie: heat first", "Phone is too hot", warning?.title)
        assertTrue(warning!!.urgent)
    }

    @Test
    fun `reset starts a new stream with nothing taken`() {
        repeat(2) { thermal(PowerManager.THERMAL_STATUS_EMERGENCY, atMs = 110_000) }
        take()
        p.reset()
        assertTrue(p.allowsRecording)
        assertEquals(emptyList<String>(), take())
        thermal(PowerManager.THERMAL_STATUS_CRITICAL, atMs = 120_000)
        assertEquals("the banner at once", listOf("stop recording", "heat 4", "banner"), take())
        assertEquals(tooHot, warning)
    }
}
