package com.streamwizard.irl.stream

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import com.streamwizard.irl.media.recording.StreamRecordingLayout
import com.streamwizard.irl.media.recording.StreamRecordingPolicy.EndReason
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What the streamer is told when the phone recording is missing or incomplete (SWIRL-122). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PhoneStreamRecorderTest {
    private var free = Long.MAX_VALUE
    private var encoderRuns = true
    private var enabled = true
    private lateinit var ended: (EndReason) -> Unit
    private lateinit var layout: StreamRecordingLayout.Mp4
    private val events = ArrayList<String>()
    private val recorder = PhoneStreamRecorder(
        ApplicationProvider.getApplicationContext<Application>(),
        startRecording = { _, onEnded, l ->
            ended = onEnded
            layout = l as StreamRecordingLayout.Mp4
            encoderRuns
        },
        stopRecording = { _, _ -> },
        debugEnabled = { false },
        userEnabled = { enabled },
        events = { events += it },
        store = null,
        freeBytes = { free },
    )
    private val problem get() = PhoneRecording.problem.value

    private fun goLive() = recorder.onPipelineStarted(6_000_000)

    @Test
    fun `a recording that does not start says why until the next stream`() {
        free = 1_200_000_000
        goLive()
        assertEquals(RecordingProblem("No phone recording", "Only 1.2 GB free, it needs 1.5 GB. Free up space before the next stream."), problem)

        free = Long.MAX_VALUE
        encoderRuns = false
        goLive()
        assertEquals(RecordingProblem("No phone recording", "The camera wasn't running when the stream started."), problem)

        encoderRuns = true
        goLive()
        assertNull("it records", problem)
    }

    @Test
    fun `a recording that ends early says why and that the stream goes on`() {
        goLive()
        EndReason.entries.forEach { reason ->
            ended(reason)
            assertEquals("Phone recording stopped", problem?.title)
            assertTrue(problem!!.body, problem!!.body.contains("The stream goes on."))
        }
        enabled = false
        goLive()
        assertNull("switched off: the next stream has no recording to miss", problem)
    }

    @Test
    fun `a lost part says its name, but never hides that the recording stopped`() {
        goLive()
        layout.onPartFailed("rec-02.mp4")
        assertEquals("Part of the recording is missing", problem?.title)
        assertTrue(problem!!.body.startsWith("rec-02.mp4 "))
        assertEquals("Phone recording: rec-02.mp4 could not be saved", events.last())
        assertEquals(events.last(), PhoneRecording.note.value)

        ended(EndReason.LOW_SPACE)
        layout.onPartFailed("rec-03.mp4")
        assertEquals("Phone recording stopped", problem?.title)
    }
}
