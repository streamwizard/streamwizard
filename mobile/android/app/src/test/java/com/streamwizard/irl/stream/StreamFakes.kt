package com.streamwizard.irl.stream

import com.streamwizard.irl.settings.VideoFormat
import android.view.Surface
import com.streamwizard.irl.media.PipelineSnapshot
import com.streamwizard.irl.media.EncodedFrameSink
import com.streamwizard.irl.media.MediaHealthSample
import com.streamwizard.irl.media.SensorTimestampSource
import com.streamwizard.irl.media.StreamingPipeline
import com.streamwizard.irl.media.camera.CameraAvailability
import com.streamwizard.irl.media.camera.CameraPlan
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.net.EndSessionResult
import com.streamwizard.irl.net.IngestEndpoint
import com.streamwizard.irl.net.LiveSession
import com.streamwizard.irl.net.LiveSessionClient
import com.streamwizard.irl.net.LiveSessionResult
import com.streamwizard.irl.net.NetworkMonitor
import com.streamwizard.irl.net.NetworkStatus
import com.streamwizard.irl.net.RegionsResult
import com.streamwizard.irl.net.RenewSessionResult
import java.time.Instant
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext

/**
 * An executor whose tasks run only when the test calls [runAll] (or at once with [direct]), so a
 * test decides exactly when "the control thread" (or "IO") gets to run.
 */
class QueueExecutor : AbstractExecutorService() {
    private val queue = ConcurrentLinkedQueue<Runnable>()

    /** Run tasks on submit (for calls that block on their result, like setPreview(null)). */
    @Volatile var direct = false

    val pending: Int get() = queue.size

    override fun execute(command: Runnable) {
        if (direct) command.run() else queue.add(command)
    }

    /** Runs queued tasks, including ones queued while running, until none is left. */
    fun runAll() {
        while (true) (queue.poll() ?: return).run()
    }

    override fun shutdown() = Unit

    override fun shutdownNow(): MutableList<Runnable> = mutableListOf()

    override fun isShutdown() = false

    override fun isTerminated() = false

    override fun awaitTermination(timeout: Long, unit: TimeUnit) = true
}

/** Records the controller's pipeline calls; no camera or codecs. */
class FakePipeline : StreamingPipeline {
    val calls = CopyOnWriteArrayList<String>()
    val sinks = CopyOnWriteArrayList<EncodedFrameSink>()
    @Volatile var audioActive = false
    @Volatile var lastStartWithAudio: Boolean? = null
    @Volatile var lastStartAllowSoftware: Boolean? = null
    @Volatile var lastStartBitrateBps: Int? = null

    /** The encoder's bitrate while "running" (start bitrate, then setBitrate). */
    @Volatile var bitrateBps: Int? = null

    val plan = CameraPlan("0", VideoSize(1280, 720), null, false, SensorTimestampSource.REALTIME, 90)

    override fun prepare(): CameraPlan {
        calls += "prepare"
        return plan
    }

    /** The format given before the latest prepare or start (SWIRL-117). */
    @Volatile var lastVideoFormat: VideoFormat? = null

    override fun setVideoFormat(format: VideoFormat) {
        lastVideoFormat = format
    }

    override fun start(preview: Surface?, bitrateBps: Int, allowSoftware: Boolean, withAudio: Boolean, encodeVideo: Boolean) {
        calls += "start"
        lastStartEncode = encodeVideo
        lastStartBitrateBps = bitrateBps
        this.bitrateBps = bitrateBps
        lastStartWithAudio = withAudio
        lastStartAllowSoftware = allowSoftware
    }

    override fun attachPreview(surface: Surface) {
        calls += "attach"
    }

    override fun detachPreview() {
        calls += "detach"
    }

    override fun stop() {
        calls += "stop"
        bitrateBps = null
    }

    override fun addSink(sink: EncodedFrameSink) {
        calls += "addSink"
        sinks += sink
    }

    override fun removeSink(sink: EncodedFrameSink) {
        calls += "removeSink"
        sinks -= sink
    }

    override val isAudioActive: Boolean get() = audioActive

