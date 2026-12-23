//! Several links in one session (SWIRL-201, architecture §4.1, §4.6),
//! sans-IO: the per-link numbers the [`crate::Uplink`] keeps and the
//! scheduler seam that decides which link(s) each packet goes on.
//!
//! # Links
//!
//! A link is one network path (Wi-Fi, a SIM, …) with its own `link_id` in
//! every clear header. The [`crate::Uplink`] keeps, per link: its RTT
//! (from the replies to the probes sent on it), when it last proved
//! working, and how many of the originals it carried were NACKed (its
//! loss).
//!
//! With two or more links, only a **round trip over the link** proves it
//! working: a reply to a probe sent on it (its own probes, every 100 ms,
//! from the moment the session has a second link; or the session's probes,
//! which go on the primary link), whichever socket the reply comes in on.
//! Packets the ingest sends on its own (its probe requests, `ACK`, `NACK`,
//! `FEEDBACK`) do not count: they may answer another link's traffic and
//! only show that the way back works, so a link whose uplink is dead but
//! whose downlink still delivers would otherwise stay alive and lose all
//! its video. With one link any authentic datagram counts, as before.
//!
//! A link is **alive** when it proved working within the link timeout
//! (default 300 ms); the link that proved working most recently also stays
//! alive up to the session's idle timeout (default 3 s). A link just added
//! is not alive (so gets no video) until its first round trip.
//!
//! # Scheduler
//!
//! A [`Scheduler`] routes each `DATA` packet (original or retransmit) to a
//! set of links from their [`LinkView`]s. Every link in the set gets its own
//! sealed copy with its own `tx_counter` (§4.3). The policies:
//! [`Auto`] (SWIRL-37, the default: the automatic split by each link's
//! free room, with per-link limits; with one link it is [`Failover`]),
//! [`Failover`] (SWIRL-201: the video on the best alive link) and
//! [`Shares`] (SWIRL-212, debug: the video split by shares the user sets
//! per link).

use std::fmt;

use protocol::{FrameType, LinkKind};

mod auto_impl;
mod failover_impl;
mod link_stats_impl;
mod shares_impl;

/// Most links one session can have at once.
pub const MAX_LINKS: usize = 8;
/// A link without a round trip for this long is dead while another link
/// is alive.
pub const DEFAULT_LINK_TIMEOUT_US: u64 = 300_000;
/// Probe interval of the per-link probes (only with two or more links).
pub const LINK_PROBE_INTERVAL_US: u64 = 100_000;

/// A set of link slots (bit `i` = slot `i` of the uplink).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LinkSet(pub u8);

impl LinkSet {
    pub fn one(slot: u8) -> Self {
        Self(1 << slot)
    }
    pub fn contains(self, slot: u8) -> bool {
        self.0 & (1 << slot) != 0
    }
    pub fn insert(&mut self, slot: u8) {
        self.0 |= 1 << slot;
    }
    pub fn remove(&mut self, slot: u8) {
        self.0 &= !(1 << slot);
    }
    pub fn is_empty(self) -> bool {
        self.0 == 0
    }
    pub fn len(self) -> usize {
        self.0.count_ones() as usize
    }
    /// Slots in ascending order.
    pub fn iter(self) -> impl Iterator<Item = u8> {
        (0..MAX_LINKS as u8).filter(move |&s| self.contains(s))
    }
}

/// What a packet is, for the scheduler.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PacketClass {
    /// First send of a `DATA` packet of a frame of this type.
    Original(FrameType),
    /// A NACK retransmit or tail-loss probe.
    Retransmit,
}

