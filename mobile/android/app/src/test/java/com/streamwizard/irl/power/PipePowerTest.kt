package com.streamwizard.irl.power

import android.net.wifi.WifiManager
import com.streamwizard.irl.media.VideoCodec
import com.streamwizard.irl.media.encoder.BitrateMode
import com.streamwizard.irl.media.encoder.EncoderSettings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-476: the pipeline power test switches; the defaults must be today's set-up. */
class PipePowerTest {
    private val today = EncoderSettings(
        codec = VideoCodec.HEVC, width = 1920, height = 1080, frameRate = 30, bitrateBps = 6_000_000,
        bitrateMode = BitrateMode.CBR, keyframeIntervalSec = 2, profile = 1, profileName = "Main", lowLatency = true,
    )

    @Test
    fun `coerce - unknown key and bad values are null`() {
        assertNull(PipePowerSwitches.coerce("nope", true))
        assertNull(PipePowerSwitches.coerce("reset", true))
        assertNull(PipePowerSwitches.coerce(PipePowerSwitches.KEY_BITRATE_MODE, "abr"))
        assertNull(PipePowerSwitches.coerce(PipePowerSwitches.KEY_WIFI_LOCK, null))
        assertNull(PipePowerSwitches.coerce(PipePowerSwitches.KEY_LOW_LATENCY, "yes"))
        assertNull(PipePowerSwitches.coerce(PipePowerSwitches.KEY_LOW_LATENCY, 1))
        assertNull(PipePowerSwitches.coerce(PipePowerSwitches.KEY_KEYFRAME_INTERVAL, 3601))
        assertNull(PipePowerSwitches.coerce(PipePowerSwitches.KEY_KEYFRAME_INTERVAL, -1))
        assertNull(PipePowerSwitches.coerce(PipePowerSwitches.KEY_KEYFRAME_INTERVAL, "2.5"))
        assertNull(PipePowerSwitches.coerce(PipePowerSwitches.KEY_WAKE_QUANTUM, -2))
        assertNull(PipePowerSwitches.coerce(PipePowerSwitches.KEY_PROBE_INTERVAL, Long.MAX_VALUE))
    }

    @Test
    fun `coerce - good values in their stored type, also from strings`() {
        assertEquals("vbr", PipePowerSwitches.coerce(PipePowerSwitches.KEY_BITRATE_MODE, "vbr"))
        assertEquals("none", PipePowerSwitches.coerce(PipePowerSwitches.KEY_WIFI_LOCK, "none"))
        assertEquals(false, PipePowerSwitches.coerce(PipePowerSwitches.KEY_REALTIME_PRIORITY, " False "))
        assertEquals(true, PipePowerSwitches.coerce(PipePowerSwitches.KEY_SUSTAINED, true))
        assertEquals(3600, PipePowerSwitches.coerce(PipePowerSwitches.KEY_KEYFRAME_INTERVAL, "3600"))
        assertEquals(0, PipePowerSwitches.coerce(PipePowerSwitches.KEY_KEYFRAME_INTERVAL, 0L))
        assertEquals(-1, PipePowerSwitches.coerce(PipePowerSwitches.KEY_WAKE_QUANTUM, -1))
    }

    @Test
    fun `overlay repaint on change is on by default (SWIRL-499), release builds included`() {
        assertEquals(true, PipePower().overlayRepaintOnChange)
    }

    @Test
    fun `fromMap - empty and wrongly typed values are the defaults`() {
        assertEquals(PipePower(), PipePowerSwitches.fromMap(emptyMap<String, Any>()))
        val junk = mapOf(
            PipePowerSwitches.KEY_REALTIME_PRIORITY to "maybe",
            PipePowerSwitches.KEY_LOW_LATENCY to 3,
            PipePowerSwitches.KEY_KEYFRAME_INTERVAL to true,
            PipePowerSwitches.KEY_WIFI_LOCK to "fast",
            PipePowerSwitches.KEY_AUDIO_COPIES to null,
        )
        assertEquals(PipePower(), PipePowerSwitches.fromMap(junk))
    }

