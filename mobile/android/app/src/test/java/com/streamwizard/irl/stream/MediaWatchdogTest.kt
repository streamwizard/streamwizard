package com.streamwizard.irl.stream

import com.streamwizard.irl.media.MediaHealthSample
import com.streamwizard.irl.media.VideoFault
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** [MediaWatchdog] against a simulated pipeline ([WatchdogSim]); camera-available events: [MediaWatchdogCameraAvailableTest]. */
class MediaWatchdogTest {

    @Test
    fun `a healthy stream stays ok and is never restarted`() {
        val sim = WatchdogSim()
        sim.advance(60_000)
        assertEquals(MediaHealth.OK, sim.health())
        assertTrue(sim.restarts.isEmpty())
    }

    @Test
    fun `frozen video is detected within 2 s, restarted, and comes back`() {
        val sim = WatchdogSim()
        sim.advance(5_000)
        sim.videoBroken = true
        val detectedMs = sim.until { it.video is PartHealth.Failed }
        assertTrue("detected after $detectedMs ms", detectedMs <= 2_000)
        val failed = sim.health().video as PartHealth.Failed
        assertEquals("the camera stopped sending frames", failed.reason)
        assertTrue(failed.restarting)
        assertEquals(0, failed.failedAttempts)
        assertEquals("no video: the camera stopped sending frames, restarting", failed.label("video"))

        val backMs = sim.until { it.video == PartHealth.Ok }
        assertTrue("back after $backMs ms", backMs <= 2_000)
        assertEquals(listOf(MediaPart.VIDEO), sim.restarts.map { it.first })
        assertEquals(1, sim.w.restarts(MediaPart.VIDEO))
        assertEquals("audio untouched", PartHealth.Ok, sim.health().audio)
    }

    @Test
    fun `a camera error shows its reason before the stall timeout`() {
        val sim = WatchdogSim()
        sim.advance(5_000)
        sim.videoBroken = true
        sim.s = sim.s.copy(videoFault = VideoFault(VideoFault.Kind.CAMERA, "Camera disconnected (in use by another app?)", sim.now))
        val ms = sim.until { it.video is PartHealth.Failed }
        assertTrue("$ms ms", ms <= 800)
        assertEquals("camera disconnected (in use by another app?)", (sim.health().video as PartHealth.Failed).reason)
    }

    @Test
    fun `an encoder error is shown as one`() {
        val sim = WatchdogSim()
        sim.advance(5_000)
        sim.videoBroken = true
        sim.s = sim.s.copy(videoFault = VideoFault(VideoFault.Kind.ENCODER, "Encoder error: 0x80001001", sim.now))
        sim.until { it.video is PartHealth.Failed }
        assertEquals("video encoder error", (sim.health().video as PartHealth.Failed).reason)
        sim.until { it.video == PartHealth.Ok }
    }

    @Test
    fun `an error that does not stop the frames is not a failure`() {
        val sim = WatchdogSim()
        sim.advance(2_000)
        sim.s = sim.s.copy(videoFault = VideoFault(VideoFault.Kind.ENCODER, "Encoder error: transient", sim.now))
        sim.advance(10_000)
        assertEquals(PartHealth.Ok, sim.health().video)
        assertTrue(sim.restarts.isEmpty())
    }

    @Test
    fun `a camera that never sends a picture fails after the start grace`() {
        val sim = WatchdogSim()
        sim.videoBroken = true
        sim.cameraAvailable = false
        sim.advance(2_500)
        assertEquals("still within the 3 s start grace", PartHealth.Ok, sim.health().video)
        sim.until { it.video is PartHealth.Failed }
        assertEquals("the camera sent no picture", (sim.health().video as PartHealth.Failed).reason)
    }

