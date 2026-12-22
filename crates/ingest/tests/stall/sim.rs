//! The deterministic stall simulation (see `stall.rs` for what it models
//! and what it leaves out).
//!
//! `links_sim.rs` (SWIRL-36) runs the same phone and ingest over two
//! links described by a [`LinkSetup`] ([`run_links`]): per-link rate,
//! delay, delay steps, jitter, loss and queue over time, manual link
//! shares, and per-link numbers sampled on both sides. With
//! [`run`] (no setup) nothing of that is used and the stall runs are as
//! before.

#![allow(dead_code)]

use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap, VecDeque};
use std::time::{Duration, Instant};

use ingest::bitrate::{BitrateControl, Cut, DataPacket, LinkEstimate, WindowSum};
use ingest::bitrate_trace;
use ingest::config::BitrateSettings;
use ingest::continuity::{VideoContinuity, VideoVerdict};
use ingest::keyframe_policy::{KeyframePolicy, Lag, PolicyConfig};
use protocol::reliability::{Prober, RttEstimator, probe_reply};
use protocol::{
    Body, Feedback, FrameType, LinkKind, LinkStats as WireLinkStats, MAX_DATAGRAM,
    MAX_FEEDBACK_LINKS, Opener, Packet, Probe, Receiver, ReceiverEvent, ReliabilityConfig, Role,
    Sealer, SessionKeys,
};
use sender::{
    BitrateControl as PhoneBitrate, BitrateLimits, DropReason, Incoming,
    LinkStats as PhoneLinkStats, Outgoing, StallConfig, Uplink, WhenAlone,
};
#[path = "sim/ingest_impl.rs"]
mod ingest_impl;
#[path = "sim/path_impl.rs"]
mod path_impl;
#[path = "sim/phone_impl.rs"]
mod phone_impl;
#[path = "sim/runner.rs"]
mod runner;
#[allow(unused_imports)] // each includer uses only one of run, run_links
pub use runner::{Metrics, run, run_links};

// ---------------------------------------------------------------------------
// Constants of the scenario

pub const SID: u64 = 0x5718_0000_0000_0208;
/// The phone's clock (CLOCK_BOOTTIME) is the simulation clock plus this.
const PHONE_CLOCK: u64 = 5_000_000_000;
pub const LATENCY_US: u64 = 2_000_000;
pub const STALL_AT_US: u64 = 10_000_000;
/// No delivery at all.
pub const STALL_ZERO_US: u64 = 1_600_000;
/// Then a trickle.
pub const TRICKLE_US: u64 = 2_500_000;
pub const TRICKLE_BPS: f64 = 1_200_000.0;
pub const LINK_BPS: f64 = 20_000_000.0;
pub const ONE_WAY_US: u64 = 20_000;

/// Sensitivity overrides for single runs (`one_run`), from the environment:
/// `SWIRL208_ONE_WAY_MS`, `SWIRL208_TRICKLE_KBPS`, `SWIRL208_TRICKLE_MS`.
/// Unset: the constants above, so the normal tests and the table do not
/// depend on them.
fn env_u64(key: &str) -> Option<u64> {
    std::env::var(key).ok()?.parse().ok()
}

fn one_way_us() -> u64 {
    env_u64("SWIRL208_ONE_WAY_MS").map_or(ONE_WAY_US, |ms| ms * 1000)
}

fn trickle_bps() -> f64 {
    env_u64("SWIRL208_TRICKLE_KBPS").map_or(TRICKLE_BPS, |k| k as f64 * 1000.0)
}

