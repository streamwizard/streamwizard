//! Signals of the comparison candidates A, B and C (SWIRL-44 spike).
//! Candidate D, the one built, uses the production estimator
//! (`ingest::bitrate::Estimator`, SWIRL-38); this file keeps what only the
//! comparison needs (packet groups, playout headroom, NACK and drop
//! counts) and shares the window helpers with it.
//!
//! What the ingest can measure per session without a wire change: every
//! signal here comes from `DATA` as it arrives
//! (server arrival time, `seq`, `tx_counter`, the frame's `capture_ts`,
//! fragment index and count), the receiver's playout events, the NACKs it
//! sent and its probe RTT. `DATA` carries no per-packet send time; the
//! phone sends each frame as one burst at capture time (no pacer), so
//! `capture_ts` is the send time of all of a frame's packets.
//!
//! - **Excess delay** of a packet: `arrival − capture_ts − base`, where
//!   `base` is the smallest `arrival − capture_ts` over the last 30 s (the
//!   clock difference plus the fastest path, like the playout clock). It is
//!   queueing plus jitter plus, for packets late in a frame, the frame's
//!   own serialization at the bottleneck.
//! - **Queue estimate** `q`: the minimum excess delay over a short window
//!   (default 200 ms). A standing or growing queue raises it; a keyframe
//!   burst or a jitter peak raises only the maximum. This is the
//!   "min-filtered delay" of BBR (Cardwell et al., ACM Queue 2016) and
//!   LEDBAT (RFC 6817), on one-way delay.
//! - **Receive rate**: datagram bytes (originals and retransmits) per
//!   arrival time; **offered rate**: original bytes per capture time (the
//!   phone's send rate, as far as it arrived).
//! - **Loss**: originals missing at first sight (a `seq` gap), per seq
//!   expected. A retransmit is a packet behind the newest `seq` (one path,
//!   in order; with bonding `tx_counter` tells it, §4.5).
//! - **Dispersion**: bytes after the first packet of a frame burst ÷ the
//!   time between its first and last arrival. A burst enters the
//!   bottleneck at once, so it leaves at the bottleneck rate even when the
//!   link is not full (packet-train probing, Keshav 1991 / Jacobson 1988).
//! - **Playout headroom**: `release_at − completion` of each frame.

use std::collections::VecDeque;

use protocol::{FrameType, Receiver};

use ingest::bitrate::{SlidingMin, WindowSum};

use crate::harness::{DataArrival, PlayoutSignal};

#[derive(Debug, Clone)]
struct FrameTrack {
    frame_seq: u32,
    capture_ts: u64,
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

/// A finished frame group (one frame's original packets), for delay
/// gradient estimators.
#[derive(Debug, Clone, Copy)]
pub struct Group {
    /// Phone send time (= capture time), phone clock µs.
    pub send_us: u64,
    pub last_arrival_us: u64,
    pub wire_bytes: u64,
    pub packets: u16,
}

/// Per-session signal state, fed with every opened `DATA` packet and
/// every playout event.
#[derive(Debug, Clone)]
pub struct Signals {
    /// 1 s buckets of the minimum `arrival − capture_ts` (30 buckets).
    base_buckets: VecDeque<(u64, i64)>,
    qmin: SlidingMin,
    recv: WindowSum,
    recv_short: WindowSum,
    offered: WindowSum,
    newest_capture: u64,
    max_seq: Option<u32>,
    /// 100 ms buckets: (start, expected, missing) over 1 s.
    loss_buckets: VecDeque<(u64, u64, u64)>,
    nacked: WindowSum,
    video_drops: WindowSum,
    frames: VecDeque<FrameTrack>,
    /// (bytes after the first packet, dispersion µs) over 2 s.
    disp_bytes: WindowSum,
    disp_us: WindowSum,
    headroom: SlidingMin,
    /// First arrival and approximate bytes of the newest keyframe.
    pub last_key: Option<(u64, u64)>,
    pub last_data_us: Option<u64>,
    /// Finished groups not yet taken by the estimator.
    groups: VecDeque<Group>,
    pub data_packets: u64,
}

pub const QUEUE_WINDOW_US: u64 = 200_000;
pub const DISPERSION_WINDOW_US: u64 = 2_000_000;

impl Default for Signals {
    fn default() -> Self {
        Self::new(QUEUE_WINDOW_US)
    }
}

impl Signals {
    pub fn new(queue_window_us: u64) -> Self {
        Self {
            base_buckets: VecDeque::new(),
            qmin: SlidingMin::new(queue_window_us),
            recv: WindowSum::new(500_000),
            recv_short: WindowSum::new(200_000),
            offered: WindowSum::new(500_000),
            newest_capture: 0,
            max_seq: None,
            loss_buckets: VecDeque::new(),
            nacked: WindowSum::new(1_000_000),
            video_drops: WindowSum::new(1_000_000),
            frames: VecDeque::new(),
            disp_bytes: WindowSum::new(DISPERSION_WINDOW_US),
            disp_us: WindowSum::new(DISPERSION_WINDOW_US),
            headroom: SlidingMin::new(500_000),
            last_key: None,
            last_data_us: None,
            groups: VecDeque::new(),
            data_packets: 0,
        }
    }

