package com.streamwizard.irl.stream

import com.streamwizard.irl.media.VideoFault
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** [MediaWatchdog] and "camera available again" events (SWIRL-168, SWIRL-340), on [WatchdogSim]. */
class MediaWatchdogCameraAvailableTest {
    // SWIRL-168: "camera available again" events. t0 is a poll; another app takes the camera there.

    /** A stream that ran 3 s; the camera is taken at the returned t0. */
    private fun WatchdogSim.cameraTakenAt(): Long {
        advance(3_000)
        takeCamera()
        return now
    }

    @Test
    fun `a camera taken by another app is restarted on the backoff, and at once when it is available again`() {
        val sim = WatchdogSim()
        val t0 = sim.cameraTakenAt()
        sim.advance(6_000)
        // Failed at t0+0.5 (camera disconnected); each restart fails 0.5 s after it with camera error 2.
        assertEquals(listOf(1_000L, 2_500L, 5_000L), sim.videoRestartsMsAfter(t0))
        assertEquals("camera error 2", (sim.health().video as PartHealth.Failed).reason)

        sim.cameraAvailable = true // the other app lets go at t0+6 s
        assertEquals(CameraAvailableOutcome.RESTART_NOW, sim.cameraAvailableEvent())
        assertEquals("the 4th restart at once, not at t0+9.5 s", listOf(1_000L, 2_500L, 5_000L, 6_000L), sim.videoRestartsMsAfter(t0))
        assertEquals(listOf(t0 + 6_000_000), sim.earlyRestarts)
        val backMs = sim.until { it.video == PartHealth.Ok }
        assertTrue("back $backMs ms after the event", backMs <= 600)
        assertEquals(4, sim.w.restarts(MediaPart.VIDEO))
    }

    @Test
    fun `without the event the camera comes back on the old backoff schedule`() {
        val sim = WatchdogSim()
        val t0 = sim.cameraTakenAt()
        sim.advance(6_000)
        sim.cameraAvailable = true // freed at t0+6 s, but nobody says so
        sim.until { it.video == PartHealth.Ok }
        assertEquals(listOf(1_000L, 2_500L, 5_000L, 9_500L), sim.videoRestartsMsAfter(t0))
        assertTrue(sim.earlyRestarts.isEmpty())
    }

    @Test
    fun `an event while a restart is in flight makes the next one come as soon as that one fails`() {
        val sim = WatchdogSim()
        sim.restartTakesMs = 400
        val t0 = sim.cameraTakenAt()
        sim.until { sim.restarts.size == 3 }
        assertTrue(sim.videoRestartInFlight)
        val p = sim.now
        assertEquals(CameraAvailableOutcome.AFTER_CURRENT_RESTART, sim.cameraAvailableEvent())
        assertEquals("nothing while one is in flight", 3, sim.restarts.size)

        // That restart opened the camera before the other app had let go: it fails at p+0.9 s.
        sim.advance(500)
        sim.cameraAvailable = true
        sim.until { sim.restarts.size == 4 }
        assertEquals("at the first poll that sees the failure (p+1.5 s), not at p+4.9 s", p + 1_500_000, sim.restarts[3].second)
        assertEquals(listOf(p + 1_500_000), sim.earlyRestarts)
        sim.until { it.video == PartHealth.Ok }
        assertEquals(4, sim.restarts.size)
        assertTrue(t0 < p)
    }

    @Test
    fun `an event while video is healthy does nothing`() {
        val sim = WatchdogSim()
        // Android reports every free camera right after the callback is registered.
        assertEquals(CameraAvailableOutcome.IGNORED, sim.cameraAvailableEvent())
        sim.advance(5_000)
        repeat(20) {
            assertEquals(CameraAvailableOutcome.IGNORED, sim.cameraAvailableEvent())
            sim.advance(100)
        }
        sim.advance(30_000)
        assertEquals(MediaHealth.OK, sim.health())
        assertTrue(sim.restarts.isEmpty())
    }