fn trickle_us() -> u64 {
    env_u64("SWIRL208_TRICKLE_MS").map_or(TRICKLE_US, |ms| ms * 1000)
}
/// H: a packet that would wait longer than this in the path is dropped.
pub const HOLD_US: u64 = 4_000_000;
/// R: bytes the stalled path takes after the stop before the phone's
/// sender thread blocks, and for how long.
pub const RIDE_ACCEPT_BYTES: u64 = 500_000;
pub const RIDE_PAUSE_US: u64 = 2_250_000;
const VIDEO_FPS: u64 = 30;
const GOP_FRAMES: u64 = 60;
const KEY_FACTOR: f64 = 6.0;
const SIZE_JITTER: f64 = 0.2;
const ENCODER_LAG_US: u64 = 200_000;
const AUDIO_RATE: u64 = 48_000;
const AUDIO_SAMPLES: u64 = 1024;
/// 128 kbit/s at 46.875 frames per second.
const AUDIO_BYTES: usize = 341;
pub const MAX_KBPS: u32 = 6_000;
/// The driver's queue limits (`SenderConfig::new`).
const MAX_QUEUE_FRAMES: usize = 512;
const MAX_QUEUE_BYTES: usize = 8 * 1024 * 1024;
/// The driver's local keyframe requests (`LOCAL_KEYFRAME_INTERVAL_US`).
const LOCAL_KEYFRAME_US: u64 = 1_000_000;
/// The ingest's `keyframe_request_interval` default (the keyframe policy's
/// floor, SWIRL-144).
const INGEST_KEYFRAME_US: u64 = 1_000_000;
/// `live.rs` `LINK_DEAD_AFTER`.
const LINK_DEAD_AFTER_US: u64 = 300_000;
/// `live.rs` `LINK_RATE_WINDOW_US`.
const LINK_RATE_WINDOW_US: u64 = 500_000;
/// The session task's bitrate step (`eval_interval_us`).
const INGEST_STEP_US: u64 = 10_000;
/// Metrics skip the start-up.
const WARMUP_US: u64 = 5_000_000;

pub const CELL: u8 = 0;
pub const WIFI: u8 = 1;

/// `SWIRL208_TRACE=1`: debug lines on stderr.
fn trace() -> bool {
    std::env::var_os("SWIRL208_TRACE").is_some()
}

fn secret() -> [u8; 32] {
    std::array::from_fn(|i| (i as u8).wrapping_mul(37) ^ 0x5c)
}

// ---------------------------------------------------------------------------
// Scenario

/// What the stalled link's path does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Variant {
    /// H: the path holds everything up to [`HOLD_US`].
    Hold,
    /// R: ride replay: the path takes [`RIDE_ACCEPT_BYTES`] after the
    /// stop, then the phone's sender blocks for [`RIDE_PAUSE_US`].
    Ride,
}

/// The cellular uplink's rate over time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Profile {
    /// The ride's stall at [`STALL_AT_US`].
    Stall,
    /// Never stalls.
    Clean,
    /// Delivery gaps of 100, 200 and 300 ms at 10, 20 and 30 s (held, then
    /// delivered), like the ride's harmless cell changes.
    CellGaps,
}

#[derive(Debug, Clone, Copy)]
pub struct Scenario {
    pub variant: Variant,
    pub downlink_dead: bool,
    pub two_links: bool,
    pub profile: Profile,
    pub duration_us: u64,
    pub seed: u64,
    /// Natural keyframes when `(frame index + this) % 60 == 0`.
    pub gop_phase_frames: u64,
}

/// One candidate: the phone's options and the ingest's report threshold
/// (C).
#[derive(Debug, Clone, Copy)]
pub struct Candidate {
    pub name: &'static str,
    pub stall: StallConfig,
    /// C: the ingest reports "no `DATA` on this link" after this long.
    pub report_after_us: Option<u64>,
}

/// One uplink path of a [`LinkSetup`] run. Every schedule is `(from_us,
/// value)`, sorted, the value holding until the next entry; an empty one
/// is the stall sim's value (20 Mbit/s, 20 ms, no jitter, no loss).
#[derive(Debug, Clone, Default)]
pub struct PathSpec {
    /// Service rate, bit/s.
    pub rates: Vec<(u64, f64)>,
    /// One-way delay after the queue, µs.
    pub delays: Vec<(u64, u64)>,
    /// Extra delay per packet, uniform in `0..=jitter` µs. A packet never
    /// overtakes the one before it on the same path (the delivery bunches
    /// up behind a late one, as on a radio link).
    pub jitter: Vec<(u64, u64)>,
    /// Slow delay steps (the cellular model of SWIRL-159): a new offset,
    /// uniform in `0..=max_us`, every `min_us..=max_interval_us`:
    /// `(min interval, max interval, max offset)`.
    pub steps: Option<(u64, u64, u64)>,
    /// Delivery gaps (radio grants, SWIRL-159's cellular model): on
    /// average `per_s` gaps a second of `min_us..=max_us`, at random
    /// times; what would arrive inside one arrives at its end, as a
    /// burst: `(per_s, min_us, max_us)`.
    pub gaps: Option<(f64, u64, u64)>,
    /// Random loss after the queue, 0..1.
    pub loss: Vec<(u64, f64)>,
    /// Drop-tail queue: a packet that would wait longer than this is
    /// dropped (`None`: the path holds everything).
    pub max_sojourn_us: Option<u64>,
}