/// One link as the scheduler sees it, with its per-link estimates
/// (SWIRL-36, architecture §4.6 "Per-link estimation").
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LinkView {
    /// Position in the uplink (what [`LinkSet`] holds).
    pub slot: u8,
    pub link_id: u8,
    pub kind: LinkKind,
    pub alive: bool,
    /// Smoothed RTT of this link; `None` before its first sample.
    pub srtt_us: Option<u64>,
    /// RTT variation of this link (RFC 6298 `rttvar`: smoothed absolute
    /// difference from `srtt`, gain 1/4); `None` before its first sample.
    pub rttvar_us: Option<u64>,
    /// Recent share of this link's originals that were NACKed, 0.1 %:
    /// originals sent on this link alone (a packet copied on several links
    /// is only NACKed when every copy is lost), counts halved every
    /// second.
    pub loss_permille: u32,
    /// Originals sent on this link that no `ACK` covered yet and that are
    /// not given up: datagrams and bytes ([`crate::flight`]).
    pub inflight_packets: u64,
    pub inflight_bytes: u64,
    /// Bytes of this link's originals the ingest ACKed, per second over
    /// the last 500 ms of `ACK`s, kbit/s ([`crate::flight`]).
    pub delivered_kbps: u32,
    /// The ingest's view of this link from its last `FEEDBACK` (0 if none):
    /// RTT, receive rate, loss (the session's, 0.01 %), and how long ago
    /// that `FEEDBACK` came (`u64::MAX`: never).
    pub ingest_rtt_us: u32,
    pub ingest_recv_kbps: u32,
    pub ingest_loss_permyriad: u16,
    pub ingest_age_us: u64,
    // SWIRL-37 (what [`Auto`] reads besides the above).
    /// The latest RTT sample of this link; `None` before the first.
    pub rtt_latest_us: Option<u64>,
    /// The RTT now, as far as it is known: the latest sample, or longer if
    /// a probe sent on this link after the last answered one has waited
    /// longer than that (a lower bound of the RTT of a growing queue or a
    /// stalled link, known before its reply comes). `None` before the
    /// first sample.
    pub rtt_now_us: Option<u64>,
    /// Originals sent on this link alone that were NACKed, since the link
    /// was added (first NACK only; see [`Self::loss_permille`]).
    pub nacked_alone: u64,
    /// Datagram bytes of video originals (key and delta, copies included)
    /// sealed for this link in the last [`VIDEO_WINDOW_US`].
    pub video_bytes: u64,
}

/// Window of [`LinkView::video_bytes`] (the per-link limit is measured over
/// it).
pub const VIDEO_WINDOW_US: u64 = 1_000_000;

/// What happens to a per-link limit when the other links are gone
/// ([`Auto`], SWIRL-37). One setting for the session. The `u8` values are
/// the JNI codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(u8)]
pub enum WhenAlone {
    /// When the alive links cannot carry the stream within their limits
    /// (their limits add up to less than 100 %, or the unlimited ones have
    /// been congested for a while), the limits are lifted: a limited link
    /// may carry everything. They apply again once that is over.
    #[default]
    UseFully = 0,
    /// The limits stay hard: when the alive links' limits add up to less
    /// than 100 %, the encoder is capped to that share of the session's
    /// maximum bitrate ([`Scheduler::rate_cap_permille`]; the floor still
    /// applies).
    KeepLimit = 1,
}

impl WhenAlone {
    /// From the JNI code (`None` for an unknown one).
    pub fn from_code(code: u8) -> Option<Self> {
        match code {
            0 => Some(Self::UseFully),
            1 => Some(Self::KeepLimit),
            _ => None,
        }
    }
}

/// How a link stands to its limit ([`LinkStats::limit_state`]). The `u8`
/// values are the JNI codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(u8)]
pub enum LimitState {
    /// No limit, or below it.
    #[default]
    Free = 0,
    /// The limit kept video off this link within the last second (it
    /// would have had room for more).
    Held = 1,
    /// [`WhenAlone::UseFully`]: the limits are lifted now, this link may
    /// carry more than its limit.
    Over = 2,
    /// [`WhenAlone::KeepLimit`]: the alive links' limits add up to less
    /// than 100 %; the encoder is capped to fit them.
    Capped = 3,
}

