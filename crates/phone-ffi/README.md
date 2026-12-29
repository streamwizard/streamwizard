# phone-ffi

Native API of the phone side: the JNI bridge the Android app uses to send
encoded frames through the Rust sender (`crates/sender`, SWIRL-18). A C ABI
over the same sender for iOS goes here later.

Split out of `crates/ffi` (SWIRL-153): `crates/ffi` is linked into the OBS
plugin and holds only the plugin's C API, so none of this crate, `sender`
or `jni` ends up in the plugin. Licence: MIT (root `LICENSE`).

## Build for Android

```
scripts/android/build-native.sh            # release, arm64-v8a + x86_64
scripts/android/build-native.sh --debug x86_64
```

Gradle's `buildRustJni` task (`mobile/android/app/build.gradle.kts`) runs
this script before every APK build. It calls
`cargo ndk -t <abi> -P 26 -o <out> build -p phone-ffi --release` with
`<out>` = `mobile/android/app/build/generated/jniLibs/buildRustJni`, which
every variant packages as a generated jniLibs directory; nothing is written
to `src/main/jniLibs` (git-ignored, as is every `*.so`). The app loads it
with `System.loadLibrary("phone_ffi")`. Gradle strips the symbols for the APK
(release: about 1.0 MB unstripped, 0.7–0.8 MB stripped per ABI). Without
`cargo` and `cargo-ndk` the build fails;
`-Pswirl.allowMissingRust=true` (or the same line in `local.properties`)
builds a debug APK without `libphone_ffi.so` instead. A release always needs
it (`checkReleaseLibs`).

## Mic noise reduction (`com.streamwizard.irl.media.audio.NativeDenoiser`)

The same library holds the mic noise filter (RNNoise, SWIRL-301,
`src/denoise.rs`, JNI in `src/jni_bridge/denoise_ops.rs`), used on the
capture thread:

- `nativeDelayFrames(): Int`: the fixed input-to-output delay, frames at 48 kHz.
- `nativeCreate(channels: Int): Long`: a handle (> 0), or 0 for a channel
  count other than 1 or 2.
- `nativeProcess(handle: Long, pcm: ShortBuffer, offset: Int, frames: Int): Boolean`:
  filters the direct buffer in place from `offset` (in shorts). False for an
  unknown handle; `IllegalArgumentException` for a non-direct buffer or a bad
  range.
- `nativeDestroy(handle: Long)`: does nothing for an unknown handle.

## Kotlin side (`com.streamwizard.irl.net.NativeSender`)

The JNI symbols are `Java_com_streamwizard_irl_net_NativeSender_<name>`, so
the class name, package and method names must be exactly these:

