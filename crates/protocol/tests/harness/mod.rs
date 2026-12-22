// SPDX-License-Identifier: MIT
//! Deterministic network simulation for the reliability layer.
//!
//! One phone (sender) streams to one server (receiver) over two fake links,
//! one per direction. Everything is driven by an event queue on a simulated
//! microsecond clock and a seeded PRNG, so a seed always gives the same
//! run. Every packet takes the full path: `fragment()` → `Sealer::seal` →
//! link → `Opener::open` → `Receiver` (gaps, reassembly, playout), and
//! ACK/NACK/PROBE back the same way with the reverse keys. Retransmits are
//! sealed again, so they get new counters; a reused counter would show up
//! as an open error.
//!
//! Traffic: one feed (feed 0) carrying both video and audio, as in the MVP
//! (§4.1). Video is 60 fps at about 6 Mbit/s with a keyframe every 2 s
//! (six times a delta frame); audio is AAC-like, 46.875 frames/s of about
//! 370 B. Frames enter the protocol in capture order (no encoder delay), so
//! `frame_seq` order is capture order.
//!
//! By default a link's delay is a bounded random walk within `delay ±
//! jitter` with packets kept in order (jitter as a queue produces it);
//! independent per-packet delays (heavy reordering), explicit reordering,
//! duplication and outages are separate settings.
//!
//! Two paths (bonding, §4.6): with `second_up` set, the phone splits its
//! original `DATA` between the normal uplink (path A) and a second uplink
//! (path B) by weighted round robin (`second_share` of the packets on B)
//! while it uses B: not after `second_parked_from`, and only while a
//! round trip over B is less than the real sender's 300 ms link timeout
//! old, or 3 s while B has the newest round trip (probes every 100 ms;
//! SWIRL-328).
//! Everything else goes on path A, as a bonding scheduler would plausibly
//! do: retransmits on the better link (§4.5), `LINK_HELLO` and the phone's
//! probes on the primary link. The server answers on the one downlink
//! (`ACK`, `NACK`, probe replies on the primary link). So the RTT both ends
//! measure is path A's, and every packet sent on B arrives late by the
//! difference in one-way delay: reordering that is not loss.
//!
//! Ground truth: the harness knows which transmissions the links dropped,
//! so it classifies every retransmit at send time: *spurious* (a copy the
//! phone sent unasked, the original or a duplicate send, was or will be
//! delivered), *redundant* (an earlier retransmit was or will be
//! delivered) or needed.
//!
//! Start: the phone sends `LINK_HELLO` (with its `first_seq`) just before
//! the first frame and resends it every 50 ms until the first `ACK`
//! arrives (after the first ACK the receiver ignores it anyway). The ingest
//! only starts media after an answer to `LINK_HELLO`; here media starts at
//! once, which is the harder case: the hello can arrive after the first
//! `DATA`. Scenarios can switch the hello off and drop the first hellos or
//! the first `DATA` packets on purpose.
//!
//! Bitrate control (SWIRL-44): a link can have a [`Bottleneck`] (a rate
//! schedule and a drop-tail queue in front of its delay; none by
//! default, and then every run is bit-identical to before) and delay
//! spikes. [`run_rc`] adds generic hooks for a bitrate controller: the
//! server side ([`ServerRateControl`]) sees every opened `DATA` packet,
//! playout event and `NACK` and decides when to send a `FEEDBACK` (sealed,
//! on the downlink, so it is delayed and can be lost); the phone applies
//! a target after an encoder lag (video frame sizes follow it, keyframes
//! six times a delta, audio fixed), honours keyframe requests, and asks a
//! [`PhoneFallback`] what to do when no `FEEDBACK` arrives. The
//! controllers themselves live in the closed ingest crate
//! (`crates/ingest/tests/bitrate_spike`).
//!
//! Cellular uplink (SWIRL-159): [`Grants`] (delivery in bursts after the
//! bottleneck), [`Bottleneck::stalls`] (service pauses), [`random_windows`]
//! and [`modulate_capacity`] (a capacity that wobbles around its
//! schedule); the scenario's video rate, GOP and keyframe size are
//! settings. All off by default.