/// Decides per outgoing `DATA` packet which link(s) it goes on.
pub trait Scheduler: fmt::Debug + Send {
    /// The links for one packet. `links` is never empty; the result should
    /// be a non-empty subset of their slots (the uplink falls back to the
    /// primary link otherwise).
    fn route(&mut self, class: PacketClass, links: &[LinkView], now_us: u64) -> LinkSet;
    /// The link that carries the video now: the session's own probes go
    /// there. `None` only when `links` is empty.
    fn primary(&mut self, links: &[LinkView], now_us: u64) -> Option<u8>;
    /// The highest video bitrate the links may carry, as a share of the
    /// session's maximum bitrate in 0.1 % (`None`: no cap). Only
    /// [`Auto`] with [`WhenAlone::KeepLimit`] caps.
    fn rate_cap_permille(&mut self, _links: &[LinkView], _now_us: u64) -> Option<u32> {
        None
    }
    /// How `link_id` stands to its limit.
    fn limit_state(&self, _link_id: u8, _now_us: u64) -> LimitState {
        LimitState::Free
    }
    /// New per-link limits (only [`Auto`] uses them).
    fn set_link_limits(&mut self, _limits: &[(u8, u8)], _when_alone: WhenAlone) {}
}

/// The first policy (SWIRL-201):
///
/// - video originals (key and delta) on one link, the best alive one: the
///   lowest smoothed RTT, raised by its loss (`srtt × (1 + 4 × loss)`, loss
///   capped at 25 %). A measured link beats an unmeasured one.
/// - Hysteresis: the video stays on its link until another is better by
///   [`Self::margin_permille`] of its cost and at least
///   [`Self::margin_us`], and moves at most once per [`Self::hold_us`];
///   when its link is no longer alive it moves at once. A choice made
///   before any RTT sample is not held.
/// - audio, config, audio config originals and every retransmit on every
///   alive link (one sealed copy each).
/// - With no link alive (no answer yet, or the whole session idle), the
///   candidates are all links.
#[derive(Debug, Clone)]
pub struct Failover {
    /// `(slot, link_id)` of the video link.
    current: Option<(u8, u8)>,
    /// When the video last moved to a measured link.
    switched_us: Option<u64>,
    pub margin_permille: u64,
    pub margin_us: u64,
    pub hold_us: u64,
}

/// Cost of a link for the video: `None` before its first RTT sample.
fn cost(v: &LinkView) -> Option<u64> {
    v.srtt_us
        .map(|s| s.saturating_mul(1000 + 4 * u64::from(v.loss_permille.min(250))) / 1000)
}

/// The alive links, or every link when none is alive.
fn candidates(links: &[LinkView]) -> LinkSet {
    let mut alive = LinkSet::default();
    let mut all = LinkSet::default();
    for v in links {
        all.insert(v.slot);
        if v.alive {
            alive.insert(v.slot);
        }
    }
    if alive.is_empty() { all } else { alive }
}

/// Highest share of one link ([`Shares`]); only the ratio counts.
pub const MAX_SHARE: u8 = 100;

/// The second policy, manual link shares (SWIRL-212): the user sets a share
/// per `link_id` (0..=[`MAX_SHARE`]; only the ratio counts, 90/10 is 9/1)
/// and the video is split per packet by them.
///
/// - Video originals (key and delta) go on **exactly one link each**,
///   chosen by smooth weighted round robin over the *eligible* links:
///   alive, with a share above 0. For every packet each eligible link's
///   credit grows by its share; the link with the most credit (ties: the
///   lower slot) takes the packet and gives back the sum of the shares.
///   Deterministic: in every run of `sum of shares` packets each link gets
///   exactly its share, and at any point each link is within one packet of
///   its part of the packets so far.
/// - **Counted per packet, not per byte.** Video fragments are full
///   datagrams except the last one of each frame (§4.4), so the byte split
///   differs from the packet split by at most one partial fragment per
///   frame: a few percent at streaming rates (6 Mbit/s at 30 fps is about
///   22 fragments per frame), more only at very low rates, where the
///   links are far from full anyway. The scheduler sees no sizes
///   ([`Scheduler::route`] takes none), and a packet count keeps the split
///   and its tests exact.
/// - **The eligible set changes** (a link dies or comes back, a link is
///   added or removed): every credit starts at 0 again. A dead link's share
///   goes to the other eligible links from the next packet on (the ratio is
///   renormalised over them); a link that comes back gets its share from
///   then on, with no burst to catch up on what it missed.
/// - **Share 0, or no share set for the id: no video** (standby). With no
///   eligible link the video follows the inner [`Failover`] (best alive
///   link), so the shares can never black out the stream.
/// - Audio, config and audio config originals and **every retransmit**: on
///   every alive link, as with [`Failover`] (it decides them).
/// - [`Scheduler::primary`] (where the session's own probes go, the
///   `primary` flag of [`LinkStats`]): the eligible link with the largest
///   share. Among equal largest shares the inner [`Failover`] picks with
///   its cost and hysteresis (lowest `srtt × (1 + 4 × loss)`, measured
///   before unmeasured, then the lower slot; it moves only to a clearly
///   better link and at most once per 2 s, at once when its link is no
///   longer one of them), so it never flaps per packet. With no eligible
///   link: [`Failover`]'s primary.
/// - Shares are kept per `link_id`, not per slot: a link added later gets
///   the share set for its id.
///
/// The split ignores capacity: a link with too large a share for what it
/// can carry builds a queue, and the ingest's bitrate control (which reads
/// the largest queue of the links that carry video, §4.7) cuts the whole
/// stream until that link copes. SWIRL-37's automatic split uses the share
/// as a weight on a per-link capacity estimate (SWIRL-36) instead.
#[derive(Debug, Clone)]
pub struct Shares {
    /// Share per link id; 0: none.
    shares: [u8; 256],
    /// Smooth weighted round robin credit per slot.
    credit: [i64; MAX_LINKS],
    /// The eligible `(link_id, share)` per slot the credits were built for.
    eligible: [Option<(u8, u8)>; MAX_LINKS],
    failover: Failover,
}

