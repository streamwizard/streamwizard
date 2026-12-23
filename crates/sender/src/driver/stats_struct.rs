use super::*;

macro_rules! stats {
    ($( $(#[$m:meta])* $name:ident ),* $(,)?) => {
        /// Counters since start (and a few gauges). [`Stats::to_array`]
        /// gives them as numbers in [`Stats::FIELDS`] order (the JNI layout).
        #[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
        pub struct Stats {
            pub state: State,
            pub fail_reason: FailReason,
            $( $(#[$m])* pub $name: u64, )*
        }

        impl Stats {
            /// Names of [`Stats::to_array`], in order.
            pub const FIELDS: &'static [&'static str] =
                &["state", "fail_reason", $( stringify!($name), )*];

            /// Number of entries of [`Stats::to_array`].
            pub const LEN: usize = Self::FIELDS.len();

            pub fn to_array(&self) -> [u64; Self::LEN] {
                [self.state as u64, self.fail_reason as u64, $( self.$name, )*]
            }
        }
    };
}

stats! {
    /// Start to the first authentic answer, 0 before.
    handshake_us,
    /// Frames queued by `send_frame`.
    frames_accepted,
    /// Frames that started sending (got their seqs; a started frame always
    /// finishes, unless the sender stops).
    frames_sent,
    frames_dropped_queue_full,
    frames_dropped_not_connected,
    frames_dropped_gated,
    /// Invalid frames (empty, too large).
    frames_rejected,
    /// Gauges: frames and bytes queued that have not started sending (the
    /// pacer queue included).
    queued_frames,
    queued_bytes,
    /// Media bytes of the frames sent.
    media_bytes_sent,
    /// Datagrams handed to the socket.
    datagrams_sent,
    /// Datagrams the `filter` dropped, and those the bad-connection test
    /// dropped (SWIRL-493; these count in `datagrams_sent` too, as the
    /// kernel took them).
    datagrams_filtered,
    /// Datagrams the socket did not take (no network, send buffer full);
    /// for a full buffer `DATA` goes again, on another link if one is alive.
    send_errors,
    /// First `DATA` sends.
    data_sent,
    /// `DATA` resends (NACK and tail-loss probes).
    retransmits,
    tail_probes,
    /// `LINK_HELLO`, `PROBE` and other control datagrams sent.
    control_sent,
    /// Authentic datagrams from the ingest.
    received,
    /// Authentic datagrams on the current socket (since the last rebind);
    /// with several links, summed over their current sockets.
    received_on_socket,
    /// Datagrams that failed to open (wrong session, forged, replayed).
    open_errors,
    /// Datagrams dropped before opening (oversized, receive queue full).
    rx_dropped,
    recv_errors,
    acks,
    nacks,
    probes,
    /// Keyframe requests from the ingest.
    keyframe_requests,
    /// Keyframe requests after local drops, or on reconnect after an outage.
    local_keyframe_requests,
    /// Last non-zero target bitrate from the ingest as received
    /// (unclamped), 0 if none yet.
    bitrate_target_kbps,
    srtt_us,
    /// Gauges: `DATA` packets and bytes held for retransmission.
    unacked,
    unacked_bytes,
    rebinds,
    // Appended for SWIRL-135 (pacing): new fields go at the end (JNI layout).
    /// Frames that waited longer than `min(latency / 4, 500 ms)` before they
    /// started sending, and the video frames up to the next keyframe behind
    /// such a video frame.
    frames_dropped_pacer,
    /// Gauge: age of the oldest frame waiting to start, 0 if none.
    pacer_queue_us,
    /// Gauge: `DATA` fragments waiting, including the rest of the frame in
    /// flight (retransmits not included).
    pacer_queued_packets,
    /// Gauge: current pacing speed in kbit/s (full 1200 B datagrams), 0 with
    /// pacing off.
    pacing_rate_kbps,
    // Appended for SWIRL-38 (bitrate control), after the pacing fields:
    // new fields go at the end (JNI layout).
    /// Gauge: the video bitrate now applied, kbit/s: the start bitrate,
    /// then the last [`Callbacks::on_bitrate_target`] value (with FEC on,
    /// the callback gets `bitrate_kbps / (1 + overhead)`, the FEC bytes per
    /// video byte over the last 4 s, `Uplink::fec_overhead_permille`).
    bitrate_kbps,
    /// Gauge: where [`Stats::bitrate_kbps`] came from ([`crate::BitrateSource`]:
    /// 0 none yet, 1 ingest, 2 local fallback).
    bitrate_source,
    /// Local fallback steps taken.
    bitrate_fallback_steps,
    /// Gauge: media send rate, kbit/s: the payload bytes (frame bytes, no
    /// protocol headers or tag) of first `DATA` sends the socket accepted,
    /// over the last whole second (the 1 s up to the last 100 ms boundary).
    /// Retransmits, filtered datagrams and failed sends are not counted.
    send_rate_kbps,
    // Appended for SWIRL-281 (FEC).
    /// Gauge: the ingest's last FEC parity, % (0: off).
    fec_parity_pct,
    /// `FEC_REPAIR` datagrams sent.
    fec_repairs_sent,
    /// Audio copies sent 30 ms after the original (FEC on).
    fec_audio_copies,
    // Appended for SWIRL-348 (lost frames on the live view).
    /// Frames dropped in `send_frame` before the first video keyframe was
    /// queued (no answer yet, the deltas gated behind those drops, a full
    /// queue): the stream had not started, so the viewer missed nothing.
    /// Also counted under their own reason above. A video feed that never
    /// sends a keyframe keeps counting here.
    frames_dropped_startup,
    // Appended for SWIRL-391 (auto-grow delay).
    /// Gauge: the ingest's current delay budget, ms, from its last
    /// `FEEDBACK` that had one; 0: never (auto-grow off, or an ingest
    /// without SWIRL-391).
    ingest_latency_ms,
    // Appended for SWIRL-476 (power breakdown).
    /// Sender thread wake-ups: returns from a wait that slept (for the next
    /// event or timer); an event already queued is taken without one.
    sender_wakes,
    /// `sendmmsg`/`sendto` calls, all links.
    send_syscalls,
    /// `send_frame` calls with a video frame (key, delta, config) and with
    /// an audio frame (audio, audio config), whatever their outcome.
    frames_in_video,
    frames_in_audio,
    // Appended for SWIRL-477 (silent standby spike).
    /// Silent standby: dormant to awake changes.
    standby_wakes,
    /// Gauge: 1 while the standby links are silent.
    standby_dormant,
}
