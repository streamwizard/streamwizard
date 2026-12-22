use super::*;

/// A sealed datagram to send.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outgoing {
    pub bytes: Vec<u8>,
    pub packet_type: PacketType,
    /// Media `seq` of a `DATA` packet.
    pub seq: Option<u32>,
    /// A retransmit (NACK or tail-loss probe) rather than a first send.
    pub retransmit: bool,
    /// For the first send of a `DATA` packet: the index of its frame among
    /// the frames this uplink has started (0 for the first).
    pub frame_index: Option<u64>,
    /// On the first fragment of a frame: the frame's media size. The frame
    /// has just started sending (it left the waiting queue).
    pub frame_started: Option<usize>,
    /// On every first send of a `DATA` packet: which frame it belongs to
    /// and whether it is the frame's first or last fragment (the frame
    /// timing trace, [`crate::frame_trace`]).
    pub frame: Option<FrameMark>,
    /// The link it goes on (its clear header's `link_id`).
    pub link_id: u8,
    /// A second (or later) copy of the same packet on another link, sealed
    /// right after the first with its own `tx_counter` (§4.3).
    pub duplicate: bool,
    /// The last copy of this packet (the only one on a single link).
    pub last_copy: bool,
}

/// The frame of a first-send `DATA` datagram ([`Outgoing::frame`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FrameMark {
    pub frame_type: FrameType,
    pub capture_ts: u64,
    pub frame_seq: u32,
    /// Media `seq` of the frame's first fragment.
    pub first_seq: u32,
    pub frag_count: u16,
    /// This datagram is fragment 0.
    pub first: bool,
    /// This datagram is the frame's last fragment.
    pub last: bool,
    /// When the frame was queued (`now_us` of [`Uplink::queue_frame`]).
    pub queued_us: u64,
    /// Media size of the frame in bytes.
    pub len: usize,
}

impl Outgoing {
    pub(super) fn control(bytes: Vec<u8>, packet_type: PacketType, link_id: u8) -> Self {
        Self {
            bytes,
            packet_type,
            seq: None,
            retransmit: false,
            frame_index: None,
            frame_started: None,
            frame: None,
            link_id,
            duplicate: false,
            last_copy: true,
        }
    }
}

/// The last authentic datagram [`Uplink::on_datagram_on`] opened (the
/// frame trace's `rx` lines, SWIRL-279).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RxInfo {
    pub tx_counter: u64,
    pub packet_type: PacketType,
    /// The RTT sample a `PROBE` reply gave (µs), if it gave one.
    pub rtt_us: Option<u64>,
}

/// What an incoming datagram was.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Incoming {
    Ack,
    Nack,
    Probe,
    /// `FEEDBACK` from the server; `keyframe_request` is set when the
    /// encoder should produce a keyframe. `target_bitrate_kbps` 0 means no
    /// target in this message (keep the current bitrate, §4.4).
    Feedback {
        keyframe_request: bool,
        target_bitrate_kbps: u32,
    },
    /// Authentic, but not a type the phone handles.
    Other(PacketType),
}

