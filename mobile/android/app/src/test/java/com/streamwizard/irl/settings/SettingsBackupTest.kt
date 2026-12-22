package com.streamwizard.irl.settings

import com.streamwizard.irl.media.audio.MicChoice
import com.streamwizard.irl.media.camera.AntiFlicker
import com.streamwizard.irl.media.camera.NoiseReduction
import com.streamwizard.irl.media.camera.VolumeKeyAction
import com.streamwizard.irl.media.camera.WhiteBalance
import com.streamwizard.irl.media.encoder.CodecPreference
import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.net.WhenAlone
import java.io.ByteArrayInputStream
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** SWIRL-127: the settings file is a fixed list of plain settings and import checks every value. */
class SettingsBackupTest {
    private val full = SettingsBackup(
        maxBitrateKbps = 4_000,
        resolution = VideoResolution.P720,
        frameRate = VideoFrameRate.FPS30,
        codec = CodecPreference.H264,
        audioBitrateKbps = 160,
        micGainDb = -6.5f,
        noiseReduction = true,
        micChoice = MicChoice.WIRED_USB,
        micDelaysMs = mapOf("USB headset / Arctis Nova 7" to 60),
        linkLimits = LinkLimits(whenAlone = WhenAlone.KEEP_LIMIT).with(LinkTransport.CELLULAR, 40),
        region = "eu-west",
        streamDelayMs = 7_500,
        autoGrowDelay = true,
        startLens = "back/tele/3",
        electronicStabilisation = false,
        opticalStabilisation = true,
        imageNoiseReduction = NoiseReduction.HIGH_QUALITY,
        whiteBalance = WhiteBalance.CLOUDY,
        antiFlicker = AntiFlicker.HZ_50,
        infinityFocus = true,
        mirrorFrontPreview = false,
        volumeKeys = VolumeKeyAction.ZOOM,
        keepZoomOnSwitch = true,
        orientationLock = true,
        keepScreenOn = false,
        framingGuides = true,
        touchLockWhileLive = true,
        fahrenheit = true,
        hideControlsAfterS = 20,
    )

    private fun rejects(text: String, message: String) {
        try {
            SettingsBackupFile.decode(text)
            fail("accepted: $text")
        } catch (e: BadSettingsFile) {
            assertTrue("${e.message}", e.message!!.contains(message))
        }
    }

    private fun file(body: String) = """{"format": "streamwizard-live-settings", "version": 1 $body}"""

    @Test
    fun `a file reads back as the same settings`() {
        assertEquals(full, SettingsBackupFile.decode(SettingsBackupFile.encode(full)))
    }

    /** A new key is a conscious choice: account tokens, stream keys and session data never go in. */
    @Test
    fun `the file has only the listed keys`() {
        val keys = Json.parseToJsonElement(SettingsBackupFile.encode(full)).jsonObject.keys
        val expected = setOf(
            "format", "version", "maxVideoBitrateKbps", "videoResolution", "videoFrameRate", "videoCodec",
            "audioBitrateKbps", "micGainDb", "noiseReduction", "micChoice", "micDelaysMs", "linkMaxSharePercent",
            "linkWhenAlone", "ingestRegion", "streamDelayMs", "autoGrowDelay", "startCamera", "electronicStabilisation", "opticalStabilisation",
            "imageNoiseReduction", "whiteBalance", "antiFlicker", "infinityFocus", "mirrorFrontCamera", "volumeKeys",
            "keepZoomOnSwitch", "orientationLock", "keepScreenOn", "framingGuides", "touchLockWhileLive",
            "fahrenheit", "hideControlsAfterS",
        )
        assertEquals(expected, keys)
    }

    @Test
    fun `unknown keys are ignored and missing keys keep the current value`() {
        val b = SettingsBackupFile.decode(file(""", "streamKey": "live_123", "future": {"x": 1}, "keepScreenOn": false"""))
        assertEquals(SettingsBackup(keepScreenOn = false), b)
        assertNull(b.maxBitrateKbps)
    }

    @Test
    fun `the volume keys switch of an older file reads as zoom or off`() {
        assertEquals(VolumeKeyAction.ZOOM, SettingsBackupFile.decode(file(""", "volumeKeysZoom": true""")).volumeKeys)
        assertEquals(VolumeKeyAction.OFF, SettingsBackupFile.decode(file(""", "volumeKeysZoom": false""")).volumeKeys)
        assertEquals(VolumeKeyAction.FLIP, SettingsBackupFile.decode(file(""", "volumeKeys": "flip", "volumeKeysZoom": true""")).volumeKeys)
    }

