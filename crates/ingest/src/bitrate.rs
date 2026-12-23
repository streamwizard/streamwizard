//! Server-driven bitrate control (architecture §4.7; SWIRL-44 spike,
//! built in SWIRL-38). Sans-IO: time comes in as µs on the session's own
//! clock, nothing here blocks or spawns.
//!
//! One [`BitrateControl`] per session: an [`Estimator`] fed with every
//! authentic `DATA` packet as it arrives, the queue-delay [`Controller`]
//! ("candidate D" of the spike) on top of it, and an [`Emitter`] that
//! decides when a `FEEDBACK` with the target goes out. The phone applies
//! the target to its video encoder.
//!
//! Signals (all from `DATA` as it arrives, no wire change):
//!
//! - **Excess delay** of an original packet: `arrival − capture_ts −
//!   base`, where `base` is the smallest `arrival − capture_ts` over the
//!   last 30 s (clock difference plus the fastest path). The phone sends a
//!   frame as one burst at capture time (no pacer yet), so `capture_ts` is
//!   the send time.
//! - **Queue delay** `q`: the minimum excess delay over the last 100 ms
//!   (the min-filtered one-way delay of LEDBAT, RFC 6817, and BBR's
//!   min-RTT filter), minus the backlog the newest keyframe's extra bytes
//!   still explain (but never below the queue the keyframe found), minus
//!   the step of a path stall (an arrival gap of 80 ms or more) for 400 ms
//!   after it. Audio that arrives 100 ms or more after the newest video
//!   counts at most the queue when that video arrived (SWIRL-345: the phone
//!   holds audio up to 200 ms waiting for video, so a camera flip's video
//!   gap read as a 200 ms queue; a queue that stood before the video
//!   stopped stays seen). Before any video, and after an outage until
//!   the first video, audio is no queue sample.
//! - **Receive rate**: datagram bytes (originals and retransmits) per
//!   arrival time over 200 ms and 500 ms. While a queue stands it is the
//!   bottleneck rate: the anchor for a cut (GCC's decrease to a share of
//!   the receive rate, draft-ietf-rmcat-gcc-02 §5.5 and Carlucci et al.,
//!   MMSys 2016; BBR's delivery rate, Cardwell et al., ACM Queue 2016).
//! - **Burst dispersion**: bytes after the first packet of a frame burst ÷
//!   the time between its first and last arrival, a lower bound on the
//!   capacity (packet-pair / packet-train dispersion, Keshav, SIGCOMM
//!   1991). Only used to grow faster ([`Tuning::dispersion_ramp`]). A
//!   pacer on the phone (SWIRL-135) changes what it measures: a paced
//!   frame shows the pacer's rate, not the link's; see §4.7.
//! - **Loss**: originals missing at first sight (a `seq` gap) per seq
//!   expected, over 1 s. Counts only together with a queue. With several
//!   links a missing seq is only lost once every link passed it (SWIRL-36,
//!   [`Estimator`]): the video split over links of different delay is
//!   reordered, not lost.
//!
//! Per link (SWIRL-36): queue, jitter, video share and attributable loss
//! ([`LinkEstimate`], the `session stats` line's `link_detail`).
//!
//! Rule ([`Controller::update`]):
//!
//! - **Congested** once `q` has been above 60 ms long and far enough
//!   that the area above 60 ms reaches 5 ms × s (SWIRL-159: a cellular
//!   uplink's delivery gaps and keyframe bursts put `q` over 60 ms for a
//!   moment many times a minute; a real overload keeps it growing), or at
//!   once when `q` is above 60 ms and rose by at least 35 ms in each
//!   100 ms half of the last 200 ms (a steady rise: a hard overload, which
//!   the area alone caught too late for a shallow queue), or loss over
//!   15 % with `q > 25 ms`: cut to `C × max(0.5, 0.85 − q / 2 s)` with
//!   `C = min(receive rate over 200 ms, over 500 ms)` (BBR's drain below
//!   the delivery rate in proportion to the queue; a cut of the rise rule
//!   drains `q` projected 600 ms ahead at its rise), then hold 600 ms.
//!   During the hold only a queue that keeps growing (twice the queue at
//!   the cut, or +150 ms) cuts again.
//! - **Grow** when `q < 25 ms` after the hold: 3 %/s within 10 % of the
//!   last cut's rate for 10 s, 40 %/s while below 70 % of the dispersion
//!   estimate, 8 %/s otherwise (GCC's multiplicative increase).
//! - **Outage** (no `DATA` for 300 ms): the target holds; for 500 ms after
//!   data returns only a queue over 300 ms cuts.
//! - Floor and ceiling ([`Limits`]); the start rate is the first target.
//!
//! SWIRL-209 candidates against the saw-tooth on weak cellular (anchor
//! floor, capacity memory, hysteresis; [`PRESETS`]) are off by default and
//! picked with `SWL_BITRATE_TUNING`.
//!
//! Rates inside are wire rates (bit/s of datagrams, audio included); the
//! target is the video encoder rate ([`wire_bps`], [`video_kbps`]).
//!
//! The constants are the spike's starting values, tuned in the simulation
//! (`crates/ingest/tests/bitrate_spike`), with the queue rule tuned for
//! cellular in SWIRL-159 on the S24's 5G recordings (open-loop replay) and
//! the spike's cellular model (§4.7). Ideas from the published sources
//! above only; no code of belacoder, srtla or IRL Pro was read.