#![allow(dead_code)]

use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};

use protocol::reliability::GapDeadline;
use protocol::*;

mod fec;
mod scenario;
mod sim;
mod sim_rc;
mod windows;

#[allow(unused_imports)] // not every test binary uses every helper
pub use fec::{FecOutcome, FecSim, lost_video_per_min};
pub use scenario::*;
#[allow(unused_imports)]
pub use windows::*;

// ---------- PRNG ----------

/// SplitMix64: small, fast, good enough for a simulation.
#[derive(Debug, Clone)]
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Self(seed)
    }

    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform in `[0, 1)`.
    pub fn unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }

    pub fn chance(&mut self, p: f64) -> bool {
        p > 0.0 && self.unit() < p
    }

    /// Uniform in `lo..=hi`.
    pub fn between(&mut self, lo: u64, hi: u64) -> u64 {
        lo + self.next_u64() % (hi - lo + 1)
    }
}

// ---------- links ----------

/// One direction of the fake network.
#[derive(Debug, Clone)]
pub struct LinkSpec {
    /// Mean one-way delay.
    pub delay_us: u64,
    /// Delays stay within `delay ± jitter`.
    pub jitter_us: u64,
    pub jitter: Jitter,
    /// Independent random loss per packet.
    pub loss: f64,
    /// `(from, loss)`: the loss for packets sent (or leaving the
    /// bottleneck) from sim time `from` on.
    pub loss_from: Option<(u64, f64)>,
    /// Chance that the network delivers a datagram twice. The copy has the
    /// same counter, so the opener rejects it as a replay.
    pub duplicate: f64,
    /// Chance that a packet is held back by `reorder_extra_us`.
    pub reorder: f64,
    pub reorder_extra_us: u64,
    /// Total outages `[start, end)` in sim time: everything sent is lost.
    pub outages: Vec<(u64, u64)>,
    /// A rate limit with a drop-tail queue in front of the delay (see
    /// [`Bottleneck`]). `None`: unlimited, as before SWIRL-44.
    pub bottleneck: Option<Bottleneck>,
    /// Extra one-way delay `(start, end, extra_us)` for packets leaving the
    /// bottleneck (or sent, without one) in `[start, end)`, as in a
    /// cellular handover. With [`Jitter::Walk`] packets stay in order, so
    /// the end of a spike delivers the held-back packets as a burst.
    pub delay_spikes: Vec<(u64, u64, u64)>,
    /// Grant-based delivery after the bottleneck (cellular uplink,
    /// SWIRL-159; see [`Grants`]). `None`: packets go on at once.
    pub grants: Option<Grants>,
}

/// Grant-based delivery of a cellular uplink (SWIRL-159): a packet that
/// leaves the bottleneck (or is sent, without one) waits for the next
/// delivery opportunity ("grant"), and everything waiting goes on together
/// as one burst. Delay and jitter apply after it. The long-run rate stays
/// the bottleneck's; what changes is the arrival pattern: bursts with gaps,
/// and after a gap a burst with the packets held in it, each delayed by
/// up to the gap.
///
/// The time between grants is uniform in `interval_us`; at each grant, a
/// gap class `(per_s, lo_us, hi_us)` instead makes the next grant come
/// `lo..=hi` µs later, with a chance of `per_s` × the mean interval (so
/// about `per_s` such gaps per second). Grants are drawn from a generator
/// of their own, so a link without them draws exactly as before.
#[derive(Debug, Clone, PartialEq)]
pub struct Grants {
    pub interval_us: (u64, u64),
    pub gaps: Vec<(f64, u64, u64)>,
}

/// State of [`Grants`] while the sim runs.
#[derive(Debug)]
struct GrantState {
    spec: Grants,
    rng: Rng,
    /// The next grant at or after the last packet's ready time.
    next: u64,
}

impl GrantState {
    fn new(spec: Grants, rng: Rng) -> Self {
        Self { spec, rng, next: 0 }
    }

