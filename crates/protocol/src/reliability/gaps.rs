// SPDX-License-Identifier: MIT
//! Receiver-side gap tracking over media `seq`: NACK and ACK generation.
//!
//! The tracker keeps a window from `next_expected` (the oldest seq that is
//! still missing) to the newest seq received. For each missing seq:
//!
//! - the first NACK goes out one reorder window after the gap was seen, so
//!   packets that are only late (jitter, links with different delays) are
//!   not retransmitted. The window adapts to the reordering measured on
//!   the path ([`ReorderWindow`]);
//! - but never later than the *last call*, `deadline − repair RTO − 5 ms`:
//!   the window never costs the NACK whose retransmit can still arrive in
//!   time. A gap seen after that point is NACKed at once;
//! - the NACK repeats after the repair RTO: `SRTT + max(4 × RTTVAR, 1 ms)`
//!   of the measured time from a NACK to the arrival of the retransmit it
//!   caused, so a retransmit that is only late (jitter, a slower link) is
//!   not requested again. Before the first such sample: the probe RTO plus
//!   the reorder window. When less than three repair RTOs are left before
//!   the last call, the time left is spread over three more NACKs instead,
//!   but never more often than one repair SRTT (the sender resends a seq at
//!   most once per SRTT anyway). At least `min_nack_retry_us` apart;
//! - the seq is given up once `now + SRTT/2` is past its deadline.
//!
//! A missing packet has no `capture_ts`. Capture times rise with `seq`, so
//! its capture lies between those of the nearest packets received before
//! and after it (SWIRL-136):
//!
//! - the first NACK's last call uses the packet before the gap (the early
//!   bound), so the window never costs a NACK that could still help;
//! - retries and the give-up use the nearest packet received *after* the
//!   seq (the late bound, never early). It is updated as the gap fills:
//!   when a packet arrives right after a missing seq, it becomes the bound
//!   of the missing seqs before it. With the early bound, an outage longer
//!   than about the budget minus a round trip was given up at once,
//!   including the tail the sender still held. Now the whole gap is NACKed
//!   (one range); the sender resends what it still holds, oldest first,
//!   and the first retransmit that arrives bounds the seqs before it, so
//!   the head the sender no longer holds is given up then, without another
//!   NACK. A late bound costs at most NACKs for seqs the sender no longer
//!   holds; the sender checks the real `capture_ts` and resends nothing
//!   that cannot arrive in time.
//!
//! Reorder samples come from originals that fill a gap: the time from when
//! the gap was seen to the arrival. Originals and retransmits are told
//! apart by the transmit counter (`tx_counter`, §4.3), which the sender
//! assigns at sealing, one per direction for all links. A retransmit is
//! sealed after the sender got the NACK, so its counter is above every
//! counter the receiver had seen when it sent that NACK. A copy with a
//! counter below that mark was sealed before the NACK could have had an
//! effect, so the NACK was spurious (like Eifel detection with TCP
//! timestamps, RFC 3522, or QUIC packet numbers). This is exact for the
//! spurious signal. A copy above the mark counts as a retransmit; that can
//! be wrong only if the sender sealed an original after a later seq that
//! had already arrived (it held it back for longer than a path delay), and
//! then only a sample is missed. When the retransmit arrives first, the
//! seq is remembered for a while, so a late original still counts.
//!
//! The counters also tell which NACK a retransmit answers, so repair-time
//! samples need not drop retried seqs (Karn's rule): a copy sealed after
//! the last NACK answers that one; with exactly two NACKs, a copy sealed
//! between them answers the first. Other cases give no sample.
//!
//! Given-up seqs count as done: `next_expected` moves past them, like SRT
//! does after a too-late drop. A cumulative ACK therefore means "received
//! or given up; do not resend". SACK ranges list only seqs that arrived.
//!
//! Start: the sender announces its first media seq of the session in
//! `LINK_HELLO` (`first_seq`, §4.4), passed in with
//! [`GapTracker::set_first_seq`]. Then tracking begins there, so packets
//! lost before the first one that arrives are NACKed too:
//!
//! - known before the first packet: the window starts at `first_seq`;
//! - learned after it but before the first ACK: the window grows back to
//!   `first_seq` (after the first ACK the sender has already dropped
//!   everything before `next_expected`, so it is ignored);
//! - ignored if it is after the first packet's frame (a broken sender) or
//!   so far before the newest packet that the window would exceed
//!   `max_tracked_seqs` (memory bound; nothing is allocated for it).
//!
//! The missing head has no packet before it, so both bounds are the oldest
//! packet received; that estimate is late, so a lost head may be NACKed a
//! little after the sender stopped holding it.
//!
//! Without `first_seq` (`LINK_HELLO` lost, or an older sender), tracking
//! begins at the first fragment of the first packet's frame (`seq −
//! frag_index`), so a lost head of that frame is NACKed too. Until the
//! first ACK goes out (one ACK interval after the first packet), a packet
//! from before the window extends it backwards, so reordering at the start
//! of a stream does not hide losses. Seqs before that stay unknown: a
//! frame sent before the first one that arrived, with all its packets
//! lost, is not recovered.
//!
//! Memory is bounded by `max_tracked_seqs`. A packet further ahead than
//! that (a huge seq jump) resets the tracker: every missing seq is given
//! up and tracking restarts at the new packet. Nothing is allocated for the
//! jumped-over seqs. New missing seqs also draw from a budget (capacity
//! `max_tracked_seqs`, refilled 8192 per second); a forward gap larger than
//! what is left resets the same way, so a peer alternating near-window
//! jumps cannot make every packet O(`max_tracked_seqs`) work. Repaired
//! seqs waiting for a late original are kept for one latency budget, at
//! most 4096 of them. The deadline bounds are kept only for received seqs
//! right after a gap, and dropped when the window moves past them.