/// Starting values of [`Auto`] (SWIRL-37). Untuned: chosen from the
/// two-link simulation (`crates/ingest/tests/links_sim.rs`), not from
/// phone runs.
pub mod auto {
    /// A full `DATA` datagram on the wire.
    pub const DATAGRAM: u64 = protocol::MAX_DATAGRAM as u64;
    /// Allowance of a link the scheduler knows nothing about yet.
    pub const WIN_INIT: u64 = 64 * 1024;
    /// The allowance never goes below this (8 datagrams).
    pub const WIN_MIN: u64 = 8 * DATAGRAM;
    /// The allowance is at most what the link delivered in this long
    /// (its `ACK`-based delivered rate), and at least [`WIN_INIT`]: a link
    /// cannot keep a large allowance it never proved.
    pub const WIN_CAP_US: u64 = 500_000;
    /// Growth: at most once per this, by an eighth (at least two
    /// datagrams), only while the link uses three quarters of its
    /// allowance and is calm.
    pub const GROW_INTERVAL_US: u64 = 50_000;
    /// Queue (RTT now above the link's own low baseline) that counts as
    /// congestion: the larger of this and half the baseline. Growth only
    /// below half of it (hysteresis).
    pub const QUEUE_HIGH_MIN_US: u64 = 30_000;
    /// The baseline is the lowest RTT sample of the last 5–10 s (two
    /// buckets of this).
    pub const BASE_BUCKET_US: u64 = 5_000_000;
    /// A link whose RTT now is this much above the best alive link's
    /// baseline counts as congested too: its video would arrive after the
    /// receiver's reorder window (latency / 8, 250 ms at a 2 s budget).
    pub const SLOW_MARGIN_US: u64 = 150_000;
    /// New NACKs of a link's own originals count as congestion only while
    /// its recent loss is at least this (0.1 %): sparse random loss alone
    /// does not move the video.
    pub const LOSS_REACT_PERMILLE: u32 = 10;
    /// A cut halves the allowance, at most once per the larger of this and
    /// the link's baseline RTT.
    pub const CUT_MIN_INTERVAL_US: u64 = 50_000;
    /// A congested link is calm again after this long without a
    /// congestion signal.
    pub const CALM_US: u64 = 500_000;
    /// [`super::WhenAlone::UseFully`]: an unlimited link congested this
    /// long without a calm moment "cannot carry the stream".
    pub const UNABLE_US: u64 = 1_000_000;
    /// The state is updated at most this often.
    pub const UPDATE_US: u64 = 10_000;
    /// [`super::LimitState::Held`] is shown this long after the limit
    /// last kept video off a link.
    pub const HELD_SHOW_US: u64 = 1_000_000;
    /// Keyframe copies stay on this long after the NACK-rounds condition
    /// turned false (SWIRL-283).
    pub const KEY_GATE_HOLD_US: u64 = 5_000_000;
}