```kotlin
package com.streamwizard.irl.net

import java.nio.ByteBuffer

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
        /** About once per second; layout in the table below. */
        fun onStats(stats: LongArray)
        /** Right after onStats: per-link numbers (SWIRL-35), "Link stats layout" below. */
        fun onLinkStats(stats: LongArray)
        /** 0 connecting, 1 connected, 2 disconnected, 3 stopped, 4 failed. */
        fun onState(state: Int)
    }

    companion object {
        init {
            System.loadLibrary("phone_ffi")
        }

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
         * nativeCreate with the first link named (SWIRL-35): [linkId] 0..255, [linkKind] the
         * LinkKind wire value (1 Wi-Fi, 2 cellular, 3 Ethernet, 255 other), [networkHandle]
         * `Network.getNetworkHandle()` its sockets bind to (0: unbound, the default network).
         * [host]/[port] are this link's ingest and the default of later links. nativeCreate is
         * this with link 0, Wi-Fi, unbound, and the normal power switches.
         * Power test switches (SWIRL-476; normal 100, true, 2000): [linkProbeIntervalMs]
         * 100..5000 (the link timeout is 3 intervals), [audioCopies] (copy on a second link and
         * FEC's 30 ms copy), [wakeQuantumUs] 0..20000. Out of range: clamped, one warning.
         * [standbySilent] (SWIRL-477 spike, normal false): the standby links send nothing
         * while the primary is healthy.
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
         * (0: unbound), with its own ingest [host]/[port] or, for a null or empty host, the
         * sender's. Blocks for DNS and the socket setup: call off the main thread. Returns 0
         * added, 1 id exists, 2 too many links (8), 3 socket setup failed (network gone),
         * 4 stopped or unknown handle, 5 host did not resolve, 6 no receive thread, 7 socket
         * refused (EPERM) by a VPN that does not allow bypass (SWIRL-210). Throws
         * IllegalArgumentException for an id outside 0..255, an unknown kind or a bad port.
         * A VPN that allows bypass does not cover a bound link: its media goes around the
         * VPN and the ingest sees the network's real address
         * (SWIRL-511; `docs/live/architecture/04-bonding.md`, "VPN on the phone").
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

        /** Per-link stats ("Link stats layout"). Throws IllegalStateException for an unknown handle. */
        @JvmStatic external fun nativeLinkStats(handle: Long): LongArray

        /**
         * Manual link shares (SWIRL-212): [shares] (0..100 each, only the ratio counts) for
         * [linkIds] (0..255, each once) split the video per packet; an id without a share or
         * with share 0 gets no video. Empty arrays: back to the automatic split. Never blocks. False
         * (no exception) for different lengths, a value out of range, an id twice, an unknown
         * handle or a stopped sender.
         */
        @JvmStatic external fun nativeSetLinkShares(handle: Long, linkIds: IntArray, shares: IntArray): Boolean

        /**
         * Per-link limits (SWIRL-37): [limits] (0..100 %, 100 = none, 0 = no video) of the video
         * bytes for [linkIds] (0..255, each once) under the automatic split; [whenAlone] 0 =
         * use the limited links fully when the others cannot carry the stream, 1 = keep the
         * limits (the bitrate is capped). Empty arrays: no limits. Never blocks. False (no
         * exception) for different lengths, a value out of range, an id twice, an unknown
         * handle or a stopped sender.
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

        /** Current stats (table below). Throws IllegalStateException for an unknown handle. */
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
         * Privacy button backup (SWIRL-441): sends the privacy scene's OBS uuid [sceneUuid]
         * (8-4-4-4-12 hex, any case; null = privacy off) to the ingest, which asks rest-api to
         * switch the cloud OBS. 3 copies on every link, then one a second for 30 s (from when the
         * sender is connected), again after an outage when the newest call was an on; a newer
         * call replaces it. An off before any on sends nothing.
         * Never blocks, no confirmation. False (nothing sent) for a string that is not a uuid,
         * an unknown handle or a stopped sender.
         */
        @JvmStatic external fun nativeSetPrivacy(handle: Long, sceneUuid: String?): Boolean

        // Debug builds only (SWIRL-493): declared in `NetTestNative` (src/debug), not here.
        // nativeSetNetTest(handle: Long, value: Int): Boolean simulates a bad connection below the
        // pacer: value 0 normal (what is queued leaves at once), -1 no signal (both ways), > 0 at
        // most that many kbit/s for all links together, 100 kB drop-tail queue, 28 header bytes
        // per datagram. A session end turns it off. False for another value, an unknown handle or
        // a stopped sender.
        // No signal cuts only the stream; Android still calls the network usable, so the app's
        // session recovery asks for new sessions: it tests the switcher and recovery. Airplane
        // mode is a real "network gone".

        /**
         * Debug (SWIRL-194): senders created after this call write a per-frame timing trace
         * (frame types, timestamps, sizes; no media bytes, no secret) into [dir], one
         * `frames-<session>-<ms>.jsonl` per sender; null turns it off for the next ones. Use an
         * app-private directory (filesDir). Each file's path is logged once (logcat tag
         * `swl-native`).
         */
        @JvmStatic external fun nativeSetFrameTraceDir(dir: String?)

        /**
         * Crash reports (SWIRL-125): installs a panic hook once per process (call it right after
         * loadLibrary). Every Rust panic, on any thread, has its place logged (`swl-native`, not the message) and is passed to
         * [onRustPanic] on the panicking thread before it unwinds.
         */
        @JvmStatic external fun nativeInstallPanicReporter()

        /** Debug: panics inside the call; throws IllegalStateException like any caught panic. */
        @JvmStatic external fun nativeDebugPanic()

        /** Called by the hook: `Rust panic on thread '<name>' at <file>:<line>:<col>: <message>`. */
        @JvmStatic fun onRustPanic(text: String)
    }
}
```

Feed it like the other `EncodedFrameSink`s:

```kotlin
val buf = frame.data()
NativeSender.nativeSendFrame(handle, frame.type.wireValue, frame.captureTsUs, buf, buf.position(), buf.remaining())
```

Rules for the wrapper (part 2):

