package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.settings.KeyStatus
import com.streamwizard.irl.settings.IngestKeyText
import com.streamwizard.irl.media.PipelineSnapshot
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.ui.screens.EV_ROW_EDGE
import com.streamwizard.irl.ui.screens.evRowEndInset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LivePreLiveTest {
    /** Ready to go live: camera and mic granted, a key, Wi-Fi, the camera running. */
    private val ready = LiveState(
        stream = StreamState(previewSize = VideoSize(1920, 1080)),
        cameraGranted = true, micGranted = true, keyStatus = KeyStatus.READY, networks = setOf(LinkKind.WIFI),
    )

    private fun withError(state: LiveState, error: String) = state.copy(stream = state.stream.copy(pipeline = pipeline(error)))

    /** The running pipeline started without the microphone. */
    private fun withoutMic(state: LiveState) =
        state.copy(stream = state.stream.copy(pipeline = pipeline(null).copy(audioOffReason = "no microphone permission, recording video only")))

    private fun pipeline(error: String?) = PipelineSnapshot(
        running = false, error = error, camera = null, encoder = null, targetBitrateBps = null, stats = null,
        captureToOutputUs = null, sensorLeadUs = null, timestampsMatched = 0, timestampsChecked = 0, ptsClock = null,
        malformedBuffers = 0, nonIncreasingTimestamps = 0, keyframesWithoutConfig = 0, recordingDir = null,
        recordingFrames = 0, recordingAudioFrames = 0, recordingAvStartOffsetUs = null, recordingError = null,
        encoders = emptyList(), audio = null, audioOffReason = null, avHeadOffsetUs = null, audioConfigsRepeated = 0,
    )

    @Test
    fun `nothing to say when ready, the controller's message otherwise`() {
        assertNull(preLiveNote(ready))
        assertEquals(PreLiveNote("Stream ended"), preLiveNote(ready.copy(stream = ready.stream.copy(message = "Stream ended"))))
    }

    @Test
    fun `camera off shows a Grant camera button, before everything else`() {
        val note = PreLiveNote("Camera access is off", PreLiveAction.GRANT_CAMERA)
        assertEquals(note, preLiveNote(ready.copy(cameraGranted = false)))
        assertEquals("Grant camera", note.action?.label)
        val worst = ready.copy(cameraGranted = false, micGranted = false, keyStatus = KeyStatus.NONE, networks = emptySet(), stream = StreamState())
        assertEquals(note, preLiveNote(worst))
    }

    @Test
    fun `stopping, starting and opening the camera say so without a button`() {
        assertEquals(PreLiveNote("Stopping…"), preLiveNote(ready.copy(stream = ready.stream.copy(phase = StreamPhase.STOPPING), networks = emptySet())))
        assertEquals(PreLiveNote("Starting…"), preLiveNote(ready.copy(stream = ready.stream.copy(phase = StreamPhase.STARTING), keyStatus = KeyStatus.NONE)))
        assertEquals(PreLiveNote("Opening camera…"), preLiveNote(ready.copy(stream = StreamState(), networks = emptySet())))
    }

    @Test
    fun `encoder errors in plain words, other errors as they are`() {
        assertEquals(PreLiveNote("This phone can't stream video"), preLiveNote(withError(ready, "No hardware HEVC/H.264 encoder on this device")))
        assertEquals(
            "This phone can't stream at this quality. Pick a lower one in Settings → Video.",
            preLiveNote(withError(ready, "No hardware H.264 encoder supports 3840x2160@60 (hardware: c2.exynos.h264.encoder)"))?.text,
        )
        assertEquals(PreLiveNote("Camera disconnected"), preLiveNote(withError(ready, "Camera disconnected")))
        // No preview yet: the error explains why, not "Opening camera…".
        assertEquals("This phone can't stream video", preLiveNote(withError(ready.copy(stream = StreamState()), "No hardware H.264 encoder on this device"))?.text)
        // An error outranks no internet and no key.
        assertEquals("Camera disconnected", preLiveNote(withError(ready.copy(networks = emptySet(), keyStatus = KeyStatus.NONE), "Camera disconnected"))?.text)
    }

    @Test
    fun `offline only when the networks are known empty, not unknown`() {
        val offline = PreLiveNote("No internet. Turn on Wi-Fi or mobile data.", PreLiveAction.OPEN_INTERNET_SETTINGS)
        assertEquals(offline, preLiveNote(ready.copy(networks = emptySet())))
        assertNull("unknown is not offline", preLiveNote(ready.copy(networks = null)))
        assertEquals("before the ingest key", offline, preLiveNote(ready.copy(networks = emptySet(), keyStatus = KeyStatus.NONE)))
    }

    @Test
    fun `no ingest key opens the ingest key settings`() {
        assertEquals(PreLiveNote(IngestKeyText.NO_KEY, PreLiveAction.OPEN_INGEST_KEY), preLiveNote(ready.copy(keyStatus = KeyStatus.NONE)))
        assertNull("not read yet", preLiveNote(ready.copy(keyStatus = null)))
        assertEquals("before the mic", PreLiveAction.OPEN_INGEST_KEY, preLiveNote(ready.copy(keyStatus = KeyStatus.NONE, micGranted = false))?.action)
    }

    @Test
    fun `several keys and none picked asks for a pick, an unreadable list does not block`() {
        assertEquals(PreLiveNote(IngestKeyText.PICK_KEY, PreLiveAction.OPEN_INGEST_KEY), preLiveNote(ready.copy(keyStatus = KeyStatus.PICK)))
        assertEquals(PreLiveNote(IngestKeyText.PICK_KEY, PreLiveAction.OPEN_INGEST_KEY), goLiveBlockedReason(ready.copy(keyStatus = KeyStatus.PICK)))
        assertTrue(ready.copy(keyStatus = KeyStatus.UNKNOWN).canGoLive)
        assertNull(goLiveBlockedReason(ready.copy(keyStatus = KeyStatus.UNKNOWN)))
        assertFalse(ready.copy(keyStatus = KeyStatus.PICK).canGoLive)
    }

    @Test
    fun `mic off shows when nothing more urgent does`() {
        val mic = PreLiveNote("No mic: tap to fix", PreLiveAction.GRANT_MIC)
        assertEquals(mic, preLiveNote(ready.copy(micGranted = false)))
        assertEquals("before the controller's message", mic, preLiveNote(ready.copy(micGranted = false, stream = ready.stream.copy(message = "Stream ended"))))
    }

    @Test
    fun `app settings only when Android answered at once without a dialog`() {
        val none = PermissionFollowUp.NONE
        assertEquals("granted", none, permissionFollowUp(granted = true, showRationale = false, elapsedMs = 50))
        assertEquals("first deny: Android asks again next time", none, permissionFollowUp(granted = false, showRationale = true, elapsedMs = 2_000))
        assertEquals("dismissed first dialog: shown, so it took long", none, permissionFollowUp(granted = false, showRationale = false, elapsedMs = 1_500))
        assertEquals("second deny in the dialog itself", none, permissionFollowUp(granted = false, showRationale = false, elapsedMs = NO_DIALOG_MS))
        assertEquals("rationale: a dialog can still come", none, permissionFollowUp(granted = false, showRationale = true, elapsedMs = 40))
        assertEquals("denied twice before: no dialog", PermissionFollowUp.OPEN_APP_SETTINGS, permissionFollowUp(granted = false, showRationale = false, elapsedMs = 40))
    }

    @Test
    fun `dimmed Go live names only what blocks it`() {
        assertNull(goLiveBlockedReason(ready)?.text)
        assertNull("offline does not block", goLiveBlockedReason(ready.copy(networks = emptySet()))?.text)
        assertNull("no mic does not block", goLiveBlockedReason(ready.copy(micGranted = false))?.text)
        assertEquals("the key, not the network", IngestKeyText.NO_KEY, goLiveBlockedReason(ready.copy(keyStatus = KeyStatus.NONE, networks = emptySet()))?.text)
        assertEquals(IngestKeyText.NO_KEY, goLiveBlockedReason(ready.copy(keyStatus = KeyStatus.NONE, micGranted = false))?.text)
        assertEquals("Checking your ingest key…", goLiveBlockedReason(ready.copy(keyStatus = null))?.text)
        assertEquals("Camera access is off", goLiveBlockedReason(ready.copy(cameraGranted = false, keyStatus = KeyStatus.NONE))?.text)
        assertEquals("Opening camera…", goLiveBlockedReason(ready.copy(stream = StreamState()))?.text)
        assertEquals("This phone can't stream video", goLiveBlockedReason(withError(ready.copy(stream = StreamState()), "No hardware H.264 encoder on this device"))?.text)
        assertEquals("Stopping…", goLiveBlockedReason(ready.copy(stream = ready.stream.copy(phase = StreamPhase.STOPPING)))?.text)
    }

    @Test
    fun `the mic button's mic while live is the one the stream started with`() {
        val live = ready.copy(stream = ready.stream.copy(phase = StreamPhase.STREAMING))
        assertTrue(live.micInStream)
        assertFalse("granted mid-stream, the stream has none", withoutMic(live).micInStream)
        assertFalse(live.copy(micGranted = false).micInStream)
        // Before live the preview restarts with the mic once granted: the grant counts at once.
        assertTrue(withoutMic(ready).micInStream)
    }

    @Test
    fun `the EV row's end gap is the screen's, less the preview's side gap`() {
        // S24: 832 dp wide, a 16:9 preview 731 dp wide leaves 50.5 dp on each side.
        assertEquals(88.dp - 50.5.dp, evRowEndInset(832.dp, 731.dp, 88.dp))
        assertEquals("preview fills the width", 88.dp, evRowEndInset(732.dp, 732.dp, 88.dp))
        assertEquals("never under the edge gap", EV_ROW_EDGE, evRowEndInset(1200.dp, 600.dp, 88.dp))
    }

    @Test
    fun `chat size cycles small, large, hidden, small`() {
        assertEquals(ChatSize.LARGE, ChatSize.SMALL.next())
        assertEquals(ChatSize.HIDDEN, ChatSize.LARGE.next())
        assertEquals(ChatSize.SMALL, ChatSize.HIDDEN.next())
    }
}