    fn base(&self) -> Option<i64> {
        self.base_buckets.iter().map(|&(_, m)| m).min()
    }

    pub fn on_data(&mut self, a: &DataArrival, rx: &Receiver) {
        let now = a.now_us;
        let h = &a.header;
        self.data_packets += 1;
        // A seq gap after an outage is not loss the sender caused.
        let after_outage = self.last_data_us.is_some_and(|t| now > t + 300_000);
        self.last_data_us = Some(now);
        self.recv.push(now, a.wire_len as u64);
        self.recv_short.push(now, a.wire_len as u64);
        let retransmit = self
            .max_seq
            .is_some_and(|m| (h.seq.wrapping_sub(m) as i32) <= 0);
        // Loss: originals missing at first sight.
        let bucket = now / 100_000 * 100_000;
        if self
            .loss_buckets
            .back()
            .is_none_or(|&(b, _, _)| b != bucket)
        {
            self.loss_buckets.push_back((bucket, 0, 0));
        }
        while self
            .loss_buckets
            .front()
            .is_some_and(|&(b, _, _)| b + 1_000_000 <= now)
        {
            self.loss_buckets.pop_front();
        }
        if !retransmit {
            let advance = match self.max_seq {
                Some(m) if !after_outage => u64::from(h.seq.wrapping_sub(m)),
                _ => 1,
            };
            let b = self.loss_buckets.back_mut().expect("bucket");
            b.1 += advance;
            b.2 += advance - 1;
            self.max_seq = Some(h.seq);
        }
        if retransmit {
            self.on_retransmit(a, rx);
            return;
        }
        // Delay.
        let owd = now as i64 - h.capture_ts as i64;
        let sec = now / 1_000_000;
        match self.base_buckets.back_mut() {
            Some((s, m)) if *s == sec => *m = (*m).min(owd),
            _ => self.base_buckets.push_back((sec, owd)),
        }
        while self.base_buckets.len() > 30 {
            self.base_buckets.pop_front();
        }
        let excess = owd - self.base().expect("base");
        self.qmin.push(now, excess);
        // Offered rate on the phone's clock.
        if h.capture_ts > self.newest_capture {
            self.newest_capture = h.capture_ts;
        }
        self.offered.push(h.capture_ts, a.wire_len as u64);
        // Frame groups.
        self.on_fragment(a, rx);
    }

    /// A retransmit completes its frame but is no dispersion sample.
    fn on_retransmit(&mut self, a: &DataArrival, rx: &Receiver) {
        let now = a.now_us;
        let Some(f) = self
            .frames
            .iter_mut()
            .rev()
            .find(|f| f.frame_seq == a.header.frame_seq)
        else {
            return;
        };
        f.clean = false;
        f.got += 1;
        if !f.done && f.got >= f.frag_count {
            f.done = true;
            if let Some(release) = rx.release_at(f.capture_ts) {
                self.headroom.push(now, release as i64 - now as i64);
            }
        }
    }

    fn on_fragment(&mut self, a: &DataArrival, rx: &Receiver) {
        let now = a.now_us;
        let h = &a.header;
        let new = self
            .frames
            .back()
            .is_none_or(|f| f.frame_seq != h.frame_seq);
        if new {
            // The previous frame's burst is over: close its group.
            if let Some(prev) = self.frames.back() {
                self.groups.push_back(Group {
                    send_us: prev.capture_ts,
                    last_arrival_us: prev.last_arrival,
                    wire_bytes: prev.wire_bytes,
                    packets: prev.got,
                });
                if self.groups.len() > 256 {
                    self.groups.pop_front();
                }
            }
            if h.frame_type == FrameType::VideoKey {
                self.last_key = Some((now, u64::from(h.frag_count) * 1200));
            }
            self.frames.push_back(FrameTrack {
                frame_seq: h.frame_seq,
                capture_ts: h.capture_ts,
                frag_count: h.frag_count,
                got: 0,
                clean: h.frag_index == 0,
                next_frag: h.frag_index,
                wire_bytes: 0,
                first_len: a.wire_len as u64,
                first_arrival: now,
                last_arrival: now,
                done: false,
            });
            if self.frames.len() > 32 {
                self.frames.pop_front();
            }
        }
        let f = self.frames.back_mut().expect("frame");
        if h.frag_index != f.next_frag {
            f.clean = false;
        }
        f.next_frag = h.frag_index + 1;
        f.got += 1;
        f.wire_bytes += a.wire_len as u64;
        f.last_arrival = now;
        if !f.done && f.got >= f.frag_count {
            f.done = true;
            if let Some(release) = rx.release_at(f.capture_ts) {
                self.headroom.push(now, release as i64 - now as i64);
            }
            if f.clean && f.frag_count >= 3 && f.last_arrival > f.first_arrival {
                self.disp_bytes.push(now, f.wire_bytes - f.first_len);
                self.disp_us.push(now, f.last_arrival - f.first_arrival);
            }
        }
    }