use std::collections::{BTreeMap, VecDeque};

use crate::body::{Ack, Nack, SeqRange};
use crate::{MAX_ACK_RANGES, MAX_NACK_RANGES};

use super::config::ReliabilityConfig;
use super::fec_rx::FecHold;
use super::reorder::{ReorderStats, ReorderWindow};
use super::rtt::RttEstimator;
use super::seq::{extend, first_ext};

mod poll;
mod track;

/// The last useful NACK goes out this long plus one repair RTO before the
/// deadline estimate.
const DEADLINE_MARGIN_US: u64 = 5_000;
/// Near the deadline, the time left until the last useful NACK is spread
/// over at least this many more NACKs.
const RETRY_SPREAD: u64 = 3;
/// NACKed seqs filled by a presumed retransmit, remembered so that a late
/// original still counts as a spurious NACK. At most this many.
const MAX_REMEMBERED: usize = 4096;
/// Refill of the budget of new missing seqs (capacity `max_tracked_seqs`):
/// well above any real packet rate, so only a peer that keeps jumping far
/// ahead runs it dry and gets resets instead of O(gap) work (SWIRL-453).
const MISSING_BUDGET_PER_S: u64 = 8192;
/// After a NACK scan the next one waits this long per missing seq visited
/// (12 ms for 30k, 0.4 ms for 1000), so wake-ups that come with every
/// packet cannot make each packet a full scan (SWIRL-453). About 10x the
/// measured worst-case visit (24-41 ns in release: playout-clock deadline,
/// 64 open FEC blocks; `receiver::fec_tests::scan_visit_cost`), so scans
/// take at most ~10% of a core. The first [`SCAN_FREE_VISITS`] of a scan
/// are free, so normal loss keeps its exact NACK timing.
const SCAN_NS_PER_MISSING: u64 = 400;
const SCAN_FREE_VISITS: u64 = 64;

/// What [`GapTracker::on_packet`] found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SeqStatus {
    /// First time this seq arrived, and it was not missing.
    New,
    /// It was missing (NACKed or not yet) and has now arrived.
    Recovered,
    /// It was given up and arrived anyway.
    LateRecovered,
    /// Already received.
    Duplicate,
    /// Before `next_expected`: received or given up long ago.
    Old,
}

/// Which packet the retries and the give-up of a missing seq take its
/// deadline from (SWIRL-136, see the module docs). Only
/// [`GapDeadline::AfterGap`] is meant for use; [`GapDeadline::BeforeGap`]
/// is the estimate before SWIRL-136, kept so the outage tests
/// (`tests/outage.rs`) can show the difference.
#[doc(hidden)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub enum GapDeadline {
    /// The newest packet received before the gap was seen. Early: after an
    /// outage longer than about the budget minus a round trip, the whole
    /// gap is given up at once.
    BeforeGap,
    /// The nearest packet received after the seq, updated as the gap
    /// fills. Never early, and the first retransmits make it tight.
    #[default]
    AfterGap,
}

/// Counters since creation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct GapStats {
    /// Distinct seqs received.
    pub received: u64,
    pub duplicates: u64,
    pub old: u64,
    /// Seqs that were seen missing.
    pub missing: u64,
    pub recovered: u64,
    pub late_recovered: u64,
    pub given_up: u64,
    /// The part of `given_up` the sender said it will not resend
    /// (`CMD_GONE`, SWIRL-284) instead of their deadline passing.
    pub gone: u64,
    /// `NACK` packets built.
    pub nack_packets: u64,
    /// Seq requests in those NACKs (a seq NACKed twice counts twice).
    pub nacked_seqs: u64,
    /// `ACK` packets built.
    pub ack_packets: u64,
    /// Resets after a seq jump beyond `max_tracked_seqs` or the budget of
    /// new missing seqs.
    pub resets: u64,
    /// Reorder samples and spurious NACKs.
    pub reorder: ReorderStats,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Slot {
    Missing,
    Received,
    GivenUp,
}