/// Lowest of a series over the last one to two buckets.
#[derive(Debug, Clone, Copy, Default)]
struct RollingMin {
    cur: Option<u64>,
    prev: Option<u64>,
    bucket_start: u64,
}

/// [`Auto`]'s state of one link.
#[derive(Debug, Clone, Copy)]
struct AutoLink {
    id: u8,
    /// Allowance: bytes that may be in flight on the link.
    win: u64,
    base: RollingMin,
    last_update_us: u64,
    nacked_seen: u64,
    last_cut_us: Option<u64>,
    last_grow_us: u64,
    /// The last congestion signal, and since when the link is congested
    /// (`None`: calm).
    last_bad_us: Option<u64>,
    congested_since: Option<u64>,
    /// The last time the limit kept video off this link.
    held_us: Option<u64>,
    /// The last update found the link too slow ([`auto::SLOW_MARGIN_US`]).
    slow: bool,
    /// Bytes the scheduler had to put elsewhere or beyond the allowance
    /// while this link was calm and full, since the last update.
    overflow: u64,
}

/// The automatic split (SWIRL-37, architecture §4.6), the default with two
/// or more links. With one link it is exactly [`Failover`].
///
/// - **Allowance per link**: bytes that may be in flight on it. It grows
///   (by an eighth, at most every 50 ms, while the link uses three quarters
///   of it; and by what had to go beyond it while it was full) up to what
///   the link delivered in 500 ms, only while calm; and halves (at most once
///   per baseline RTT, at least 50 ms apart) on a congestion signal: its
///   RTT now above its own baseline (lowest sample of the last 5–10 s) by
///   more than the larger of 30 ms and half the baseline; its RTT now
///   150 ms above the best alive link's baseline; or new NACKs of its own
///   originals while its recent loss is 1 % or more. Congested until
///   500 ms without a signal; it grows again only below half the queue
///   threshold ([`auto`] has the values).
/// - **Video originals** (key and delta) go on one link each, among the
///   alive links that may take video (their limit, below): a calm link
///   with the most free room (allowance − in flight); else a calm link
///   below twice its allowance (lowest in flight / allowance); else a
///   congested link, not too slow, with the most room; else the lowest in
///   flight / allowance, too-slow links last (`Self::choose`). Never held
///   back.
/// - **Keyframes** also get a copy on the best other link (lowest
///   [`Failover`] cost among the calm alive links that may take video and
///   have free room; a fragment gets no copy when there is none), only
///   while the NACK-rounds gate is on (SWIRL-283, §4.6): fewer than 4
///   NACK rounds fit the latency budget,
///   `budget − 2·reorder − rtt/2 < 4·(1.25·rtt + reorder)` with `rtt` the
///   highest alive-link srtt and `reorder = min(250 ms, budget / 8)`. On
///   at once; off once the condition has been false for 5 s; off while
///   no alive link has an RTT sample.
/// - **Audio, config and audio config**: copies on the two best alive
///   links that may carry DATA (calm before congested, then the
///   [`Failover`] cost). The share limit does not apply to them (they are
///   small, and keep audio across a failover); a 0 % limit does.
/// - **Retransmits**: one copy on the best link that may carry DATA at that
///   moment (the video rule without the limit's share check).
/// - **Per-link limit** (`(link_id, max %)`, 100 = none, the default): the
///   link's share of the video bytes over the last second stays at or
///   below it. 0 = no DATA at all (standby): no video, no keyframe, audio
///   or config copies, no retransmits; its copies go to the next best
///   link. Keep-alives, probes and control still go on it, so it stays
///   measured. When the alive links' limits add up to less than 100 %:
///   [`WhenAlone`] decides; with `UseFully` the limits are lifted, so a
///   0 % link left alone (or with only congested unlimited links) carries
///   everything, and with `KeepLimit` only 0 % links alive carry the
///   floor.
/// - [`Scheduler::primary`]: [`Failover`]'s choice (with its hysteresis)
///   among the alive links with a limit above 0.
#[derive(Debug, Clone)]
pub struct Auto {
    limits: [u8; 256],
    when_alone: WhenAlone,
    links: [Option<AutoLink>; MAX_LINKS],
    failover: Failover,
    /// From the last decision: limits lifted (`UseFully`) or capped
    /// (`KeepLimit`).
    lifted: bool,
    capped: bool,
    /// Session latency budget (the gate for keyframe copies).
    budget_us: u64,
    /// Keyframe copies on, and since when the gate condition is false.
    key_copies: bool,
    gate_false_since: Option<u64>,
}

