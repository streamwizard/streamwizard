use super::*;

macro_rules! counters {
    ($( $(#[$doc:meta])* $name:ident, )*) => {
        /// Server-wide counters (atomics, readable while the server runs).
        #[derive(Debug, Default)]
        pub struct ServerStats {
            $( $(#[$doc])* pub $name: AtomicU64, )*
            /// Dispatcher heartbeat and phone clock gauges of the health
            /// endpoint (SWIRL-151).
            pub health: crate::health::Gauges,
        }

        /// A copy of [`ServerStats`] at one moment.
        #[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
        pub struct StatsSnapshot {
            $( $(#[$doc])* pub $name: u64, )*
        }

        impl ServerStats {
            pub fn snapshot(&self) -> StatsSnapshot {
                StatsSnapshot {
                    $( $name: self.$name.load(Ordering::Relaxed), )*
                }
            }
        }
    };
}

counters! {
    /// Datagrams read from the socket.
    datagrams_in,
    /// Region ping echo requests answered (SWIRL-314).
    echo_replies,
    /// Region ping echo requests dropped: the source or the node was over
    /// its echo budget, or the reply did not fit the socket's send buffer.
    echo_dropped,
    /// Dropped unread because the source is over its invalid-packet budget:
    /// malformed datagrams, session id 0 and ids the ingest does not hold
    /// only. Datagrams of a held id (live, being looked up, keys out,
    /// parked or spent) are never rate limited (SWIRL-178).
    rate_limited,
    /// Clear header did not decode, or the datagram is too large (within
    /// the source's budget; charged).
    malformed,
    /// Dropped before any crypto for session id 0, or an id that is not
    /// live: new (the datagram that starts its lookup), negative-cached
    /// (unknown, expired, revoked), spent (see `keys_spent_dropped`), or
    /// parked (the datagram that starts its resume lookup, or one while its
    /// last resume lookup is negative-cached). Only id 0, new and
    /// negative-cached ids that are not held are charged to the source,
    /// except a new id dropped by the lookup budget
    /// (`lookups_budget_dropped`).
    unknown_session,
    /// Dropped while the session's lookup (new or resume) was in flight, or
    /// right after its task ended (keys not back in the key ring yet).
    /// Never charged.
    pending_dropped,
    /// Dropped because the session's queue was full.
    queue_full,
    /// rest-api lookups started for unknown ids.
    lookups,
    lookups_found,
    lookups_not_found,
    /// Lookups that failed: rest-api unreachable or failing, a bad answer,
    /// an expired session, a 429 (`lookups_rate_limited`).
    lookups_failed,
    /// Of `lookups_failed`: rest-api answered 429 (over the node's miss
    /// limit, or its request limit). The id is held in the negative cache
    /// for `negative_ttl` only, never for the `Retry-After` (SWIRL-179).
    lookups_rate_limited,
    /// Lookups (of `lookups_failed`) and re-checks of phone sessions and
    /// plugin connections (of `recheck_failures`,
    /// `plugin_recheck_failures`) without a usable answer from rest-api
    /// (unreachable, timeout, 5xx, 401/403, out of contract); not an
    /// expired session or a 429 (SWIRL-151, the health endpoint's
    /// `lookup_failures`).
    lookup_errors,
    /// Unknown ids not looked up (too many lookups in flight, sessions,
    /// negative entries or known sessions), and confirmed sessions the key
    /// ring gave no keys (full, keys already spent, or created before this
    /// process started).
    lookups_refused,
    /// Of `lookups_refused`: session ids refused because the session table
    /// or the key ring was full (not a slow rest-api or a full negative
    /// cache), once per id ([`Gauges::first_refusal`](crate::health::Gauges::first_refusal);
    /// SWIRL-151, the health endpoint's `sessions_refused_full`).
    sessions_refused_full,
    /// Of `lookups_refused`: new session ids refused because their user
    /// already had `max_known_sessions_per_user` ids in the key ring
    /// (SWIRL-460), once per id like `sessions_refused_full`.
    sessions_refused_user_full,
    /// Of `unknown_session`: new ids not looked up because the lookup
    /// budget of new ids was used up (SWIRL-179): the source had 4 lookups
    /// in flight or no miss token, or the node was over its lookup rate.
    /// Neither charged to the source nor negative-cached: the id is looked
    /// up once the budget is back.
    lookups_budget_dropped,
    /// Confirmed sessions refused because their `latency_ms` is outside
    /// 800..=10000 (SWIRL-133). Counted in `lookups_refused` too.
    sessions_bad_latency,
    /// Confirmed sessions whose lookup had no `latency_ms` (a rest-api
    /// older than SWIRL-133): they run on `SWL_LATENCY_MS`, which the phone
    /// may not match.
    sessions_latency_fallback,
    /// Periodic re-checks of live sessions.
    rechecks,
    /// Re-checks that failed (rest-api unreachable, slow or answering an
    /// error; SWIRL-143): the session keeps its last expiry and output keys.
    recheck_failures,
    /// Re-checks that changed a live session's output keys (SWIRL-143).
    output_key_changes,
    sessions_started,
    /// Gauge, not a total (SWIRL-427): sessions running now, what a drain
    /// of this ingest cuts. Phone sessions from their task's start to its
    /// end (silent and idle ones included, until their idle timeout ends
    /// them); SRT and SRTLA senders from their thread's start (an open at
    /// rest-api in flight included) to its end. Held by [`Running`].
    sessions_running,
    sessions_expired,
    sessions_revoked,
    sessions_idle,
    sessions_shutdown,
    /// Sessions the phone ended with `CMD_SESSION_END` (SWIRL-137).
    sessions_stopped,
    sessions_failed,
    /// Idle sessions whose keys were parked (SWIRL-128).
    sessions_parked,
    /// Sessions that came back and resumed with their parked keys.
    sessions_resumed,
    /// Parked keys dropped: the session expired, its return lookup said it
    /// is no longer valid, or the park was full (oldest dropped).
    parked_dropped,
    /// Of `unknown_session`: dropped because the id's keys were already
    /// used in this process and are gone, or the session predates this
    /// process (see `sessions_before_start`); such an id is never derived
    /// again (the phone needs a new session). Held, so never charged to the
    /// source (SWIRL-178).
    keys_spent_dropped,
    /// Confirmed sessions refused because they were created before this
    /// process started, or the lookup had no `created_at` (SWIRL-132): an
    /// earlier process may have used their keys. Counted in
    /// `lookups_refused` too.
    sessions_before_start,
    /// Datagrams given to `Opener::open` (decrypt attempts).
    open_attempts,
    opened,
    auth_failed,
    replayed,
    too_old,
    /// Datagrams of a known session that failed the header or length check.
    open_malformed,
    /// Authentic datagrams whose body did not decode.
    decode_errors,
    /// Authentic datagrams of a type the receiver does not handle (yet).
    ignored,
    /// A link's source address changed (NAT rebinding).
    link_rebinds,
    datagrams_out,
    send_failed,
    frames_released,
    frames_lost,
    frames_late,
    keyframe_requests,
    /// `FEC_REPAIR` datagrams handed to a receiver (SWIRL-281).
    fec_repairs,
    /// Lost `DATA` rebuilt from FEC repairs.
    fec_rebuilt,
    /// Phone sessions whose first `LINK_HELLO` announced a build below a
    /// gated addition's first build, so they get the older layout
    /// (SWIRL-327, `crate::features`).
    sessions_old_build,
    /// Frames muxed into MPEG-TS for the SRT output.
    ts_frames,
    /// Silent AAC frames muxed into the MPEG-TS in place of missing audio
    /// frames (SWIRL-97).
    audio_silence_frames,
    /// MPEG-TS on the release clock (SWIRL-145): audio frames left out
    /// because the audio ran more than 0.75 frame ahead of the release
    /// clock (the phone's clock is fast against the ingest's).
    audio_drift_dropped,
    /// MPEG-TS on the release clock: silent frames inserted because the
    /// audio fell more than 0.75 frame behind it.
    audio_drift_inserted,
    /// MPEG-TS on the release clock: audio timeline re-anchored (a hole
    /// over 2 s, more than 2 s off, a new audio config).
    audio_resyncs,
    /// Silent AAC frames written to recordings in place of missing audio
    /// frames.
    recording_audio_silence_frames,
    /// Released frames left out of a recording because its writer queue
    /// was full (disk too slow); the stream is not affected (SWIRL-134).
    recording_frames_dropped,
    /// Recordings stopped before their session ended: a size cap was
    /// reached or a write failed (SWIRL-134).
    recordings_stopped,
    /// OBS callers handed to a session.
    srt_callers,
    /// OBS callers rejected: no or unknown output key, session gone.
    srt_rejected,
    /// SRT messages sent to OBS callers.
    srt_messages_out,
    /// SRT messages dropped: caller queue full or send timeout.
    srt_messages_dropped,
    /// SRT input (SWIRL-87): senders accepted (handshake done, socket
    /// created), on the SRT and SRTLA listeners.
    srt_in_accepted,
    /// SRT input: rejected in the handshake, no stream key in the
    /// `streamid` (reject code 1400).
    srt_in_rejected_streamid,
    /// SRT input: rejected (handshake code 1402, or closed at accept) at
    /// the session cap or the cap of authorizations in flight.
    srt_in_rejected_busy,
    /// SRT input: rejected in the handshake (1402) because the source
    /// address had too many refused stream keys (plain SRT listener only).
    srt_in_rejected_rate_limited,
    /// SRT input: rejected in the handshake (1402) because the source
    /// already had `SWL_SRT_INPUT_MAX_PENDING_PER_SOURCE` authorizations
    /// in flight (SWIRL-508).
    srt_in_rejected_pending_source,
    /// SRT input: rest-api refused the stream key or the request
    /// (400, 401, 403, bad answer); the sender is closed.
    srt_in_auth_refused,
    /// SRT input: authorized, but its account already held
    /// `SWL_SRT_INPUT_MAX_PER_ACCOUNT` sessions; closed, its ingest session
    /// ended (SWIRL-456).
    srt_in_rejected_per_key,
    /// SRT input: authorized, but rest-api's `srt_passphrase` for the key
    /// is not the one the handshake set (turned on, off or changed since
    /// it was cached); closed before it publishes, its ingest session
    /// ended (SWIRL-502).
    srt_in_rejected_passphrase,
    /// SRT input: rest-api unreachable, slow or failing (timeout,
    /// 5xx); the sender is closed (fail closed).
    srt_in_auth_failed,
    /// SRT input: the same, but rest-api approved the stream key a short
    /// time ago; the sender is accepted and its session opened later
    /// (SW-829).
    srt_in_remembered,
    /// SRT input sessions started (authorized) and ended.
    srt_in_sessions,
    srt_in_sessions_ended,
    /// SRT input re-checks at rest-api (SWIRL-457), the ones without a
    /// usable answer (the session goes on, fail open), and the sessions a
    /// 404 ended (revoked: key deactivated or rotated, plan gone).
    srt_in_rechecks,
    srt_in_recheck_failures,
    srt_in_revoked,
    /// SRT input: messages and bytes received from senders.
    srt_in_messages,
    srt_in_bytes,
    /// SRT input: OBS callers started at a random access point (keyframe
    /// gate), and callers started with plain passthrough because the
    /// stream gave the gate nothing to use (no indicator in time, no
    /// video, not whole TS packets).
    srt_in_gate_starts,
    srt_in_gate_fallbacks,
    /// SRT input plugin feeds (SWIRL-165): frames handed to the plugin path
    /// (configs included), video gaps (loss on the video PID: subscribers
    /// wait for the next keyframe), and plugin keyframe requests for SRT
    /// feeds (nobody can ask an SRT sender for one; only counted).
    srt_in_plugin_frames,
    srt_in_plugin_video_gaps,
    srt_in_plugin_keyframe_requests,
    /// SRT input plugin feeds: frames that arrived after their release
    /// time (released at once, never dropped), and messages or frames
    /// dropped at the release thread's bounds (channel, queue).
    srt_in_plugin_late_frames,
    srt_in_plugin_overflow,
    /// Gauge: largest release jitter (released − scheduled release) of an
    /// on-time SRT plugin-feed frame so far, µs.
    srt_in_plugin_release_jitter_max_us,
    /// SRT input plugin feeds: audio stamped sample-continuously against
    /// the slewed release times (SWIRL-165). Audio frames left out (the
    /// timeline was more than 0.75 frame ahead), silent frames inserted
    /// (more than 0.75 frame behind), and timeline re-anchors (more than
    /// 2 s off, a video gap, a new start window or audio config).
    srt_in_plugin_audio_drift_dropped,
    srt_in_plugin_audio_drift_inserted,
    srt_in_plugin_audio_resyncs,
    /// SRT input sessions whose SRT output is remuxed (SWIRL-186,
    /// `SWL_SRT_RELAY=remux`), remuxed outputs that fell back to
    /// passthrough (a stream layout the muxer cannot carry), and frames
    /// the muxer left out because they were released more than 50 ms after
    /// their release time. The muxer's own counters (silence, skip frames,
    /// re-anchors) go into the `ts_*`/`audio_*` counters of phone sessions.
    srt_in_remux_sessions,
    srt_in_relay_fallbacks,
    srt_in_remux_late_dropped,
    /// SRT input release schedulers (SWIRL-186): offset steps up (a run of
    /// very late frames) and down (a run of frames that all waited too
    /// long; a catch-up).
    srt_in_release_steps_up,
    srt_in_release_steps_down,
    /// Built-in SRTLA front (SWIRL-469, [`srtla_front`](crate::srtla_front)):
    /// datagrams read from its public socket, SRT packets forwarded to the
    /// internal listener, and libsrt's packets sent back to the links.
    srtla_datagrams_in,
    srtla_forwarded,
    srtla_returned,
    /// SRTLA front drops: source over its budget for packets that are not
    /// from a registered link (design §4.7 rule 4), malformed, from an
    /// address that is no link, SRTLA types only a receiver sends, over the
    /// forwarding cap of a not yet authorized group, and sends the kernel
    /// refused (socket buffer full).
    srtla_rate_limited,
    srtla_malformed,
    srtla_unknown_address,
    srtla_unexpected,
    srtla_pending_capped,
    srtla_send_failed,
    /// SRTLA groups that had sent no SRT packet yet and made room for a new
    /// one at the cap of pending groups.
    srtla_pending_replaced,
    /// Callers of the internal SRT listener that are no SRTLA group's
    /// socket (a local process, or a group removed since); closed.
    srtla_callers_unclaimed,
    /// Gauges: SRTLA groups, and those not (yet) an authorized session.
    srtla_groups,
    srtla_groups_pending,
    /// Phone sessions' plugin feeds (SWIRL-183, `SWL_PLUGIN_AUDIO`
    /// continuous): audio stamped sample-continuously against the release
    /// times. Silent frames put into holes found by capture time, holes not
    /// filled (longer than 2 s), audio frames left out (the timeline was
    /// more than 0.75 frame ahead; or one silent frame fewer in a hole),
    /// silent frames inserted for drift (more than 0.75 frame behind), and
    /// timeline re-anchors (more than 2 s off, an unfilled hole, a new
    /// audio config). In `release` (SWIRL-175, the default) only the first
    /// two count: no drift correction and no timeline.
    plugin_audio_silence_frames,
    plugin_audio_gaps_unfilled,
    plugin_audio_drift_dropped,
    plugin_audio_drift_inserted,
    plugin_audio_resyncs,
    /// Datagrams read from the plugin socket.
    plugin_datagrams_in,
    /// Plugin socket: dropped, source over its invalid-packet budget.
    plugin_rate_limited,
    /// Plugin socket: clear header did not decode, or too large.
    plugin_malformed,
    /// Plugin socket: dropped for an id without a connection: id 0, new
    /// (the datagram that starts its lookup), negative-cached, or spent
    /// (see `plugin_keys_spent_dropped`). Only id 0, new and
    /// negative-cached ids are charged to the source (SWIRL-222).
    plugin_unknown_session,
    /// Plugin socket: the connection's queue was full.
    plugin_queue_full,
    /// Dev plugin sessions refused because they were not created after
    /// this process started, or have no `created_at` (SWIRL-172): an
    /// earlier process may have used their keys. Once per id.
    plugin_sessions_before_start,
    /// Dev plugin sessions file reads for an unknown plugin session id (at
    /// most one per second).
    plugin_dev_rereads,
    /// Dev plugin sessions that got a connection after the start.
    plugin_sessions_added,
    /// Plugin socket (SWIRL-222): rest-api lookups started for plugin
    /// session ids, their 404s, and their errors (unreachable, timeout,
    /// 429, 5xx, bad body, bad `latency_ms`, expired).
    plugin_lookups,
    plugin_lookup_misses,
    plugin_lookup_failures,
    /// Plugin socket: unknown ids not looked up (at `max_plugin_conns`, too
    /// many lookups in flight, negative entries or known ids), and found
    /// sessions given no connection (at `max_plugin_conns`, another
    /// protocol version, the per-user caps, or older than the connected
    /// session of their instance; SWIRL-459).
    plugin_lookups_refused,
    /// Of `plugin_lookup_failures`: `latency_ms` outside 100..=2000.
    plugin_sessions_bad_latency,
    /// Plugin connections made from a rest-api lookup.
    plugin_sessions_looked_up,
    /// Re-checks of looked-up plugin connections, and the ones that got no
    /// answer (the connection keeps its expiry and keys, fail open).
    plugin_rechecks,
    plugin_recheck_failures,
    /// Re-check answers applied to their connection (any outcome).
    plugin_rechecks_answered,
    /// Plugin connections that ended (looked-up ones: at `expires_at`,
    /// revoked or replaced by a newer session of their instance, or
    /// without an authentic packet since their start; any that failed), by
    /// reason. Their ids are spent.
    plugin_conns_ended,
    plugin_conns_ended_expired,
    plugin_conns_ended_revoked,
    plugin_conns_ended_unused,
    plugin_conns_ended_failed,
    /// Of `plugin_unknown_session`: dropped because the id is spent (its
    /// connection ended, it was refused as created before the start, or a
    /// dev id that was used or refused). Never charged, never looked up.
    plugin_keys_spent_dropped,
    /// Plugin socket: dropped while the id's lookup was in flight, or its
    /// connection had just ended. Never charged.
    plugin_pending_dropped,
    /// Re-checks that changed a plugin connection's account keys.
    plugin_output_keys_changed,
    /// Gauge: the phone socket's receive buffer as the kernel granted it
    /// (`SO_RCVBUF` read back, bytes; SWIRL-268).
    udp_rcvbuf_bytes,
    /// Gauge: datagrams the kernel dropped for the phone socket since it
    /// was bound (its `sk_drops`: receive buffer full), read once per
    /// second (SWIRL-268, [`udp_socket`](crate::udp_socket)). Stays 0 where
    /// the count cannot be read (not Linux).
    socket_drops,
    /// Event loops that woke more than 50 ms later than their timer asked
    /// (SWIRL-268, [`loop_stall`](crate::loop_stall)): the dispatcher, and
    /// the session loops (a host stall counts once per live session).
    dispatcher_stalls,
    session_stalls,
    /// Gauge: the longest such lateness so far, ms.
    stall_max_ms,
}

/// Holds one count in [`ServerStats::sessions_running`] while it lives, so
/// every way a session ends (a panic too) gives it back.
pub(crate) struct Running(Arc<ServerStats>);

impl Running {
    pub(crate) fn new(stats: Arc<ServerStats>) -> Self {
        inc(&stats.sessions_running);
        Self(stats)
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.0.sessions_running.fetch_sub(1, Ordering::Relaxed);
    }
}
