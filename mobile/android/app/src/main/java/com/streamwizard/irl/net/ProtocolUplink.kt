package com.streamwizard.irl.net

import android.util.Log
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.VideoEncoderControl
import com.streamwizard.irl.power.PipeCount
import com.streamwizard.irl.power.PipePowerCounters
import com.streamwizard.irl.power.PipePowerSwitches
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
 * One protocol sender for one [LiveSession] (SWIRL-18): starts the Rust sender, takes frames
 * ([send], from [ProtocolSink]), and wires its callbacks to the video encoder.
 *
 * - [start] runs `nativeCreate` on [createContext] (blocking DNS and socket setup, never the main
 *   thread) and consumes the session's secret: [LiveSession.takeSecret] marks the session spent
 *   and the native side zero-fills the array, so a session can start only one sender.
 * - Native callbacks arrive on the Rust sender thread and only update [status] / [stats] or post
 *   to the encoder: `onKeyframeRequest` → [VideoEncoderControl.requestKeyframe],
 *   `onBitrateTarget` → [VideoEncoderControl.setBitrate] (both post to the codec thread).
 * - Bitrate (SWIRL-38, §4.7): the sender starts from the bitrate the encoder has
 *   (`startBitrateKbps` of [start]) with [limits]; every target is clamped to [limits] again
 *   and to the streamer's maximum ([setStreamerMax], SWIRL-118, changeable while live) by an
 *   [EncoderBitrate] before it reaches the encoder.
 * - [send] is safe from several threads at once and never blocks.
 * - [close] destroys the sender (blocks up to ~100 ms: call it off the main thread). It may run
 *   while [start] is still in `nativeCreate`; the sender is then destroyed as soon as it exists.
 *
 * One instance runs once: after [close] it cannot be started again.
 */