/// Order of "best" links for copies: calm first, then the failover cost
/// (measured before unmeasured), then the slot.
type BestKey = (bool, bool, u64, u8);

/// Per-link numbers: the uplink's part ([`crate::Uplink::link_stats`])
/// and the driver's (datagrams on the socket, [`crate::Sender::link_stats`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LinkStats {
    pub link_id: u8,
    pub kind: LinkKind,
    pub alive: bool,
    /// The link carries the video now.
    pub primary: bool,
    /// Smoothed RTT, 0 before the first sample.
    pub srtt_us: u64,
    pub rtt_samples: u64,
    /// Time since the link last proved working (a round trip over it; with
    /// one link, any authentic datagram); `u64::MAX` if never.
    pub last_rx_age_us: u64,
    /// Original `DATA` copies sealed for this link (duplicates included).
    pub data_sent: u64,
    /// Of those, video (key and delta) originals.
    pub video_sent: u64,
    /// Retransmit copies sealed for this link.
    pub retransmits: u64,
    /// Originals on this link whose seq was NACKed (first NACK only).
    pub nacked: u64,
    /// Recent NACKed share of the originals sent on this link alone
    /// (counts halved every second), 0.1 %; see [`LinkView`].
    pub loss_permille: u32,
    /// Share of all video originals of the session that went on this
    /// link, 0.1 %.
    pub video_share_permille: u32,
    /// Authentic datagrams that arrived on this link's socket.
    pub received: u64,
    /// The ingest's view of this link from its last `FEEDBACK` (0 if
    /// none): RTT, loss in 0.01 %, receive rate.
    pub ingest_rtt_us: u32,
    pub ingest_loss_permyriad: u16,
    pub ingest_recv_kbps: u32,
    // SWIRL-36 (see [`LinkView`]).
    /// RTT variation, 0 before the first sample.
    pub rttvar_us: u64,
    /// Originals in flight on this link: datagrams and bytes.
    pub inflight_packets: u64,
    pub inflight_bytes: u64,
    /// Delivered rate (500 ms of `ACK`s), kbit/s.
    pub delivered_kbps: u32,
    /// Since the last `FEEDBACK` with an entry for this link; `u64::MAX`
    /// if none.
    pub ingest_age_us: u64,
    // SWIRL-37.
    /// The link's limit, % of the video bytes (100: none).
    pub limit_percent: u8,
    /// How the link stands to its limit.
    pub limit_state: LimitState,
    // Driver part (0 from the uplink alone).
    /// Datagrams the socket accepted.
    pub datagrams_sent: u64,
    pub bytes_sent: u64,
    pub send_errors: u64,
    pub rebinds: u64,
    // SWIRL-476 (power breakdown); uplink part.
    /// This link's own `PROBE` requests (two or more links).
    pub probes_sent: u64,
    /// The session's `PROBE` requests (keep-alive and RTT, every 250 ms)
    /// that went on this link.
    pub keepalives_sent: u64,
    /// Audio copies sealed for this link: the copy of an audio packet
    /// whose original went on another link, and FEC's copy 30 ms later.
    pub audio_copies: u64,
    /// `FEC_REPAIR` packets sealed for this link.
    pub fec_repairs: u64,
    // Driver part.
    /// `sendmmsg`/`sendto` calls on this link's sockets.
    pub send_syscalls: u64,
    /// Returns of the receive thread from `recv_from` (datagrams, read
    /// timeouts every 100 ms, errors), over all its sockets.
    pub rx_wakes: u64,
    /// Datagrams the receive thread got, before any check.
    pub rx_datagrams: u64,
}

#[cfg(test)]
mod tests;