    /**
     * SWIRL-169: [MediaWatchdog.videoDown] (audio stops waiting for video) from the failure until
     * a restart starts, and from the failure of its run until the next one; never while healthy.
     */
    @Test
    fun `video is down from the failure to a restart and from a failed restart run to the next`() {
        val sim = WatchdogSim()
        sim.restartTakesMs = 300
        sim.advance(5_000)
        assertFalse(sim.w.videoDown)
        sim.takeCamera()
        val t0 = sim.now
        // (time ms after t0, videoDown) at every change, and the restart times.
        val changes = ArrayList<Pair<Long, Boolean>>()
        var down = false
        repeat(300) { // 30 s
            sim.advance(100)
            if (sim.w.videoDown != down) {
                down = sim.w.videoDown
                changes += (sim.now - t0) / 1_000 to down
            }
            if (sim.now - t0 == 15_000_000L) sim.cameraAvailable = true
        }
        val restarts = sim.videoRestartsMsAfter(t0)
        assertTrue("several restarts: $restarts", restarts.size >= 3)
        assertEquals("down at the failure first", true, changes.first().second)
        assertTrue("the failure is shown at once with it", changes.first().first <= 1_000)
        // Every restart ends a down stretch at its poll; every failed run starts one.
        assertEquals(restarts, changes.filter { !it.second }.map { it.first }.take(restarts.size))
        assertFalse("back for good", sim.w.videoDown)
        assertEquals(PartHealth.Ok, sim.health().video)
        val failedRuns = changes.count { it.second } - 1
        assertEquals("all restarts but the last one failed", restarts.size - 1, failedRuns)
    }

    @Test
    fun `video is never down in a healthy stream or a camera switch, and down for good without an encoder`() {
        val sim = WatchdogSim()
        repeat(100) {
            sim.advance(100)
            assertFalse(sim.w.videoDown)
        }
        sim.videoBroken = true
        sim.s = sim.s.copy(videoSwitchStartedUs = sim.now)
        repeat(25) {
            sim.advance(100)
            assertFalse("a switch's pause", sim.w.videoDown)
        }
        sim.videoBroken = false
        sim.advance(2_000)
        assertFalse(sim.w.videoDown)

        val noEncoder = WatchdogSim()
        noEncoder.s = noEncoder.s.copy(videoFault = VideoFault(VideoFault.Kind.NO_ENCODER, "No usable video encoder", noEncoder.now))
        noEncoder.videoBroken = true
        noEncoder.advance(1_000)
        assertTrue(noEncoder.w.videoDown)
        noEncoder.advance(30_000)
        assertTrue(noEncoder.w.videoDown)
        assertTrue(noEncoder.restarts.isEmpty())
    }

    @Test
    fun `restarts back off while another app holds the camera, and recover once it is free`() {
        val sim = WatchdogSim()
        sim.advance(3_000)
        sim.cameraAvailable = false
        sim.videoBroken = true
        sim.until { it.video is PartHealth.Failed }
        sim.advance(60_000)
        val times = sim.restarts.map { it.second }
        assertTrue("several attempts: ${times.size}", times.size in 5..8)
        val gaps = times.zipWithNext { a, b -> (b - a) / 1_000 }
        // After each restart: its 3 s start grace, then 1 s, 2 s, 4 s, 8 s, 10 s, 10 s.
        assertEquals(listOf(4_000L, 5_000L, 7_000L, 11_000L, 13_000L), gaps.take(5))
        assertTrue(sim.restarts.all { it.first == MediaPart.VIDEO })

        sim.cameraAvailable = true
        val ms = sim.until(limitMs = 20_000) { it.video == PartHealth.Ok }
        assertTrue("recovered within one backoff: $ms ms", ms <= 14_000)
    }

    @Test
    fun `after a failed restart the state says so between attempts`() {
        val sim = WatchdogSim()
        sim.advance(3_000)
        sim.cameraAvailable = false
        sim.videoBroken = true
        sim.until { it.video is PartHealth.Failed }
        sim.until { sim.restarts.isNotEmpty() }
        assertTrue("restarting while the new run has its grace", (sim.health().video as PartHealth.Failed).restarting)
        sim.until { it.video.let { v -> v is PartHealth.Failed && !v.restarting } }
        val v = sim.health().video as PartHealth.Failed
        assertEquals(1, v.failedAttempts)
        assertEquals("no video: the camera sent no picture; restart failed (1×), retrying", v.label("video"))
        sim.until { sim.restarts.size == 2 }
        sim.advance(3_500)
        assertEquals(2, (sim.health().video as PartHealth.Failed).failedAttempts)
    }

    @Test
    fun `an immediate camera error after a restart retries sooner than the start grace`() {
        val sim = WatchdogSim()
        sim.advance(3_000)
        sim.cameraAvailable = false
        sim.videoBroken = true
        sim.until { it.video is PartHealth.Failed }
        sim.until { sim.restarts.isNotEmpty() }
        val first = sim.restarts.single().second
        sim.s = sim.s.copy(videoFault = VideoFault(VideoFault.Kind.CAMERA, "Camera error 4", sim.now))
        sim.until { sim.restarts.size == 2 }
        val gap = sim.restarts[1].second - first
        assertTrue("${gap / 1_000} ms", gap <= 2_000_000)
    }

