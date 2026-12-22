package com.streamwizard.irl.net

import com.streamwizard.irl.crash.CrashReporting
import java.nio.ByteBuffer

/**
 * JNI declarations of the Rust sender (`crates/phone-ffi`, `libphone_ffi.so`, SWIRL-18). The
 * native library binds these by name (`Java_com_streamwizard_irl_net_NativeSender_<method>`), so
 * the package, class and method names must not change; the contract (stats layout, fail reasons,
 * threading) is in `crates/phone-ffi/README.md`. The app uses them through [ProtocolUplink] only;
 * R8 keep rules are in `proguard-rules.pro`.
 */
class NativeSender private constructor() {

    /** Called on the Rust sender thread ("swl-sender"). Must not block. */
    interface Callbacks {
        /** Ask the video encoder for a keyframe (server FEEDBACK or local drops). */
        fun onKeyframeRequest()

        /**
         * Video bitrate to use from now on: an ingest target (clamped to min..max) or a local
         * fallback step; only when it differs from what the encoder has.
         */
        fun onBitrateTarget(kbps: Int)

        /** About once per second; layout in [SenderStats]. */
        fun onStats(stats: LongArray)

        /** Right after onStats: per-link numbers (SWIRL-35); layout in [SenderLinkStats]. */
        fun onLinkStats(stats: LongArray)

        /** 0 connecting, 1 connected, 2 disconnected, 3 stopped, 4 failed. */
        fun onState(state: Int)
    }

    /**
     * Power test switches (SWIRL-476), fixed at create; the defaults are the normal behaviour. Out
     * of range: clamped natively, one logcat warning (tag `swl-native`).
     */
    data class PowerSwitches(
        /**
         * Per-link probe interval with two or more links, 100..5000 ms. A link counts as dead after
         * 3 intervals without a round trip, so a slower probe also slows failover (1 s: 3 s).
         */
        val linkProbeIntervalMs: Int = 100,
        /** Audio copy on a second link and FEC's audio copy 30 ms later; off: each audio packet once. */
        val audioCopies: Boolean = true,
        /** How late the sender thread may wake after the next pacer token, 0..20000 µs. */
        val wakeQuantumUs: Int = 2_000,
        /** SWIRL-477: an idle link stays silent while another link is healthy; off: today's probes and keep-alives. */
        val standbySilent: Boolean = false,
    )