    fn draw_interval(&mut self) -> u64 {
        let (lo, hi) = self.spec.interval_us;
        let mean_s = (lo + hi) as f64 / 2.0 / 1e6;
        for i in 0..self.spec.gaps.len() {
            let (per_s, a, b) = self.spec.gaps[i];
            if self.rng.chance(per_s * mean_s) {
                return self.rng.between(a, b);
            }
        }
        self.rng.between(lo, hi).max(1)
    }

    /// Delivery time of a packet ready at `t` (ready times never go
    /// back: the bottleneck is a serial server, sends are in time order).
    fn at(&mut self, t: u64) -> u64 {
        while self.next < t {
            self.next += self.draw_interval();
        }
        self.next
    }
}

impl LinkSpec {
    pub fn new(delay_us: u64, jitter_us: u64, loss: f64) -> Self {
        Self {
            delay_us,
            jitter_us,
            jitter: Jitter::Walk,
            loss,
            loss_from: None,
            duplicate: 0.0,
            reorder: 0.0,
            reorder_extra_us: 0,
            outages: Vec::new(),
            bottleneck: None,
            delay_spikes: Vec::new(),
            grants: None,
        }
    }

    pub fn min_delay_us(&self) -> u64 {
        self.delay_us - self.jitter_us
    }
}

/// A bottleneck (SWIRL-44): a serial server whose rate follows a capacity
/// schedule, behind a drop-tail queue. A packet starts service when the
/// previous one is done and takes `size / rate`; a packet that finds the
/// queue full is dropped. Delay, jitter and random loss apply after it
/// (loss is radio loss after the queue). Outages drop at entry, so packets
/// already queued still leave. A packet's service time uses the rate at
/// its service start (a rate change does not re-time packets in
/// service).
#[derive(Debug, Clone)]
pub struct Bottleneck {
    /// `(start_us, bps)`, ascending by start. Each rate holds from its
    /// start to the next; the first one also before its start.
    pub capacity: Vec<(u64, u64)>,
    pub queue: QueueLimit,
    /// Service stalls `[start, end)`, ascending and not overlapping
    /// (SWIRL-159: a cellular uplink without grants, for milliseconds or
    /// seconds; see [`random_windows`] and [`merge_windows`]): no packet
    /// starts service inside one; the queue keeps filling (and drops at
    /// its limit) and drains at the capacity after it.
    pub stalls: Vec<(u64, u64)>,
}

/// Drop-tail limit of a [`Bottleneck`] queue (bytes waiting or in service,
/// the arriving packet included).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueueLimit {
    Bytes(u64),
    /// This much queueing at the rate in force when the packet arrives.
    Ms(u64),
}

impl Bottleneck {
    pub fn new(capacity: Vec<(u64, u64)>, queue: QueueLimit) -> Self {
        assert!(!capacity.is_empty() && capacity.iter().all(|&(_, r)| r > 0));
        assert!(capacity.windows(2).all(|w| w[0].0 <= w[1].0));
        Self {
            capacity,
            queue,
            stalls: Vec::new(),
        }
    }

    /// Constant rate.
    pub fn constant(bps: u64, queue: QueueLimit) -> Self {
        Self::new(vec![(0, bps)], queue)
    }

    pub fn rate_at(&self, t: u64) -> u64 {
        let i = self.capacity.partition_point(|&(s, _)| s <= t);
        self.capacity[i.saturating_sub(1)].1
    }

    fn limit_bytes(&self, rate: u64) -> u64 {
        match self.queue {
            QueueLimit::Bytes(b) => b,
            QueueLimit::Ms(ms) => rate * ms / 8_000,
        }
    }
}

/// State of a [`Bottleneck`] while the sim runs.
#[derive(Debug, Default)]
struct Queue {
    busy_until: u64,
    /// `(departure, bytes)` of packets waiting or in service.
    backlog: std::collections::VecDeque<(u64, u64)>,
    backlog_bytes: u64,
    drops: u64,
    peak_delay_us: u64,
    /// Queue delay (wait + service) of arriving packets, at most one
    /// sample per 50 ms: `(sim µs, delay µs)`.
    trace: Vec<(u64, u32)>,
}