class ProtocolUplink(
    private val encoder: VideoEncoderControl,
    private val native: SenderNative = JniSenderNative,
    private val createContext: CoroutineContext = Dispatchers.IO,
    private val log: (String) -> Unit = { Log.w(TAG, it) },
    private val limits: BitrateLimits = BitrateLimits(),
) : FrameUplink, LinkTarget {

    data class Status(
        val state: UplinkState = UplinkState.IDLE,
        val failReason: SenderFailReason? = null,
        /** Why [start] failed (no secret in it). */
        val error: String? = null,
        /** `onKeyframeRequest` callbacks forwarded to the encoder. */
        val keyframeRequestsForwarded: Long = 0,
        /** The bitrate last given to the encoder from a target or a maximum change, kbit/s. */
        val bitrateTargetKbps: Int? = null,
        /** The bitrate the sender started from (the encoder's at [start]), kbit/s. */
        val startBitrateKbps: Int? = null,
        /** The streamer's maximum now (the ceiling of every target, SWIRL-118), kbit/s. */
        val bitrateMaxKbps: Int? = null,
        /** Frames [send] passed to the native sender that it accepted / dropped. */
        val framesQueued: Long = 0,
        val framesDropped: Long = 0,
        /** Frames the native side rejected as invalid (IllegalArgumentException). */
        val framesRejected: Long = 0,
        /** The latency budget the sender started with: its session's (SWIRL-133). */
        val latencyMs: Int? = null,
        /** [latencyMs] is the fallback: the session response had no `latency_ms`. */
        val latencyIsFallback: Boolean = false,
    )

    private val _status = MutableStateFlow(Status())
    val status: StateFlow<Status> = _status.asStateFlow()

    private val _stats = MutableStateFlow<SenderStats?>(null)

    /** Latest native stats (about once per second, and once more on [close]). */
    val stats: StateFlow<SenderStats?> = _stats.asStateFlow()

    private val _linkStats = MutableStateFlow<List<SenderLinkStats>>(emptyList())

    /** Latest per-link stats (SWIRL-35), right after each [stats]. */
    val linkStats: StateFlow<List<SenderLinkStats>> = _linkStats.asStateFlow()

    /** The first link the sender started with (SWIRL-35); null before [start]. */
    @Volatile var firstLink: LinkSpec? = null
        private set

    private val lock = Any()

    // Guarded by lock.
    private var started = false
    private var closed = false
    private var streamerMaxKbps = limits.clamp(BitrateLimits.DEFAULT_STREAMER_MAX_KBPS)

    /** The encoder's bitrate under the streamer's maximum; set by [start] before the sender exists. */
    @Volatile private var bitrate: EncoderBitrate? = null

    /** Native handle while running, else 0. Written under lock, read lock-free by [send]. */
    @Volatile private var handle = 0L

    private val queued = AtomicLong()
    private val dropped = AtomicLong()
    private val rejected = AtomicLong()

    private val callbacks = object : NativeSender.Callbacks {
        override fun onKeyframeRequest() {
            if (isClosed()) return
            encoder.requestKeyframe()
            _status.update { it.copy(keyframeRequestsForwarded = it.keyframeRequestsForwarded + 1) }
        }

        override fun onBitrateTarget(kbps: Int) {
            if (isClosed() || kbps <= 0) return
            val b = bitrate ?: return
            // Under b's lock, so a maximum change on the main thread cannot reorder encoder calls.
            synchronized(b) {
                b.onSenderTarget(limits.clamp(kbps))?.let { encoder.setBitrate(it * 1_000) }
                _status.update { it.copy(bitrateTargetKbps = b.appliedKbps) }
            }
        }

        override fun onStats(stats: LongArray) {
            val st = SenderStats.from(stats) ?: return
            _stats.value = st
            if (st.failReason != null) _status.update { it.copy(failReason = st.failReason) }
        }

        override fun onLinkStats(stats: LongArray) {
            _linkStats.value = SenderLinkStats.listFrom(stats)
        }

        // No native calls from inside a callback (it runs on the sender thread).
        override fun onState(state: Int) {
            val s = UplinkState.fromNative(state)
            _status.update { it.copy(state = s) }
        }
    }

    /**
     * Starts the sender to [endpoint] for [session], consuming its secret, with the session's
     * latency budget ([LiveSession.senderBudgetMs]: the auto-grow max when granted, else the one the
     * ingest uses; [Status.latencyMs] stays the start budget) and the video
     * bitrate the encoder has now, [startBitrateKbps] (clamped to the limits): the start bitrate
     * for a new stream, the encoder's current one after a session switch. Returns true
     * once the sender runs (state connecting; frames are dropped until connected). Returns false,
     * with [Status.error] set, when the session was already spent, `nativeCreate` failed, or
     * [close] came first. Throws IllegalStateException when called twice.
     *
     * [link] is the sender's first link (SWIRL-35, from [LinkManager]); its endpoint replaces
     * [endpoint]. Null: link 0, Wi-Fi, unbound, to [endpoint] (the behaviour before SWIRL-35).
     */
    suspend fun start(
        session: LiveSession,
        endpoint: IngestEndpoint,
        startBitrateKbps: Int = BitrateLimits.START_KBPS,
        link: LinkSpec? = null,
    ): Boolean {
        val first = link ?: LinkSpec(0, LinkKind.WIFI, 0, endpoint)
        synchronized(lock) {
            check(!started) { "ProtocolUplink.start called twice" }
            started = true
            if (closed) {
                session.wipe()
                return false
            }
        }
        val secret = try {
            session.takeSecret()
        } catch (e: IllegalStateException) {
            fail(e.message ?: "session already used")
            return false
        }
        val latencyMs = session.latencyBudgetMs
        // Under lock: a setStreamerMax either lands before (and is read here) or sees `bitrate`.
        val (maxKbps, startKbps) = synchronized(lock) {
            val max = streamerMaxKbps
            val start = startBitrateKbps.coerceIn(limits.minKbps, max)
            bitrate = EncoderBitrate(limits.minKbps, start, max)
            max to start
        }
        _status.update {
            it.copy(
                state = UplinkState.STARTING,
                error = null,
                latencyMs = latencyMs,
                latencyIsFallback = session.latencyIsFallback,
                startBitrateKbps = startKbps,
                bitrateMaxKbps = maxKbps,
            )
        }
        // Not cancellable: once nativeCreate runs, its handle must be kept or destroyed.
        return withContext(NonCancellable + createContext) {
            val h = try {
                native.createLinked(
                    session.sessionId, secret, first.endpoint.host, first.endpoint.port, session.senderBudgetMs,
                    startKbps, limits.minKbps, limits.maxKbps,
                    first.linkId, first.kind.wireValue, first.networkHandle, callbacks, powerSwitches(),
                )
            } catch (e: IllegalStateException) {
                // The native message names the reason, never the secret.
                fail("sender did not start: ${e.message}")
                0L
            } catch (e: LinkageError) {
                fail("native library missing: ${e.javaClass.simpleName}")
                0L
            } finally {
                // Native zero-fills it already (also on error); this covers a missing library.
                secret.fill(0)
            }
            if (h == 0L) return@withContext false
            firstLink = first
            val destroyNow = synchronized(lock) {
                if (closed) {
                    true
                } else {
                    handle = h
                    // Under the lock: close() clears it after this, never before.
                    PipePowerCounters.senderSnapshot = powerHook
                    false
                }
            }
            if (destroyNow) {
                native.destroy(h)
                return@withContext false
            }
            // onState(0) may have come before nativeCreate returned.
            _status.update { if (it.state == UplinkState.STARTING) it.copy(state = UplinkState.CONNECTING) else it }
            true
        }
    }

    /**
     * The streamer's maximum video bitrate (SWIRL-118), kbit/s, clamped to [limits]. Before [start]
     * it sets the ceiling the sender starts under; while running it applies at once: a lower
     * maximum cuts the encoder now, a higher one lets it back up to the sender's value. No
     * reconnect and no encoder restart (only `setParameters`). Any thread; a no-op after [close].
     */
    fun setStreamerMax(kbps: Int) {
        val k = limits.clamp(kbps)
        val b = synchronized(lock) {
            if (closed) return
            streamerMaxKbps = k
            bitrate
        }
        if (b == null) {
            _status.update { it.copy(bitrateMaxKbps = k) }
            return
        }
        synchronized(b) {
            b.setMax(k)?.let { encoder.setBitrate(it * 1_000) }
            _status.update { it.copy(bitrateMaxKbps = k, bitrateTargetKbps = b.appliedKbps) }
        }
    }

    /** Hands [frame] to the native sender (one copy there). False when dropped or not running. */
    override fun send(frame: EncodedFrame): Boolean {
        val h = handle
        if (h == 0L) return false
        val buf = frame.data()
        val ok = try {
            native.sendFrame(h, frame.type.wireValue, frame.captureTsUs, buf, buf.position(), buf.remaining())
        } catch (e: IllegalArgumentException) {
            rejected.incrementAndGet()
            log("frame rejected: $frame (${e.message})")
            _status.update { it.copy(framesRejected = rejected.get()) }
            return false
        }
        PipePowerCounters.add(if (frame.type == FrameType.AUDIO) PipeCount.JNI_AUDIO else PipeCount.JNI_VIDEO)
        if (ok) queued.incrementAndGet() else dropped.incrementAndGet()
        return ok
    }

    /** [LinkTarget]: adds a link to the running sender (blocks for DNS and socket setup). */
    override fun addLink(spec: LinkSpec): Int {
        val h = handle
        if (h == 0L) return LinkResult.STOPPED
        return try {
            native.addLink(h, spec.linkId, spec.kind.wireValue, spec.networkHandle, spec.endpoint.host, spec.endpoint.port)
        } catch (e: IllegalArgumentException) {
            log("link $spec refused: ${e.message}")
            LinkResult.INVALID
        } catch (e: LinkageError) {
            log("link calls missing in the native library: ${e.javaClass.simpleName}")
            LinkResult.INVALID
        }
    }

    override fun removeLink(linkId: Int): Boolean {
        val h = handle
        if (h == 0L) return false
        return try {
            native.removeLink(h, linkId)
        } catch (e: LinkageError) {
            false
        }
    }

    override fun rebindLink(linkId: Int, networkHandle: Long): Boolean {
        val h = handle
        if (h == 0L) return false
        return try {
            native.rebindLink(h, linkId, networkHandle)
        } catch (e: LinkageError) {
            false
        }
    }

    /** [LinkTarget]: per-link limits by link id (SWIRL-37); empty = none. Never blocks. */
    override fun setLinkLimits(limits: Map<Int, Int>, whenAlone: WhenAlone): Boolean {
        val h = handle
        if (h == 0L) return false
        val ids = limits.keys.sorted()
        return try {
            native.setLinkLimits(h, ids.toIntArray(), ids.map { limits.getValue(it) }.toIntArray(), whenAlone.wireValue)
        } catch (e: LinkageError) {
            log("link limits call missing in the native library: ${e.javaClass.simpleName}")
            false
        }
    }

    /** [LinkTarget]: manual link shares by link id (SWIRL-212); empty = the automatic split. Never blocks. */
    override fun setLinkShares(shares: Map<Int, Int>): Boolean {
        val h = handle
        if (h == 0L) return false
        val ids = shares.keys.sorted()
        return try {
            native.setLinkShares(h, ids.toIntArray(), ids.map { shares.getValue(it) }.toIntArray())
        } catch (e: LinkageError) {
            log("link shares call missing in the native library: ${e.javaClass.simpleName}")
            false
        }
    }

    /** Tells the ingest the stream ended (SWIRL-137) before [close]; never blocks. */
    fun end() {
        val h = handle
        if (h == 0L) return
        try {
            native.end(h)
        } catch (e: LinkageError) {
            log("session end call missing in the native library: ${e.javaClass.simpleName}")
        }
    }

    /** "Back to normal delay" (auto-grow, SWIRL-391) to the ingest; never blocks. */
    fun resetLatency() {
        val h = handle
        if (h == 0L) return
        try {
            native.resetLatency(h)
        } catch (e: LinkageError) {
            log("latency reset call missing in the native library: ${e.javaClass.simpleName}")
        }
    }

    /** The privacy scene (SWIRL-441) to the ingest over the stream's links, null: off; never blocks. */
    fun setPrivacy(sceneUuid: String?) {
        val h = handle
        if (h == 0L) return
        try {
            native.setPrivacy(h, sceneUuid)
        } catch (e: LinkageError) {
            log("privacy call missing in the native library: ${e.javaClass.simpleName}")
        }
    }

    /** Debug (SWIRL-493): the bad-connection test on this sender; never blocks. */
    fun setNetTest(test: NetTest) {
        val h = handle
        if (h == 0L) return
        try {
            native.setNetTest(h, test.wire)
        } catch (e: LinkageError) {
            log("net test call missing in the native library: ${e.javaClass.simpleName}")
        }
    }

    /** Counters of [send] into [status] (call from a UI tick; [send] stays lock-free). */
    fun refreshCounters() {
        _status.update { it.copy(framesQueued = queued.get(), framesDropped = dropped.get(), framesRejected = rejected.get()) }
    }

    /** Debug test switches (SWIRL-476); the defaults, and so today's sender, in release builds. */
    private fun powerSwitches(): NativeSender.PowerSwitches {
        val p = PipePowerSwitches.lastRead
        val d = NativeSender.PowerSwitches()
        return NativeSender.PowerSwitches(
            linkProbeIntervalMs = if (p.probeIntervalMs > 0) p.probeIntervalMs else d.linkProbeIntervalMs,
            audioCopies = p.audioCopies,
            wakeQuantumUs = if (p.wakeQuantumUs >= 0) p.wakeQuantumUs else d.wakeQuantumUs,
            standbySilent = p.standbySilent,
        )
    }

    /** One instance per uplink: the read-out tells senders apart by it, and [close] clears only its own. */
    private val powerHook: () -> Map<String, Long> = ::powerSnapshot

    /** Cumulative sender counters for the PipePower read-out's `snd` line (SWIRL-476). */
    private fun powerSnapshot(): Map<String, Long> = buildMap {
        _stats.value?.let {
            put("wakes", it.senderWakes); put("syscalls", it.sendSyscalls); put("dgrams", it.datagramsSent)
            put("rtx", it.retransmits); put("fec", it.fecRepairsSent)
            put("in_v", it.framesInVideo); put("in_a", it.framesInAudio)
            it.standbyWakes?.let { v -> put("standby_wakes", v) }
            it.standbyDormant?.let { v -> put("standby_dormant", v) }
        }
        for (l in _linkStats.value) {
            val k = "l${l.linkId}_"
            put(k + "dgrams", l.datagramsSent); put(k + "syscalls", l.sendSyscalls); put(k + "probes", l.probesSent)
            put(k + "keepalive", l.keepalivesSent); put(k + "acopy", l.audioCopies); put(k + "rx_wakes", l.rxWakes)
        }
    }

    /**
     * Stops and destroys the sender; idempotent. Blocks up to ~100 ms (native join). [sendEnd]
     * false: no session end to the ingest (a session switch, the next session takes over).
     */
    fun close(sendEnd: Boolean = true) {
        val h = synchronized(lock) {
            if (closed) return
            closed = true
            handle.also { handle = 0L }
        }
        if (h != 0L) {
            runCatching { native.stats(h) }.getOrNull()?.let(SenderStats::from)?.let { st ->
                _stats.value = st
                if (st.failReason != null) _status.update { it.copy(failReason = st.failReason) }
            }
            runCatching { native.linkStats(h) }.getOrNull()?.let { _linkStats.value = SenderLinkStats.listFrom(it) }
            PipePowerCounters.clearSenderSnapshot(powerHook)
            if (!sendEnd) {
                try {
                    native.skipEnd(h)
                } catch (e: LinkageError) {
                    log("skip-end call missing in the native library: ${e.javaClass.simpleName}")
                }
            }
            native.destroy(h)
        }
        refreshCounters()
        _status.update { if (it.state == UplinkState.FAILED) it else it.copy(state = UplinkState.STOPPED) }
    }

    private fun isClosed(): Boolean = synchronized(lock) { closed }

    private fun fail(message: String) {
        log(message)
        _status.update { it.copy(state = UplinkState.FAILED, error = message) }
    }

    companion object {
        private const val TAG = "SwirlUplink"
    }
}
