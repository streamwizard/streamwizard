package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.settings.KeyStatus
import com.streamwizard.irl.settings.IngestKeyText
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import org.junit.Assert.assertEquals
import org.junit.Test

/** SWIRL-378: Go live names the first missing thing with its fix; a soft one warns, the next tap goes. */
class GoLiveCheckTest {
    private val ready = LiveState(
        stream = StreamState(previewSize = VideoSize(1920, 1080)),
        cameraGranted = true, micGranted = true, keyStatus = KeyStatus.READY, networks = setOf(LinkKind.WIFI),
    )

    @Test
    fun `a blocked Go live names the missing thing and its fix`() {
        assertEquals(PreLiveNote("Camera access is off", PreLiveAction.GRANT_CAMERA), goLiveBlockedReason(ready.copy(cameraGranted = false)))
        assertEquals(PreLiveNote(IngestKeyText.NO_KEY, PreLiveAction.OPEN_INGEST_KEY), goLiveBlockedReason(ready.copy(keyStatus = KeyStatus.NONE)))
        assertEquals(PreLiveNote("Checking your ingest key…"), goLiveBlockedReason(ready.copy(keyStatus = null)))
        assertEquals(PreLiveNote("Opening camera…"), goLiveBlockedReason(ready.copy(stream = StreamState())))
        assertEquals(PreLiveNote("Stopping…"), goLiveBlockedReason(ready.copy(stream = ready.stream.copy(phase = StreamPhase.STOPPING))))
        assertEquals(
            GoLiveCheck.Blocked(PreLiveNote(IngestKeyText.NO_KEY, PreLiveAction.OPEN_INGEST_KEY)),
            goLiveCheck(ready.copy(keyStatus = KeyStatus.NONE, networks = emptySet()), warned = emptySet()),
        )
    }

    @Test
    fun `ready goes at once`() {
        assertEquals(GoLiveCheck.Go, goLiveCheck(ready, warned = emptySet()))
        assertEquals("unknown networks are not offline", GoLiveCheck.Go, goLiveCheck(ready.copy(networks = null), warned = emptySet()))
    }

    @Test
    fun `no internet or no mic warns first, the second tap goes`() {
        val offline = ready.copy(networks = emptySet())
        assertEquals(GoLiveCheck.Warn(NO_INTERNET), goLiveCheck(offline, warned = emptySet()))
        assertEquals(PreLiveAction.OPEN_INTERNET_SETTINGS, NO_INTERNET.action)
        assertEquals(GoLiveCheck.Go, goLiveCheck(offline, warned = setOf(NO_INTERNET)))

        val silent = ready.copy(micGranted = false)
        assertEquals(GoLiveCheck.Warn(PreLiveNote("No mic: the stream will be silent", PreLiveAction.GRANT_MIC)), goLiveCheck(silent, warned = emptySet()))
        assertEquals(GoLiveCheck.Go, goLiveCheck(silent, warned = setOf(NO_MIC)))
    }

    @Test
    fun `internet and mic both missing warn one after the other, then go`() {
        val both = ready.copy(networks = emptySet(), micGranted = false)
        assertEquals("internet first", GoLiveCheck.Warn(NO_INTERNET), goLiveCheck(both, warned = emptySet()))
        assertEquals("then the mic, not live silent", GoLiveCheck.Warn(NO_MIC), goLiveCheck(both, warned = setOf(NO_INTERNET)))
        assertEquals(GoLiveCheck.Go, goLiveCheck(both, warned = setOf(NO_INTERNET, NO_MIC)))
    }

    @Test
    fun `another missing thing warns again`() {
        // Wi-Fi came back after the internet warning, the mic went: the mic warns.
        assertEquals(GoLiveCheck.Warn(NO_MIC), goLiveCheck(ready.copy(micGranted = false), warned = setOf(NO_INTERNET)))
    }
}