use std::collections::VecDeque;

use protocol::FrameType;
use serde::{Deserialize, Serialize};

mod controller;
mod estimator;
mod estimator_frames;
mod session_control;
mod tuning;
mod windows;

pub use tuning::{
    CUT_LOOKAHEAD_US, DEEP_FLOOR_KBPS, Limits, PRESETS, Q_AREA_MS_S, Q_RISE_MS_S, Q_RISE_WINDOW_US,
    Tuning, preset,
};

/// Default ceiling: the streamer's maximum video bitrate (SWIRL-118 makes
/// it a per-streamer setting).
pub const DEFAULT_MAX_KBPS: u32 = 6_000;
/// Lowest video target. 1080p60 H.264 at 500 kbit/s is very soft, but a
/// soft picture beats a freeze; 500 kbit/s video is about 0.73 Mbit/s on
/// the wire with AAC at the phone's highest choice (160 kbit/s) and headers.
pub const DEFAULT_MIN_KBPS: u32 = 500;
/// First target of a session: 90 % of 6 Mbit/s after about 5.4 s on a
/// good link, and no freeze on a 2 Mbit/s link (where a 6 Mbit/s start
/// freezes 1.6 s).
pub const DEFAULT_START_KBPS: u32 = 2_500;
/// Upper bound for any configured or per-session ceiling.
pub const MAX_CEILING_KBPS: u32 = 50_000;
/// Lower bound for a configured floor.
pub const MIN_FLOOR_KBPS: u32 = 100;

/// AAC at the highest phone choice, 160 kbit/s (SWIRL-312; default 128):
/// ~463 B per frame (427 B nominal + 8 % encoder overshoot, as the old
/// 128k figure had) + 59 B of headers and tag, 46.875 frames/s.
pub const AUDIO_WIRE_BPS: f64 = 195_700.0;
/// Video datagram overhead: 59 B per ≤ 1141 B of media, plus the last
/// fragment of each frame.
pub const VIDEO_WIRE_FACTOR: f64 = 1.06;

/// Wire rate (bit/s) of video at `video_kbps` plus audio.
pub fn wire_bps(video_kbps: u32) -> f64 {
    f64::from(video_kbps) * 1000.0 * VIDEO_WIRE_FACTOR + AUDIO_WIRE_BPS
}

/// Video target (kbps) that fills `wire` bit/s, clamped to `lo..=hi`.
pub fn video_kbps(wire: f64, lo: u32, hi: u32) -> u32 {
    let v = (wire - AUDIO_WIRE_BPS) / VIDEO_WIRE_FACTOR / 1000.0;
    (v.max(0.0) as u32).clamp(lo, hi)
}

// ---------------------------------------------------------------------------
// Windows

/// Sliding minimum of `(t, value)` over a time window.
#[derive(Debug, Clone)]
pub struct SlidingMin {
    window_us: u64,
    q: VecDeque<(u64, i64)>,
}

/// Sum of `(t, value)` over a time window.
#[derive(Debug, Clone)]
pub struct WindowSum {
    window_us: u64,
    q: VecDeque<(u64, u64)>,
    sum: u64,
}