    companion object {
        init {
            System.loadLibrary("phone_ffi")
            nativeInstallPanicReporter()
        }

        /** Installs the Rust panic hook that calls [onRustPanic] (SWIRL-125); once per process. */
        @JvmStatic external fun nativeInstallPanicReporter()

        /** Panics inside the native call (debug crash reporting test); throws IllegalStateException. */
        @JvmStatic external fun nativeDebugPanic()

        /**
         * Called by the Rust panic hook on the panicking thread, before it unwinds, with
         * `Rust panic on thread '<name>' at <file>:<line>:<col>: <message>`. Must not call native code.
         */
        @JvmStatic fun onRustPanic(text: String) = CrashReporting.rustPanic(text)

        /**
         * Starts a sender; returns its handle (> 0). Throws IllegalStateException on any error
         * (bad session id, secret not 32 bytes, port, latency outside 800..10000 ms, bitrates not
         * 0 < min <= start <= max <= 1000000 kbit/s, DNS failure, socket bind failure). Consumes
         * the secret: the array is zero-filled before this returns, also on error. Resolves
         * [host] with blocking DNS: call off the main thread. Callbacks can start (onState(0))
         * before this returns. [startBitrateKbps] is the bitrate the video encoder has now (the
         * start bitrate, or the current one after a session switch); [minBitrateKbps] and
         * [maxBitrateKbps] bound every onBitrateTarget.
         */
        @JvmStatic external fun nativeCreate(
            sessionIdHex: String,
            secret: ByteArray,
            host: String,
            port: Int,
            latencyMs: Int,
            startBitrateKbps: Int,
            minBitrateKbps: Int,
            maxBitrateKbps: Int,
            callbacks: Callbacks,
        ): Long

        /**
         * [nativeCreate] with the first link named (SWIRL-35): [linkId] 0..255, [linkKind]
         * [LinkKind.wireValue], [networkHandle] `Network.getNetworkHandle()` its sockets bind to
         * (0: unbound, the default network). [host]/[port] are this link's ingest and the default
         * of later links. Same errors as [nativeCreate] (plus a bad id or kind). The next four
         * are [PowerSwitches] (SWIRL-476, SWIRL-477); [nativeCreate] uses its defaults.
         */
        @JvmStatic external fun nativeCreateLinked(
            sessionIdHex: String,
            secret: ByteArray,
            host: String,
            port: Int,
            latencyMs: Int,
            startBitrateKbps: Int,
            minBitrateKbps: Int,
            maxBitrateKbps: Int,
            linkId: Int,
            linkKind: Int,
            networkHandle: Long,
            linkProbeIntervalMs: Int,
            audioCopies: Boolean,
            wakeQuantumUs: Int,
            standbySilent: Boolean,
            callbacks: Callbacks,
        ): Long

        /**
         * Adds a link to a running sender (SWIRL-35): a new socket bound to [networkHandle]
         * (0: unbound), with its own ingest [host]/[port] (null or empty host: the sender's).
         * Blocks for DNS and the socket setup: call off the main thread. Returns a [LinkResult]
         * code. Throws IllegalArgumentException for an id outside 0..255, an unknown kind or a
         * bad port.
         */
        @JvmStatic external fun nativeAddLink(
            handle: Long,
            linkId: Int,
            linkKind: Int,
            networkHandle: Long,
            host: String?,
            port: Int,
        ): Int

        /** Removes a link; false for an unknown handle or link and for the last link. */
        @JvmStatic external fun nativeRemoveLink(handle: Long, linkId: Int): Boolean

        /**
         * Moves a link to a new socket bound to [networkHandle] (asynchronous; a failed setup
         * keeps the old socket). False for an unknown handle or link.
         */
        @JvmStatic external fun nativeRebindLink(handle: Long, linkId: Int, networkHandle: Long): Boolean

        /** Per-link stats ([SenderLinkStats]). Throws IllegalStateException for an unknown handle. */
        @JvmStatic external fun nativeLinkStats(handle: Long): LongArray

        /**
         * Manual link shares (SWIRL-212, debug): [shares] (0..100 each, only the ratio counts) for
         * [linkIds] (0..255, each once) split the video per packet over the alive links; an id
         * without a share or with share 0 gets no video, and with no alive link with a share the
         * failover rule holds. Empty arrays: back to the automatic split (the default). Applies from the
         * next packets on, also to links added later; never blocks. False (no exception) for
         * arrays of different lengths, a value out of range, an id twice, an unknown handle or a
         * stopped sender.
         */
        @JvmStatic external fun nativeSetLinkShares(handle: Long, linkIds: IntArray, shares: IntArray): Boolean

        /**
         * Per-link limits (SWIRL-37): [limits] (0..100 %, 100 = none, 0 = no video) of the video for
         * [linkIds] (0..255, each once) under the automatic split; [whenAlone] [WhenAlone.wireValue].
         * Empty arrays: no limits. Never blocks. False for different lengths, a value out of range,
         * an id twice, an unknown handle or a stopped sender.
         */
        @JvmStatic external fun nativeSetLinkLimits(handle: Long, linkIds: IntArray, limits: IntArray, whenAlone: Int): Boolean

        /**
         * Queues one frame; never blocks. [frameType] is FrameType.wireValue (KEY 1, DELTA 2,
         * CONFIG 3, AUDIO 4, AUDIO_CONFIG 5), [captureTsUs] CLOCK_BOOTTIME µs (CaptureClock).
         * [data] must be a direct ByteBuffer (read-only is fine); [offset]/[length] are relative
         * to the buffer's start: pass `data.position()` and `data.remaining()`. The bytes are
         * copied once before this returns. Returns false when the frame was dropped (not
         * connected yet, queue full, delta after a dropped video frame, stopped, unknown
         * handle). Throws IllegalArgumentException for a non-direct buffer, a bad range, an
         * unknown frame type, a negative timestamp, or an empty frame or one over 4 MiB.
         */
        @JvmStatic external fun nativeSendFrame(
            handle: Long,
            frameType: Int,
            captureTsUs: Long,
            data: ByteBuffer,
            offset: Int,
            length: Int,
        ): Boolean

        /** Current stats ([SenderStats]). Throws IllegalStateException for an unknown handle. */
        @JvmStatic external fun nativeStats(handle: Long): LongArray

        /**
         * Stops the sender and waits for its threads (up to ~100 ms; the last callback is
         * onState(3)). An unknown or already destroyed handle is a no-op.
         */
        @JvmStatic external fun nativeDestroy(handle: Long)

        /**
         * Tells the ingest the stream ended (SWIRL-137) so it ends the session at once; the
         * sender keeps running until [nativeDestroy]. Never blocks; idempotent. False for an
         * unknown handle or a stopped sender.
         */
        @JvmStatic external fun nativeEnd(handle: Long): Boolean

        /** No session end from this sender, also not from [nativeDestroy] (a session switch). */
        @JvmStatic external fun nativeSkipEnd(handle: Long)

        /**
         * Asks the ingest to set the start delay again (auto-grow, SWIRL-391): a few copies of the
         * reset on every link. Never blocks. False for an unknown handle or a stopped sender.
         */
        @JvmStatic external fun nativeResetLatency(handle: Long): Boolean

        /**
         * The privacy scene the ingest holds Cloud OBS on (SWIRL-441), null: privacy off. Repeated
         * for 30 s by the sender itself; never blocks. False for a stopped sender or a uuid that is not one.
         */
        @JvmStatic external fun nativeSetPrivacy(handle: Long, sceneUuid: String?): Boolean

        /**
         * Debug (SWIRL-194): senders created after this call write a per-frame timing trace
         * (frame types, timestamps, sizes; no media bytes, no secret) into [dir], one
         * `frames-<session>-<ms>.jsonl` per sender; null turns it off for the next ones. Use an
         * app-private directory (filesDir). Each file's path is logged once (logcat tag
         * `swl-native`).
         */
        @JvmStatic external fun nativeSetFrameTraceDir(dir: String?)
    }
}
