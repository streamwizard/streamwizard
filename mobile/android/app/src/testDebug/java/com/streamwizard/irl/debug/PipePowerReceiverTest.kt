package com.streamwizard.irl.debug

import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import com.streamwizard.irl.power.PipeBitrateMode
import com.streamwizard.irl.power.PipePower
import com.streamwizard.irl.power.PipePowerSwitches
import com.streamwizard.irl.power.PipeWifiLock
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SWIRL-476: the adb receiver stores good extras, ignores bad ones, and `reset` clears first. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PipePowerReceiverTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()

    private fun send(intent: Intent) = PipePowerReceiver().onReceive(context, intent)

    @Test
    fun `set, ignore bad, reset`() {
        send(
            Intent()
                .putExtra("bitrate_mode", "vbr")
                .putExtra("keyframe_interval_s", 3600)
                .putExtra("wifi_lock", "none")
                .putExtra("audio_copies", "false")
                .putExtra("low_latency", "nope")
                .putExtra("unknown_key", true),
        )
        val p = PipePowerSwitches.read(context)
        assertEquals(PipePower(bitrateMode = PipeBitrateMode.VBR, keyframeIntervalS = 3600, wifiLock = PipeWifiLock.NONE, audioCopies = false), p)
        assertEquals(setOf("bitrate_mode", "keyframe_interval_s", "wifi_lock", "audio_copies"), PipePowerSwitches.prefs(context).all.keys)

        send(Intent().putExtra("reset", true).putExtra("operating_rate", true))
        assertEquals(PipePower(operatingRate = true), PipePowerSwitches.read(context))
        send(Intent().putExtra("reset", "true"))
        assertEquals(PipePower(), PipePowerSwitches.read(context))
    }

    @Test
    fun `the receiver and save both update lastRead (the sender's switches)`() {
        send(Intent().putExtra("reset", true).putExtra("audio_copies", false))
        assertEquals(false, PipePowerSwitches.lastRead.audioCopies)
        PipePowerSwitches.save(context, PipePower(probeIntervalMs = 250))
        assertEquals(PipePower(probeIntervalMs = 250), PipePowerSwitches.lastRead)
        send(Intent().putExtra("reset", true))
        assertEquals(PipePower(), PipePowerSwitches.lastRead)
    }

    @Test
    fun `SWIRL-477 switches - default off, set over adb, saved, cleared by reset`() {
        send(Intent().putExtra("reset", true))
        assertEquals(false, PipePowerSwitches.lastRead.standbySilent)
        assertEquals(false, PipePowerSwitches.lastRead.cellularOnDemand)
        send(Intent().putExtra("standby_silent", true).putExtra("cellular_on_demand", "true"))
        assertEquals(PipePower(standbySilent = true, cellularOnDemand = true), PipePowerSwitches.read(context))
        PipePowerSwitches.save(context, PipePower(cellularOnDemand = true))
        assertEquals(PipePower(cellularOnDemand = true), PipePowerSwitches.read(context))
        send(Intent().putExtra("reset", true))
        assertEquals(PipePower(), PipePowerSwitches.read(context))
    }
}
