//! Reorder buffer on the SRT sequence number with adaptive hold (SWIRL-468,
//! research note `srtla-receiver` §4.4).
//!
//! The links of a group have different delays, so SRT data arrives out of
//! order. libsrt 1.5.3's periodic NAK report would ask again for packets
//! still in flight on a slower link (architecture §15, "Spurious
//! retransmissions"). This buffer hands libsrt original data in sequence
//! order: a packet waits while a gap before it is open, until the gap fills
//! or the hold time passes; then the gap is given up and libsrt reports it.
//!
//! Only original data packets (R flag 0) are ordered. Control packets and
//! retransmissions come back from [`ReorderBuffer::push`] as
//! [`Pushed::PassThrough`] for the caller to forward at once.
//!
//! Use: after each `push`, forward a `PassThrough` packet first, then every
//! packet from [`ReorderBuffer::pop_ready`]. When idle, sleep until
//! [`ReorderBuffer::next_deadline`] and call `pop_ready` again.

use std::collections::VecDeque;
use std::fmt;
use std::time::{Duration, Instant};

use crate::LinkId;
use crate::srt::{self, SEQ_MASK, seq_diff, seq_lt};

mod lateness;

use lateness::Lateness;
pub use lateness::{MIN_HOLD, START_HOLD, START_PACKETS};

/// Largest `max_packets` a buffer takes (CPU per packet grows with it).
pub const MAX_PACKETS_LIMIT: usize = 16384;
/// Largest `max_hold` a buffer takes.
pub const MAX_HOLD_LIMIT: Duration = Duration::from_secs(10);

/// Limits of one group's buffer. [`ReorderBuffer`] clamps values out of
/// range; check them with [`ReorderConfig::validate`] when reading config.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReorderConfig {
    /// SRT latency of the stream: the hold never exceeds `latency / 8`.
    pub latency: Duration,
    /// Upper bound of the hold (`SWL_SRTLA_REORDER_MAX_MS`, 250 ms).
    pub max_hold: Duration,
    /// Most packets held at once, and the width of the sequence window: a
    /// jump of `max_packets` or more (either direction) is taken as a
    /// restart of the stream. `1..=MAX_PACKETS_LIMIT`.
    pub max_packets: usize,
    /// Most packet bytes held at once.
    pub max_bytes: usize,
}

impl ReorderConfig {
    /// Limits of an authorized group (design §4.2: 2048 packets, ~3 MB).
    pub fn new(latency: Duration) -> Self {
        Self {
            latency,
            max_hold: Duration::from_millis(250),
            max_packets: 2048,
            max_bytes: 3 << 20,
        }
    }

    /// Limits of a pending group (design §4.2: 64 packets, ~100 kB). Switch
    /// to [`ReorderConfig::new`] with [`ReorderBuffer::set_config`] on
    /// authorize.
    pub fn pending(latency: Duration) -> Self {
        Self {
            max_packets: 64,
            max_bytes: 100_000,
            ..Self::new(latency)
        }
    }

    /// `Err` with the reason if a limit is out of range.
    pub fn validate(&self) -> Result<(), &'static str> {
        if !(1..=MAX_PACKETS_LIMIT).contains(&self.max_packets) {
            return Err("max_packets must be 1 to 16384");
        }
        if self.max_hold > MAX_HOLD_LIMIT {
            return Err("max_hold must be at most 10 s");
        }
        Ok(())
    }

    fn clamped(self) -> Self {
        Self {
            max_packets: self.max_packets.clamp(1, MAX_PACKETS_LIMIT),
            max_hold: self.max_hold.min(MAX_HOLD_LIMIT),
            ..self
        }
    }
}

/// What [`ReorderBuffer::push`] did with a packet.
pub enum Pushed {
    /// Not ordered (control, retransmission, or behind the release point):
    /// forward it to libsrt now, before draining `pop_ready`.
    PassThrough(Vec<u8>),
    /// Taken in: held, or queued in order for `pop_ready`.
    Taken,
    /// A second copy of a packet the buffer already has: dropped.
    Duplicate,
}

impl fmt::Debug for Pushed {
    // Never print packet bytes.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::PassThrough(p) => write!(f, "PassThrough({} bytes)", p.len()),
            Self::Taken => f.write_str("Taken"),
            Self::Duplicate => f.write_str("Duplicate"),
        }
    }
}

