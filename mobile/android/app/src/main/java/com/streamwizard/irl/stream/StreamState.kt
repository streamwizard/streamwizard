package com.streamwizard.irl.stream

import android.util.Log
import android.view.Surface
import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.media.CaptureClock
import com.streamwizard.irl.media.PipelineSnapshot
import com.streamwizard.irl.media.StreamingPipeline
import com.streamwizard.irl.media.VideoEncoderControl
import com.streamwizard.irl.media.audio.MicProcessingSettings
import com.streamwizard.irl.media.camera.CameraAvailability
import com.streamwizard.irl.media.camera.NoCameraAvailability
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.net.AlwaysUsableNetwork
import com.streamwizard.irl.net.BitrateLimits
import com.streamwizard.irl.net.EndSessionResult
import com.streamwizard.irl.net.IngestEndpoint
import com.streamwizard.irl.net.LinkEndpoints
import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.LinkManager
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.net.LiveSession
import com.streamwizard.irl.net.LiveSessionClient
import com.streamwizard.irl.net.LiveSessionResult
import com.streamwizard.irl.net.NetworkMonitor
import com.streamwizard.irl.net.ProtocolSink
import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.net.RenewSessionResult
import com.streamwizard.irl.net.SenderLinkStats
import com.streamwizard.irl.net.SenderStats
import com.streamwizard.irl.settings.InMemoryStreamSettings
import com.streamwizard.irl.settings.MaxVideoBitrate
import com.streamwizard.irl.settings.StreamSettingsStore
import com.streamwizard.irl.settings.VideoFormat
import java.time.Duration
import java.time.Instant
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** Session metadata for the screen and logs; never the secret. */
data class StreamSessionInfo(
    val sessionId: String,
    val ingest: List<IngestEndpoint>,
    val expiresAt: Instant,
    /** The session's latency budget (SWIRL-133). */
    val latencyMs: Int = LiveSession.FALLBACK_LATENCY_MS,
    /** [latencyMs] is the fallback: the session response had no `latency_ms`. */
    val latencyIsFallback: Boolean = false,
    /** Auto-grow delay (SWIRL-392): the most the ingest may grow [latencyMs] to; null: off. */
    val latencyMaxMs: Int? = null,
)

enum class StreamPhase { IDLE, GETTING_SESSION, READY, STARTING, STREAMING, STOPPING }

