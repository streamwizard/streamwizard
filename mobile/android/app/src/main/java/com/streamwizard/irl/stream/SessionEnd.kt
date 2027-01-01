package com.streamwizard.irl.stream

import android.util.Log
import android.view.Surface
import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.media.CameraEncodePipeline
import com.streamwizard.irl.media.CaptureClock
import com.streamwizard.irl.media.StreamingPipeline
import com.streamwizard.irl.media.VideoEncoderControl
import com.streamwizard.irl.media.camera.CameraAvailability
import com.streamwizard.irl.media.camera.NoCameraAvailability
import com.streamwizard.irl.media.camera.VideoSize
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
import com.streamwizard.irl.settings.IngestKeyText
import com.streamwizard.irl.settings.InMemoryStreamSettings
import com.streamwizard.irl.settings.MaxVideoBitrate
import com.streamwizard.irl.settings.StreamSettingsStore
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

/**
 * Ends [sessionId] on the server, retrying every [retryDelayMs] up to [attempts] times (15 min
 * by default). With the foreground service (SWIRL-98) the network stays up after Stop, also with
 * the screen off, so the first call normally works; the service waits for it at most ~30 s and
 * then lets go. Retries after that run in the controller's process-wide scope for as long as the
 * process lives: in the background Android may cut the network until the app is in front again,
 * and the retry then gets it through. A session that is never ended is revoked by the next create
 * for the same key and expires after 24 h.
 *
 * Only network errors, 5xx and 429 are retried (a 429's Retry-After is waited out, up to
 * [MAX_RETRY_AFTER_MS]). An auth failure (no access token, or 401 after BearerAuth's refresh) is
 * logged once and not retried: the rest-api limits repeated failed
 * logins. Other 4xx are not retried either.
 * Returns the last result.
 */
suspend fun endSessionWithRetry(
    sessionId: String,
    end: suspend (String) -> EndSessionResult,
    attempts: Int = StreamController.END_ATTEMPTS,
    retryDelayMs: Long = StreamController.END_RETRY_DELAY_MS,
    log: (String) -> Unit = {},
): EndSessionResult {
    var result: EndSessionResult = EndSessionResult.Retryable()
    for (i in 0 until attempts) {
        result = end(sessionId)
        val wait = endRetryDelayMs(result, retryDelayMs) ?: break
        if (i < attempts - 1) delay(wait)
    }
    when (result) {
        is EndSessionResult.AuthFailure ->
            log("session $sessionId end: not signed in (${result.status?.let { "HTTP $it" } ?: "no access token"}), not retried")
        is EndSessionResult.Failed -> log("session $sessionId end: ${result.status?.let { "HTTP $it" } ?: "invalid id"}, not retried")
        else -> Unit
    }
    return result
}

/** Longest Retry-After [endSessionWithRetry] waits out. */
const val MAX_RETRY_AFTER_MS = 15 * 60_000L

/** How long to wait before the next end attempt after [result], or null to stop (ended or not retryable). */
fun endRetryDelayMs(result: EndSessionResult, retryDelayMs: Long): Long? = when (result) {
    EndSessionResult.Ended, is EndSessionResult.AuthFailure, is EndSessionResult.Failed -> null
    is EndSessionResult.Retryable ->
        maxOf(retryDelayMs, minOf((result.retryAfterSeconds ?: 0) * 1_000L, MAX_RETRY_AFTER_MS))
}

fun describeSessionResult(result: LiveSessionResult): String = when (result) {
    is LiveSessionResult.Success -> ""
    LiveSessionResult.InvalidStreamKey -> "This ingest key can't go live (removed key or no plan)"
    LiveSessionResult.NoKey -> IngestKeyText.NO_KEY
    LiveSessionResult.KeyRequired -> IngestKeyText.PICK_KEY
    LiveSessionResult.LiveElsewhere -> "Another phone is live with this ingest key"
    is LiveSessionResult.RateLimited ->
        result.retryAfterSeconds?.let { "Rate limited, retry in $it s" } ?: "Rate limited"
    LiveSessionResult.NotSignedIn -> "Not signed in"
    LiveSessionResult.Unavailable -> "Service unavailable (no ingest endpoint configured)"
    LiveSessionResult.Failure -> "Network or server error"
    is LiveSessionResult.UpdateRequired -> result.message
}