#[derive(Debug, thiserror::Error)]
pub enum UplinkError {
    #[error(transparent)]
    Fragment(#[from] FragmentError),
    #[error(transparent)]
    Seal(#[from] SealError),
}

/// Why a queued frame was dropped before it started sending.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DropReason {
    /// It waited longer than the age limit, or it was a video frame before
    /// the next keyframe behind such a frame.
    Stale,
    /// A delta frame queued after a stale video frame, before the next
    /// keyframe.
    Gated,
    /// A video frame dropped while the video link is stalled
    /// ([`StallConfig`]; never with the default).
    Stalled,
}

/// Candidate reactions to an uplink stall (SWIRL-208 spike). The default
/// (everything off) is the behaviour before SWIRL-208, unchanged.
///
/// **Stall state** (options [`Self::ack_stall_us`] and
/// [`Self::ingest_reports`]): entered only while the link carrying the
/// video (the link the last video original went on; the scheduler is not
/// asked, so its timing does not change) is the only alive link: with
/// another alive link the [`Failover`] moves the video. When the video
/// moves, a stall state ends and B's `ACK` clock starts again. While in
/// it:
///
/// - no new video frame starts: waiting key and delta frames are dropped
///   ([`DropReason::Stalled`]), and so is every video frame queued during
///   it; config frames stay (the next keyframe needs them). A video frame
///   whose fragments are already going out still finishes.
/// - audio is sent as usual.
/// - video retransmits are skipped (they would only fill the stalled
///   link; the receiver NACKs again what is still in time). Audio
///   retransmits are sent.
///
/// When it ends, delta frames stay gated until a keyframe is queued and
/// [`Uplink::take_keyframe_wanted`] asks the encoder for one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct StallConfig {
    /// B: the phone's own detection: `DATA` is un-ACKed and no `ACK` made
    /// progress (covered a seq above every earlier `ACK`, cumulative or
    /// selective) for this long. The state ends at the next `ACK`
    /// progress. (Not "removed packets from the retransmit buffer": while
    /// a stalled path drains, the `ACK`s cover packets the phone has
    /// already expired.)
    pub ack_stall_us: Option<u64>,
    /// C: the ingest's detection, handed in with
    /// [`Uplink::on_ingest_report`] (not on the wire: the spike's
    /// simulation delivers it with the `FEEDBACK` timing). The state ends
    /// when the ingest reports `DATA` again.
    pub ingest_reports: bool,
    /// D: age limit of waiting audio (and audio config) frames instead of
    /// the frame age limit (`None`: the same limit as video).
    pub audio_max_wait_us: Option<u64>,
    /// D: a waiting audio (or audio config) frame starts before waiting
    /// video frames.
    pub audio_first: bool,
    /// E: no new original starts on the video link while its un-ACKed
    /// original payload bytes exceed this many ms of the media rate
    /// ([`Uplink::set_media_rate_kbps`]), at least
    /// [`Self::inflight_floor_bytes`]. Retransmits are not limited.
    pub inflight_cap_ms: Option<u64>,
    /// E: the cap's floor in bytes.
    pub inflight_floor_bytes: u64,
    /// E: audio (and audio config) frames still start over the cap, ahead
    /// of the waiting video.
    pub inflight_audio_exempt: bool,
    /// E: the same, but only in the stall state (with B or C), where no
    /// video waits that the audio could overtake.
    pub inflight_audio_exempt_in_stall: bool,
}

impl StallConfig {
    /// Whether any reaction is on.
    pub fn any(&self) -> bool {
        *self != Self::default()
    }

    pub(super) fn stall_state(&self) -> bool {
        self.ack_stall_us.is_some() || self.ingest_reports
    }
}

/// What started the stall state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum StallSource {
    Acks,
    Ingest,
}

/// A queued frame dropped before it started sending (no seqs, no
/// `frame_seq`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DroppedFrame {
    pub frame_type: FrameType,
    /// As queued.
    pub capture_ts: u64,
    /// Media size in bytes.
    pub len: usize,
    pub reason: DropReason,
    /// Video can no longer decode until a keyframe that is not queued yet:
    /// gate delta frames at the source and ask the encoder for one.
    pub needs_keyframe: bool,
}

/// Counters since creation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct UplinkStats {
    /// Frames that started sending (got their seqs).
    pub frames: u64,
    pub data_sent: u64,
    pub retransmits: u64,
    /// Extra copies of `DATA` packets on further links (originals and
    /// retransmits; not in `data_sent` or `retransmits`).
    pub duplicates: u64,
    pub control_sent: u64,
    pub received: u64,
    pub open_errors: u64,
    pub keyframe_requests: u64,
    /// Waiting frames dropped by the age limit ([`DropReason::Stale`]).
    pub frames_dropped_stale: u64,
    /// Delta frames dropped at [`Uplink::queue_frame`] after a stale video
    /// frame ([`DropReason::Gated`]).
    pub frames_dropped_gated: u64,
    /// Video frames dropped in the stall state ([`DropReason::Stalled`]).
    pub frames_dropped_stalled: u64,
    /// Times the stall state was entered ([`StallConfig`]).
    pub stalls: u64,
    /// Video retransmits skipped in the stall state.
    pub stall_retransmits_skipped: u64,
}

/// Sent in `LINK_HELLO`: this crate's version.
pub const CLIENT_VERSION: ClientVersion = ClientVersion {
    major: parse_u16(env!("CARGO_PKG_VERSION_MAJOR")),
    minor: parse_u16(env!("CARGO_PKG_VERSION_MINOR")),
    patch: parse_u16(env!("CARGO_PKG_VERSION_PATCH")),
};

const fn parse_u16(s: &str) -> u16 {
    let b = s.as_bytes();
    let mut i = 0;
    let mut v: u16 = 0;
    while i < b.len() {
        v = v * 10 + (b[i] - b'0') as u16;
        i += 1;
    }
    v
}

/// Priority hint per frame type: everything but delta frames is important.
pub fn priority(frame_type: FrameType) -> u8 {
    if frame_type == FrameType::VideoDelta {
        1
    } else {
        2
    }
}