    @Test
    fun `no encoder on the phone is shown and never restarted`() {
        val sim = WatchdogSim()
        sim.videoBroken = true
        sim.s = sim.s.copy(videoFault = VideoFault(VideoFault.Kind.NO_ENCODER, "No hardware video encoder", sim.now))
        sim.advance(30_000)
        val v = sim.health().video as PartHealth.Failed
        assertFalse(v.restartable)
        assertFalse(v.restarting)
        assertEquals("no video: No hardware video encoder", v.label("video"))
        assertTrue(sim.restarts.isEmpty())
    }

    @Test
    fun `the backoff grows while a part flaps and resets after 10 s of health`() {
        val sim = WatchdogSim()
        sim.advance(3_000)
        val waits = ArrayList<Long>()
        repeat(3) {
            sim.videoBroken = true
            sim.until { it.video is PartHealth.Failed }
            val failedAt = sim.now
            sim.until { it.video == PartHealth.Ok }
            waits += (sim.restarts.last().second - failedAt) / 1_000
            sim.advance(2_000) // healthy for only 2 s
        }
        assertEquals("0.5 s, 1 s, 2 s", listOf(500L, 1_000L, 2_000L), waits)

        sim.advance(12_000) // healthy long enough
        sim.videoBroken = true
        sim.until { it.video is PartHealth.Failed }
        val failedAt = sim.now
        sim.until { sim.restarts.size == 4 }
        assertEquals("back to 0.5 s", 500L, (sim.restarts[3].second - failedAt) / 1_000)
    }

    @Test
    fun `a failed microphone is restarted on its own, video untouched`() {
        val sim = WatchdogSim()
        sim.advance(5_000)
        sim.s = sim.s.copy(audioError = "Microphone read failed (error -3)")
        val ms = sim.until { it.audio is PartHealth.Failed }
        assertTrue("$ms ms", ms <= 1_000)
        assertEquals("no audio: microphone failed (microphone read failed (error -3)), restarting", audioProblemLabel(sim.health().audio))
        sim.until { it.audio == PartHealth.Ok }
        assertEquals(listOf(MediaPart.AUDIO), sim.restarts.map { it.first })
        assertEquals(PartHealth.Ok, sim.health().video)
    }

    @Test
    fun `stalled audio is detected within 2 s`() {
        val sim = WatchdogSim()
        sim.advance(5_000)
        sim.micBroken = true
        val ms = sim.until { it.audio is PartHealth.Failed }
        assertTrue("$ms ms", ms <= 2_000)
        assertEquals("the microphone stopped sending audio", (sim.health().audio as PartHealth.Failed).reason)
        sim.until { it.audio == PartHealth.Ok }
    }

    @Test
    fun `a call holds the microphone - shown, not restarted, and restarted once it ends`() {
        val sim = WatchdogSim()
        sim.advance(5_000)
        sim.s = sim.s.copy(inCall = true)
        sim.advance(1_000)
        assertEquals(PartHealth.Taken("mic in use by a call"), sim.health().audio)
        // On some phones the recording fails during the call.
        sim.s = sim.s.copy(audioError = "Microphone read failed (error -1)")
        sim.advance(20_000)
        assertEquals(PartHealth.Taken("mic in use by a call"), sim.health().audio)
        assertTrue("no restarts during the call", sim.restarts.isEmpty())

        sim.s = sim.s.copy(inCall = false)
        sim.until { sim.restarts.isNotEmpty() }
        assertEquals(MediaPart.AUDIO, sim.restarts.single().first)
        sim.until { it.audio == PartHealth.Ok }
    }

    @Test
    fun `a microphone silenced for another app is shown as taken while frames keep coming`() {
        val sim = WatchdogSim()
        sim.advance(3_000)
        sim.s = sim.s.copy(micSilenced = true)
        sim.advance(1_000)
        assertEquals(PartHealth.Taken("mic taken by another app"), sim.health().audio)
        sim.s = sim.s.copy(micSilenced = false)
        sim.advance(1_000)
        assertEquals(PartHealth.Ok, sim.health().audio)
        assertTrue(sim.restarts.isEmpty())
    }

    @Test
    fun `without audio the audio half is off and never watched`() {
        val sim = WatchdogSim(audio = false)
        sim.micBroken = true
        sim.advance(30_000)
        assertEquals(PartHealth.Off, sim.health().audio)
        assertTrue(sim.restarts.isEmpty())
    }