/// Value of a schedule at `t` (`None`: empty).
fn at<T: Copy>(s: &[(u64, T)], t: u64) -> Option<T> {
    s.iter().rev().find(|(from, _)| *from <= t).map(|&(_, v)| v)
}

/// Two-link runs (SWIRL-36): link [`CELL`] (slot 0) and [`WIFI`] (slot
/// 1), each uplink by its [`PathSpec`]; downlinks as in the stall sim.
#[derive(Debug, Clone, Default)]
pub struct LinkSetup {
    pub cell_up: PathSpec,
    pub wifi_up: PathSpec,
    /// Manual link shares (`Uplink::set_link_shares`) from a time on:
    /// `(from_us, [(link_id, share)])`; empty pairs: back to `Failover`.
    pub shares: Vec<(u64, Vec<(u8, u8)>)>,
    /// Per-link limits (SWIRL-37, `Uplink::set_link_limits`) from a time
    /// on: `(from_us, [(link_id, max %)], when alone)`.
    pub limits: Vec<LimitChange>,
    /// Sample both sides' per-link numbers this often (0: never).
    pub sample_us: u64,
}

/// Per-link limits from a time on: `(from_us, [(link_id, max %)], when
/// alone)`.
pub type LimitChange = (u64, Vec<(u8, u8)>, WhenAlone);

/// Both sides' per-link numbers at one time of a [`LinkSetup`] run.
#[derive(Debug, Clone)]
pub struct LinkSample {
    pub t_us: u64,
    /// The phone's `Uplink::link_stats`.
    pub phone: Vec<PhoneLinkStats>,
    /// The ingest's FEEDBACK link entries as they would go out now.
    pub feedback: Vec<WireLinkStats>,
    /// The ingest's per-link estimates (`link_detail`), links 0 and 1.
    pub ingest: Vec<LinkEstimate>,
    /// The target in effect.
    pub target_kbps: u32,
    /// The bitrate the phone's encoder has (after its own caps).
    pub phone_kbps: u32,
}

/// What a [`LinkSetup`] run gives besides the [`Metrics`].
#[derive(Debug, Clone)]
pub struct LinkRun {
    pub metrics: Metrics,
    /// Every target sent: `(t_us, kbps)`.
    pub targets: Vec<(u64, u32)>,
    /// Every cut of the controller.
    pub cuts: Vec<Cut>,
    pub samples: Vec<LinkSample>,
    /// Datagrams each uplink path dropped (queue or loss): `[cell, wifi]`.
    pub path_drops: [u64; 2],
}

impl LinkRun {
    /// The target in effect at `t`.
    pub fn target_at(&self, t: u64) -> u32 {
        self.targets
            .iter()
            .rev()
            .find(|(at, _)| *at <= t)
            .map_or(0, |x| x.1)
    }
}

// ---------------------------------------------------------------------------
// Path: a serial server with a time-varying rate and a hold queue

#[derive(Debug)]
struct Path {
    /// `(from_us, bit/s)`, sorted; the last rate is above 0.
    rates: Vec<(u64, f64)>,
    delay_us: u64,
    max_sojourn_us: Option<u64>,
    /// Packets entering in `[a, b)` are lost.
    dead: Vec<(u64, u64)>,
    busy_until: f64,
    peak_sojourn_us: u64,
    dropped: u64,
    accepted_bytes: u64,
    /// [`PathSpec`] extras (empty: none, and no random numbers drawn).
    delays: Vec<(u64, u64)>,
    jitter: Vec<(u64, u64)>,
    /// Precomputed delay steps `(from_us, offset_us)`.
    steps: Vec<(u64, u64)>,
    /// Precomputed delivery gaps `[from, to)`, sorted.
    gaps: Vec<(u64, u64)>,
    loss: Vec<(u64, f64)>,
    rng: SplitMix,
    last_arrival: u64,
}

