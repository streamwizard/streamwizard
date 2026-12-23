package com.streamwizard.irl.media

import com.streamwizard.irl.media.encoder.BitrateMode
import com.streamwizard.irl.media.encoder.EncoderSettings
import com.streamwizard.irl.media.recording.StreamRecordingLayout
import com.streamwizard.irl.media.recording.StreamRecordingPolicy.EndReason
import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** The stream recording across video restarts (SWIRL-199): one that fails only pauses it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PipelineRecordingTest {
    private val dir = Files.createTempDirectory("recording").toFile()
    private val info = CameraEncodePipeline.EncoderInfo(
        "c2.test.hevc.encoder",
        true,
        EncoderSettings(VideoCodec.HEVC, 1280, 720, 30, 4_000_000, BitrateMode.CBR, 2, null, "encoder default", lowLatency = false),
    )

    /** The running encoder; null after a restart whose encoder did not start. */
    private var encoder: CameraEncodePipeline.EncoderInfo? = info
    private val ended = ArrayList<EndReason>()
    private val recording = PipelineRecording(RuntimeEnvironment.getApplication(), AvFanOut(), { encoder }, { false }, {}, {})

    @After
    fun stop() {
        recording.stopRecording()
        dir.deleteRecursively()
    }

    private fun start(layout: StreamRecordingLayout) = assertTrue(recording.startStreamRecording(dir, { ended += it }, layout))

    /** As `CameraEncodePipeline.restartVideoLocked` does it. */
    private fun restartVideo(works: Boolean) {
        val run = recording.continuingStreamRecording()
        recording.stopRecording()
        encoder = info.takeIf { works }
        if (run != null) recording.continueStreamRecording(run)
    }

    @Test
    fun `restarts that fail pause the recording, the first one that works goes on in the next part`() {
        start(StreamRecordingLayout.Debug)
        restartVideo(works = false)
        assertNull("nothing to record", recording.recorder)
        restartVideo(works = false)
        restartVideo(works = true)
        assertNotNull(recording.recorder)
        assertEquals("no part number lost on the failed ones", File(dir, "part-2"), recording.recorder?.dir)
        restartVideo(works = true)
        assertEquals(File(dir, "part-3"), recording.recorder?.dir)
        assertTrue(ended.isEmpty())
    }

    @Test
    fun `stopped while no video runs, a later restart records nothing`() {
        val layout = StreamRecordingLayout.Mp4("rec")
        start(layout)
        restartVideo(works = false)
        recording.stopStreamRecording(dir, StreamRecordingLayout.Mp4("other"))
        recording.stopStreamRecording(dir, layout)
        restartVideo(works = true)
        assertNull(recording.recorder)
    }

    @Test
    fun `the pipeline's stop ends a paused recording too`() {
        start(StreamRecordingLayout.Debug)
        restartVideo(works = false)
        recording.stopRecording()
        assertNull(recording.continuingStreamRecording())
        encoder = info
        start(StreamRecordingLayout.Debug)
        assertEquals("a new stream starts at part 1", dir, recording.recorder?.dir)
    }

    @Test
    fun `a next part whose folder cannot be made ends the recording and says so`() {
        start(StreamRecordingLayout.Debug)
        assertTrue(File(dir, "part-2").createNewFile())
        restartVideo(works = true)
        assertNull(recording.recorder)
        assertEquals(listOf(EndReason.CANNOT_CREATE), ended)
        assertNull("given up", recording.continuingStreamRecording())
        assertFalse(File(dir, "part-3").exists())
    }
}
