//! Phone side of one session over one link, sans-IO: frames in, sealed
//! datagrams out, and the server's `ACK`/`NACK`/`PROBE`/`FEEDBACK` back in.
//!
//! It wires [`fragment`], the reliability [`Sender`], the [`Pacer`] and the
//! phone's [`Sealer`]/[`Opener`](protocol::Opener) the way architecture §4.5
//! describes. [`crate::Sender`] drives it over UDP on its own thread (the
//! app through `crates/phone-ffi`, and the ingest's fake phone); tests can also
//! drive it step by step.
//!
//! # Sending
//!
//! Frames are queued ([`Uplink::queue_frame`]) and pulled out one datagram
//! at a time ([`Uplink::poll_send`]) when the pacer allows (§4.5
//! "Pacing"): retransmits first, then the fragments of the frame in flight,
//! then the next waiting frame. A `DATA` datagram is sealed when it is
//! handed out, so its `tx_counter` order is its wire order and originals go
//! out in `seq` order (§4.5, §4.6). A frame gets its media `seq`s and its
//! `frame_seq` only when its first fragment is handed out, so a frame dropped
//! while waiting leaves no gap; a frame that has started always finishes.
//! `LINK_HELLO` ([`Uplink::hello`]) and `PROBE` ([`Uplink::poll`]) are never
//! paced.
//!
//! # Drops
//!
//! A waiting frame older than `min(latency / 4, 500 ms)` (from when it was
//! queued) is dropped ([`Uplink::poll_dropped`]). A video frame takes every
//! waiting video frame up to the next waiting keyframe with it; with none
//! waiting, delta frames queued later are dropped too until a keyframe is
//! queued ([`DroppedFrame::needs_keyframe`]). Audio and config frames are
//! dropped one by one.
//!
//! # Stall reactions (SWIRL-208 spike, off by default)
//!
//! [`StallConfig`] holds candidate reactions to an uplink stall (a link
//! that stops delivering while the phone keeps sending, seen in a
//! field test). Every option is off by default, and with the default the
//! uplink behaves exactly as without it. They are compared in
//! `crates/ingest/tests/stall.rs`; see [`StallConfig`] for each one.

use std::collections::{BTreeMap, VecDeque};

use protocol::reliability::RttEstimator;
use protocol::{
    Body, CMD_GONE, CMD_LATENCY_RESET, CMD_PRIVACY, CMD_SESSION_END, ClientVersion, ConfigError,
    Control, FragmentError, FrameInfo, FrameType, LinkHello, LinkKind, MAX_DATAGRAM,
    MAX_FRAME_SIZE, MediaHeader, MediaPacket, Nack, OpenError, Packet, PacketType, PrivacyCmd,
    Probe, ReliabilityConfig, Role, SealError, Sealer, Sender, SenderStats, SessionKeys,
    fragment_with_size,
};
use zeroize::Zeroizing;

use crate::flight::{Flight, RateWindow};
use crate::links::{
    Auto, DEFAULT_LINK_TIMEOUT_US, LinkSet, LinkStats, LinkView, MAX_LINKS, PacketClass, Scheduler,
    Shares, VIDEO_WINDOW_US, WhenAlone,
};
use crate::pacer::{Pacer, PacingConfig};
use crate::power::PowerConfig;

mod blocked;
mod fec_tx;
mod gauges;
mod link_ctl;
mod public_types;
mod queue;
mod receive;
mod send_path;
mod stall_ctl;
mod standby;

use public_types::StallSource;
pub use public_types::{
    CLIENT_VERSION, DropReason, DroppedFrame, FrameMark, Incoming, Outgoing, RxInfo, StallConfig,
    UplinkError, UplinkStats, priority,
};

/// [`Uplink::add_link`] refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum LinkError {
    #[error("link {0} exists already")]
    Exists(u8),
    #[error("at most {MAX_LINKS} links")]
    TooMany,
}

/// Per-link probe ids have the top bit set; the reliability sender's own
/// probes count up from 0 and never get there (2^31 probes at 4 per second
/// are 17 years).
const LINK_PROBE_BIT: u32 = 0x8000_0000;
/// Outstanding probes remembered per link and for the session probes.
const MAX_PROBES: usize = 16;
/// The recent loss counts are halved this often.
const LOSS_DECAY_US: u64 = 1_000_000;