    @Test
    fun `an event during an encoder failure does nothing - its restarts keep the backoff`() {
        val sim = WatchdogSim()
        sim.advance(3_000)
        sim.videoBroken = true
        sim.cameraAvailable = false
        sim.s = sim.s.copy(videoFault = VideoFault(VideoFault.Kind.ENCODER, "Encoder error: 0x80001001", sim.now))
        sim.until { it.video is PartHealth.Failed }
        sim.until { sim.restarts.size == 1 }
        val faultAt = sim.now
        sim.s = sim.s.copy(videoFault = VideoFault(VideoFault.Kind.ENCODER, "Encoder error: 0x80001001", faultAt))
        sim.advance(500)
        assertEquals(CameraAvailableOutcome.IGNORED, sim.cameraAvailableEvent())
        assertEquals(1, sim.restarts.size)
        sim.until { sim.restarts.size == 2 }
        assertEquals("the 2nd restart 1 s after the failed one, as without the event", faultAt + 1_000_000, sim.restarts[1].second)
        assertTrue(sim.earlyRestarts.isEmpty())
    }

    @Test
    fun `an early restart counts for the backoff - one that fails waits the next step`() {
        val sim = WatchdogSim()
        val t0 = sim.cameraTakenAt()
        sim.advance(6_000)
        // The camera says "available" but still fails to open.
        assertEquals(CameraAvailableOutcome.RESTART_NOW, sim.cameraAvailableEvent())
        sim.advance(10_000)
        // Early restart 4 at 6 s fails at 6.5 s; the 5th waits backoff(4) = 8 s from there.
        assertEquals(listOf(1_000L, 2_500L, 5_000L, 6_000L, 14_500L), sim.videoRestartsMsAfter(t0))
        assertEquals(listOf(t0 + 6_000_000), sim.earlyRestarts)
    }

    @Test
    fun `a camera that keeps reporting available but keeps failing still backs off - no restart loop`() {
        val sim = WatchdogSim()
        sim.restartTakesMs = 400
        val t0 = sim.cameraTakenAt()
        sim.advance(6_000)
        val outcomes = ArrayList<CameraAvailableOutcome>()
        // An event every 100 ms for a minute; the camera never opens.
        repeat(600) {
            outcomes += sim.cameraAvailableEvent()
            sim.advance(100)
        }
        val video = sim.restarts.filter { it.first == MediaPart.VIDEO }.map { it.second }
        val early = sim.earlyRestarts.toSet()
        assertTrue("some early restarts: ${sim.earlyRestarts.size}", early.isNotEmpty())
        assertTrue("each early restart answers an event", early.size <= outcomes.count { it != CameraAvailableOutcome.IGNORED })
        // Never three early restarts in a row (SWIRL-340: a second one after a quick re-take): a
        // restart on the backoff lies between them.
        val kinds = video.map { it in early }
        assertTrue("no three early restarts in a row: $kinds", kinds.windowed(3).none { it.all { e -> e } })
        // The restarts on the backoff still back off: 8 s and more apart once the exponent is up.
        val normal = video.filter { it !in early && it > t0 + 6_000_000 }
        assertTrue("normal restarts: ${normal.size}", normal.size >= 3)
        assertTrue(normal.zipWithNext().all { (a, b) -> b - a >= 8_000_000 })
        // No tight loop: no two restarts within a second; over the minute at most about three
        // times as many as the backoff alone (6).
        assertTrue(video.zipWithNext().all { (a, b) -> b - a >= 1_000_000 })
        val inMinute = video.count { it > t0 + 6_000_000 }
        assertTrue("restarts in the minute: $inMinute", inMinute <= 18)
        assertTrue(sim.health().video is PartHealth.Failed)
    }

    @Test
    fun `several events before the restart buy one immediate restart`() {
        val sim = WatchdogSim()
        val t0 = sim.cameraTakenAt()
        sim.advance(6_000)
        assertEquals(CameraAvailableOutcome.RESTART_NOW, sim.cameraAvailableEvent())
        // More reports right after it (the restart is done; its run is still in its grace).
        repeat(5) { assertEquals(CameraAvailableOutcome.IGNORED, sim.cameraAvailableEvent()) }
        assertEquals(4, sim.restarts.size)
        assertEquals(listOf(t0 + 6_000_000), sim.earlyRestarts)
    }

