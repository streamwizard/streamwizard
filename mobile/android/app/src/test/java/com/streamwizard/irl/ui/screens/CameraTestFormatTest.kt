package com.streamwizard.irl.ui.screens

import com.streamwizard.irl.media.audio.AudioLevel
import com.streamwizard.irl.media.audio.AudioTimestamper
import com.streamwizard.irl.media.audio.MicrophoneAacEncoder
import org.junit.Assert.assertEquals
import org.junit.Test

class CameraTestFormatTest {

    @Test
    fun `bitrates are shown in Mbit or kbit per second`() {
        assertEquals("6.00 Mbit/s", formatBitrate(6_000_000))
        assertEquals("1.95 Mbit/s", formatBitrate(1_950_000))
        assertEquals("800 kbit/s", formatBitrate(800_000))
    }

    @Test
    fun `last keyframe age`() {
        assertEquals("–", formatAgo(null, 10))
        assertEquals("1.5 s ago", formatAgo(1_000_000, 2_500_000))
    }

    @Test
    fun `audio level and millisecond formatting`() {
        assertEquals("-23 /  -9 dBFS", formatLevel(AudioLevel(-23.2, -9.4)))
        assertEquals(0f, levelFraction(-90.0))
        assertEquals(0.5f, levelFraction(-30.0))
        assertEquals(1f, levelFraction(3.0))
        assertEquals("+42.7 ms", formatMs(42_667))
        assertEquals("-3.0 ms", formatMs(-3_000))
        assertEquals("–", formatMs(null))
    }

    private val audio = MicrophoneAacEncoder.Snapshot(
        MicrophoneAacEncoder.State.RUNNING, null, null, null, 192_512, 3_840, null, null, 128_000, 0, 0.0, 0, 0,
        AudioTimestamper.Path.BOOTTIME_TIMESTAMP, 0, 0, 0, 0, null, 0.0, null, null, false, null, 0, null, null,
        AudioLevel(-90.0, -90.0), false, false, 0,
    )

    @Test
    fun `audio losses line`() {
        assertEquals("Losses    overruns 0, dropped by us 0", audioLossText(audio))
        assertEquals(
            "Losses    overruns 3 (41 ms lost), dropped by us 2 (PCM queue max 64/64)",
            audioLossText(audio.copy(overruns = 3, overrunLostUs = 41_200, droppedChunks = 2, pcmQueueMax = 64, pcmQueueCapacity = 64)),
        )
    }

    @Test
    fun `audio buffer as granted`() {
        assertEquals("192512 B (min 3840)", formatAudioBuffer(audio, 48_000))
        assertEquals("48128 frames = 1002 ms (min 3840 B)", formatAudioBuffer(audio.copy(bufferFrames = 48_128), 48_000))
    }
}
