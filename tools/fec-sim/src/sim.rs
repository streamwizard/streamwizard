//! Discrete-event simulation of one phone session: frames, fragmenter, FEC
//! encoder, pacer, one or more lossy bottleneck links, receiver with FEC
//! decoding, NACK/retransmit and a fixed latency budget.
//!
//! Simplified on purpose (see research note swirl-45-fec-scheme, "Method"):
//! no jitter or reordering, a fixed RTT estimate per link, one NACK per seq,
//! no bitrate controller (rate fixed), keyframe requests not added as traffic.

use crate::loss::{Channel, LossModel, Rng, make_drops};
use std::cmp::Ordering;
use std::collections::{BinaryHeap, VecDeque};

const INF: f64 = f64::INFINITY;

/// Clear header 20 + tag 16.
const WIRE_OVERHEAD: u32 = 36;
const MEDIA_HDR: u32 = 23;
/// FEC repair header (see the report: first_seq u32, count u16, index u8,
/// parity count u8, scheme u8, shard len u16, flags u8 = 12 B) plus the
/// 2-byte length field each shard carries.
const FEC_HDR: u32 = 12;
const SHARD_LEN_FIELD: u32 = 2;
const FRAG_NO_FEC: u32 = 1141;
/// MAX_FRAGMENT_PAYLOAD minus 14 B, so a parity packet of a full fragment
/// still fits MAX_BODY_LEN (1164 = 12 + 2 + 23 + 1127).
const FRAG_FEC: u32 = 1127;
const AUDIO_BYTES: u32 = 341; // AAC-LC 128 kbit/s at 48 kHz: 1024 samples per AU
const AUDIO_PERIOD_MS: f64 = 1024.0 / 48.0;
const FPS: f64 = 30.0;
const GOP_FRAMES: u32 = 60;
const KEY_FACTOR: f64 = 6.0;
const PACER_PER_MS: f64 = 4.0;
const QUEUE_LIMIT_MS: f64 = 2000.0;
const ENCODER_REACTION_MS: f64 = 50.0;
/// Keyframe share of the video bytes: 6 / (59 + 6).
const KEY_SHARE: f64 = KEY_FACTOR / (GOP_FRAMES as f64 - 1.0 + KEY_FACTOR);

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Scheme {
    None,
    /// XOR parity, per frame: the frame's packets are split into balanced rows
    /// of at most `k`, one parity each (= an MDS code with m = 1).
    XorRow { k: usize },
    /// SMPTE 2022-1 / SRT packet filter style matrix over the packet stream
    /// (blocks span frames): L columns x D rows, column parity over packets
    /// L apart, optional row parity. Closed when full or `flush_ms` after its
    /// first packet.
    Xor2D { l: usize, d: usize, rows: bool, flush_ms: f64 },
    /// Reed-Solomon per frame: blocks of at most `k` data packets,
    /// m = ceil(n * ratio) parity per block.
    Rs { k: usize, ratio: f64 },
    /// Reed-Solomon over the video packets of a time window (blocks span
    /// frames): closed `span_ms` after its first packet, m = ceil(n * ratio).
    RsSpan { span_ms: f64, ratio: f64 },
}