/// Counters and current state, for stats.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ReorderStats {
    /// Current hold time.
    pub hold: Duration,
    /// Packets held right now.
    pub held_now: usize,
    /// Packets that had to wait for a gap.
    pub held: u64,
    /// Packets released with no gap before them given up.
    pub released_in_order: u64,
    /// Packets released past a given-up gap (hold timeout, overflow,
    /// reset or resync).
    pub released_by_timeout: u64,
    /// Sequence numbers given up (gaps libsrt will report).
    pub skipped: u64,
    /// Second copies dropped.
    pub duplicates: u64,
    /// Original packets behind the release point, passed through.
    pub late: u64,
    /// Times the buffer was full and gave up its oldest gap.
    pub overflow: u64,
    /// Sequence jumps of `max_packets` or more that restarted the buffer.
    pub resyncs: u64,
}

enum Slot {
    /// Not arrived yet: a gap.
    Empty,
    /// Arrived, waiting for the gap before it.
    Held(Vec<u8>),
    /// A retransmission of it already went to libsrt.
    Passed,
}

/// Reorder buffer of one group. No `Debug`: it holds packet bytes.
pub struct ReorderBuffer {
    cfg: ReorderConfig,
    /// Next sequence number libsrt should get; `None` before the first.
    next: Option<u32>,
    /// `slots[i]` is sequence `next + i`. Empty, or starts with a gap.
    /// At most `max_packets` long (the resync rule keeps it so).
    slots: VecDeque<Slot>,
    /// Held packets in arrival order; entries behind `next` are stale.
    arrivals: VecDeque<(Instant, u32)>,
    ready: Vec<Vec<u8>>,
    held_bytes: usize,
    hold: Duration,
    late: Lateness,
    stats: ReorderStats,
}

impl ReorderBuffer {
    pub fn new(cfg: ReorderConfig) -> Self {
        let cfg = cfg.clamped();
        let late = Lateness::default();
        let hold = late.hold(Instant::now(), &cfg);
        Self {
            cfg,
            next: None,
            slots: VecDeque::new(),
            arrivals: VecDeque::new(),
            ready: Vec::new(),
            held_bytes: 0,
            hold,
            late,
            stats: ReorderStats::default(),
        }
    }

    /// New limits, for example [`ReorderConfig::new`] once a pending group
    /// is authorized. A smaller cap gives up gaps at once.
    pub fn set_config(&mut self, cfg: ReorderConfig) {
        self.cfg = cfg.clamped();
        self.hold = self.late.hold(Instant::now(), &self.cfg);
        self.enforce_cap();
    }

    /// A packet arrived on `link` at `now`.
    ///
    /// One push may cost work up to `max_packets` (a jump, a resync, an
    /// overflow). The caller must rate-limit the packets of pending groups
    /// before they reach `push` (design §4.7 rule 5).
    pub fn push(&mut self, now: Instant, link: LinkId, pkt: Vec<u8>) -> Pushed {
        let Some(seq) = srt::data_seq(&pkt) else {
            return Pushed::PassThrough(pkt);
        };
        if srt::is_retransmit(&pkt) {
            self.mark_passed(seq);
            return Pushed::PassThrough(pkt);
        }
        let next = *self.next.get_or_insert(seq);
        let d = seq_diff(next, seq);
        if d.unsigned_abs() as usize >= self.cfg.max_packets {
            // Restart without a handshake we saw: start again from here.
            self.stats.resyncs += 1;
            self.reset(Some(seq));
            return self.push(now, link, pkt);
        }
        self.late.observe(now, link, seq);
        self.hold = self.late.hold(now, &self.cfg);
        if d < 0 {
            self.stats.late += 1;
            return Pushed::PassThrough(pkt);
        }
        let i = d as usize;
        if self.slots.len() <= i {
            self.slots.resize_with(i + 1, || Slot::Empty);
        }
        if !matches!(self.slots[i], Slot::Empty) {
            self.stats.duplicates += 1;
            return Pushed::Duplicate;
        }
        self.held_bytes += pkt.len();
        self.stats.held_now += 1;
        self.slots[i] = Slot::Held(pkt);
        if i == 0 {
            self.drain();
        } else {
            self.stats.held += 1;
            self.arrivals.push_back((now, seq));
            self.enforce_cap();
        }
        Pushed::Taken
    }