    @Test
    fun `a stopped pipeline is not a failure`() {
        val w = MediaWatchdog()
        assertTrue(w.poll(10_000_000, MediaHealthSample()).isEmpty())
        assertEquals(PartHealth.Ok, w.health().video)
        assertEquals(PartHealth.Off, w.health().audio)
    }

    /** A camera switch (SWIRL-107) at the sim's now: the frames pause until [resumeAfterMs] (never if null). */
    private fun WatchdogSim.switchCamera(resumeAfterMs: Long?, watch: (MediaHealth) -> Unit = {}) {
        s = s.copy(videoSwitchStartedUs = now)
        videoBroken = true
        if (resumeAfterMs == null) return
        repeat((resumeAfterMs / 100).toInt()) {
            advance(100)
            watch(health())
        }
        videoBroken = false
    }

    @Test
    fun `a camera switch that pauses the frames for 2,5 s is no failure and no restart`() {
        val sim = WatchdogSim()
        sim.advance(5_000)
        sim.switchCamera(resumeAfterMs = 2_500) { assertEquals(PartHealth.Ok, it.video) }
        repeat(100) {
            sim.advance(100)
            assertEquals(PartHealth.Ok, sim.health().video)
        }
        assertTrue(sim.restarts.isEmpty())
    }

    @Test
    fun `ten quick camera switches are no failure and no restart`() {
        val sim = WatchdogSim()
        sim.advance(5_000)
        repeat(10) {
            sim.switchCamera(resumeAfterMs = 700) { h -> assertEquals(PartHealth.Ok, h.video) }
            sim.advance(200)
        }
        sim.advance(10_000)
        assertEquals(MediaHealth.OK, sim.health())
        assertTrue(sim.restarts.isEmpty())
    }

    @Test
    fun `a camera switch that hangs is detected after the grace and restarted`() {
        val sim = WatchdogSim()
        sim.advance(5_000)
        sim.switchCamera(resumeAfterMs = null)
        val detectedMs = sim.until { it.video is PartHealth.Failed }
        assertTrue("not before the grace: $detectedMs ms", detectedMs > MediaWatchdog.START_GRACE_US / 1_000)
        assertTrue("soon after it: $detectedMs ms", detectedMs <= MediaWatchdog.START_GRACE_US / 1_000 + 600)
        assertEquals("the camera stopped sending frames", (sim.health().video as PartHealth.Failed).reason)
        // The restart (which opens the selected camera) brings it back.
        sim.until { it.video == PartHealth.Ok }
        assertEquals(listOf(MediaPart.VIDEO), sim.restarts.map { it.first })
    }

    @Test
    fun `a fault of the new camera during a switch still counts at once`() {
        val sim = WatchdogSim()
        sim.advance(5_000)
        sim.switchCamera(resumeAfterMs = null)
        sim.advance(300)
        sim.s = sim.s.copy(videoFault = VideoFault(VideoFault.Kind.CAMERA, "Cannot open camera 1: 2", sim.now))
        val ms = sim.until { it.video is PartHealth.Failed }
        assertTrue("$ms ms", ms <= 800)
        assertEquals("cannot open camera 1: 2", (sim.health().video as PartHealth.Failed).reason)
    }

    @Test
    fun `a switch during an earlier failure holds its restarts for the grace`() {
        val sim = WatchdogSim()
        sim.advance(5_000)
        sim.videoBroken = true
        sim.cameraAvailable = false
        sim.until { it.video is PartHealth.Failed }
        val before = sim.restarts.size
        val switchAt = sim.now
        sim.switchCamera(resumeAfterMs = null)
        sim.advance(MediaWatchdog.START_GRACE_US / 1_000)
        assertEquals("no restart competing with the switch", before, sim.restarts.size)
        assertTrue(sim.health().video is PartHealth.Failed)
        // The switch did not help either: restarts go on after the grace.
        sim.advance(2_000)
        assertTrue(sim.restarts.drop(before).all { it.second > switchAt + MediaWatchdog.START_GRACE_US })
        assertTrue(sim.restarts.size > before)
    }

    @Test
    fun `a switch from an earlier video run is ignored`() {
        val sim = WatchdogSim()
        sim.s = sim.s.copy(videoSwitchStartedUs = sim.now - 1_000)
        sim.advance(5_000)
        sim.videoBroken = true
        val ms = sim.until { it.video is PartHealth.Failed }
        assertTrue("$ms ms", ms <= 2_000)
    }
}