fn cell_rates(profile: Profile) -> Vec<(u64, f64)> {
    match profile {
        Profile::Clean => vec![(0, LINK_BPS)],
        Profile::Stall => vec![
            (0, LINK_BPS),
            (STALL_AT_US, 0.0),
            (STALL_AT_US + STALL_ZERO_US, trickle_bps()),
            (STALL_AT_US + STALL_ZERO_US + trickle_us(), LINK_BPS),
        ],
        Profile::CellGaps => {
            let mut r = vec![(0, LINK_BPS)];
            for (at, gap) in [
                (10_000_000, 100_000),
                (20_000_000, 200_000),
                (30_000_000, 300_000),
            ] {
                r.push((at, 0.0));
                r.push((at + gap, LINK_BPS));
            }
            r
        }
    }
}

// ---------------------------------------------------------------------------
// Events

#[derive(Debug)]
enum Ev {
    /// A datagram reaches the ingest on a link.
    ToIngest(u8, Vec<u8>),
    /// A datagram reaches the phone on a link.
    ToPhone(u8, Vec<u8>),
    /// C: the ingest's out-of-band report reaches the phone.
    Report(Vec<(u8, bool)>),
}

struct Queued {
    at: u64,
    n: u64,
    ev: Ev,
}

impl PartialEq for Queued {
    fn eq(&self, o: &Self) -> bool {
        (self.at, self.n) == (o.at, o.n)
    }
}
impl Eq for Queued {}
impl PartialOrd for Queued {
    fn partial_cmp(&self, o: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Queued {
    fn cmp(&self, o: &Self) -> std::cmp::Ordering {
        (self.at, self.n).cmp(&(o.at, o.n))
    }
}

#[derive(Default)]
struct Events {
    heap: BinaryHeap<Reverse<Queued>>,
    n: u64,
}

impl Events {
    fn push(&mut self, at: u64, ev: Ev) {
        self.n += 1;
        self.heap.push(Reverse(Queued { at, n: self.n, ev }));
    }
    fn next_at(&self) -> Option<u64> {
        self.heap.peek().map(|r| r.0.at)
    }
    fn pop_due(&mut self, now: u64) -> Option<Ev> {
        if self.next_at().is_some_and(|t| t <= now) {
            self.heap.pop().map(|r| r.0.ev)
        } else {
            None
        }
    }
}

/// Every link's two paths.
struct Net {
    up: BTreeMap<u8, Path>,
    down: BTreeMap<u8, Path>,
    ev: Events,
}

impl Net {
    fn send_up(&mut self, link: u8, now: u64, bytes: Vec<u8>) {
        if let Some(at) = self
            .up
            .get_mut(&link)
            .and_then(|p| p.send(now, bytes.len()))
        {
            self.ev.push(at, Ev::ToIngest(link, bytes));
        }
    }
    fn send_down(&mut self, link: u8, now: u64, bytes: Vec<u8>) {
        if let Some(at) = self
            .down
            .get_mut(&link)
            .and_then(|p| p.send(now, bytes.len()))
        {
            self.ev.push(at, Ev::ToPhone(link, bytes));
        }
    }
    fn report(&mut self, link: u8, now: u64, r: Vec<(u8, bool)>) {
        if let Some(at) = self.down.get_mut(&link).and_then(|p| p.send(now, 32)) {
            self.ev.push(at, Ev::Report(r));
        }
    }
}

// ---------------------------------------------------------------------------
// Encoder: like the fake phone's adaptive video (SWIRL-38)

#[derive(Debug, Clone)]
struct SplitMix(u64);

impl SplitMix {
    fn unit(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^= z >> 31;
        (z >> 11) as f64 / (1u64 << 53) as f64
    }
}

struct Encoder {
    kbps: u32,
    pending: VecDeque<(u64, u32)>,
    keyframe_wanted: bool,
    rng: SplitMix,
    video_i: u64,
    audio_i: u64,
    gop_phase: u64,
}

impl Encoder {
    fn next_video_us(&self) -> u64 {
        self.video_i * 1_000_000 / VIDEO_FPS
    }
    fn next_audio_us(&self) -> u64 {
        self.audio_i * AUDIO_SAMPLES * 1_000_000 / AUDIO_RATE
    }
    fn target(&mut self, now: u64, kbps: u32) {
        self.pending.push_back((now + ENCODER_LAG_US, kbps));
    }
    fn apply(&mut self, now: u64) {
        while self.pending.front().is_some_and(|&(at, _)| at <= now) {
            if let Some((_, k)) = self.pending.pop_front() {
                self.kbps = k.clamp(100, MAX_KBPS);
            }
        }
    }
    fn video_len(&mut self, key: bool) -> usize {
        let gop = GOP_FRAMES as f64;
        let gop_bytes = f64::from(self.kbps) * 1000.0 / 8.0 * gop / VIDEO_FPS as f64;
        let delta = gop_bytes / (KEY_FACTOR + gop - 1.0);
        let mean = if key { delta * KEY_FACTOR } else { delta };
        (mean * (1.0 - SIZE_JITTER + 2.0 * SIZE_JITTER * self.rng.unit())).max(16.0) as usize
    }
}

/// One frame out of the encoder (sim clock capture time).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct EncFrame {
    frame_type: FrameType,
    capture_us: u64,
    len: usize,
}

// ---------------------------------------------------------------------------
// Phone: the driver (`crates/sender/src/driver.rs`) around the real Uplink

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum DropKind {
    Stale,
    Gated,
    Stalled,
    /// The driver's own delta gate (`Sender::send_frame`).
    CallerGated,
    QueueFull,
    NotConnected,
}

enum Backlog {
    Frame(EncFrame),
    Datagram(u8, Vec<u8>),
    Report(Vec<(u8, bool)>),
}

struct Phone {
    up: Uplink,
    bitrate: PhoneBitrate,
    enc: Encoder,
    connected: bool,
    gate: bool,
    keyframe_wanted: bool,
    next_local_keyframe: u64,
    queued_frames: usize,
    queued_bytes: usize,
    paused_until: Option<u64>,
    backlog: Vec<Backlog>,
    ride: bool,
    ride_bytes: u64,
    ride_done: bool,
    last_tick: Option<u64>,
    out: Vec<Outgoing>,
    /// `(reason, type) -> count`.
    drops: BTreeMap<(DropKind, u8), u64>,
    /// Every frame out of the encoder.
    encoded: Vec<EncFrame>,
    /// `frame_seq -> (type, capture_us)` of every frame that started.
    started: BTreeMap<u32, (FrameType, u64)>,
    local_keyframe_requests: u64,
    ingest_keyframe_requests: u64,
    stall_entered: Vec<u64>,
    was_stalled: bool,
    /// The link of the first video original sent from the stall start on.
    video_link_at_stall: Option<u8>,
    last_video_link: Option<u8>,
    /// Now (the simulation clock).
    clock: u64,
}

fn pt(t: u64) -> u64 {
    t + PHONE_CLOCK
}

// ---------------------------------------------------------------------------
// Ingest: the session task (`crates/ingest/src/live.rs`) around the real
// Receiver and BitrateControl

struct ILink {
    last_auth: u64,
    alive: bool,
    prober: Prober,
    rtt: RttEstimator,
    recv: WindowSum,
    last_data: Option<u64>,
}

enum Route {
    Link(u8),
    Reply,
    ReplyAndBackup,
}

/// What the ingest released.
#[derive(Debug, Clone, Copy)]
struct Released {
    frame_type: FrameType,
    capture_us: u64,
    /// Released this late after its scheduled time, µs.
    lag_us: u64,
}

struct Ingest {
    opener: Opener,
    sealer: Sealer,
    rx: Receiver,
    bc: BitrateControl,
    links: BTreeMap<u8, ILink>,
    reply_link: Option<u8>,
    pending: Vec<(u8, Body<'static>)>,
    continuity: BTreeMap<u8, VideoContinuity>,
    keyframe_pending: BTreeSet<u8>,
    /// The production keyframe request policy (SWIRL-144) on the
    /// simulated clock: `epoch` is its 0.
    kf: KeyframePolicy,
    epoch: Instant,
    report_after_us: Option<u64>,
    released: Vec<Released>,
    /// `(first frame_seq, count, type)`.
    lost: Vec<(u32, u32, Option<FrameType>)>,
    late: Vec<(u32, FrameType)>,
    /// Every `FEEDBACK` target sent: `(t, kbps)`.
    targets: Vec<(u64, u32)>,
    /// Every cut of the controller.
    cuts: Vec<Cut>,
    keyframe_requests: u64,
    next_grid: u64,
    /// Losses count from the warm-up to this time (the phone stops at
    /// the end of the run).
    count_until: u64,
}

fn probe_wire_id(link_id: u8, prober_id: u32) -> u32 {
    prober_id.wrapping_add(u32::from(link_id) << 24)
}