/// How the per-packet delay varies within `delay ± jitter`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Jitter {
    /// A bounded random walk (steps of up to a quarter of the jitter per
    /// packet) and packets kept in order, like a queue whose depth varies.
    Walk,
    /// Every packet gets its own uniform delay: packets sent close together
    /// arrive in random order (up to twice the jitter apart).
    Independent,
}

#[derive(Debug)]
struct Link {
    spec: LinkSpec,
    rng: Rng,
    sent: u64,
    dropped: u64,
    last_arrival: u64,
    walk_us: u64,
    queue: Queue,
    grants: Option<GrantState>,
}

impl Link {
    fn new(spec: LinkSpec, rng: Rng) -> Self {
        // A generator of its own (seeded from a copy, so `rng` draws as
        // before).
        let grants = spec
            .grants
            .clone()
            .map(|g| GrantState::new(g, Rng::new(rng.clone().next_u64() ^ 0x6A47_5EED)));
        Self {
            walk_us: spec.delay_us,
            grants,
            spec,
            rng,
            sent: 0,
            dropped: 0,
            last_arrival: 0,
            queue: Queue::default(),
        }
    }

    /// Departure from the bottleneck of `bytes` entering at `t`, or `None`
    /// if the queue is full. Without a bottleneck: `t`.
    fn enqueue(&mut self, t: u64, bytes: u64) -> Option<u64> {
        let Some(b) = &self.spec.bottleneck else {
            return Some(t);
        };
        let q = &mut self.queue;
        while q.backlog.front().is_some_and(|&(d, _)| d <= t) {
            let (_, n) = q.backlog.pop_front().expect("front");
            q.backlog_bytes -= n;
        }
        if !q.backlog.is_empty() && q.backlog_bytes + bytes > b.limit_bytes(b.rate_at(t)) {
            q.drops += 1;
            return None;
        }
        let mut start = q.busy_until.max(t);
        let i = b.stalls.partition_point(|&(a, _)| a <= start);
        if let Some(&(_, end)) = i.checked_sub(1).map(|i| &b.stalls[i])
            && start < end
        {
            start = end;
        }
        let rate = b.rate_at(start);
        let done = start + (bytes * 8 * 1_000_000).div_ceil(rate);
        q.busy_until = done;
        q.backlog.push_back((done, bytes));
        q.backlog_bytes += bytes;
        let delay = done - t;
        q.peak_delay_us = q.peak_delay_us.max(delay);
        if q.trace.last().is_none_or(|&(at, _)| t >= at + 50_000) {
            q.trace.push((t, delay.min(u64::from(u32::MAX)) as u32));
        }
        Some(done)
    }

    /// Arrival times of a packet of `bytes` sent at `t` (none if lost).
    fn arrivals(&mut self, t: u64, bytes: usize) -> Vec<u64> {
        self.sent += 1;
        // Same order of checks (and PRNG draws) as before SWIRL-44 when
        // there is no bottleneck: outage, then random loss.
        if self.spec.outages.iter().any(|&(a, b)| (a..b).contains(&t)) {
            self.dropped += 1;
            return Vec::new();
        }
        let Some(t) = self.enqueue(t, bytes as u64) else {
            self.dropped += 1;
            return Vec::new();
        };
        let loss = match self.spec.loss_from {
            Some((from, loss)) if t >= from => loss,
            _ => self.spec.loss,
        };
        if self.rng.chance(loss) {
            self.dropped += 1;
            return Vec::new();
        }
        let t = self.grants.as_mut().map_or(t, |g| g.at(t));
        let s = &self.spec;
        let extra: u64 = s
            .delay_spikes
            .iter()
            .filter(|&&(a, b, _)| (a..b).contains(&t))
            .map(|&(_, _, e)| e)
            .sum();
        let t = t + extra;
        let (lo, hi) = (s.delay_us - s.jitter_us, s.delay_us + s.jitter_us);
        let mut first = match s.jitter {
            Jitter::Independent => t + self.rng.between(lo, hi),
            Jitter::Walk => {
                let step = s.jitter_us / 4;
                let d = (self.walk_us + self.rng.between(0, 2 * step)).saturating_sub(step);
                // Reflect at the bounds.
                let d = if d < lo {
                    2 * lo - d
                } else if d > hi {
                    2 * hi - d
                } else {
                    d
                };
                self.walk_us = d.clamp(lo, hi);
                t + self.walk_us
            }
        };
        if s.jitter == Jitter::Walk {
            first = first.max(self.last_arrival);
            self.last_arrival = first;
        }
        let mut out = vec![first];
        if self.rng.chance(s.reorder) {
            // Held back; later packets overtake it.
            out[0] += s.reorder_extra_us;
        }
        if self.rng.chance(s.duplicate) {
            out.push(first + self.rng.between(0, 2 * s.jitter_us));
        }
        out
    }
}

