package com.streamwizard.irl.media.audio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AudioCaptureHelpersTest {

    @Test
    fun `48 kHz stereo is preferred, then mono, then 44_1 kHz`() {
        assertEquals(
            listOf(PcmFormat(48_000, 2), PcmFormat(48_000, 1), PcmFormat(44_100, 2), PcmFormat(44_100, 1)),
            PCM_FORMAT_PREFERENCE,
        )
    }

    @Test
    fun `AudioRecord buffer is at least twice the minimum, the duration and whole reads`() {
        val stereo = PcmFormat(48_000, 2)
        // Default 1 s of 48 kHz stereo = 192000 B, rounded up to 4096 B reads.
        assertEquals(192_512, audioRecordBufferBytes(3_840, stereo))
        assertEquals(180_224, audioRecordBufferBytes(3_840, PcmFormat(44_100, 2)))
        // 200 ms of 48 kHz stereo = 38400 B, rounded up to 4096 B reads.
        assertEquals(40_960, audioRecordBufferBytes(3_840, stereo, minMs = 200))
        // A large minimum wins: 2 x 30000 rounded up to whole 4096 B reads.
        assertEquals(61_440, audioRecordBufferBytes(30_000, stereo, minMs = 200))
        assertEquals(20_480, audioRecordBufferBytes(1_000, PcmFormat(48_000, 1), minMs = 200))
        // Largest first, so short system stalls do not overrun.
        assertEquals(listOf(1_000, 500, 200), AUDIO_RECORD_BUFFER_MS)
    }

    @Test
    fun `click delay is the decoded peak position minus the click`() {
        val stereo = ShortArray(2 * 10_000)
        stereo[2 * (3_372 + 2_048)] = 9_000
        stereo[2 * (3_372 + 2_048) + 1] = 9_000
        stereo[2 * 3_000] = -3_000 // pre-echo, smaller
        assertEquals(2_048, clickDelay(stereo, 2, 3_372))
        assertNull(clickDelay(ShortArray(1_000) { 10 }, 1, 100)) // nothing stands out
    }
}