// ---------------------------------------------------------------------------
// Estimator

/// One authentic `DATA` packet as the session opened it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DataPacket {
    /// Arrival, session clock µs.
    pub arrival_us: u64,
    /// Clear-header transmit counter: a retransmit is sealed again with a
    /// higher counter than the originals sent before it (§4.5).
    pub tx_counter: u64,
    pub seq: u32,
    /// The frame's capture time, phone clock µs.
    pub capture_ts: u64,
    pub frame_seq: u32,
    pub frame_type: FrameType,
    pub frag_index: u16,
    pub frag_count: u16,
    /// Datagram size on the wire (clear header + body + tag).
    pub wire_len: usize,
}

#[derive(Debug, Clone)]
struct FrameTrack {
    frame_seq: u32,
    frame_type: FrameType,
    frag_count: u16,
    got: u16,
    /// Originals only, all in order: usable for dispersion.
    clean: bool,
    next_frag: u16,
    wire_bytes: u64,
    first_len: u64,
    first_arrival: u64,
    last_arrival: u64,
    done: bool,
}

/// Default stall gap ([`Tuning::stall_gap_us`]): an arrival gap this long
/// is a stall. The phone sends a frame every ≤ 21 ms, and at 1 Mbit/s a
/// 1200 B packet every 10 ms.
pub const STALL_GAP_US: u64 = 80_000;
/// Default queue window ([`Tuning::queue_window_us`]): the minimum excess
/// delay over this long is `q`.
pub const QUEUE_WINDOW_US: u64 = 100_000;
/// Audio arriving this long after the newest original video counts in the
/// queue at most as the session's queue when that video arrived (SWIRL-345,
/// [`Estimator::queue_cap`]). The phone's capture-order merger holds audio
/// up to 200 ms waiting for video (`CaptureOrderMerger`), so in a video
/// gap (a camera flip) every audio packet comes about 200 ms late with no
/// link queue at all. A video gap under congestion (the sender gates delta
/// frames after a drop until a keyframe) keeps the queue the video had.
/// Video comes at least every 67 ms (15 fps).
const VIDEO_GAP_US: u64 = 100_000;
const DISPERSION_WINDOW_US: u64 = 2_000_000;
/// Default outage ([`Tuning::outage_us`]): no `DATA` for this long is an
/// outage, not congestion.
pub const OUTAGE_US: u64 = 300_000;
/// The receive rate the `FEEDBACK` link stats, the keyframe allowance, the
/// growth rule and the session start use (not tunable; the cut anchor has
/// its own windows, [`Tuning::anchor_short_us`], [`Tuning::anchor_long_us`]).
const RECV_WINDOW_US: u64 = 500_000;
/// Several links: most seqs waiting to be judged lost or reordered (about
/// 6 s of a 6 Mbit/s stream).
const MAX_PENDING: usize = 4096;
/// A capture time this far from the newest one is on another timeline: the
/// offered rate starts over. Longer than any latency budget (10 s), so late
/// packets stay on theirs.
const CAPTURE_JUMP_US: u64 = 15_000_000;
/// Most packets in the offered rate's 500 ms window (about 150 Mbit/s of
/// full datagrams).
const MAX_OFFERED: usize = 8192;
/// Several links: a link that delivered no first send for this long no
/// longer holds back the loss judgement of the seqs it may carry. A stall
/// of one link shorter than this is late delivery, not loss (a cellular
/// link's 100–300 ms delivery gaps, SWIRL-159, field test).
const LINK_SILENT_US: u64 = 500_000;
/// Most copies of one packet the phone seals (one per link, its
/// `MAX_LINKS`).
const MAX_COPIES: u64 = 8;
/// Window of the per-link counts of [`LinkEstimate`].
pub const LINK_WINDOW_US: u64 = 1_000_000;