#[derive(Debug, Clone, Copy)]
struct Missing {
    /// `capture_ts` of the newest packet received before the gap (for the
    /// missing head of the stream: of the oldest packet received).
    capture_hint: u64,
    /// When the gap was seen.
    seen_us: u64,
    /// `tx_counter` of the packet that showed the gap (`u64::MAX`:
    /// unknown). A later counter filling it is a copy or a resend, not a
    /// reordered original.
    seen_counter: u64,
    /// NACKs sent for it so far.
    nacks: u32,
    /// Time of the first and of the last NACK.
    first_nack_us: u64,
    last_nack_us: u64,
    /// Highest `tx_counter` received when the first and the last NACK went
    /// out. A copy below `first_nack_counter` was not sent because of a
    /// NACK; a copy above `last_nack_counter` may answer the last one.
    first_nack_counter: u64,
    last_nack_counter: u64,
    /// When the next NACK is due (after the first).
    next_retry_us: u64,
}

impl Missing {
    fn new(capture_hint: u64, seen_us: u64, seen_counter: u64) -> Self {
        Self {
            capture_hint,
            seen_us,
            seen_counter,
            nacks: 0,
            first_nack_us: 0,
            last_nack_us: 0,
            first_nack_counter: 0,
            last_nack_counter: 0,
            next_retry_us: 0,
        }
    }
}

/// NACK timing for one poll.
#[derive(Debug, Clone, Copy)]
struct NackTiming {
    /// Retry interval while there is time: the repair RTO.
    conservative: u64,
    /// Shortest retry interval near the deadline: the repair SRTT.
    fast: u64,
    /// The last useful NACK goes out this long before the deadline.
    last_call_lead: u64,
}

/// A NACKed seq that a presumed retransmit filled.
#[derive(Debug, Clone, Copy)]
struct Remembered {
    seen_us: u64,
    nack_counter: u64,
}

/// See the module docs.
#[derive(Debug)]
pub struct GapTracker {
    reorder: ReorderWindow,
    /// Time from a NACK to the arrival of the retransmit it caused (the
    /// repair loop), RFC 6298 smoothing.
    repair: RttEstimator,
    min_retry_us: u64,
    /// The latency budget: how long a [`Remembered`] seq is kept, and
    /// with the deadline the path delay a gap was seen with.
    remember_us: u64,
    max_tracked: u64,
    /// Extended `next_expected`; `None` before the first packet.
    base: Option<u64>,
    /// Lowest seq the window ever covered.
    floor: u64,
    /// Time of the first packet.
    first_us: u64,
    /// The first ACK went out: the window can no longer grow backwards.
    acked: bool,
    /// `first_seq` from `LINK_HELLO`, kept until the first packet.
    pending_first_seq: Option<u32>,
    /// The window starts at the sender's `first_seq`: nothing before it
    /// exists, so it never grows backwards again.
    start_known: bool,
    /// `capture_ts` of the oldest packet received (the deadline hint for a
    /// missing head).
    floor_capture: u64,
    /// State of `base..base + slots.len()`. The front is always `Missing`
    /// (received and given-up seqs at the front are popped).
    slots: VecDeque<Slot>,
    missing: BTreeMap<u64, Missing>,
    remembered: BTreeMap<u64, Remembered>,
    /// What retries and the give-up take the deadline from.
    deadline_estimate: GapDeadline,
    /// `capture_ts` of the received seqs that arrived after a seq not
    /// received: the deadline bounds of the missing seqs before them. Only
    /// seqs right after a gap are kept, so a stream without loss adds
    /// nothing.
    above: BTreeMap<u64, u64>,
    /// Highest `tx_counter` of any `DATA` packet received.
    max_counter: u64,
    /// Reorder window used by the last poll.
    last_window_us: u64,
    /// `capture_ts` of the newest seq received.
    newest_capture: u64,
    /// Its arrival less `capture_ts` (µs, two clocks: only differences of
    /// it, or with the playout clock's offset, mean anything).
    newest_lateness: i64,
    /// A poll skipped a hopeless gap: a packet whose lateness is below this
    /// wakes the tracker again (once), so a gap that fits now is NACKed.
    recheck_below: Option<i64>,
    /// Nothing to do for missing seqs before this time.
    next_wake_us: u64,
    ack_due_us: u64,
    /// A packet arrived or a seq was given up since the last ACK.
    changed_since_ack: bool,
    /// Tokens for new missing seqs, in millionths of a seq (refilled
    /// `MISSING_BUDGET_PER_S` per second, up to `max_tracked`).
    budget_micro: u64,
    budget_us: u64,
    /// No NACK scan before this time (see `SCAN_NS_PER_MISSING`).
    scan_not_before_us: u64,
    /// Missing seqs visited by NACK scans (tests check the bound).
    scanned: u64,
    stats: GapStats,
}