// ---------- simulation ----------

const SESSION_ID: u64 = 0x5713_0000_0000_0042;
const SECRET: [u8; 32] = [0x42; 32];
/// Phone and server clocks start far apart; only the receiver's playout
/// offset maps between them.
const PHONE_EPOCH_US: u64 = 7_000_000_000;
const SERVER_EPOCH_US: u64 = 1_000_000;
/// The phone's first media seq; wraps early in the run.
const FIRST_SEQ: u32 = 0xFFFF_FF00;
/// `LINK_HELLO` resend interval until the first `ACK`.
const HELLO_RETRY_US: u64 = 50_000;
/// At most one keyframe request per second, as the ingest
/// (`keyframe_request_interval`).
const KEYFRAME_REQUEST_INTERVAL_US: u64 = 1_000_000;

/// AAC: 1024 samples at 48 kHz.
const AUDIO_FRAME_NUM: u64 = 64_000;
const AUDIO_FRAME_DEN: u64 = 3;
const AUDIO_BYTES: u64 = 370;

#[derive(Debug, Clone, PartialEq, Eq)]
enum Kind {
    ToServer(Vec<u8>),
    ToPhone(Vec<u8>),
    WakeServer,
    WakePhone,
    Hello,
    Video(u64),
    Audio(u64),
    /// Server bitrate controller poll ([`run_rc`]).
    RcTick,
    /// The 30 ms audio copy while FEC is on (plaintext `DATA` body).
    AudioCopy(Vec<u8>),
}

#[derive(Debug)]
struct Event {
    at: u64,
    order: u64,
    kind: Kind,
}

impl PartialEq for Event {
    fn eq(&self, o: &Self) -> bool {
        (self.at, self.order) == (o.at, o.order)
    }
}
impl Eq for Event {}
impl PartialOrd for Event {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Event {
    /// Reversed: `BinaryHeap` pops the earliest event first.
    fn cmp(&self, o: &Self) -> Ordering {
        (o.at, o.order).cmp(&(self.at, self.order))
    }
}

/// Which copies of one seq the links delivered (ground truth).
#[derive(Debug, Clone, Copy, Default)]
struct Copies {
    /// Sim time of the original send.
    sent_at: u64,
    /// The original or a duplicate send was delivered.
    unasked: bool,
    /// A retransmit was delivered.
    retransmit: bool,
    /// A retransmit of a lost original arrived (recovery time recorded).
    recovered: bool,
}

struct Sim {
    sc: Scenario,
    queue: BinaryHeap<Event>,
    order: u64,
    rng: Rng,
    up: Link,
    /// Path B (`second_up`).
    up2: Option<Link>,
    /// Weighted round robin credit for path B.
    split_credit: f64,
    copies: HashMap<u32, Copies>,
    down: Link,
    phone_keys: SessionKeys,
    server_keys: SessionKeys,
    sender: Sender,
    receiver: Receiver,
    first_seq: u32,
    next_seq: u32,
    next_frame_seq: u32,
    /// The phone got an `ACK`: no more `LINK_HELLO`s.
    phone_acked: bool,
    wake_phone: Option<u64>,
    wake_server: Option<u64>,
    out: Outcome,
    rc: Option<RcState>,
    fec: fec::FecState,
}

/// Bitrate control state of a [`run_rc`] run.
struct RcState {
    setup: RcSetup,
    /// Encoder target in effect and the requests not applied yet
    /// `(apply at sim µs, kbps)`.
    applied_kbps: u32,
    pending: std::collections::VecDeque<(u64, u32)>,
    requested_kbps: u32,
    server_target_kbps: u32,
    force_key: bool,
    /// Video frames since the last keyframe.
    gop_pos: u64,
    last_feedback_at: Option<u64>,
    last_ack_at: Option<u64>,
    keyframe_wanted: bool,
    last_keyframe_request: Option<u64>,
    /// Frame type of every frame sent, by `frame_seq - first_frame_seq`.
    first_frame_seq: u32,
    out: RcOutcome,
}

impl RcState {
    /// Asks the encoder for `kbps` (applied after the encoder lag).
    fn request(&mut self, t: u64, kbps: u32, fallback: bool) {
        if kbps == 0 || kbps == self.requested_kbps {
            return;
        }
        self.requested_kbps = kbps;
        self.pending
            .push_back((t + self.setup.encoder_lag_us, kbps));
        self.out.requests.push((t, kbps, fallback));
    }