    override val videoBitrateBps: Int? get() = bitrateBps

    /** The mute switch as the pipeline has it (SWIRL-114). */
    @Volatile var mutedNow = false

    override fun setMicMuted(muted: Boolean) {
        calls += "muted $muted"
        mutedNow = muted
    }

    /** SWIRL-373: in [calls] as "encoding true/false", in order with "start". */
    override fun setVideoEncoding(on: Boolean) {
        calls += "encoding $on"
    }

    /** The latest start's `encodeVideo` (SWIRL-373). */
    @Volatile var lastStartEncode: Boolean? = null

    /** What [health] returns (SWIRL-123); the test edits it to play failures. */
    @Volatile var health = MediaHealthSample()

    /** Runs inside [restartVideo] / [restartAudio] (on "the control thread"). */
    @Volatile var onRestartVideo: () -> Unit = {}
    @Volatile var onRestartAudio: () -> Unit = {}

    override fun health(): MediaHealthSample = health

    override fun restartVideo(preview: Surface?) {
        calls += "restartVideo"
        onRestartVideo()
    }

    override fun restartAudio() {
        calls += "restartAudio"
        onRestartAudio()
    }

    /** The camera id video uses (SWIRL-168); a test changes it to play a camera switch. */
    @Volatile var videoCameraId = "0"

    override fun isVideoCamera(cameraId: String): Boolean = cameraId == videoCameraId

    override fun snapshot(): PipelineSnapshot? = null

    override fun requestKeyframe() {
        calls += "keyframe"
    }

    override fun setBitrate(bps: Int) {
        calls += "bitrate $bps"
        if (bitrateBps != null) bitrateBps = bps
    }
}

/** The rest-api's session calls: sessions with fresh ids and secrets, end results scripted. */
class FakeSessionApi : LiveSessionClient {
    val createdSessions = CopyOnWriteArrayList<LiveSession>()
    val endCalls = CopyOnWriteArrayList<String>()

    /** When set, [createSession] waits for it (a slow network). */
    @Volatile var createGate: CompletableDeferred<Unit>? = null

    /** The gate wait ignores cancellation: the response was already on its way. */
    @Volatile var createIgnoresCancellation = false

    @Volatile var createResult: LiveSessionResult? = null

    /** Results of the next end calls; Ended once the list is empty. */
    val endResults = ArrayDeque<EndSessionResult>()

    /** Runs inside [endSession] before it answers (ordering checks). */
    @Volatile var onEnd: (String) -> Unit = {}

    private var next = 0

    /** Every [createSession] call, with the key it got (the fake's own memory, not the app's). */
    val createKeys = CopyOnWriteArrayList<String?>()

    /** `latency_ms` of the next created sessions, in order; null (no field) once empty. */
    val latencies = ArrayDeque<Int?>()

    /**
     * `expires_in` of the next created sessions, in order; [defaultExpiresInS] once empty
     * (SWIRL-140). The default is the rest-api's 24 h, so a test sees no renewal unless it asks.
     */
    val expiresIns = ArrayDeque<Long?>()
    @Volatile var defaultExpiresInS: Long? = 86_400

    /** `expires_at` of the created sessions (the fallback for a null `expires_in` reads it). */
    @Volatile var expiresAt: Instant = Instant.EPOCH

    /** Every [renewSession] call's session id. */
    val renewCalls = CopyOnWriteArrayList<String>()

    /** Results of the next renew calls; once empty, renewed with [renewExpiresInS]. */
    val renewResults = ArrayDeque<RenewSessionResult>()
    @Volatile var renewExpiresInS = 86_400L

    /** When set, [renewSession] waits for it (a slow or hanging network). */
    @Volatile var renewGate: CompletableDeferred<Unit>? = null

    /** Every [createSession] call's region (null: Auto). */
    val createRegions = CopyOnWriteArrayList<String?>()

    /** Every [createSession] call's asked latency (SWIRL-374; null: none). */
    val createLatencies = CopyOnWriteArrayList<Int?>()