impl Scheme {
    pub fn nominal_overhead(&self) -> f64 {
        match *self {
            Scheme::None => 0.0,
            Scheme::XorRow { k } => 1.0 / k as f64,
            Scheme::Xor2D { l, d, rows, .. } => 1.0 / d as f64 + if rows { 1.0 / l as f64 } else { 0.0 },
            Scheme::Rs { ratio, .. } | Scheme::RsSpan { ratio, .. } => ratio,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Protect {
    AllVideo,
    KeyOnly,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Nack {
    Off,
    One,
    Full,
}

/// Adaptive FEC (the recommendation under test): the sender turns RS on
/// all video, plus time-shifted audio duplicates, only when the latency
/// budget leaves fewer than `rounds_on` NACK rounds at the current RTT and
/// the loss the receiver reports in FEEDBACK (the existing per-link `loss`
/// field, 1 s window; mean of the reports of the last 5 s) is at least
/// `loss_on`. Parity ratio = 4 x that loss, 10..40 %.
#[derive(Clone, Copy, Debug)]
pub struct Adaptive {
    pub k: usize,
    pub rounds_on: f64,
    pub loss_on: f64,
}

impl Adaptive {
    pub const DEFAULT: Adaptive = Adaptive { k: 64, rounds_on: 4.0, loss_on: 0.005 };
    /// Parity ratio; 0 = off.
    pub fn level(&self, loss: f64, rounds: f64) -> f64 {
        if rounds >= self.rounds_on || loss < self.loss_on {
            return 0.0;
        }
        (4.0 * loss).clamp(0.10, 0.40)
    }
}

#[derive(Clone, Debug)]
pub struct Policy {
    pub name: String,
    pub scheme: Scheme,
    pub protect: Protect,
    /// Send every audio packet twice. Single link: the copy `ms` later (time
    /// diversity). Bonded: the copy on the other link at once.
    pub audio_dup_ms: Option<f64>,
    /// Bonded: every keyframe packet also on a second link (§4.6 hybrid).
    pub key_dup: bool,
    pub adaptive: Option<Adaptive>,
}

impl Policy {
    pub fn simple(name: &str, scheme: Scheme) -> Self {
        Policy { name: name.into(), scheme, protect: Protect::AllVideo, audio_dup_ms: None, key_dup: false, adaptive: None }
    }
    fn fec_capable(&self) -> bool {
        self.scheme != Scheme::None || self.adaptive.is_some()
    }
}

#[derive(Clone, Debug)]
pub struct LinkCfg {
    pub owd_ms: f64,
    pub fwd: LossModel,
    pub rev: LossModel,
    /// Share of the total capacity.
    pub share: f64,
}

#[derive(Clone, Debug)]
pub struct Cfg {
    pub dur_ms: f64,
    pub rate_kbps: f64,
    /// Bottleneck capacity / offered wire rate (offered = media x (1 + the
    /// policy's nominal overhead)), so FEC does not by itself overload the
    /// link; its cost is reported as overhead instead.
    pub headroom: f64,
    pub budget_ms: f64,
    pub links: Vec<LinkCfg>,
    pub nack: Nack,
    /// Bonding: time until the sender treats a dropped link as dead (and
    /// alive again after it returns).
    pub detect_dead_ms: f64,
    pub seed: u64,
}

#[derive(Clone, Copy, PartialEq)]
enum Class {
    Audio,
    Key,
    Delta,
}

#[derive(Clone, Copy)]
enum What {
    Data(u32),
    Parity(u32, u16),
}

#[derive(Clone, Copy)]
struct Item {
    what: What,
    retx: bool,
    dup: bool,
}

struct Data {
    frame: u32,
    deadline: f64,
    block: u32,
    bytes: u32,
    link: u8,
    sent: bool,
    delivered: f64,
    how: u8, // 1 orig, 2 fec, 3 retx, 4 dup
    t_expect: f64,
    lost_orig: bool,
    nack_sched: bool,
    nack_tries: u8,
    defers: u16,
    last_resend: f64,
    nack_t: f64,
    gap_t: f64,
}

#[derive(Clone, Copy, PartialEq)]
enum BlockKind {
    Mds { m: usize },
    Mat { l: usize, rows: bool },
}

struct Block {
    kind: BlockKind,
    data: Vec<u32>,
    parity_rx: Vec<bool>,
    n_parity: usize,
    max_payload: u32,
    last_order: u64,
    done: bool,
    open: bool,
}

struct Frame {
    t_cap: f64,
    class: Class,
    first_seq: u32,
    n: u32,
}

enum Ev {
    Capture(u32),
    Pacer,
    Arrive { what: What, link: u8, order: u64, retx: bool, dup: bool },
    NackCheck(u32),
    NackAtSender(u32),
    Enqueue(Item),
    Flush(u32),
    FbTick,
    FbAtSender(f64),
}

struct Entry {
    t: f64,
    n: u64,
    ev: Ev,
}
impl PartialEq for Entry {
    fn eq(&self, o: &Self) -> bool {
        self.t == o.t && self.n == o.n
    }
}
impl Eq for Entry {}
impl PartialOrd for Entry {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Entry {
    fn cmp(&self, o: &Self) -> Ordering {
        o.t.total_cmp(&self.t).then(o.n.cmp(&self.n))
    }
}

struct Link {
    owd: f64,
    bytes_per_ms: f64,
    free_at: f64,
    fwd: Channel,
    rev: Channel,
    max_queue_ms: f64,
}

#[derive(Clone, Debug, Default)]
pub struct Res {
    pub data_pkts: f64,
    pub lost_orig: f64,
    pub rec_fec: f64,
    pub rec_retx: f64,
    pub rec_dup: f64,
    pub residual: f64,
    pub residual_video: f64,
    pub frames_video: f64,
    pub frames_lost_video: f64,
    pub frames_lost_key: f64,
    pub frames_audio: f64,
    pub frames_lost_audio: f64,
    pub freeze_ms: f64,
    pub freeze_events: f64,
    pub media_bytes: f64,
    pub parity_bytes: f64,
    pub retx_bytes: f64,
    pub dup_bytes: f64,
    pub fec_delay_mean: f64,
    pub fec_delay_p95: f64,
    pub nack_delay_mean: f64,
    pub nack_delay_p95: f64,
    pub max_queue_ms: f64,
    pub dur_min: f64,
}

impl Res {
    pub fn overhead_parity(&self) -> f64 {
        self.parity_bytes / self.media_bytes
    }
    pub fn overhead_total(&self) -> f64 {
        (self.parity_bytes + self.retx_bytes + self.dup_bytes) / self.media_bytes
    }
    pub fn residual_pct(&self) -> f64 {
        100.0 * self.residual / self.data_pkts
    }
    pub fn lost_pct(&self) -> f64 {
        100.0 * self.lost_orig / self.data_pkts
    }
    pub fn freeze_s_per_min(&self) -> f64 {
        self.freeze_ms / 1000.0 / self.dur_min
    }
    pub fn video_lost_per_min(&self) -> f64 {
        self.frames_lost_video / self.dur_min
    }
    pub fn audio_lost_per_min(&self) -> f64 {
        self.frames_lost_audio / self.dur_min
    }
}

/// Mean of several runs; `max_*` fields keep the worst run.
pub fn mean(rs: &[Res]) -> (Res, Res) {
    let n = rs.len() as f64;
    let mut m = Res::default();
    let mut w = Res::default();
    macro_rules! acc {
        ($($f:ident),*) => {
            $( m.$f = rs.iter().map(|r| r.$f).sum::<f64>() / n;
               w.$f = rs.iter().map(|r| r.$f).fold(f64::MIN, f64::max); )*
        };
    }
    acc!(data_pkts, lost_orig, rec_fec, rec_retx, rec_dup, residual, residual_video, frames_video,
        frames_lost_video, frames_lost_key, frames_audio, frames_lost_audio, freeze_ms, freeze_events,
        media_bytes, parity_bytes, retx_bytes, dup_bytes, fec_delay_mean, fec_delay_p95,
        nack_delay_mean, nack_delay_p95, max_queue_ms, dur_min);
    (m, w)
}

struct Sim<'a> {
    cfg: &'a Cfg,
    pol: &'a Policy,
    rng: Rng,
    heap: BinaryHeap<Entry>,
    evn: u64,
    frames: Vec<Frame>,
    data: Vec<Data>,
    blocks: Vec<Block>,
    links: Vec<Link>,
    main_q: VecDeque<Item>,
    retx_q: VecDeque<Item>,
    pacer_busy: bool,
    order: u64,
    // receiver
    highest: i64,
    rx_max_order: u64,
    last_rx_link: u8,
    bins_sent: Vec<u32>,
    bins_lost: Vec<u32>,
    // sender adaptive state
    fb_hist: VecDeque<(f64, f64)>,
    open_mat: Option<u32>,
    open_span: Option<u32>,
    span_ratio: f64,
    frag: u32,
    rtt: f64,
    win: f64,
    win_floor: f64,
    win_cap: f64,
    win_period_end: f64,
    win_period_max: f64,
    /// Initial repair RTO (probe RTO + reorder window), also used for the
    /// adaptive policy's round count.
    rto: f64,
    srtt_rep: f64,
    rttvar_rep: f64,
    have_rep: bool,
    base_owd: f64,
    res: Res,
    fec_delays: Vec<f64>,
    nack_delays: Vec<f64>,
}

impl<'a> Sim<'a> {
    fn push(&mut self, t: f64, ev: Ev) {
        self.evn += 1;
        self.heap.push(Entry { t, n: self.evn, ev });
    }

    fn known_dead(&self, l: usize, t: f64) -> bool {
        let d = self.cfg.detect_dead_ms;
        self.links[l].fwd.drops().iter().any(|&(s, e)| t >= s + d && t < e + d)
    }

    fn alive_links(&self, t: f64) -> Vec<usize> {
        let v: Vec<usize> = (0..self.links.len()).filter(|&l| !self.known_dead(l, t)).collect();
        if v.is_empty() { (0..self.links.len()).collect() } else { v }
    }

    /// Weighted round robin over alive links by capacity share.
    fn pick_link(&mut self, t: f64) -> usize {
        if self.links.len() == 1 {
            return 0;
        }
        // Earliest expected arrival (queue + one-way delay), which spreads
        // load by capacity and keeps reordering small.
        let alive = self.alive_links(t);
        let eta = |l: usize| self.links[l].free_at.max(t) + 1200.0 / self.links[l].bytes_per_ms + self.links[l].owd;
        let best = *alive.iter().min_by(|&&a, &&b| eta(a).total_cmp(&eta(b))).unwrap();
        best
    }

    fn other_link(&self, l: usize, t: f64) -> usize {
        let alive = self.alive_links(t);
        alive.iter().copied().find(|&x| x != l).unwrap_or(alive[0])
    }

    /// Receiver's repair RTO (§4.5): SRTT + max(4 RTTVAR, 1 ms) over measured
    /// NACK-to-retransmit times; before the first sample the initial value.
    fn repair_rto(&self) -> f64 {
        if self.have_rep { self.srtt_rep + (4.0 * self.rttvar_rep).max(1.0) } else { self.rto }
    }

    fn repair_sample(&mut self, x: f64) {
        if !self.have_rep {
            self.srtt_rep = x;
            self.rttvar_rep = x / 2.0;
            self.have_rep = true;
        } else {
            self.rttvar_rep = 0.75 * self.rttvar_rep + 0.25 * (self.srtt_rep - x).abs();
            self.srtt_rep = 0.875 * self.srtt_rep + 0.125 * x;
        }
    }

    /// Adaptive reorder window: grows to 5/4 of any sample at once, halves
    /// at most per 5 s hold period, never below the floor or 5/4 of the
    /// largest sample of the period that ended; capped.
    fn reorder_sample(&mut self, t: f64, x: f64) {
        while t >= self.win_period_end {
            let keep = (1.25 * self.win_period_max).max(self.win_floor);
            self.win = (self.win / 2.0).max(keep).max(self.win_floor);
            self.win_period_max = 0.0;
            self.win_period_end += 5000.0;
        }
        self.win_period_max = self.win_period_max.max(x);
        self.win = self.win.max(1.25 * x).min(self.win_cap);
    }

    fn rounds_available(&self) -> f64 {
        (self.cfg.budget_ms - 2.0 * self.win - self.rtt / 2.0) / self.rto
    }

    fn loss_est(&self, t: f64) -> f64 {
        let v: Vec<f64> = self.fb_hist.iter().filter(|(ts, _)| t - ts <= 5000.0).map(|&(_, l)| l).collect();
        if v.is_empty() { 0.0 } else { v.iter().sum::<f64>() / v.len() as f64 }
    }

    fn new_block(&mut self, kind: BlockKind) -> u32 {
        self.blocks.push(Block {
            kind,
            data: Vec::new(),
            parity_rx: Vec::new(),
            n_parity: 0,
            max_payload: 0,
            last_order: u64::MAX,
            done: false,
            open: true,
        });
        (self.blocks.len() - 1) as u32
    }

    fn enqueue_parity(&mut self, b: u32, from: usize, to: usize) {
        for i in from..to {
            self.main_q.push_back(Item { what: What::Parity(b, i as u16), retx: false, dup: false });
        }
    }

    fn close_block(&mut self, b: u32) {
        if let BlockKind::Mds { .. } = self.blocks[b as usize].kind {
            let blk = &mut self.blocks[b as usize];
            if !blk.open {
                return;
            }
            blk.open = false;
            let m = ((blk.data.len() as f64 * self.span_ratio).ceil() as usize).max(1);
            blk.kind = BlockKind::Mds { m };
            blk.n_parity = m;
            blk.parity_rx = vec![false; m];
            self.enqueue_parity(b, 0, m);
            if self.open_span == Some(b) {
                self.open_span = None;
            }
            return;
        }
        let blk = &mut self.blocks[b as usize];
        if !blk.open {
            return;
        }
        blk.open = false;
        let BlockKind::Mat { l, rows } = blk.kind else { unreachable!() };
        let n = blk.data.len();
        let nrows = n.div_ceil(l);
        let ncols = n.min(l);
        let row_par = if rows { nrows } else { 0 };
        // Row parity for a last partial row was not sent yet.
        let sent_rows = if rows { n / l } else { 0 };
        blk.n_parity = row_par + ncols;
        if rows && sent_rows < nrows {
            self.enqueue_parity(b, sent_rows, nrows);
        }
        self.enqueue_parity(b, row_par, row_par + ncols);
        if self.open_mat == Some(b) {
            self.open_mat = None;
        }
    }

    fn capture(&mut self, t: f64, f: u32) {
        let class = self.frames[f as usize].class;
        let deadline = self.frames[f as usize].t_cap + self.base_owd + self.cfg.budget_ms;
        let (mut scheme, mut protect) = (self.pol.scheme, self.pol.protect);
        let mut audio_dup = self.pol.audio_dup_ms;
        if let Some(a) = self.pol.adaptive {
            let ratio = a.level(self.loss_est(t), self.rounds_available());
            protect = Protect::AllVideo;
            scheme = if ratio > 0.0 { Scheme::Rs { k: a.k, ratio } } else { Scheme::None };
            if ratio > 0.0 {
                audio_dup = audio_dup.or(Some(30.0));
            }
        }
        let protected = class != Class::Audio
            && scheme != Scheme::None
            && (protect == Protect::AllVideo || class == Class::Key);
        // Redundancy comes out of the video bitrate (the bitrate controller
        // budgets the wire rate), so every policy puts the same rate on the wire.
        let ratio = match scheme {
            Scheme::None => 0.0,
            sc => sc.nominal_overhead(),
        };
        let mut cost = if protect == Protect::AllVideo { ratio } else { ratio * KEY_SHARE };
        if self.pol.key_dup && self.links.len() > 1 {
            cost += KEY_SHARE;
        }
        if audio_dup.is_some() {
            cost += 128.0 / (self.cfg.rate_kbps - 128.0);
        }
        let size_total = if class == Class::Audio {
            self.frame_bytes(class)
        } else {
            (self.frame_bytes(class) as f64 / (1.0 + cost)).round() as u32
        };
        let n = size_total.div_ceil(self.frag);
        let first = self.data.len() as u32;
        self.frames[f as usize].first_seq = first;
        self.frames[f as usize].n = n;
        for i in 0..n {
            let payload = if i + 1 == n { size_total - self.frag * (n - 1) } else { self.frag };
            self.data.push(Data {
                frame: f,
                deadline,
                block: u32::MAX,
                bytes: WIRE_OVERHEAD + MEDIA_HDR + payload,
                link: 0,
                sent: false,
                delivered: INF,
                how: 0,
                t_expect: INF,
                lost_orig: false,
                nack_sched: false,
                nack_tries: 0,
                defers: 0,
                last_resend: -INF,
                nack_t: INF,
                gap_t: INF,
            });
        }
        let seqs: Vec<u32> = (first..first + n).collect();
        if !protected {
            for &s in &seqs {
                self.main_q.push_back(Item { what: What::Data(s), retx: false, dup: false });
                let dup_key = class == Class::Key && self.pol.key_dup && self.links.len() > 1;
                if dup_key {
                    self.main_q.push_back(Item { what: What::Data(s), retx: false, dup: true });
                }
            }
            if class == Class::Audio {
                if let Some(d) = audio_dup {
                    let it = Item { what: What::Data(first), retx: false, dup: true };
                    if self.links.len() > 1 {
                        self.main_q.push_back(it);
                    } else {
                        self.push(t + d, Ev::Enqueue(it));
                    }
                }
            }
        } else {
            match scheme {
                Scheme::XorRow { k } | Scheme::Rs { k, .. } => {
                    let nb = (n as usize).div_ceil(k);
                    let base = n as usize / nb;
                    let extra = n as usize % nb;
                    let mut idx = 0usize;
                    for bi in 0..nb {
                        let sz = base + usize::from(bi < extra);
                        let m = match scheme {
                            Scheme::XorRow { .. } => 1,
                            Scheme::Rs { ratio, .. } => ((sz as f64 * ratio).ceil() as usize).max(1),
                            _ => unreachable!(),
                        };
                        let b = self.new_block(BlockKind::Mds { m });
                        let part = &seqs[idx..idx + sz];
                        let mut maxp = 0;
                        for &s in part {
                            self.data[s as usize].block = b;
                            maxp = maxp.max(self.data[s as usize].bytes - WIRE_OVERHEAD - MEDIA_HDR);
                            self.main_q.push_back(Item { what: What::Data(s), retx: false, dup: false });
                        }
                        let blk = &mut self.blocks[b as usize];
                        blk.data = part.to_vec();
                        blk.n_parity = m;
                        blk.parity_rx = vec![false; m];
                        blk.max_payload = maxp;
                        blk.open = false;
                        self.enqueue_parity(b, 0, m);
                        idx += sz;
                    }
                }
                Scheme::Xor2D { l, d, rows, flush_ms } => {
                    for &s in &seqs {
                        let b = match self.open_mat {
                            Some(b) => b,
                            None => {
                                let b = self.new_block(BlockKind::Mat { l, rows });
                                self.blocks[b as usize].parity_rx = vec![false; d + l];
                                self.open_mat = Some(b);
                                self.push(t + flush_ms, Ev::Flush(b));
                                b
                            }
                        };
                        self.data[s as usize].block = b;
                        self.main_q.push_back(Item { what: What::Data(s), retx: false, dup: false });
                        let p = self.data[s as usize].bytes - WIRE_OVERHEAD - MEDIA_HDR;
                        let blk = &mut self.blocks[b as usize];
                        blk.data.push(s);
                        blk.max_payload = blk.max_payload.max(p);
                        let len = blk.data.len();
                        if rows && len % l == 0 {
                            // Row parity right after its row; index = row.
                            let r = len / l - 1;
                            self.main_q.push_back(Item { what: What::Parity(b, r as u16), retx: false, dup: false });
                        }
                        if len == l * d {
                            self.close_block(b);
                        }
                    }
                }
                Scheme::RsSpan { span_ms, ratio } => {
                    for &s in &seqs {
                        let b = match self.open_span {
                            Some(b) => b,
                            None => {
                                let b = self.new_block(BlockKind::Mds { m: 0 });
                                self.open_span = Some(b);
                                self.span_ratio = ratio;
                                self.push(t + span_ms, Ev::Flush(b));
                                b
                            }
                        };
                        self.data[s as usize].block = b;
                        self.main_q.push_back(Item { what: What::Data(s), retx: false, dup: false });
                        let p = self.data[s as usize].bytes - WIRE_OVERHEAD - MEDIA_HDR;
                        let blk = &mut self.blocks[b as usize];
                        blk.data.push(s);
                        blk.max_payload = blk.max_payload.max(p);
                    }
                }
                Scheme::None => unreachable!(),
            }
        }
        self.kick_pacer(t);
    }

    fn frame_bytes(&self, class: Class) -> u32 {
        let v_bytes_per_ms = (self.cfg.rate_kbps - 128.0) / 8.0;
        let gop_bytes = v_bytes_per_ms * GOP_FRAMES as f64 * 1000.0 / FPS;
        let delta = gop_bytes / (GOP_FRAMES as f64 - 1.0 + KEY_FACTOR);
        match class {
            Class::Audio => AUDIO_BYTES,
            Class::Delta => delta.round() as u32,
            Class::Key => (delta * KEY_FACTOR).round() as u32,
        }
    }

    fn kick_pacer(&mut self, t: f64) {
        if !self.pacer_busy && (!self.main_q.is_empty() || !self.retx_q.is_empty()) {
            self.pacer_busy = true;
            self.push(t, Ev::Pacer);
        }
    }

    fn pacer(&mut self, t: f64) {
        let it = match self.retx_q.pop_front().or_else(|| self.main_q.pop_front()) {
            Some(it) => it,
            None => {
                self.pacer_busy = false;
                return;
            }
        };
        // Parity of a block whose data is all sent: send it on a link like data.
        let link = match it.what {
            What::Data(s) => {
                if it.retx {
                    let ol = self.data[s as usize].link as usize;
                    if self.links.len() > 1 { self.other_link(ol, t) } else { 0 }
                } else if it.dup {
                    let ol = self.data[s as usize].link as usize;
                    if self.links.len() > 1 { self.other_link(ol, t) } else { 0 }
                } else {
                    self.pick_link(t)
                }
            }
            What::Parity(..) => self.pick_link(t),
        };
        self.order += 1;
        let order = self.order;
        let bytes = match it.what {
            What::Data(s) => self.data[s as usize].bytes,
            What::Parity(b, _) => WIRE_OVERHEAD + FEC_HDR + SHARD_LEN_FIELD + MEDIA_HDR + self.blocks[b as usize].max_payload,
        };
        match it.what {
            What::Data(_) if it.retx => self.res.retx_bytes += bytes as f64,
            What::Data(_) if it.dup => self.res.dup_bytes += bytes as f64,
            What::Data(_) => self.res.media_bytes += bytes as f64,
            What::Parity(..) => self.res.parity_bytes += bytes as f64,
        }
        if let What::Parity(b, _) = it.what {
            let blk = &mut self.blocks[b as usize];
            blk.last_order = if blk.last_order == u64::MAX { order } else { blk.last_order.max(order) };
        }
        let lk = &mut self.links[link];
        let dep = lk.free_at.max(t) + bytes as f64 / lk.bytes_per_ms;
        let qd = dep - t;
        let mut lost = qd > QUEUE_LIMIT_MS;
        if !lost {
            lk.free_at = dep;
            lk.max_queue_ms = lk.max_queue_ms.max(qd);
            lost = lk.fwd.lost(dep, &mut self.rng);
        }
        let arr = dep + lk.owd;
        if let What::Data(s) = it.what {
            let d = &mut self.data[s as usize];
            if !it.retx && !it.dup {
                d.sent = true;
                d.link = link as u8;
                d.t_expect = arr;
                d.lost_orig = lost;
                let bin = (arr / 100.0) as usize;
                // The loss estimate for adaptive FEC leaves out link drops
                // (the receiver sees them as an arrival gap of 100 ms or
                // more): FEC cannot repair them, and parity sent after one
                // only competes with the retransmits.
                let in_gap = self.links[link].fwd.in_drop(dep);
                if bin < self.bins_sent.len() && !in_gap {
                    self.bins_sent[bin] += 1;
                    self.bins_lost[bin] += u32::from(lost);
                }
            }
        }
        if !lost {
            self.push(arr, Ev::Arrive { what: it.what, link: link as u8, order, retx: it.retx, dup: it.dup });
        }
        self.push(t + 1.0 / PACER_PER_MS, Ev::Pacer);
    }

    fn mark(&mut self, s: u32, t: f64, how: u8) {
        let d = &mut self.data[s as usize];
        if d.delivered == INF {
            d.delivered = t;
            d.how = how;
        }
    }

    fn try_decode(&mut self, b: u32, t: f64) {
        let blk = &self.blocks[b as usize];
        if blk.done {
            return;
        }
        let have = |s: &u32| self.data[*s as usize].delivered <= t;
        match blk.kind {
            BlockKind::Mds { .. } => {
                if blk.open {
                    return;
                }
                let rx = blk.data.iter().filter(|s| have(s)).count() + blk.parity_rx.iter().filter(|&&p| p).count();
                if rx >= blk.data.len() {
                    let miss: Vec<u32> = blk.data.iter().copied().filter(|s| !have(s)).collect();
                    self.blocks[b as usize].done = true;
                    for s in miss {
                        self.mark(s, t, 2);
                    }
                }
            }
            BlockKind::Mat { l, rows } => {
                let n = blk.data.len();
                let mut avail: Vec<bool> = blk.data.iter().map(|s| have(s)).collect();
                let par = blk.parity_rx.clone();
                let data = blk.data.clone();
                mat_peel(n, l, rows, &mut avail, &par);
                let all = avail.iter().all(|&a| a);
                for (i, &s) in data.iter().enumerate() {
                    if avail[i] {
                        self.mark(s, t, 2);
                    }
                }
                if all && !self.blocks[b as usize].open {
                    self.blocks[b as usize].done = true;
                }
            }
        }
    }

    fn arrive(&mut self, t: f64, what: What, link: u8, order: u64, retx: bool, dup: bool) {
        self.rx_max_order = self.rx_max_order.max(order);
        self.last_rx_link = link;
        match what {
            What::Data(s) => {
                // Reorder sample (SWIRL-96): an original that fills a gap.
                if !retx && !dup && self.data[s as usize].gap_t < t {
                    let x = t - self.data[s as usize].gap_t;
                    self.reorder_sample(t, x);
                }
                // Karn: sample only seqs NACKed once.
                if retx && self.data[s as usize].nack_tries == 1 && self.data[s as usize].nack_t < t {
                    let x = t - self.data[s as usize].nack_t;
                    self.repair_sample(x);
                }
                self.mark(s, t, if retx { 3 } else if dup { 4 } else { 1 });
                if (s as i64) > self.highest {
                    if self.cfg.nack != Nack::Off {
                        for g in (self.highest + 1) as u32..s {
                            if self.data[g as usize].delivered == INF && !self.data[g as usize].nack_sched {
                                self.data[g as usize].nack_sched = true;
                                self.data[g as usize].gap_t = t;
                                let w = self.win;
                                self.push(t + w, Ev::NackCheck(g));
                            }
                        }
                    }
                    self.highest = s as i64;
                }
                let b = self.data[s as usize].block;
                if b != u32::MAX {
                    self.try_decode(b, t);
                }
            }
            What::Parity(b, i) => {
                self.blocks[b as usize].parity_rx[i as usize] = true;
                self.try_decode(b, t);
            }
        }
    }

    fn nack_check(&mut self, t: f64, s: u32) {
        let (delivered, deadline, b) = {
            let d = &self.data[s as usize];
            (d.delivered, d.deadline, d.block)
        };
        if delivered <= t || t + self.rtt / 2.0 > deadline {
            return;
        }
        let gap_t = self.data[s as usize].gap_t;
        if self.data[s as usize].nack_tries == 0 && t < gap_t + self.win && gap_t + self.win + self.rtt / 2.0 < deadline {
            let w = gap_t + self.win;
            self.push(w, Ev::NackCheck(s));
            return;
        }
        if b != u32::MAX {
            let blk = &self.blocks[b as usize];
            // Wait until the block has settled (a packet sent after its last
            // shard arrived), so FEC gets its chance before a NACK.
            if !blk.done && (blk.open || self.rx_max_order <= blk.last_order) && self.data[s as usize].defers < 400 {
                self.data[s as usize].defers += 1;
                self.push(t + 5.0, Ev::NackCheck(s));
                return;
            }
            // Partial NACK: with an MDS block only (needed) more packets are
            // required, not every missing one.
            if let BlockKind::Mds { .. } = blk.kind {
                let have = |x: &u32| self.data[*x as usize].delivered <= t;
                let rx = blk.data.iter().filter(|x| have(x)).count() + blk.parity_rx.iter().filter(|&&p| p).count();
                let needed = blk.data.len().saturating_sub(rx);
                let rank = blk.data.iter().filter(|x| !have(x)).position(|&x| x == s).unwrap_or(0);
                if rank >= needed {
                    let r = self.repair_rto();
                    self.push(t + r, Ev::NackCheck(s));
                    return;
                }
            }
        }
        if self.cfg.nack == Nack::One && self.data[s as usize].nack_tries >= 1 {
            return;
        }
        self.data[s as usize].nack_tries += 1;
        self.data[s as usize].nack_t = t;
        let l = self.last_rx_link as usize;
        if !self.links[l].rev.lost(t, &mut self.rng) {
            let o = self.links[l].owd;
            self.push(t + o, Ev::NackAtSender(s));
        }
        if self.cfg.nack == Nack::Full {
            let r = self.repair_rto();
            self.push(t + r, Ev::NackCheck(s));
        }
    }

    fn nack_at_sender(&mut self, t: f64, s: u32) {
        let owd = self.base_owd;
        // The sender's SRTT comes from probes, which wait in the same
        // bottleneck queue: base RTT plus the current queue delay.
        let ql = if self.links.len() > 1 { self.other_link(self.data[s as usize].link as usize, t) } else { 0 };
        let srtt = self.rtt + (self.links[ql].free_at - t).max(0.0);
        let d = &mut self.data[s as usize];
        if t + owd > d.deadline || t - d.last_resend < srtt {
            return;
        }
        d.last_resend = t;
        self.retx_q.push_back(Item { what: What::Data(s), retx: true, dup: false });
        self.kick_pacer(t);
    }

    fn fb_tick(&mut self, t: f64) {
        let hi = (t / 100.0) as usize;
        let lo = hi.saturating_sub(10);
        let (mut s, mut l) = (0u32, 0u32);
        for i in lo..hi.min(self.bins_sent.len()) {
            s += self.bins_sent[i];
            l += self.bins_lost[i];
        }
        let loss = if s > 0 { l as f64 / s as f64 } else { 0.0 };
        let lk = self.last_rx_link as usize;
        if !self.links[lk].rev.lost(t, &mut self.rng) {
            let o = self.links[lk].owd;
            self.push(t + o, Ev::FbAtSender(loss));
        }
        if t < self.cfg.dur_ms {
            self.push(t + 100.0, Ev::FbTick);
        }
    }

    fn run(mut self) -> Res {
        let end = self.cfg.dur_ms + self.cfg.budget_ms + 2000.0;
        while let Some(Entry { t, ev, .. }) = self.heap.pop() {
            if t > end {
                break;
            }
            match ev {
                Ev::Capture(f) => self.capture(t, f),
                Ev::Pacer => self.pacer(t),
                Ev::Arrive { what, link, order, retx, dup } => self.arrive(t, what, link, order, retx, dup),
                Ev::NackCheck(s) => self.nack_check(t, s),
                Ev::NackAtSender(s) => self.nack_at_sender(t, s),
                Ev::Enqueue(it) => {
                    self.main_q.push_back(it);
                    self.kick_pacer(t);
                }
                Ev::Flush(b) => {
                    self.close_block(b);
                    self.kick_pacer(t);
                }
                Ev::FbTick => self.fb_tick(t),
                Ev::FbAtSender(l) => {
                    self.fb_hist.push_back((t, l));
                    while self.fb_hist.front().is_some_and(|(ts, _)| t - ts > 5000.0) {
                        self.fb_hist.pop_front();
                    }
                }
            }
        }
        self.finish()
    }

    fn finish(mut self) -> Res {
        let mut r = std::mem::take(&mut self.res);
        let mut frame_ok = vec![true; self.frames.len()];
        for d in &self.data {
            if !d.sent {
                continue;
            }
            r.data_pkts += 1.0;
            let ok = d.delivered <= d.deadline;
            if d.lost_orig {
                r.lost_orig += 1.0;
                if ok {
                    match d.how {
                        2 => {
                            r.rec_fec += 1.0;
                            self.fec_delays.push(d.delivered - d.t_expect);
                        }
                        3 => {
                            r.rec_retx += 1.0;
                            self.nack_delays.push(d.delivered - d.t_expect);
                        }
                        4 => r.rec_dup += 1.0,
                        _ => {}
                    }
                }
            }
            if !ok {
                r.residual += 1.0;
                if self.frames[d.frame as usize].class != Class::Audio {
                    r.residual_video += 1.0;
                }
                frame_ok[d.frame as usize] = false;
            }
        }
        // Freeze model: a lost video frame freezes the picture until the next
        // delivered natural keyframe, or until the requested keyframe is
        // released (request at the lost frame's release + one-way delay +
        // encoder reaction, then a full budget), whichever is first.
        let mut frozen = false;
        let (mut start, mut req_rel) = (0.0, 0.0);
        for (i, f) in self.frames.iter().enumerate() {
            if f.t_cap > self.cfg.dur_ms {
                break;
            }
            let ok = frame_ok[i];
            match f.class {
                Class::Audio => {
                    r.frames_audio += 1.0;
                    if !ok {
                        r.frames_lost_audio += 1.0;
                    }
                    continue;
                }
                Class::Key | Class::Delta => {
                    r.frames_video += 1.0;
                    if !ok {
                        r.frames_lost_video += 1.0;
                        if f.class == Class::Key {
                            r.frames_lost_key += 1.0;
                        }
                    }
                }
            }
            let rel = f.t_cap + self.base_owd + self.cfg.budget_ms;
            if frozen {
                if f.class == Class::Key && ok && rel < req_rel {
                    r.freeze_ms += rel - start;
                    frozen = false;
                    continue;
                } else if rel >= req_rel {
                    r.freeze_ms += req_rel - start;
                    frozen = false;
                } else {
                    continue;
                }
            }
            if !ok {
                frozen = true;
                start = rel;
                req_rel = rel + self.base_owd + ENCODER_REACTION_MS + self.base_owd + self.cfg.budget_ms;
                r.freeze_events += 1.0;
            }
        }
        if frozen {
            r.freeze_ms += (self.cfg.dur_ms + self.base_owd + self.cfg.budget_ms).min(req_rel) - start;
        }
        let stat = |v: &mut Vec<f64>| -> (f64, f64) {
            if v.is_empty() {
                return (0.0, 0.0);
            }
            v.sort_by(f64::total_cmp);
            let m = v.iter().sum::<f64>() / v.len() as f64;
            (m, v[((v.len() as f64 * 0.95) as usize).min(v.len() - 1)])
        };
        (r.fec_delay_mean, r.fec_delay_p95) = stat(&mut self.fec_delays);
        (r.nack_delay_mean, r.nack_delay_p95) = stat(&mut self.nack_delays);
        r.max_queue_ms = self.links.iter().map(|l| l.max_queue_ms).fold(0.0, f64::max);
        r.dur_min = self.cfg.dur_ms / 60000.0;
        r
    }
}

/// Iterative (peeling) decoding of an L-column XOR matrix over `n` data
/// packets: `par[r]` row parity r (if `rows`), then `par[row_par + c]` column
/// parity c. Marks every data packet that can be rebuilt in `avail`.
pub fn mat_peel(n: usize, l: usize, rows: bool, avail: &mut [bool], par: &[bool]) {
    let nrows = n.div_ceil(l);
    let ncols = n.min(l);
    let row_par = if rows { nrows } else { 0 };
    let mut progress = true;
    while progress {
        progress = false;
        if rows {
            for r in 0..nrows {
                if !par[r] {
                    continue;
                }
                let miss: Vec<usize> = (r * l..((r + 1) * l).min(n)).filter(|&i| !avail[i]).collect();
                if miss.len() == 1 {
                    avail[miss[0]] = true;
                    progress = true;
                }
            }
        }
        for c in 0..ncols {
            if !par[row_par + c] {
                continue;
            }
            let miss: Vec<usize> = (c..n).step_by(l).filter(|&i| !avail[i]).collect();
            if miss.len() == 1 {
                avail[miss[0]] = true;
                progress = true;
            }
        }
    }
}

pub fn run(cfg: &Cfg, pol: &Policy) -> Res {
    let mut rng = Rng::new(cfg.seed);
    let horizon = cfg.dur_ms + cfg.budget_ms + 3000.0;
    let offered = cfg.rate_kbps / 8.0;
    let links: Vec<Link> = cfg
        .links
        .iter()
        .map(|lc| {
            let drops = make_drops(&lc.fwd, horizon, &mut rng);
            let fwd = Channel::new(&lc.fwd, horizon, drops.clone(), &mut rng);
            let rev = Channel::new(&lc.rev, horizon, drops, &mut rng);
            Link {
                owd: lc.owd_ms,
                bytes_per_ms: offered * cfg.headroom * lc.share,
                free_at: 0.0,
                fwd,
                rev,
                max_queue_ms: 0.0,
            }
        })
        .collect();
    let base_owd = cfg.links.iter().map(|l| l.owd_ms).fold(INF, f64::min);
    let rtt = 2.0 * base_owd;
    // The adaptive reorder window (SWIRL-96) grows to cover the measured
    // reordering; here: the one-way delay spread between links, x 5/4.
    let spread = cfg.links.iter().map(|l| l.owd_ms).fold(0.0, f64::max) - base_owd;
    let win = (rtt / 4.0).max(10.0).max(1.25 * spread + 10.0).min(250.0f64.min(cfg.budget_ms / 8.0));
    let frag = if pol.fec_capable() { FRAG_FEC } else { FRAG_NO_FEC };
    let mut sim = Sim {
        cfg,
        pol,
        rng,
        heap: BinaryHeap::new(),
        evn: 0,
        frames: Vec::new(),
        data: Vec::new(),
        blocks: Vec::new(),
        links,
        main_q: VecDeque::new(),
        retx_q: VecDeque::new(),
        pacer_busy: false,
        order: 0,
        highest: -1,
        rx_max_order: 0,
        last_rx_link: 0,
        bins_sent: vec![0; (horizon / 100.0) as usize + 2],
        bins_lost: vec![0; (horizon / 100.0) as usize + 2],
        fb_hist: VecDeque::new(),
        open_mat: None,
        open_span: None,
        span_ratio: 0.0,
        frag,
        rtt,
        win,
        win_floor: (rtt / 4.0).max(10.0),
        win_cap: 250.0f64.min(cfg.budget_ms / 8.0),
        win_period_end: 5000.0,
        win_period_max: 0.0,
        rto: 1.25 * rtt + win,
        srtt_rep: 0.0,
        rttvar_rep: 0.0,
        have_rep: false,
        base_owd,
        res: Res::default(),
        fec_delays: Vec::new(),
        nack_delays: Vec::new(),
    };
    // Frames in capture order: audio every 21.33 ms, video every 33.33 ms.
    let mut caps: Vec<(f64, Class)> = Vec::new();
    let mut t = 0.0;
    while t < cfg.dur_ms {
        caps.push((t, Class::Audio));
        t += AUDIO_PERIOD_MS;
    }
    let mut i = 0u32;
    loop {
        let t = i as f64 * 1000.0 / FPS + 0.5;
        if t >= cfg.dur_ms {
            break;
        }
        caps.push((t, if i % GOP_FRAMES == 0 { Class::Key } else { Class::Delta }));
        i += 1;
    }
    caps.sort_by(|a, b| a.0.total_cmp(&b.0));
    for (t, class) in caps {
        sim.frames.push(Frame { t_cap: t, class, first_seq: 0, n: 0 });
    }
    for f in 0..sim.frames.len() {
        let t = sim.frames[f].t_cap;
        sim.push(t, Ev::Capture(f as u32));
    }
    sim.push(100.0, Ev::FbTick);
    sim.run()
}