/// One link of the uplink (see [`crate::links`]).
#[derive(Debug)]
struct Link {
    id: u8,
    kind: LinkKind,
    rtt: RttEstimator,
    last_rx_us: Option<u64>,
    /// The last round trip over this link: a reply to a probe sent on it.
    last_rt_us: Option<u64>,
    /// Probes of this link's own prober: `(probe_id, send_ts)`.
    probes: VecDeque<(u32, u64)>,
    next_probe_us: u64,
    stats: LinkStats,
    /// Recent originals sent on this link alone (not copied on another
    /// link) and of them NACKed (halved every second): the link's loss.
    /// A packet with copies on several links is only NACKed when every
    /// copy is lost, so it says nothing about one link (SWIRL-36).
    sent_w: u64,
    lost_w: u64,
    /// When the last `FEEDBACK` with an entry for this link came.
    ingest_at_us: Option<u64>,
    /// Originals sent on this link alone that were NACKed (SWIRL-37).
    nacked_alone: u64,
    /// Send time of the newest of this link's own probes that was
    /// answered.
    answered_ts: Option<u64>,
    /// Video original bytes sealed for this link (SWIRL-37).
    video_w: RateWindow,
}

impl Link {
    fn new(id: u8, kind: LinkKind, initial_rtt_us: u64) -> Self {
        Self {
            id,
            kind,
            rtt: RttEstimator::new(initial_rtt_us),
            last_rx_us: None,
            last_rt_us: None,
            probes: VecDeque::new(),
            next_probe_us: 0,
            stats: LinkStats::new(id, kind),
            sent_w: 0,
            lost_w: 0,
            ingest_at_us: None,
            nacked_alone: 0,
            answered_ts: None,
            video_w: RateWindow::default(),
        }
    }

    /// The RTT now ([`LinkView::rtt_now_us`]).
    fn rtt_now_us(&self, now_us: u64) -> Option<u64> {
        let latest = self.rtt.latest_us()?;
        let waiting = self
            .probes
            .iter()
            .filter(|&&(_, ts)| self.answered_ts.is_none_or(|a| ts > a))
            .map(|&(_, ts)| now_us.saturating_sub(ts))
            .max()
            .unwrap_or(0);
        Some(latest.max(waiting))
    }

    fn loss_permille(&self) -> u32 {
        (self.lost_w * 1000 / self.sent_w.max(1)).min(1000) as u32
    }
}

/// A queued frame that has not started sending.
#[derive(Debug)]
struct Waiting {
    feed_id: u8,
    frame_type: FrameType,
    capture_ts: u64,
    data: Vec<u8>,
    queued_us: u64,
    frags: u64,
    /// Media bytes per fragment: smaller while FEC protects video.
    frag_size: usize,
}

/// The frame whose fragments are going out.
#[derive(Debug)]
struct InFlight {
    info: FrameInfo,
    data: Vec<u8>,
    first_seq: u32,
    frag_count: u16,
    next: u16,
    frame_index: u64,
    queued_us: u64,
    frag_size: usize,
}

impl InFlight {
    /// Fragment `self.next`, exactly as [`fragment_with_size`] cuts it.
    fn packet(&self) -> MediaPacket<'_> {
        self.packet_at(self.next)
    }

    /// Fragment `next` of the frame.
    fn packet_at(&self, next: u16) -> MediaPacket<'_> {
        let i = usize::from(next);
        let start = i * self.frag_size;
        let end = (start + self.frag_size).min(self.data.len());
        MediaPacket {
            header: MediaHeader {
                pts_offset: 0,
                seq: self.first_seq.wrapping_add(u32::from(next)),
                feed_id: self.info.feed_id,
                capture_ts: self.info.capture_ts,
                frame_type: self.info.frame_type,
                priority: self.info.priority,
                frame_seq: self.info.frame_seq,
                frag_index: next,
                frag_count: self.frag_count,
            },
            payload: &self.data[start..end],
        }
    }

    /// The [`FrameMark`] of fragment `self.next`.
    fn mark(&self) -> FrameMark {
        FrameMark {
            frame_type: self.info.frame_type,
            capture_ts: self.info.capture_ts,
            frame_seq: self.info.frame_seq,
            first_seq: self.first_seq,
            frag_count: self.frag_count,
            first: self.next == 0,
            last: self.next + 1 >= self.frag_count,
            queued_us: self.queued_us,
            len: self.data.len(),
        }
    }
}