impl GapTracker {
    pub fn new(config: &ReliabilityConfig) -> Self {
        Self {
            reorder: ReorderWindow::new(config),
            repair: RttEstimator::new(config.initial_rtt_us),
            min_retry_us: config.min_nack_retry_us,
            remember_us: config.latency_us,
            max_tracked: u64::from(config.max_tracked_seqs),
            base: None,
            floor: 0,
            first_us: 0,
            acked: false,
            pending_first_seq: None,
            start_known: false,
            floor_capture: 0,
            slots: VecDeque::new(),
            missing: BTreeMap::new(),
            remembered: BTreeMap::new(),
            deadline_estimate: GapDeadline::default(),
            above: BTreeMap::new(),
            max_counter: 0,
            last_window_us: config.min_reorder_window_us,
            newest_capture: 0,
            newest_lateness: 0,
            recheck_below: None,
            next_wake_us: u64::MAX,
            ack_due_us: 0,
            changed_since_ack: false,
            budget_micro: u64::from(config.max_tracked_seqs) * 1_000_000,
            budget_us: 0,
            scan_not_before_us: 0,
            scanned: 0,
            stats: GapStats::default(),
        }
    }

    pub fn stats(&self) -> GapStats {
        GapStats {
            reorder: self.reorder.stats(),
            ..self.stats
        }
    }

    /// The reorder window in use, given the minimum RTT seen.
    pub fn reorder_window_us(&self, min_rtt_us: Option<u64>) -> u64 {
        self.reorder.window_us(min_rtt_us)
    }

    /// Measured time from a NACK to the arrival of its retransmit (no
    /// samples until the first repair).
    pub fn repair_rtt(&self) -> &RttEstimator {
        &self.repair
    }

    /// The `next_expected` an ACK would carry now.
    pub fn next_expected(&self) -> Option<u32> {
        self.base.map(|b| b as u32)
    }

    /// Seqs currently missing (not given up).
    pub fn missing_count(&self) -> usize {
        self.missing.len()
    }

    /// Bounds of the oldest missing seq: `(capture_hint, deadline
    /// capture)`. The hint is the capture of the newest packet received
    /// before its gap was seen; the deadline capture is the one its retries
    /// and give-up use (see [`GapDeadline`]: with `AfterGap` the nearest
    /// packet received after it, else the newest).
    pub fn oldest_missing_bounds(&self) -> Option<(u64, u64)> {
        let (&ext, m) = self.missing.first_key_value()?;
        let deadline = match self.deadline_estimate {
            GapDeadline::BeforeGap => m.capture_hint,
            // As in `poll_held`: the first bound above the seq.
            GapDeadline::AfterGap => self
                .above
                .range(ext + 1..)
                .next()
                .map_or(self.newest_capture, |(_, &c)| c),
        };
        Some((m.capture_hint, deadline))
    }

    /// The latency budget moved ([`super::Receiver::set_latency_us`]). The
    /// next poll looks at every missing seq: the deadlines moved too, so a
    /// hopeless gap may fit now.
    pub(crate) fn set_latency_us(&mut self, latency_us: u64) {
        self.remember_us = latency_us;
        self.next_wake_us = 0;
    }

    /// Picks the deadline estimate for retries and the give-up (outage
    /// tests only; see [`GapDeadline`]).
    #[doc(hidden)]
    pub fn set_deadline_estimate(&mut self, estimate: GapDeadline) {
        self.deadline_estimate = estimate;
        self.next_wake_us = 0;
    }
}

/// Packs ascending extended seqs into NACKs: consecutive seqs become one
/// range (at most `u16::MAX` long), at most [`MAX_NACK_RANGES`] ranges per
/// NACK.
pub(super) fn pack_nacks(seqs: &[u64]) -> Vec<Nack> {
    let mut ranges: Vec<SeqRange> = Vec::new();
    let mut run: Option<(u64, u64)> = None;
    for &s in seqs {
        match &mut run {
            Some((start, len)) if *start + *len == s && *len < u64::from(u16::MAX) => *len += 1,
            _ => {
                if let Some((start, len)) = run.replace((s, 1)) {
                    ranges.push(SeqRange {
                        start: start as u32,
                        count: len as u16,
                    });
                }
            }
        }
    }
    if let Some((start, len)) = run {
        ranges.push(SeqRange {
            start: start as u32,
            count: len as u16,
        });
    }
    ranges
        .chunks(MAX_NACK_RANGES)
        .map(|c| Nack { ranges: c.to_vec() })
        .collect()
}

#[cfg(test)]
mod tests;