    @Test
    fun `fromMap - every switch read back`() {
        val all = mapOf(
            "bitrate_mode" to "vbr", "realtime_priority" to false, "low_latency" to false, "operating_rate" to true,
            "keyframe_interval_s" to 60, "wifi_lock" to "high_perf", "sustained_performance" to true,
            "overlay_repaint_on_change" to true, "probe_interval_ms" to 1000, "audio_copies" to false, "wake_quantum_us" to 2000,
            "standby_silent" to true, "cellular_on_demand" to true,
        )
        val p = PipePower(PipeBitrateMode.VBR, false, false, true, 60, PipeWifiLock.HIGH_PERF, true, true, 1000, false, 2000, true, true)
        assertEquals(p, PipePowerSwitches.fromMap(all))
        assertEquals(
            "bitrate_mode=vbr realtime_priority=false low_latency=false operating_rate=true keyframe_interval_s=60 " +
                "wifi_lock=high_perf sustained_performance=true overlay_repaint_on_change=true probe_interval_ms=1000 " +
                "audio_copies=false wake_quantum_us=2000 standby_silent=true cellular_on_demand=true",
            p.line(),
        )
    }

    @Test
    fun `encoder switches - defaults leave today's settings untouched`() {
        assertEquals(today, today.withPipePower(PipePower()))
        val vbrEncoder = today.copy(bitrateMode = BitrateMode.VBR, lowLatency = false)
        assertEquals(vbrEncoder, vbrEncoder.withPipePower(PipePower()))
    }

    @Test
    fun `encoder switches - each one`() {
        assertEquals(BitrateMode.VBR, today.withPipePower(PipePower(bitrateMode = PipeBitrateMode.VBR)).bitrateMode)
        assertEquals(BitrateMode.CBR, today.copy(bitrateMode = BitrateMode.VBR).withPipePower(PipePower(bitrateMode = PipeBitrateMode.CBR)).bitrateMode)
        assertEquals(false, today.withPipePower(PipePower(realtimePriority = false)).realtimePriority)
        assertEquals(false, today.withPipePower(PipePower(lowLatency = false)).lowLatency)
        // Low latency on is "where the encoder lists it": the switch never turns it on for an encoder without it.
        assertEquals(false, today.copy(lowLatency = false).withPipePower(PipePower(lowLatency = true)).lowLatency)
        assertEquals(true, today.withPipePower(PipePower(operatingRate = true)).operatingRate)
        assertEquals(3600, today.withPipePower(PipePower(keyframeIntervalS = 3600)).keyframeIntervalSec)
        assertEquals(2, today.withPipePower(PipePower(keyframeIntervalS = 0)).keyframeIntervalSec)
    }

    @Suppress("DEPRECATION")
    @Test
    fun `wifi lock - default is low latency on 29+, high perf before, none is no lock`() {
        assertEquals(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, wifiLockMode(PipeWifiLock.LOW_LATENCY, 34))
        assertEquals(WifiManager.WIFI_MODE_FULL_HIGH_PERF, wifiLockMode(PipeWifiLock.LOW_LATENCY, 28))
        assertEquals(WifiManager.WIFI_MODE_FULL_HIGH_PERF, wifiLockMode(PipeWifiLock.HIGH_PERF, 34))
        assertNull(wifiLockMode(PipeWifiLock.NONE, 34))
        assertEquals("low_latency", wifiLockName(wifiLockMode(PipeWifiLock.LOW_LATENCY, 34), 34))
        assertEquals("none", wifiLockName(null, 34))
        // API 34+ ignores a high-perf lock: the cfg line says so.
        assertEquals("high_perf_noop", wifiLockName(wifiLockMode(PipeWifiLock.HIGH_PERF, 34), 34))
        assertEquals("high_perf", wifiLockName(wifiLockMode(PipeWifiLock.HIGH_PERF, 33), 33))
    }
}