/// What the ingest measures of one link (SWIRL-36, architecture §4.6
/// "Per-link estimation"), for the `session stats` line's `link_detail`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LinkEstimate {
    pub link_id: u8,
    /// The link's queue delay now: the minimum over the queue window
    /// (100 ms) of `arrival − capture_ts` above its own 30 s minimum, µs,
    /// without the keyframe and stall corrections; `None` when nothing
    /// arrived on it in the window.
    pub queue_us: Option<i64>,
    /// Interarrival jitter of the link (RFC 3550 §6.4.1, from the first
    /// packet of each frame on it), µs.
    pub jitter_us: u64,
    /// Share of the session's video first sends (key and delta, not
    /// duplicates, not retransmits) that arrived on this link over the
    /// last second, 0.1 %.
    pub video_share_permille: u32,
    /// Lost first sends attributed to this link over the last second, of
    /// the first sends it carried (delivered plus lost), 0.01 %. A lost
    /// seq is only attributable while one link carries the video: with
    /// one link, the session's loss; with several, a lost seq counts on
    /// the only link that delivered video in the 200 ms before it was
    /// judged lost (another link's duplicated packets are never lost
    /// while a copy arrives). `None` when it cannot be attributed: the
    /// video is split over several links (`seq` is per session; per-link
    /// loss there would need a wire change), or the link carries no video.
    pub loss_permyriad: Option<u16>,
}

/// The delay baseline and queue of one link (SWIRL-202). Every link has
/// its own path delay, so each gets its own `base`; a single-link session
/// has one of these and computes exactly what it did before.
#[derive(Debug, Clone)]
struct LinkDelay {
    link_id: u8,
    /// 1 s buckets of the minimum `arrival − capture_ts` (30 buckets).
    base_buckets: VecDeque<(u64, i64)>,
    qmin: SlidingMin,
    /// Arrival of the newest original video packet on this link.
    last_video_us: Option<u64>,
    /// Several links (SWIRL-36): the highest `seq` this link delivered as
    /// a first send (an original, reordered or not, or a duplicate copy;
    /// not a retransmit). The phone sends a link's first sends in `seq`
    /// order, so every first send this link carried below it has arrived
    /// or is lost.
    high_seq: Option<u32>,
    /// When this link last delivered a first send.
    first_send_us: Option<u64>,
    /// The gap before the newest first send on this link, µs.
    first_send_gap_us: u64,
    // Per-link estimates (SWIRL-36, [`LinkEstimate`]):
    /// Interarrival jitter (RFC 3550 §6.4.1: `J += (|D| − J) / 16`, `D` the
    /// change of `arrival − capture_ts` between consecutive frames on this
    /// link, from each frame's first packet on it), µs.
    jitter_us: f64,
    /// `(frame_seq, arrival − capture_ts)` of the newest frame on this link.
    last_frame: Option<(u32, i64)>,
    /// First sends (not duplicates, not retransmits) this link delivered,
    /// of them video, and first sends lost on it ([`LinkEstimate`]), each
    /// over [`LINK_WINDOW_US`].
    sent: WindowSum,
    video: WindowSum,
    lost: WindowSum,
}

