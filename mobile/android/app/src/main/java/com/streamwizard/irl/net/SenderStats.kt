package com.streamwizard.irl.net

import android.util.Log
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.VideoEncoderControl
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext

/**
 * `nativeStats` / `onStats` in the order of `Stats::to_array()` (`crates/phone-ffi/README.md`, which
 * a Rust test keeps in sync with the sender). Counters since start unless noted as a gauge.
 */
data class SenderStats(
    val state: UplinkState,
    val failReason: SenderFailReason?,
    val handshakeUs: Long,
    val framesAccepted: Long,
    val framesSent: Long,
    val framesDroppedQueueFull: Long,
    val framesDroppedNotConnected: Long,
    val framesDroppedGated: Long,
    val framesRejected: Long,
    /** Gauge. */
    val queuedFrames: Long,
    /** Gauge. */
    val queuedBytes: Long,
    val mediaBytesSent: Long,
    val datagramsSent: Long,
    val datagramsFiltered: Long,
    val sendErrors: Long,
    val dataSent: Long,
    val retransmits: Long,
    val tailProbes: Long,
    val controlSent: Long,
    val received: Long,
    val receivedOnSocket: Long,
    val openErrors: Long,
    val rxDropped: Long,
    val recvErrors: Long,
    val acks: Long,
    val nacks: Long,
    val probes: Long,
    val keyframeRequests: Long,
    val localKeyframeRequests: Long,
    /** Last non-zero target from the ingest as received (unclamped), 0 none. */
    val bitrateTargetKbps: Long,
    val srttUs: Long,
    /** Gauge. */
    val unacked: Long,
    /** Gauge. */
    val unackedBytes: Long,
    val rebinds: Long,
    /** Frames that waited too long in the sender's pacer and were dropped before sending (SWIRL-135). */
    val framesDroppedPacer: Long,
    /** Gauge: age of the oldest frame waiting in the pacer, µs. */
    val pacerQueueUs: Long,
    /** Gauge: DATA fragments waiting in the pacer. */
    val pacerQueuedPackets: Long,
    /** Gauge: current pacing speed, kbit/s (0 with pacing off). */
    val pacingRateKbps: Long,
    /** Gauge: video bitrate now applied, kbit/s (the start bitrate, then the last onBitrateTarget). */
    val bitrateKbps: Long,
    /** Gauge: [BitrateSource.wireValue] of [bitrateKbps]; see [bitrateSource]. */
    val bitrateSourceCode: Long,
    /** Local fallback steps (no FEEDBACK/ACK for 1 s while sending). */
    val bitrateFallbackSteps: Long,
    /** Gauge: frame payload bytes of first DATA sends over the last whole second, kbit/s. */
    val sendRateKbps: Long,
    /** Gauge: the ingest's last FEC parity in % (0: off, SWIRL-281). */
    val fecParityPct: Long,
    /** FEC_REPAIR datagrams sent. */
    val fecRepairsSent: Long,
    /** Audio copies sent 30 ms after the original while FEC is on. */
    val fecAudioCopies: Long,
    /** Frames dropped before the first video keyframe was queued; also counted under their reason (SWIRL-348). */
    val framesDroppedStartup: Long,
    /** Gauge: the ingest's current delay budget, ms (SWIRL-391); 0: never sent (auto-grow off, an older ingest). */
    val ingestLatencyMs: Long,
    // Power breakdown (SWIRL-476).
    /** Sender thread wake-ups: waits that slept (for the next event or timer); queued events take none. */
    val senderWakes: Long = 0,
    /** sendmmsg/sendto calls, all links. */
    val sendSyscalls: Long = 0,
    /** nativeSendFrame calls with a video frame (key, delta, config), whatever their outcome. */
    val framesInVideo: Long = 0,
    /** nativeSendFrame calls with an audio frame (audio, audio config). */
    val framesInAudio: Long = 0,
    // SWIRL-477, only when the native library appends them (index past [LEN]); null: an older library.
    val standbyWakes: Long? = null,
    val standbyDormant: Long? = null,
) {
    val bitrateSource: BitrateSource get() = BitrateSource.fromNative(bitrateSourceCode)

    companion object {
        const val LEN = 53

        // Must match Rust, SWIRL-477: the standby counters' indices in `Stats::to_array()`, read only when present.
        const val IDX_STANDBY_WAKES = 51
        const val IDX_STANDBY_DORMANT = 52

        /** Null for an array shorter than [LEN] (a newer native library may append fields). */
        fun from(v: LongArray): SenderStats? {
            if (v.size < LEN) return null
            return SenderStats(
                state = UplinkState.fromNative(v[0].toInt()),
                failReason = SenderFailReason.fromNative(v[1]),
                handshakeUs = v[2],
                framesAccepted = v[3],
                framesSent = v[4],
                framesDroppedQueueFull = v[5],
                framesDroppedNotConnected = v[6],
                framesDroppedGated = v[7],
                framesRejected = v[8],
                queuedFrames = v[9],
                queuedBytes = v[10],
                mediaBytesSent = v[11],
                datagramsSent = v[12],
                datagramsFiltered = v[13],
                sendErrors = v[14],
                dataSent = v[15],
                retransmits = v[16],
                tailProbes = v[17],
                controlSent = v[18],
                received = v[19],
                receivedOnSocket = v[20],
                openErrors = v[21],
                rxDropped = v[22],
                recvErrors = v[23],
                acks = v[24],
                nacks = v[25],
                probes = v[26],
                keyframeRequests = v[27],
                localKeyframeRequests = v[28],
                bitrateTargetKbps = v[29],
                srttUs = v[30],
                unacked = v[31],
                unackedBytes = v[32],
                rebinds = v[33],
                framesDroppedPacer = v[34],
                pacerQueueUs = v[35],
                pacerQueuedPackets = v[36],
                pacingRateKbps = v[37],
                bitrateKbps = v[38],
                bitrateSourceCode = v[39],
                bitrateFallbackSteps = v[40],
                sendRateKbps = v[41],
                fecParityPct = v[42],
                fecRepairsSent = v[43],
                fecAudioCopies = v[44],
                framesDroppedStartup = v[45],
                ingestLatencyMs = v[46],
                senderWakes = v[47],
                sendSyscalls = v[48],
                framesInVideo = v[49],
                framesInAudio = v[50],
                standbyWakes = v.getOrNull(IDX_STANDBY_WAKES),
                standbyDormant = v.getOrNull(IDX_STANDBY_DORMANT),
            )
        }
    }
}