    @Test
    fun `an early restart that works, then 10 s of health, lets events count again`() {
        val sim = WatchdogSim()
        sim.cameraTakenAt()
        sim.advance(6_000)
        sim.cameraAvailable = true
        sim.cameraAvailableEvent()
        sim.until { it.video == PartHealth.Ok }
        sim.advance(11_000)
        val t1 = sim.now
        sim.takeCamera()
        sim.until { it.video is PartHealth.Failed }
        sim.cameraAvailable = true
        // Before even the first restart (due 0.5 s after the failure).
        assertEquals(CameraAvailableOutcome.RESTART_NOW, sim.cameraAvailableEvent())
        assertEquals(2, sim.earlyRestarts.size)
        sim.until { it.video == PartHealth.Ok }
        assertTrue(sim.earlyRestarts.last() > t1)
    }

    @Test
    fun `backoff doubles from half a second to 10 s`() {
        assertEquals(
            listOf(500_000L, 1_000_000L, 2_000_000L, 4_000_000L, 8_000_000L, 10_000_000L, 10_000_000L),
            (0..6).map(MediaWatchdog::backoffUs),
        )
        assertEquals(10_000_000L, MediaWatchdog.backoffUs(40))
    }

    // SWIRL-340: the other app takes the camera again right after an early restart and lets go
    // of it (the Samsung camera app reopens it briefly while it closes).

    /** Camera taken at t0, freed at t0+6 s with an early restart, then taken again [afterMs] later. */
    private fun WatchdogSim.retakenAfterEarlyRestart(afterMs: Long): Long {
        val t0 = cameraTakenAt()
        advance(6_000)
        cameraAvailable = true
        assertEquals(CameraAvailableOutcome.RESTART_NOW, cameraAvailableEvent())
        advance(afterMs)
        takeCamera()
        return t0
    }

    @Test
    fun `a camera taken again after an early restart restarts at once when it is free again`() {
        val sim = WatchdogSim()
        val t0 = sim.retakenAfterEarlyRestart(afterMs = 100)
        sim.advance(500) // the poll at t0+6.5 s saw the loss
        assertTrue(sim.health().video is PartHealth.Failed)
        sim.cameraAvailable = true
        val freed = sim.now
        assertEquals(CameraAvailableOutcome.RESTART_NOW, sim.cameraAvailableEvent())
        assertEquals("not at t0+14.1 s on the backoff", listOf(t0 + 6_000_000, freed), sim.earlyRestarts)
        val backMs = sim.until { it.video == PartHealth.Ok }
        assertTrue("back $backMs ms after the camera was free", backMs <= 2_000)
    }

    @Test
    fun `a camera free again before its loss was seen restarts at the poll that sees the loss`() {
        val sim = WatchdogSim()
        val t0 = sim.retakenAfterEarlyRestart(afterMs = 400) // frames came at 6.3 and 6.4 s
        sim.advance(300) // the poll at 6.5 s found video still fine: the loss is not confirmed yet
        assertEquals(PartHealth.Ok, sim.health().video)
        sim.cameraAvailable = true
        val freed = sim.now
        sim.cameraAvailableEvent()
        sim.until { it.video == PartHealth.Ok && sim.restarts.size == 5 }
        assertEquals(listOf(t0 + 6_000_000, t0 + 7_000_000), sim.earlyRestarts)
        assertTrue("back ${(sim.now - freed) / 1_000} ms after the camera was free", sim.now - freed <= 2_000_000)
    }

    @Test
    fun `a third quick re-take waits for the backoff - no loop while another app keeps taking the camera`() {
        val sim = WatchdogSim()
        val t0 = sim.retakenAfterEarlyRestart(afterMs = 100)
        sim.advance(500)
        sim.cameraAvailable = true
        assertEquals(CameraAvailableOutcome.RESTART_NOW, sim.cameraAvailableEvent())
        sim.advance(100)
        sim.takeCamera() // and again
        sim.advance(500)
        sim.cameraAvailable = true
        assertEquals(CameraAvailableOutcome.IGNORED, sim.cameraAvailableEvent())
        assertEquals(2, sim.earlyRestarts.size)
        sim.until { it.video == PartHealth.Ok }
        val last = sim.restarts.last().second
        assertTrue("the next restart on the backoff (8 s), at ${(last - t0) / 1_000} ms", last - t0 >= 14_000_000)
        assertEquals(2, sim.earlyRestarts.size)
    }
}