/// What the ingest measures per session from `DATA` arrivals (see the
/// module docs).
///
/// Several links (SWIRL-202): the delay baseline and the queue are kept
/// per link ([`Self::on_data_link`]); the session's queue is the largest
/// queue of the links that carried original video in the last two queue
/// windows (the phone sends its video on one link at a time), else the
/// smallest of all. So a link of another base delay is never read as a
/// queue, and a switch of the video link to a link that already carried
/// audio starts on that link's own baseline. Rates, loss and dispersion
/// stay per session; duplicates (the same seq received on another link)
/// do not count in them.
///
/// Loss with several links (SWIRL-36): the video may be split over links
/// of different delay (SWIRL-212), so the slower link's packets arrive
/// after later seqs from the faster one. That is reordering, not loss. A
/// seq the session's newest seq passed is therefore only *pending*; it
/// counts as lost once every link that delivered a first send in the last
/// 500 ms has delivered a later seq (each link delivers its first sends in
/// seq order), or when a retransmit fills it. A single-link
/// session counts as before: missing at first sight.
#[derive(Debug, Clone)]
pub struct Estimator {
    /// Per link, in order of first appearance.
    links: Vec<LinkDelay>,
    queue_window_us: u64,
    /// Excess delay of the newest original.
    last_excess_us: i64,
    /// The session's queue ([`Self::queue_us`]) when the newest original
    /// video arrived: the cap of held audio ([`Self::queue_cap`]). `None`
    /// before any video and after an outage until the next.
    video_queue_us: Option<i64>,
    recv: WindowSum,
    /// The cut anchor's two windows ([`Tuning::anchor_short_us`],
    /// [`Tuning::anchor_long_us`]).
    anchor_short: WindowSum,
    anchor_long: WindowSum,
    offered: WindowSum,
    newest_capture: u64,
    /// Newest `seq` and its transmit counter.
    max_seq: Option<(u32, u64)>,
    /// 100 ms buckets: (start, expected, missing) over 1 s.
    loss_buckets: VecDeque<(u64, u64, u64)>,
    /// Several links: seqs passed by the newest seq that have not arrived
    /// yet, in seq order (see the type docs).
    pending: VecDeque<u32>,
    /// Several links: pending seqs a retransmit filled (counted lost), and
    /// when: if the first send arrives after all (late on its link), it
    /// was not lost. At most [`MAX_PENDING`], for [`LINK_SILENT_US`] × 4.
    repaired: VecDeque<(u32, u64)>,
    frames: VecDeque<FrameTrack>,
    /// (bytes after the first packet, dispersion µs) over 2 s.
    disp_bytes: WindowSum,
    disp_us: WindowSum,
    /// First arrival and approximate bytes of the newest keyframe, and the
    /// queue estimate when it began to arrive.
    last_key: Option<(u64, u64, i64)>,
    last_data_us: Option<u64>,
    data_packets: u64,
    /// Newest arrival gap of at least [`Tuning::stall_gap_us`] while media
    /// flowed
    /// (not an outage): `(arrival after the gap, gap µs)`. A capacity drop
    /// keeps packets coming at the bottleneck rate; a gap is a path stall
    /// (handover).
    last_stall: Option<(u64, u64)>,
    /// Several links (SWIRL-36): the newest stall of one link that carried
    /// video while the session kept receiving on another: `(arrival after
    /// the gap, the step it put on that link's packets)`. The session sees
    /// no gap then, so `last_stall` misses it.
    link_stall: Option<(u64, i64)>,
    /// Bytes per frame of recent video deltas (moving average).
    delta_bytes: f64,
    /// A second link has been seen (SWIRL-36): loss is judged per link
    /// order, and a delta frame's bytes count when it completes, with the
    /// fragments of every link.
    several: bool,
    stall_gap_us: u64,
    outage_us: u64,
}

impl Default for Estimator {
    fn default() -> Self {
        Self::with_tuning(&Tuning::default())
    }
}

// ---------------------------------------------------------------------------
// Controller

/// One cut as the controller made it (for the bitrate trace and the
/// replay tool, SWIRL-159).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Cut {
    pub at_us: u64,
    /// Queue estimate with the corrections, the one the rule used, µs.
    pub queue_us: i64,
    /// Queue estimate without the keyframe and stall corrections, µs.
    pub raw_queue_us: i64,
    /// Receive rates over the anchor's short and long windows, bit/s.
    pub rate_short_bps: f64,
    pub rate_long_bps: f64,
    /// The anchor `C` (the lower of the two, not below
    /// [`Tuning::anchor_floor`] × the long one when that is on, at least
    /// 200 kbit/s), bit/s.
    pub anchor_bps: f64,
    /// `max(min_cut, cut_factor − q / drain_s)`.
    pub factor: f64,
    pub from_kbps: u32,
    pub to_kbps: u32,
    /// Inside the hold of the previous cut (the queue kept growing).
    pub recut: bool,
    /// The loss guard fired (the queue alone did not count as congested).
    pub loss: bool,
    /// The rise rule held at the cut (the queue rose steadily), so the
    /// drain used the projected queue (missing in older traces: false).
    #[serde(default)]
    pub rise: bool,
}