    @Test
    fun `a file that is not ours, or from a newer app, is refused`() {
        rejects("not json", "not a settings file")
        rejects("[1, 2]", "not a settings file")
        rejects("""{"version": 1}""", "not a settings file")
        rejects("""{"format": "other", "version": 1}""", "not a settings file")
        rejects("""{"format": "streamwizard-live-settings", "version": "1"}""", "not a settings file")
        rejects("""{"format": "streamwizard-live-settings", "version": 2}""", "newer app")
    }

    @Test
    fun `a wrong type or a value out of range rejects the whole file`() {
        val bad = listOf(
            """"maxVideoBitrateKbps": 5000""" to "maxVideoBitrateKbps",
            """"maxVideoBitrateKbps": "6000"""" to "maxVideoBitrateKbps",
            """"audioBitrateKbps": 320""" to "audioBitrateKbps",
            """"videoResolution": "P4K"""" to "videoResolution",
            """"videoCodec": null""" to "videoCodec",
            """"micGainDb": 30""" to "micGainDb",
            """"noiseReduction": "true"""" to "noiseReduction",
            """"micChoice": "LOUD"""" to "micChoice",
            """"micDelaysMs": {"USB / mic": 600}""" to "micDelaysMs",
            """"micDelaysMs": {"bad\u0007key": 10}""" to "micDelaysMs",
            """"micDelaysMs": [60]""" to "micDelaysMs",
            """"linkMaxSharePercent": {"wifi": 101}""" to "linkMaxSharePercent",
            """"linkWhenAlone": "SOMETIMES"""" to "linkWhenAlone",
            """"ingestRegion": "eu west; rm"""" to "ingestRegion",
            """"streamDelayMs": 10100""" to "streamDelayMs",
            """"streamDelayMs": 750""" to "streamDelayMs",
            """"streamDelayMs": 2050""" to "streamDelayMs",
            "\"startCamera\": \"\"" to "startCamera",
            """"whiteBalance": "AUTO"""" to "whiteBalance",
            """"keepScreenOn": 1""" to "keepScreenOn",
            """"infinityFocus": "on"""" to "infinityFocus",
            """"hideControlsAfterS": 15""" to "hideControlsAfterS",
        )
        for ((body, key) in bad) rejects(file(", $body"), "\"$key\"")
        val many = (1..33).joinToString(", ") { "\"mic $it\": 10" }
        rejects(file(""", "micDelaysMs": {$many}"""), "micDelaysMs")
    }

    @Test
    fun `link shares and the choice the file lacks keep their current value`() {
        val current = LinkLimits(whenAlone = WhenAlone.KEEP_LIMIT).with(LinkTransport.WIFI, 50).with(LinkTransport.CELLULAR, 70)
        val shareOnly = SettingsBackupFile.decode(file(""", "linkMaxSharePercent": {"cellular": 30}"""), current)
        assertEquals(current.with(LinkTransport.CELLULAR, 30), shareOnly.linkLimits)
        val choiceOnly = SettingsBackupFile.decode(file(""", "linkWhenAlone": "USE_FULLY""""), current)
        assertEquals(current.copy(whenAlone = WhenAlone.USE_FULLY), choiceOnly.linkLimits)
        assertNull(SettingsBackupFile.decode(file(""), current).linkLimits)
    }

    @Test
    fun `60 fps is refused while the app does not offer it`() {
        if (FPS60_ENABLED) return
        rejects(file(""", "videoFrameRate": "FPS60""""), "\"videoFrameRate\"")
        assertEquals(VideoFrameRate.FPS30, SettingsBackupFile.decode(file(""", "videoFrameRate": "FPS30"""")).frameRate)
    }

    @Test
    fun `a file bigger than the limit is not read`() {
        val ok = "x".repeat(SettingsBackupFile.MAX_BYTES)
        assertEquals(ok, SettingsBackupFile.readLimited(ByteArrayInputStream(ok.toByteArray())))
        try {
            SettingsBackupFile.readLimited(ByteArrayInputStream(ByteArray(SettingsBackupFile.MAX_BYTES + 1)))
            fail("read a file over the limit")
        } catch (e: BadSettingsFile) {
            assertTrue(e.message!!.contains("too big"))
        }
    }
}