    pub fn on_playout(&mut self, now: u64, ev: &PlayoutSignal) {
        match ev {
            PlayoutSignal::Late { frame_type } if frame_type.is_video() => {
                self.video_drops.push(now, 1)
            }
            PlayoutSignal::Lost {
                count,
                frame_type: Some(ft),
            } if ft.is_video() => self.video_drops.push(now, u64::from(*count)),
            PlayoutSignal::Lost {
                count,
                frame_type: None,
            } => self.video_drops.push(now, u64::from(*count)),
            _ => {}
        }
    }

    pub fn on_nack(&mut self, now: u64, seqs: u32) {
        self.nacked.push(now, u64::from(seqs));
    }

    /// Queue estimate (min excess delay over the queue window), µs. `None`
    /// when nothing arrived in the window.
    pub fn queue_us(&mut self, now: u64) -> Option<i64> {
        self.qmin.get(now)
    }

    /// Receive rate over 500 ms, bit/s (all `DATA` datagrams).
    pub fn recv_bps(&mut self, now: u64) -> f64 {
        self.recv.per_s(now) * 8.0
    }

    /// Receive rate over 200 ms, bit/s.
    pub fn recv_bps_short(&mut self, now: u64) -> f64 {
        self.recv_short.per_s(now) * 8.0
    }

    /// Offered rate (original bytes per capture time, last 500 ms of
    /// capture time), bit/s.
    pub fn offered_bps(&mut self) -> f64 {
        let newest = self.newest_capture;
        self.offered.per_s(newest) * 8.0
    }

    /// Original loss over the last second, 0..1.
    pub fn loss(&self) -> f64 {
        let (e, m) = self
            .loss_buckets
            .iter()
            .fold((0, 0), |(e, m), &(_, be, bm)| (e + be, m + bm));
        if e == 0 { 0.0 } else { m as f64 / e as f64 }
    }

    pub fn nacked_seqs_1s(&mut self, now: u64) -> u64 {
        self.nacked.sum(now)
    }

    pub fn video_drops_1s(&mut self, now: u64) -> u64 {
        self.video_drops.sum(now)
    }

    /// Bottleneck rate from frame burst dispersion over 2 s, bit/s.
    pub fn dispersion_bps(&mut self, now: u64) -> Option<f64> {
        let us = self.disp_us.sum(now);
        let bytes = self.disp_bytes.sum(now);
        (us >= 5_000).then(|| bytes as f64 * 8.0 * 1e6 / us as f64)
    }

    /// Smallest playout headroom of frames completed in the last 500 ms.
    pub fn headroom_us(&mut self, now: u64) -> Option<i64> {
        self.headroom.get(now)
    }

    /// Next finished frame group (in arrival order).
    pub fn pop_group(&mut self) -> Option<Group> {
        self.groups.pop_front()
    }

    /// Time since the last `DATA`, µs (`None`: none yet).
    pub fn silence_us(&self, now: u64) -> Option<u64> {
        self.last_data_us.map(|t| now.saturating_sub(t))
    }

    /// Inside the shadow of the newest keyframe: from its first arrival
    /// until its bytes could have been sent `factor` times at `rate_bps`
    /// (`min_us..=cap_us`).
    pub fn in_keyframe_shadow(
        &self,
        t: u64,
        rate_bps: f64,
        factor: f64,
        min_us: u64,
        cap_us: u64,
    ) -> bool {
        let Some((at, bytes)) = self.last_key else {
            return false;
        };
        let rate = rate_bps.max(100_000.0);
        let shadow = ((bytes as f64 * 8.0 / rate * 1e6 * factor) as u64).clamp(min_us, cap_us);
        t >= at && t < at + shadow
    }
}