    /// Give up gaps whose hold has passed, then hand out every packet that
    /// libsrt may have now, in sequence order.
    pub fn pop_ready(&mut self, now: Instant) -> Vec<Vec<u8>> {
        self.hold = self.late.hold(now, &self.cfg);
        while let Some((t, seq)) = self.oldest_held() {
            if now < t + self.hold {
                break;
            }
            self.give_up_through(seq);
        }
        std::mem::take(&mut self.ready)
    }

    /// When the oldest held packet's hold ends: call `pop_ready` then.
    pub fn next_deadline(&self) -> Option<Instant> {
        let next = self.next?;
        self.arrivals
            .iter()
            .find(|&&(_, s)| !seq_lt(s, next))
            .map(|&(t, _)| t + self.hold)
    }

    /// Release everything held (into `pop_ready`) and start again at `next`
    /// (a new handshake's initial sequence number), or at the next packet.
    pub fn reset(&mut self, next: Option<u32>) {
        for slot in self.slots.drain(..) {
            if let Slot::Held(p) = slot {
                self.stats.released_by_timeout += 1;
                self.ready.push(p);
            }
        }
        self.arrivals.clear();
        self.held_bytes = 0;
        self.stats.held_now = 0;
        self.late.clear_frontier();
        self.next = next;
    }

    /// The registry dropped `link`: its lateness no longer counts.
    pub fn remove_link(&mut self, link: LinkId) {
        self.late.remove_link(link);
    }

    pub fn stats(&self) -> ReorderStats {
        ReorderStats {
            hold: self.hold,
            ..self.stats
        }
    }

    fn advance(&mut self) {
        self.next = self.next.map(|n| n.wrapping_add(1) & SEQ_MASK);
    }

    fn release(&mut self, pkt: Vec<u8>) {
        self.held_bytes -= pkt.len();
        self.stats.held_now -= 1;
        self.ready.push(pkt);
    }

    /// Release from the head until the next gap.
    fn drain(&mut self) {
        while self
            .slots
            .front()
            .is_some_and(|s| !matches!(s, Slot::Empty))
        {
            if let Some(Slot::Held(p)) = self.slots.pop_front() {
                self.stats.released_in_order += 1;
                self.release(p);
            }
            self.advance();
        }
    }

    /// Give up every gap up to and including `seq`, then drain.
    fn give_up_through(&mut self, seq: u32) {
        let Some(next) = self.next else { return };
        for _ in 0..=seq_diff(next, seq).max(0) {
            match self.slots.pop_front() {
                Some(Slot::Held(p)) => {
                    self.stats.released_by_timeout += 1;
                    self.release(p);
                }
                Some(Slot::Passed) => {}
                Some(Slot::Empty) | None => self.stats.skipped += 1,
            }
            self.advance();
        }
        self.drain();
    }

    fn oldest_held(&mut self) -> Option<(Instant, u32)> {
        let next = self.next?;
        while self.arrivals.front().is_some_and(|&(_, s)| seq_lt(s, next)) {
            self.arrivals.pop_front();
        }
        self.arrivals.front().copied()
    }

    fn enforce_cap(&mut self) {
        while self.stats.held_now > self.cfg.max_packets || self.held_bytes > self.cfg.max_bytes {
            let (Some(next), Some(i)) = (
                self.next,
                self.slots.iter().position(|s| matches!(s, Slot::Held(_))),
            ) else {
                return;
            };
            self.stats.overflow += 1;
            self.give_up_through(next.wrapping_add(i as u32) & SEQ_MASK);
        }
    }

    /// A retransmission of `seq` went to libsrt: its slot needs no wait.
    fn mark_passed(&mut self, seq: u32) {
        let Some(next) = self.next else { return };
        let d = seq_diff(next, seq);
        if d < 0 || d as usize >= self.slots.len().max(1) {
            return;
        }
        if self.slots.is_empty() {
            self.slots.push_back(Slot::Empty);
        }
        let slot = &mut self.slots[d as usize];
        if matches!(slot, Slot::Empty) {
            *slot = Slot::Passed;
        }
        self.drain();
    }
}

#[cfg(test)]
mod tests;