    /** Every [createSession] call's asked auto-grow max (SWIRL-392; null: off). The answer grants it. */
    val createMaxes = CopyOnWriteArrayList<Int?>()

    /** Every [createSession] call's stream id and whether the app asked by itself (SW-882). */
    val createStreams = CopyOnWriteArrayList<Pair<String?, Boolean>>()

    /** The `stream_key_id` the created sessions answer with (SWIRL-400); by default the sent one. */
    @Volatile var answerKeyId: ((String?) -> String?) = { it }

    /** The `region` the created sessions answer with; by default the requested one. */
    @Volatile var answerRegion: ((String?) -> String?) = { it }

    /** What [listRegions] answers (SWIRL-314: Auto pings these). */
    @Volatile var regions: RegionsResult = RegionsResult.Failure

    override suspend fun listRegions(): RegionsResult = regions

    override suspend fun createSession(
        streamKeyId: String?, region: String?, latencyMs: Int?, latencyMaxMs: Int?, streamId: String?, recovering: Boolean,
    ): LiveSessionResult {
        createStreams += streamId to recovering
        createKeys += streamKeyId
        createRegions += region
        createLatencies += latencyMs
        createMaxes += latencyMaxMs
        createGate?.let { gate -> if (createIgnoresCancellation) withContext(NonCancellable) { gate.await() } else gate.await() }
        createResult?.let { return it }
        val id = "9f3c2a71e04b5d" + "%02x".format(++next)
        val latency = synchronized(latencies) { latencies.removeFirstOrNull() }
        val expiresIn = synchronized(expiresIns) { if (expiresIns.isEmpty()) defaultExpiresInS else expiresIns.removeFirst() }
        val s = LiveSession(id, ByteArray(32) { (it + next).toByte() }, 1, listOf(IngestEndpoint("ingest.local", 7000)), expiresAt, latency, expiresIn, answerRegion(region), latencyMaxMs)
        s.keyId = answerKeyId(streamKeyId)
        createdSessions += s
        return LiveSessionResult.Success(s)
    }

    override suspend fun endSession(sessionId: String): EndSessionResult {
        onEnd(sessionId)
        endCalls += sessionId
        return endResults.removeFirstOrNull() ?: EndSessionResult.Ended
    }

    override suspend fun renewSession(sessionId: String): RenewSessionResult {
        renewCalls += sessionId
        renewGate?.await()
        return synchronized(renewResults) { renewResults.removeFirstOrNull() }
            ?: RenewSessionResult.Renewed(RENEWED_EXPIRES_AT, renewExpiresInS)
    }

    companion object {
        /** `expires_at` of a scripted-free renewal. */
        val RENEWED_EXPIRES_AT: Instant = Instant.parse("2026-11-24T12:00:00Z")
    }
}

/** A default network the test switches by hand. */
class FakeNetwork(initial: NetworkStatus = NetworkStatus(usable = true, sinceUs = 0)) : NetworkMonitor {
    val flow = MutableStateFlow(initial)
    override val status: StateFlow<NetworkStatus> = flow
    @Volatile var running = false

    override fun start() {
        running = true
    }

    override fun stop() {
        running = false
    }
}

/** Camera availability (SWIRL-168) the test reports by hand. */
class FakeCameraAvailability : CameraAvailability {
    /** "start" / "stop", in order. */
    val calls = CopyOnWriteArrayList<String>()

    /** The listener while started; null after stop. */
    @Volatile var listener: ((String) -> Unit)? = null

    /** The last listener ever given, also after stop (a report the OS had already queued). */
    @Volatile var lastListener: ((String) -> Unit)? = null

    override fun start(onAvailable: (cameraId: String) -> Unit) {
        calls += "start"
        listener = onAvailable
        lastListener = onAvailable
    }

    override fun stop() {
        calls += "stop"
        listener = null
    }

    /** The OS reports [cameraId] available (while started). */
    fun report(cameraId: String) {
        listener?.invoke(cameraId)
    }
}

class FakeForeground : StreamForeground {
    @Volatile var starts = 0
    @Volatile var refusal: String? = null

    override fun start(): String? {
        starts++
        return refusal
    }
}
