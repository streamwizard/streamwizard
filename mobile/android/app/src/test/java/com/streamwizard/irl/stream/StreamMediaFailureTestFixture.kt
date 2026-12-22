package com.streamwizard.irl.stream

import com.streamwizard.irl.media.MediaHealthSample
import com.streamwizard.irl.net.FakeSenderNative
import com.streamwizard.irl.net.ProtocolSink
import com.streamwizard.irl.net.ProtocolUplink
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue

/**
 * Shared setup for the StreamMediaFailure*Test classes (SWIRL-447 split): the fakes, the fake
 * clock in 100 ms steps, a connected stream, and the video lane of its sink.
 */
@OptIn(ExperimentalCoroutinesApi::class)
abstract class StreamMediaFailureTestFixture {

    protected val pipeline = FakePipeline()
    protected val api = FakeSessionApi()
    protected val native = FakeSenderNative()
    protected val control = QueueExecutor()
    protected val logs = CopyOnWriteArrayList<String>()
    protected val availability = FakeCameraAvailability()

    /** A broken half stays silent until a restart, which fixes it while the device is free. */
    protected var videoWorks = true
    protected var audioWorks = true
    protected var cameraFree = true
    protected var micFree = true

    /** The video lane of the stream's sink after every 100 ms step of [advance] (SWIRL-169). */
    protected val laneSeen = mutableListOf<Boolean>()

    /** The media health after every 100 ms step of [advance]. */
    protected val mediaSeen = mutableListOf<MediaHealth>()

    protected var current: StreamController? = null
    protected val controllerState get() = current?.state?.value

    protected fun TestScope.nowUs() = testScheduler.currentTime * 1_000

    protected fun TestScope.controller(scope: CoroutineScope = backgroundScope) = StreamController(
        pipeline = pipeline,
        api = api,
        foreground = FakeForeground(),
        scope = scope,
        control = control,
        newUplink = { ProtocolUplink(it, native, EmptyCoroutineContext, log = { m -> logs += m }) },
        clockUs = { nowUs() },
        log = { logs += it },
        endAttempts = 1,
        endRetryDelayMs = 1_000,
        cameraAvailability = availability,
    )

    protected fun TestScope.settle() {
        repeat(5) {
            runCurrent()
            control.runAll()
        }
        runCurrent()
    }

    /** Fake time in 100 ms steps; working halves deliver a frame in each. */
    protected fun TestScope.advance(ms: Long) {
        repeat((ms / 100).toInt()) {
            advanceTimeBy(100)
            val now = nowUs()
            pipeline.health = pipeline.health.let { h ->
                h.copy(
                    lastVideoFrameUs = if (videoWorks) now else h.lastVideoFrameUs,
                    lastAudioFrameUs = if (audioWorks) now else h.lastAudioFrameUs,
                )
            }
            settle()
            current?.state?.value?.let { mediaSeen += it.media }
            pipeline.sinks.filterIsInstance<ProtocolSink>().singleOrNull()?.let { laneSeen += it.snapshot().videoActive }
        }
    }

    protected fun TestScope.connected(c: StreamController) {
        pipeline.health = MediaHealthSample(videoRunStartedUs = nowUs(), audioWanted = true, audioRunStartedUs = nowUs())
        // A restart starts a new run of that half.
        pipeline.onRestartVideo = {
            pipeline.health = pipeline.health.copy(videoRunStartedUs = nowUs(), videoFault = null)
            videoWorks = cameraFree
        }
        pipeline.onRestartAudio = {
            pipeline.health = pipeline.health.copy(audioRunStartedUs = nowUs(), audioError = null)
            audioWorks = micFree
        }
        c.start(null, allowSoftware = false, withAudio = true)
        settle()
        native.callbacks!!.onState(1)
        advance(3_000)
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertEquals(MediaHealth(PartHealth.Ok, PartHealth.Ok), c.state.value.media)
        assertTrue(streamNotificationText(c.state.value).startsWith("connected · "))
    }

    /** Advances until [cond]; returns the time it took, ms. */
    protected fun TestScope.until(limitMs: Long = 20_000, cond: (StreamState) -> Boolean): Long {
        val start = nowUs()
        while (!cond(controllerState!!)) {
            advance(100)
            check(nowUs() - start <= limitMs * 1_000) { "not within $limitMs ms: ${controllerState?.media}" }
        }
        return (nowUs() - start) / 1_000
    }

    /**
     * A flip to another camera id while live (SWIRL-107): the pipeline stops camera and encoder
     * and starts both again for the new camera, as it reports it in its health: the old run
     * marked as switching from the request, then a new run that is marked too. Frames pause for
     * longer than the video stall window. None of it is a failure.
     */
    protected fun TestScope.flipWithNewEncoder(stopMs: Long, firstFrameAfterMs: Long) {
        videoWorks = false
        val requestedAt = nowUs()
        pipeline.health = pipeline.health.copy(videoSwitchStartedUs = requestedAt)
        advance(stopMs) // old camera closes, old encoder released
        val runStart = nowUs()
        pipeline.health = pipeline.health.copy(videoRunStartedUs = runStart, videoSwitchStartedUs = runStart, videoFault = null)
        advance(firstFrameAfterMs) // new encoder, new camera opening
        videoWorks = true
    }

    protected fun sinkNow(): ProtocolSink = pipeline.sinks.filterIsInstance<ProtocolSink>().single()

    protected fun videoLane() = sinkNow().snapshot().videoActive
}