/// See the module docs.
#[derive(Debug)]
pub struct Uplink {
    session_id: u64,
    /// Fixed slots (a [`LinkSet`] holds slot bits), the first link in 0.
    links: Vec<Option<Link>>,
    scheduler: Box<dyn Scheduler>,
    /// Per-link limits and what happens when the other links are gone
    /// (SWIRL-37): kept for [`Auto`] when the scheduler is made again.
    limits: Vec<(u8, u8)>,
    when_alone: WhenAlone,
    /// Built for each scheduling decision (reused).
    views: Vec<LinkView>,
    link_timeout_us: u64,
    idle_timeout_us: u64,
    next_link_probe_id: u32,
    /// The reliability sender's probes: `(probe_id, send_ts, slot, link_id)`,
    /// so a reply is an RTT sample of the link it went on too.
    session_probes: VecDeque<(u32, u64, u8, u8)>,
    /// Slots each original went on: NACK attribution, per-link flight and
    /// delivered rate (SWIRL-36).
    flight: Flight,
    video_originals: u64,
    next_loss_decay_us: u64,
    /// Further copies of the packet just handed out.
    ready: VecDeque<Outgoing>,
    client_version: ClientVersion,
    sealer: Sealer,
    opener: protocol::Opener,
    sender: Sender,
    /// First media seq of the session, announced in `LINK_HELLO`.
    first_seq: u32,
    next_seq: u32,
    next_frame_seq: BTreeMap<u8, u32>,
    stats: UplinkStats,
    pacer: Pacer,
    /// Age limit for waiting frames.
    max_wait_us: u64,
    waiting: VecDeque<Waiting>,
    current: Option<InFlight>,
    /// Fragments of the waiting frames plus the rest of the one in flight.
    waiting_packets: u64,
    /// Retransmits queued in the reliability sender and not sent yet: an
    /// upper bound (stale ones it skips are not subtracted), 0 once its
    /// queue is found empty.
    resend_est: u64,
    /// Largest `resend_est` since the retransmit queue was last empty: the
    /// size of the repair burst, so its tail counts as burst too.
    resend_peak: u64,
    /// `retransmit.retransmitted` last seen, to count newly queued resends.
    resend_seen: u64,
    /// Drop delta frames at `queue_frame` until a keyframe is queued.
    video_gate: bool,
    dropped: VecDeque<DroppedFrame>,
    /// `PROBE` replies and requests waiting to be sealed (never paced),
    /// with the slot they go on (`None`: the primary link).
    control: VecDeque<(Body<'static>, Option<u8>)>,
    /// `CMD_GONE` seqs of the NACKs since the last poll (SWIRL-284) and
    /// the slot the newest came in on.
    gone: Option<(Nack, Option<u8>)>,
    /// SWIRL-208 candidates; the rest of these fields are only used when
    /// an option is on.
    stall: StallConfig,
    /// In the stall state, and what started it.
    stalled: Option<StallSource>,
    /// B: last `ACK` progress, or the first send after everything sent
    /// was ACKed.
    progress_ref_us: Option<u64>,
    /// B: one past the highest original sent and the highest seq an `ACK`
    /// covered (cumulative or selective), as offsets from `first_seq`.
    sent_high: u64,
    ack_high: u64,
    /// C: the ingest's last report per slot: no `DATA` on that link.
    ingest_no_data: [bool; MAX_LINKS],
    /// The video link at the last stall check.
    stall_slot: Option<u8>,
    /// The link the last video original went on.
    video_slot: Option<u8>,
    /// A keyframe is needed and no dropped frame said so.
    keyframe_wanted: bool,
    /// E: media rate for the cap, kbit/s.
    media_rate_kbps: u32,
    /// E: un-ACKed originals per slot: `(seq offset from first_seq,
    /// payload bytes, capture_ts)`, in seq order.
    inflight: Vec<VecDeque<(u64, u64, u64)>>,
    inflight_bytes: [u64; MAX_LINKS],
    /// E: the video link at the last cap check.
    cap_slot: usize,
    /// The last authentic datagram received ([`Self::last_rx`]).
    last_rx: Option<RxInfo>,
    /// FEC (§4.5): the ingest's last `fec_parity_pct`, the repairs and
    /// audio copies waiting to go.
    fec: fec_tx::FecTx,
    /// The ingest's current delay budget from its last `FEEDBACK` that had
    /// one (auto-grow, SWIRL-391).
    ingest_latency_ms: Option<u16>,
    /// Power test switches (SWIRL-476).
    power: PowerConfig,
    /// Silent standby state (SWIRL-477, `standby.rs`).
    standby: standby::Standby,
    /// Links whose socket takes nothing now, and whether that makes `DATA`
    /// wait since the last [`Self::poll_send`] (`blocked.rs`).
    blocked: LinkSet,
    held: bool,
}

impl Uplink {
    /// Derives the phone keys from the session secret. The caller drops
    /// its copy of the secret after this; it is never needed again (and a
    /// second `Uplink` for the same secret would reuse nonces). Pacing is
    /// on with the defaults ([`Self::set_pacing`]).
    pub fn new(
        session_id: u64,
        secret: &[u8; 32],
        link_id: u8,
        link_kind: LinkKind,
        config: ReliabilityConfig,
    ) -> Result<Self, ConfigError> {
        let keys = SessionKeys::derive(secret, session_id, Role::Phone);
        let pacing = PacingConfig::default();
        let mut links: Vec<Option<Link>> = (0..MAX_LINKS).map(|_| None).collect();
        links[0] = Some(Link::new(link_id, link_kind, config.initial_rtt_us));
        Ok(Self {
            session_id,
            links,
            scheduler: Box::new(Auto::new(&[], WhenAlone::default(), config.latency_us)),
            limits: Vec::new(),
            when_alone: WhenAlone::default(),
            views: Vec::with_capacity(MAX_LINKS),
            link_timeout_us: DEFAULT_LINK_TIMEOUT_US,
            idle_timeout_us: 3_000_000,
            next_link_probe_id: LINK_PROBE_BIT,
            session_probes: VecDeque::new(),
            flight: Flight::default(),
            video_originals: 0,
            next_loss_decay_us: 0,
            ready: VecDeque::new(),
            client_version: CLIENT_VERSION,
            sealer: keys.sealer,
            opener: keys.opener,
            sender: Sender::new(config)?,
            first_seq: 0,
            next_seq: 0,
            next_frame_seq: BTreeMap::new(),
            stats: UplinkStats::default(),
            pacer: Pacer::new(pacing),
            max_wait_us: pacing.max_wait_for(config.latency_us),
            waiting: VecDeque::new(),
            current: None,
            waiting_packets: 0,
            resend_est: 0,
            resend_peak: 0,
            resend_seen: 0,
            video_gate: false,
            dropped: VecDeque::new(),
            control: VecDeque::new(),
            gone: None,
            stall: StallConfig::default(),
            stalled: None,
            progress_ref_us: None,
            sent_high: 0,
            ack_high: 0,
            ingest_no_data: [false; MAX_LINKS],
            stall_slot: None,
            video_slot: None,
            keyframe_wanted: false,
            media_rate_kbps: 0,
            inflight: (0..MAX_LINKS).map(|_| VecDeque::new()).collect(),
            inflight_bytes: [0; MAX_LINKS],
            cap_slot: 0,
            last_rx: None,
            fec: fec_tx::FecTx::default(),
            ingest_latency_ms: None,
            power: PowerConfig::default(),
            standby: standby::Standby::default(),
            blocked: LinkSet::default(),
            held: false,
        })
    }
}

#[cfg(test)]
mod tests;