- **Threads.** `nativeSendFrame` may be called from several threads at once
  (video and audio encoder threads). Each producer must hand over its frames
  in capture order (§4.5). Callbacks run on the sender thread; post to the
  encoder's thread or the UI rather than doing work inline. The sender thread
  is attached to the JVM as a daemon on its first callback and detached when
  it ends; the callbacks object is held by a global ref until then.
- **Handles** are ids, not pointers: a stale handle (after
  `nativeDestroy`) is harmless. Still keep it in one place and set it to 0
  on destroy.
- **Secret.** Pass `LiveSession.secret` directly; it is wiped by
  `nativeCreate`. A secret must never be used for a second sender (the
  transmit counter would restart and reuse nonces, §4.3): one session, one
  `nativeCreate`.
- **Before connected** (state 0), frames are dropped. Once connected, a
  keyframe is requested if video was dropped, so the stream starts at a
  keyframe.
- **Pacing** (SWIRL-135): the sender spreads each frame's datagrams out,
  at most 8 `DATA` per ms (architecture §4.5). A frame that waits more
  than min(latency / 4, 500 ms) before it starts is dropped (stats 34; a
  video drop asks for a keyframe as other drops do). There is no JNI call
  for the pacing rate: the bitrate controller (SWIRL-38) leaves the pacer
  automatic, so each frame still leaves well above the video target and
  the ingest's growth hint keeps working (architecture §4.7).
- **R8/ProGuard**: keep the native methods and the callback methods, which
  native code finds by name:

  ```
  -keepclasseswithmembernames class com.streamwizard.irl.net.NativeSender { native <methods>; }
  -keep interface com.streamwizard.irl.net.NativeSender$Callbacks { *; }
  -keepclassmembers class * implements com.streamwizard.irl.net.NativeSender$Callbacks { *; }
  ```

### Links (SWIRL-35)

One stream can use several networks at once (Wi-Fi and cellular), each a
link of the sender with its own `link_id` (`crates/sender/src/links.rs`:
video on the best alive link, audio, config and retransmits on every alive
link; a link is alive only after a probe round trip over it).

- **Binding.** Each link's sockets (the first one and the one after every
  rebind) are bound to its network with the NDK's
  `android_setsocknetwork(net_handle_t, fd)` (`<android/multinetwork.h>`,
  libandroid, API 23+), the native form of `Network.bindSocket`. Pass
  `Network.getNetworkHandle()`; 0 leaves the socket unbound (the default
  network). Off Android the binding is a no-op (host tests).
- **A failed binding never stops a stream.** The first link of
  `nativeCreateLinked`: if its first socket cannot be bound to the network,
  it stays unbound (the default network), one warning goes to the log and
  the start goes on, inside the one sender start (the secret is used
  once). A later link (`nativeAddLink`) whose setup fails returns 3 and
  fails alone; a failed rebind keeps the link's old socket and is tried
  again (after 0.5 s, then up to every 8 s) until it works. The other
  links are never touched.
- **A new `Network` for the same transport** (Wi-Fi to another access
  point): `nativeRebindLink` with the new handle. A lost network:
  `nativeRemoveLink` (the last link cannot be removed; it stays until a
  network comes back and gets added or rebound).
- **The app's side** is `net/LinkManager.kt`: one `requestNetwork` per
  transport (stable ids: 0 Wi-Fi, 1 cellular, 2 Ethernet), links added,
  rebound and removed as networks come and go, the first link named in
  `nativeCreateLinked`.
- **Manual link shares (SWIRL-212, debug).** `nativeSetLinkShares` sets
  a share per link id: the video originals are split per packet by the
  shares of the alive links (smooth weighted round robin), audio, config
  and retransmits stay on every alive link. Share 0 or no share: no video;
  no alive link with a share: the failover rule. Shares go by id, so a
  link added later gets its id's share. Empty arrays: back to the
  automatic split (the default). `LinkManager.setShares` keeps the wanted
  shares and applies them to every sender.
- **Automatic split and per-link limits (SWIRL-37).** With two or more
  links the video goes per packet to the link with the most free room
  (architecture §4.6 "Automatic split"). `nativeSetLinkLimits` sets a
  maximum share of the video bytes per link id (100 none, 0 standby) and
  what happens when the other links are gone (0 use fully, 1 keep the
  limit: the bitrate is capped to the alive links' share of the maximum,
  bitrate source 3). L26/L27 of the link stats show each link's limit and
  whether it is held at it. `LinkManager.setLimits` keeps the wanted
  limits and applies them to every sender.