    fn apply_due(&mut self, t: u64) {
        while self.pending.front().is_some_and(|&(at, _)| at <= t) {
            let (_, kbps) = self.pending.pop_front().expect("front");
            if kbps != self.applied_kbps {
                self.applied_kbps = kbps;
                self.out.applied.push((t, kbps));
            }
        }
    }
}

/// Frame content: deterministic bytes from the frame number.
fn frame_data(frame_seq: u32, len: usize) -> Vec<u8> {
    let mut rng = Rng::new(u64::from(frame_seq) ^ 0xDA7A);
    let mut data = Vec::with_capacity(len + 8);
    while data.len() < len {
        data.extend_from_slice(&rng.next_u64().to_le_bytes());
    }
    data.truncate(len);
    data
}

/// FNV-1a.
fn hash(data: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in data {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// Runs one scenario to completion.
pub fn run(sc: Scenario) -> Outcome {
    Sim::new(sc).run()
}

/// Runs one scenario with bitrate control (SWIRL-44): video frame sizes
/// follow the encoder target instead of `video_bps`, the server
/// controller sends `FEEDBACK` on the downlink, and the phone applies its
/// targets after the encoder lag.
pub fn run_rc(sc: Scenario, setup: RcSetup) -> Outcome {
    let mut sim = Sim::new(sc);
    let start = setup.start_kbps;
    sim.rc = Some(RcState {
        applied_kbps: start,
        pending: std::collections::VecDeque::new(),
        requested_kbps: start,
        server_target_kbps: 0,
        force_key: false,
        gop_pos: 0,
        last_feedback_at: None,
        last_ack_at: None,
        keyframe_wanted: false,
        last_keyframe_request: None,
        first_frame_seq: sim.next_frame_seq,
        out: RcOutcome {
            applied: vec![(0, start)],
            ..RcOutcome::default()
        },
        setup,
    });
    sim.run()
}

/// Checks that hold in every scenario: frames are released at most once,
/// in send order, with the content that was sent, never before their
/// release time and at most `max_lateness_us` after it.
pub fn check_invariants(o: &Outcome, max_lateness_us: i64) {
    assert_eq!(
        o.open_errors, 0,
        "every datagram opens (no counter reuse); only network duplicates are replays"
    );
    let mut sent = o.sent.iter();
    let mut prev: Option<u64> = None;
    for r in &o.released {
        // Released frames are a subsequence of the sent frames, in order:
        // no duplicates, no reordering.
        let s = sent
            .by_ref()
            .find(|s| s.frame_seq == r.frame_seq && s.capture_ts == r.capture_ts)
            .unwrap_or_else(|| panic!("frame {} released out of order or twice", r.frame_seq));
        assert_eq!((r.hash, r.len, r.frame_type), (s.hash, s.len, s.frame_type));
        assert!(r.lateness_us >= 0, "frame {} released early", r.frame_seq);
        assert!(
            r.lateness_us <= max_lateness_us,
            "frame {} released {} us after its release time",
            r.frame_seq,
            r.lateness_us
        );
        if let Some(p) = prev {
            assert!(r.at_sim_us >= p);
        }
        prev = Some(r.at_sim_us);
    }
}