/** What [StreamController] publishes: the stream as the screen and the notification show it. */
data class StreamState(
    /** The camera's capture size; the preview surface must use it. Null until known (or no camera). */
    val previewSize: VideoSize? = null,
    val phase: StreamPhase = StreamPhase.IDLE,
    /** The session that is ready or streaming (null after it ended). */
    val session: StreamSessionInfo? = null,
    val message: String? = null,
    val target: IngestEndpoint? = null,
    val pipeline: PipelineSnapshot? = null,
    val uplink: ProtocolUplink.Status? = null,
    val senderStats: SenderStats? = null,
    /** Per-link numbers of the current sender (SWIRL-35). */
    val links: List<SenderLinkStats> = emptyList(),
    /** A VPN without bypass refuses the other links' sockets (SWIRL-210): streaming on one link only. */
    val vpnBlocksBonding: Boolean = false,
    /** Link ids whose OS network is there now (SWIRL-352); null = unknown, no network check. */
    val linkNetworks: Set<Int>? = null,
    val sink: ProtocolSink.Snapshot? = null,
    /** Capture clock (BOOTTIME µs) when the stream reached [StreamPhase.STREAMING]. */
    val streamingSinceUs: Long? = null,
    val nowUs: Long = 0,
    /** Session end calls still running ([endSessionWithRetry] after a stream). */
    val endingSessions: Int = 0,
    /** Session recovery (SWIRL-132) while streaming; when not NONE it is shown instead of the sender state. */
    val recovery: RecoveryState = RecoveryState.NONE,
    /** New sessions this stream switched to, and session requests for that which failed. */
    val sessionSwitches: Int = 0,
    val sessionRequestsFailed: Int = 0,
    /** Why the last new-session request failed (no secrets). */
    val recoveryMessage: String? = null,
    /**
     * Microphone muted (SWIRL-114): the stream carries encoded silence instead of the microphone.
     * Kept for the life of the process (session switches, later streams); not saved to disk.
     */
    val micMuted: Boolean = false,
    /**
     * What viewers see instead of the camera (SWIRL-379; [StreamCover.Privacy] is the privacy
     * button's layer 1, SWIRL-51). Works before live too; kept like [micMuted].
     */
    val cover: StreamCover = StreamCover.None,
    /** [micMuted] from before the cover went on: restored when it goes off. */
    val mutedBeforeCover: Boolean = false,
    /** The streamer's maximum video bitrate (SWIRL-118), kbit/s: saved on the phone, changeable live. */
    val maxBitrateKbps: Int = MaxVideoBitrate.DEFAULT_KBPS,
    /** The streamer's video format (SWIRL-117): saved on the phone, used from the next stream start. */
    val videoFormat: VideoFormat = VideoFormat(),
    /** Mic gain and noise reduction (SWIRL-116): saved on the phone, changeable live. */
    val micProcessing: MicProcessingSettings = MicProcessingSettings(),
    /** Camera, encoders and microphone while streaming (SWIRL-123); [MediaHealth.OK] otherwise. */
    val media: MediaHealth = MediaHealth.OK,
    /** Video / audio restarts the watchdog made in this stream. */
    val videoRestarts: Int = 0,
    val audioRestarts: Int = 0,
    /**
     * Session renewal (SWIRL-140), for the developer Stream test screen only: the streamer sees
     * nothing of it (status line and notification ignore these fields).
     */
    val renewal: RenewalState = RenewalState.IDLE,
    /** Renewals of this stream's sessions, and renew requests that failed. */
    val sessionRenewals: Int = 0,
    val sessionRenewFailures: Int = 0,
    /** When the next renewal may go out, on the [nowUs] clock; null when none is planned. */
    val nextRenewalAtUs: Long? = null,
    /** Why the last renew request failed (no secrets). */
    val renewalMessage: String? = null,
    /** Power protection (SWIRL-124): a video cap under the streamer's maximum for this stream, kbit/s; null: none. Heat sets none (SWIRL-350). */
    val powerCapKbps: Int? = null,
    /** Battery, memory or heat warning for the live screen (SWIRL-124); null: none. */
    val powerWarning: PowerWarning? = null,
    /** The power guard's heat (`THERMAL_STATUS_*`, SWIRL-350) while live, for the phone chip; 0 (NONE) otherwise. */
    val powerHeat: Int = 0,
    /** Frames the senders this stream left behind (session switches) dropped; see [framesLost]. */
    val framesLostBefore: Long = 0,
    /** The sender is not the stream's first (a session switch): its start-up drops are lost frames too. */
    val senderSwitched: Boolean = false,
) {
    /** The video maximum in force: the streamer's, under the power cap. */
    val videoMaxKbps: Int get() = minOf(maxBitrateKbps, powerCapKbps ?: maxBitrateKbps)

    val isLive: Boolean get() = phase == StreamPhase.STARTING || phase == StreamPhase.STREAMING

    /** The ingest's current delay, ms (auto-grow, SWIRL-391); null until the sender has one from the ingest. */
    val liveDelayMs: Int? get() = senderStats?.ingestLatencyMs?.takeIf { it > 0 }?.toInt()

    /** Frames this stream dropped so far, across session switches (SWIRL-119). */
    val framesLost: Long get() = framesLostBefore + (senderStats?.lostFrames(firstSender = !senderSwitched) ?: 0)

    /** Whether the foreground service must keep the process and its network up. */
    val needsForeground: Boolean get() = isLive || phase == StreamPhase.STOPPING || endingSessions > 0

    val streamingForUs: Long? get() = streamingSinceUs?.let { nowUs - it }
}

/**
 * Frames the viewer did not get (SWIRL-348): full queue, no connection, deltas after a drop, too late
 * in the pacer, invalid. The stream's first sender leaves out its start-up drops before the first
 * keyframe, when the viewer had no stream yet; after a session switch those are a real gap.
 */
internal fun SenderStats.lostFrames(firstSender: Boolean): Long {
    val all = framesDroppedQueueFull + framesDroppedNotConnected + framesDroppedGated + framesDroppedPacer + framesRejected
    // At least 0: the native counters are read one by one while frames drop.
    return if (firstSender) (all - framesDroppedStartup).coerceAtLeast(0) else all
}

/**
 * Starts the foreground service for a stream (SWIRL-98). Called on the main thread from
 * [StreamController.start], i.e. while the app is in front (Android 12+ refuses later).
 */
fun interface StreamForeground {
    /** Null when the service was asked to start, else why it could not be (no secrets). */
    fun start(): String?
}