- The link calls never log a host or address.

### Fail reasons

When `onState(4)` (failed), `stats[1]` says why: 1 no answer (only with a
handshake timeout; the app's sender keeps trying), 2 transmit counter
exhausted (a new session is needed), 3 internal error.

### Bitrate (SWIRL-38)

The ingest decides the bitrate (`FEEDBACK`, architecture §4.7). The sender
clamps each target to `minBitrateKbps..maxBitrateKbps` and reports it when it
differs from the bitrate the encoder has. Without any `FEEDBACK` or `ACK`
for 1 s while frames are being sent (never before the first answer), it
cuts to 0.5× on its own, then 0.7× every 2 s down to the minimum; the next
non-zero target takes over at once, also when it equals the ingest's last
one. A new sender (session switch) starts from `startBitrateKbps`, so pass
the encoder's current bitrate.

### Link stats layout

`nativeLinkStats` and `onLinkStats` return 35 values per link, links one
after the other (array length = 35 × links), in this order (index `L<n>` =
value `n` of a link's block). L21–L25 are the per-link estimates of
SWIRL-36 (architecture §4.6 "Per-link estimation"), L26–L27 the per-link
limit of SWIRL-37:

| Index | Name | Meaning |
| --- | --- | --- |
| L0 | link_id | |
| L1 | kind | `LinkKind` wire value: 1 Wi-Fi, 2 cellular, 3 Ethernet, 4 relay, 255 other |
| L2 | alive | 1 alive (a round trip within the link timeout), 0 not |
| L3 | primary | 1 when the link carries the video now |
| L4 | srtt_us | smoothed RTT over this link, 0 before the first sample |
| L5 | rtt_samples | |
| L6 | last_rx_age_us | since the link last proved working; `Long.MAX_VALUE` never |
| L7 | data_sent | original `DATA` copies sealed for this link |
| L8 | video_sent | of those, video |
| L9 | retransmits | |
| L10 | nacked | originals on this link that were NACKed |
| L11 | loss_permille | recent NACKed share of this link's originals, 0.1 % |
| L12 | video_share_permille | share of the session's video originals on this link, 0.1 % |
| L13 | received | authentic datagrams on this link's socket |
| L14 | ingest_rtt_us | the ingest's view from its last `FEEDBACK`, 0 none |
| L15 | ingest_loss_permyriad | 0.01 % |
| L16 | ingest_recv_kbps | |
| L17 | datagrams_sent | |
| L18 | bytes_sent | |
| L19 | send_errors | |
| L20 | rebinds | |
| L21 | rttvar_us | RTT variation over this link (RFC 6298 `rttvar`), 0 before the first sample |
| L22 | inflight_packets | originals sent on this link, not yet ACKed or given up |
| L23 | inflight_bytes | their datagram bytes |
| L24 | delivered_kbps | bytes of this link's originals ACKed, per second over the last 500 ms |
| L25 | ingest_age_us | since the last `FEEDBACK` entry for this link; `Long.MAX_VALUE` never |
| L26 | limit_percent | the link's limit, % of the video bytes (100: none) |
| L27 | limit_state | 0 free (no limit or below it), 1 held at its limit (within the last second), 2 over it (limits lifted: the other links cannot carry the stream), 3 capped (the bitrate is capped to fit the limits) |
| L28 | probes_sent | this link's own `PROBE` requests (two or more links; SWIRL-476) |
| L29 | keepalives_sent | the session's `PROBE` requests (keep-alive and RTT, every 250 ms) that went on this link |
| L30 | audio_copies | audio copies sealed for this link: the copy of an audio packet whose original went on another link, and FEC's copy 30 ms later |
| L31 | fec_repairs | `FEC_REPAIR` packets sealed for this link |
| L32 | send_syscalls | `sendmmsg`/`sendto` calls on this link's sockets |
| L33 | rx_wakes | returns of the link's receive thread from `recv_from` (datagrams, 100 ms read timeouts, errors) |
| L34 | rx_datagrams | datagrams the receive thread got, before any check |

### Stats layout

`nativeStats` and `onStats` return `Stats::to_array()` (`crates/sender`),
counters since start unless marked as a gauge:

| Index | Name | Meaning |
|---|---|---|
| 0 | state | 0 connecting, 1 connected, 2 disconnected, 3 stopped, 4 failed |
| 1 | fail_reason | see above, 0 none |
| 2 | handshake_us | start to the first answer, 0 before |
| 3 | frames_accepted | frames queued by `nativeSendFrame` |
| 4 | frames_sent | frames that started sending (got their seqs) |
| 5 | frames_dropped_queue_full | |
| 6 | frames_dropped_not_connected | |
| 7 | frames_dropped_gated | deltas after a dropped video frame |
| 8 | frames_rejected | invalid frames |
| 9 | queued_frames | gauge: queued, not started yet (pacer queue included) |
| 10 | queued_bytes | gauge |
| 11 | media_bytes_sent | frame bytes sent (first sends) |
| 12 | datagrams_sent | |
| 13 | datagrams_filtered | test loss filter only |
| 14 | send_errors | `send_to` failures (no network) |
| 15 | data_sent | first `DATA` sends |
| 16 | retransmits | NACK and tail-probe resends |
| 17 | tail_probes | |
| 18 | control_sent | `LINK_HELLO`, `PROBE` |
| 19 | received | authentic datagrams |
| 20 | received_on_socket | on the current socket |
| 21 | open_errors | failed to authenticate |
| 22 | rx_dropped | oversized or receive queue full |
| 23 | recv_errors | |
| 24 | acks | |
| 25 | nacks | |
| 26 | probes | `PROBE` requests and replies received |
| 27 | keyframe_requests | from the ingest |
| 28 | local_keyframe_requests | after local drops, or on reconnect after an outage |
| 29 | bitrate_target_kbps | last non-zero target from the ingest as received (unclamped), 0 none |
| 30 | srtt_us | smoothed RTT |
| 31 | unacked | gauge: `DATA` packets held for retransmit |
| 32 | unacked_bytes | gauge |
| 33 | rebinds | |
| 34 | frames_dropped_pacer | waited over min(latency / 4, 500 ms) before sending, and the video up to the next keyframe behind such a video frame |
| 35 | pacer_queue_us | gauge: age of the oldest frame waiting to start, 0 none |
| 36 | pacer_queued_packets | gauge: `DATA` fragments waiting, incl. the rest of the frame in flight |
| 37 | pacing_rate_kbps | gauge: current pacing speed (full 1200 B datagrams), 0 pacing off |
| 38 | bitrate_kbps | gauge: video bitrate now applied, kbit/s (the start bitrate, then the last `onBitrateTarget`; with FEC on the callback gets `bitrate_kbps / (1 + overhead)`, the measured FEC bytes per video byte over the last 4 s, at least `fec_parity_pct`) |
| 39 | bitrate_source | gauge: 0 none yet (start bitrate), 1 ingest target, 2 local fallback, 3 held down by the link limits (SWIRL-37) |
| 40 | bitrate_fallback_steps | local fallback steps (no `FEEDBACK`/`ACK` for 1 s while sending) |
| 41 | send_rate_kbps | gauge: frame payload bytes of first `DATA` sends the socket accepted, over the last whole second (to the last 100 ms boundary); no headers, retransmits or failed sends |
| 42 | fec_parity_pct | gauge: the ingest's last FEC parity in % (0: off, SWIRL-281) |
| 43 | fec_repairs_sent | `FEC_REPAIR` datagrams sent |
| 44 | fec_audio_copies | audio copies sent 30 ms after the original while FEC is on |
| 45 | frames_dropped_startup | frames dropped before the first video keyframe was queued (no answer yet, deltas gated behind those, full queue); also counted under 5–7. Not stream loss (SWIRL-348) |
| 46 | ingest_latency_ms | the ingest's current delay budget, ms, from its last `FEEDBACK` that had one; 0 = never (auto-grow off, or an ingest without SWIRL-391) |
| 47 | sender_wakes | sender thread wake-ups: returns from a wait that slept (for the next event or timer); an event already queued is taken without one (SWIRL-476) |
| 48 | send_syscalls | `sendmmsg`/`sendto` calls, all links |
| 49 | frames_in_video | `nativeSendFrame` calls with a video frame (key, delta, config), whatever their outcome |
| 50 | frames_in_audio | `nativeSendFrame` calls with an audio frame (audio, audio config) |
| 51 | standby_wakes | silent standby: dormant to awake changes (SWIRL-477 spike) |
| 52 | standby_dormant | gauge: 1 while the standby links are silent (SWIRL-477 spike) |