/// The queue-delay controller (see the module docs).
#[derive(Debug, Clone)]
pub struct Controller {
    tuning: Tuning,
    limits: Limits,
    /// Current target as a wire rate, bit/s.
    wire: f64,
    last_eval: u64,
    hold_until: u64,
    q_at_cut: i64,
    last_cut: Option<u64>,
    c_last: Option<f64>,
    data_since: Option<u64>,
    /// Stall being discounted: `(until, stall arrival, queue step)`.
    stall: Option<(u64, u64, i64)>,
    /// The same for a stall of one link of several (SWIRL-36,
    /// `Estimator::link_stall`); never set with one link.
    link_stall: Option<(u64, u64, i64)>,
    /// Queue estimate with corrections at the last update, µs.
    last_q: Option<i64>,
    /// Area of the current excursion above `q_hi_us`, ms × s (`None`:
    /// at or below it).
    over_area: Option<f64>,
    /// Queue estimates (with corrections) of the last `q_rise_window_us`,
    /// plus the newest one before it.
    q_hist: VecDeque<(u64, i64)>,
    cuts: u64,
    last_cut_info: Option<Cut>,
    /// The newest cut's capacity (long-window receive rate, bit/s) and its
    /// time ([`Tuning::cap_memory_us`], [`Tuning::hyst_band`]).
    cap: Option<(u64, f64)>,
    /// Per 100 ms: the highest long-window receive rate with the queue
    /// above `q_hi_us`, over the last 10 s ([`Tuning::cap_ceiling`]).
    standing: VecDeque<(u64, f64)>,
    /// Hysteresis: growth stays at or below `hyst_level` until then.
    hyst_until: u64,
    hyst_level: f64,
}

// ---------------------------------------------------------------------------
// Emitter

/// Decides when a target goes out: every `interval_us`, and at once when
/// it drops by 3 % or more. Repeating the state is what makes a lost
/// `FEEDBACK` harmless.
#[derive(Debug, Clone)]
pub struct Emitter {
    pub interval_us: u64,
    pub immediate_cut: bool,
    last_at: Option<u64>,
    last: u32,
}

// ---------------------------------------------------------------------------
// Per session

/// Bitrate control settings of a session. Serialized into the bitrate
/// trace's first line (SWIRL-159); fields missing there read as the
/// default.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct BitrateConfig {
    /// Off: no target, no periodic `FEEDBACK` (keyframe requests only, the
    /// behaviour before SWIRL-38).
    pub enabled: bool,
    pub limits: Limits,
    pub tuning: Tuning,
    /// Periodic `FEEDBACK`.
    pub feedback_interval_us: u64,
    /// A new session sends target 0 ("no target") this long; the phone
    /// keeps its bitrate meanwhile (§4.7, session switch).
    pub no_target_us: u64,
    /// The controller runs at most this often.
    pub eval_interval_us: u64,
    /// Fixed-target mode (`SWL_BITRATE_FIXED_KBPS`, SWIRL-159): every
    /// `FEEDBACK` from the first on carries this target (clamped to the
    /// limits) instead of the controller's, for ground-truth runs. The
    /// estimator and the controller still run, so the queue estimate, the
    /// receive rate and the cuts the controller would have made stay
    /// visible (none of them is applied). `None`: off.
    pub fixed_kbps: Option<u32>,
}

impl Default for BitrateConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            limits: Limits::default(),
            tuning: Tuning::default(),
            feedback_interval_us: 100_000,
            no_target_us: 1_000_000,
            eval_interval_us: 10_000,
            fixed_kbps: None,
        }
    }
}

/// What the logs show of a session's bitrate control.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BitrateStats {
    /// The target `FEEDBACK` carries now (0: none).
    pub target_kbps: u32,
    /// The controller's own target: the same as `target_kbps` unless
    /// fixed-target mode is on.
    pub ctl_target_kbps: u32,
    /// Queue delay estimate (with corrections), ms.
    pub queue_ms: Option<f64>,
    /// Receive rate over 500 ms, kbit/s.
    pub recv_kbps: u32,
    /// Original loss over 1 s, 0.01 %.
    pub loss_permyriad: u16,
    pub cuts: u64,
    /// Lowest target sent so far (0: none yet).
    pub min_target_kbps: u32,
}

/// Estimator, controller and `FEEDBACK` timing of one session.
#[derive(Debug, Clone)]
pub struct BitrateControl {
    config: BitrateConfig,
    est: Estimator,
    ctl: Controller,
    emit: Emitter,
    started_us: u64,
    /// Targets are sent (the no-target time is over).
    live: bool,
    last_update: Option<u64>,
    min_target: u32,
}

#[cfg(test)]
mod tests;
