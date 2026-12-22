// SPDX-License-Identifier: MIT
use super::*;

/// How much shorter the path must get before a hopeless gap is looked at
/// again (about a frame).
const RECHECK_DROP_US: i64 = 25_000;

impl GapTracker {
    /// Runs the NACK timers: gives up seqs past their deadline and returns
    /// the NACKs to send now (several if the ranges do not fit in one).
    ///
    /// `rtt` is the receiver's RTT estimate (SRTT, RTO, minimum RTT).
    /// `deadline_of(capture_ts)` maps a capture time to its release time on
    /// the local clock (`None` if the playout clock is not set yet; such
    /// seqs are never given up and their first NACK is not brought
    /// forward).
    pub fn poll(
        &mut self,
        now_us: u64,
        rtt: &RttEstimator,
        deadline_of: impl Fn(u64) -> Option<u64>,
    ) -> Vec<Nack> {
        self.poll_held(now_us, rtt, deadline_of, |_, _| None)
    }

    /// [`Self::poll`] with FEC (§4.5): `hold(ext, window)` describes the
    /// block that protects a missing seq. Its first NACK waits until the
    /// block has settled, and only the lowest `allow` missing seqs of the
    /// block are NACKed. Seqs without a block are NACKed as in `poll`.
    pub(crate) fn poll_held(
        &mut self,
        now_us: u64,
        rtt: &RttEstimator,
        deadline_of: impl Fn(u64) -> Option<u64>,
        hold: impl Fn(u64, u64) -> Option<FecHold>,
    ) -> Vec<Nack> {
        self.reorder.roll(now_us);
        self.forget_remembered(now_us);
        let window = self.reorder.window_us(rtt.min_us());
        // A smaller window can make a first NACK due before the wake-up.
        let shrunk = window < self.last_window_us;
        if self.missing.is_empty() {
            self.last_window_us = window;
            self.next_wake_us = u64::MAX;
            return Vec::new();
        }
        if now_us < self.scan_not_before_us {
            // Kept for after the pause: a shrink is still seen then.
            return Vec::new();
        }
        self.last_window_us = window;
        if now_us < self.next_wake_us && !shrunk {
            return Vec::new();
        }
        let Some(base) = self.base else {
            return Vec::new();
        };
        let srtt = rtt.srtt_us();
        let half_rtt = srtt / 2;
        let timing = self.nack_timing(rtt, window);
        let min_retry = self.min_retry_us;
        // Retry interval: the conservative one while there is time; closer
        // to the last call, spread what is left over at least three more
        // NACKs, but never more often than one repair SRTT.
        let retry_at = |now: u64, last_call: Option<u64>| -> u64 {
            let spread = last_call.map_or(timing.conservative, |lc| {
                (lc.saturating_sub(now) / RETRY_SPREAD).max(timing.fast)
            });
            now.saturating_add(timing.conservative.min(spread).max(min_retry))
        };
        let max_counter = self.max_counter;
        let estimate = self.deadline_estimate;
        let newest_capture = self.newest_capture;
        // Missing seqs are visited in order, so the nearest received seq
        // after each comes from walking the bounds alongside.
        let mut above = self.above.range(base..).peekable();
        let mut due = Vec::new();
        let mut given_up = Vec::new();
        let mut wake = u64::MAX;
        // (block first seq, missing seqs of it seen so far)
        let mut block: Option<(u64, u64)> = None;
        let visits = self.missing.len() as u64;
        self.scanned += visits;
        let paced = visits.saturating_sub(SCAN_FREE_VISITS);
        self.scan_not_before_us = now_us.saturating_add(paced * SCAN_NS_PER_MISSING / 1_000);
        for (&ext, m) in self.missing.iter_mut() {
            while above.next_if(|&(&k, _)| k <= ext).is_some() {}
            let capture = match estimate {
                GapDeadline::BeforeGap => m.capture_hint,
                // Without a bound (never, if the bounds are kept right):
                // the newest packet, also after the seq.
                GapDeadline::AfterGap => above.peek().map_or(newest_capture, |&(_, &c)| c),
            };
            let deadline = deadline_of(capture);
            let give_up_at = deadline.map(|d| d.saturating_sub(half_rtt));
            if give_up_at.is_some_and(|g| now_us > g) {
                given_up.push(ext);
                continue;
            }
            let held = hold(ext, window);
            if let Some(h) = held {
                let rank = match &mut block {
                    Some((first, n)) if *first == h.first => {
                        *n += 1;
                        *n
                    }
                    _ => {
                        block = Some((h.first, 0));
                        0
                    }
                };
                // The repairs cover it; FEC changes wake the tracker.
                if rank >= h.allow {
                    if let Some(g) = give_up_at {
                        wake = wake.min(g.saturating_add(1));
                    }
                    continue;
                }
            }
            let last_call = deadline.map(|d| d.saturating_sub(timing.last_call_lead));
            let mut next = if m.nacks == 0 {
                // The first NACK's last call comes from the early bound.
                let first_call =
                    deadline_of(m.capture_hint).map(|d| d.saturating_sub(timing.last_call_lead));
                let after_window = m
                    .seen_us
                    .saturating_add(window)
                    .max(held.map_or(0, |h| h.settle_at));
                first_call.map_or(after_window, |lc| after_window.min(lc))
            } else {
                m.next_retry_us
            };
            // SWIRL-492: no NACK whose repair cannot make the deadline. A
            // resend takes at least the path delay the newest packet had
            // (arrival less capture on the playout clock: a standing queue
            // on the way in counts); under a full queue such NACKs only
            // add load.
            let hopeless = deadline.is_some_and(|d| {
                // The playout clock's offset, from this seq's deadline.
                let offset = i128::from(d) - i128::from(capture) - i128::from(self.remember_us);
                let path = (i128::from(self.newest_lateness) - offset).max(0);
                i128::from(now_us) + path > i128::from(d)
            });
            if hopeless {
                // Look again once the path is a frame shorter (bounded:
                // one wake per such drop, and the scan stays paced).
                self.recheck_below = Some(self.newest_lateness.saturating_sub(RECHECK_DROP_US));
                if let Some(g) = give_up_at {
                    wake = wake.min(g.saturating_add(1));
                }
                continue;
            }
            if now_us >= next {
                due.push(ext);
                if m.nacks == 0 {
                    m.first_nack_us = now_us;
                    m.first_nack_counter = max_counter;
                }
                m.nacks = m.nacks.saturating_add(1);
                m.last_nack_us = now_us;
                m.last_nack_counter = max_counter;
                next = retry_at(now_us, last_call);
                m.next_retry_us = next;
            }
            wake = wake.min(next);
            if let Some(g) = give_up_at {
                wake = wake.min(g.saturating_add(1));
            }
        }
        for ext in &given_up {
            self.missing.remove(ext);
            self.slots[(ext - base) as usize] = Slot::GivenUp;
        }
        if !given_up.is_empty() {
            self.stats.given_up += given_up.len() as u64;
            self.changed_since_ack = true;
            self.advance();
        }
        self.next_wake_us = wake;
        self.stats.nacked_seqs += due.len() as u64;
        let nacks = pack_nacks(&due);
        self.stats.nack_packets += nacks.len() as u64;
        nacks
    }

    /// The sender will not resend these seqs (`CMD_GONE`, SWIRL-284):
    /// those still missing are given up now, as at their deadline (counted
    /// in `given_up` and `gone`). Seqs received, given up or outside the
    /// window are ignored. Work: one map lookup per range plus one per
    /// seq given up.
    pub fn on_gone(&mut self, gone: &Nack) {
        let Some(base) = self.base else {
            return;
        };
        let mut n = 0;
        for r in &gone.ranges {
            let start = extend(r.start, base);
            let end = start + u64::from(r.count);
            // Removing as we go also skips seqs an overlapping range named.
            while let Some((&ext, _)) = self.missing.range(start..end).next() {
                self.missing.remove(&ext);
                self.slots[(ext - base) as usize] = Slot::GivenUp;
                n += 1;
            }
        }
        if n > 0 {
            self.stats.given_up += n;
            self.stats.gone += n;
            self.changed_since_ack = true;
            self.advance();
        }
    }

    /// Retry and deadline timing from the RTT estimates (see the module
    /// docs).
    pub(super) fn nack_timing(&self, rtt: &RttEstimator, window_us: u64) -> NackTiming {
        if self.repair.samples() > 0 {
            NackTiming {
                conservative: self.repair.rto_us(),
                fast: self.repair.srtt_us(),
                last_call_lead: self.repair.rto_us().saturating_add(DEADLINE_MARGIN_US),
            }
        } else {
            NackTiming {
                conservative: rtt.rto_us().saturating_add(window_us),
                fast: rtt.srtt_us(),
                last_call_lead: rtt.rto_us().saturating_add(DEADLINE_MARGIN_US),
            }
        }
    }

    /// Drops remembered seqs older than the latency budget: an original
    /// that late is useless anyway.
    pub(super) fn forget_remembered(&mut self, now_us: u64) {
        while let Some(entry) = self.remembered.first_entry() {
            if entry.get().seen_us.saturating_add(self.remember_us) >= now_us {
                break;
            }
            entry.remove();
        }
    }

    /// Returns a cumulative ACK if one is due: at most every `interval_us`,
    /// only when a `DATA` packet arrived (or a seq was given up) since the
    /// last one, and the first one `interval_us` after the first packet. A
    /// duplicate counts too: it may be the sender's tail probe after a lost
    /// ACK.
    pub fn poll_ack(&mut self, now_us: u64, interval_us: u64) -> Option<Ack> {
        let base = self.base?;
        if !self.acked {
            self.ack_due_us = self.first_us.saturating_add(interval_us);
        }
        if !self.changed_since_ack || now_us < self.ack_due_us {
            return None;
        }
        self.acked = true;
        self.changed_since_ack = false;
        self.ack_due_us = now_us.saturating_add(interval_us);
        self.stats.ack_packets += 1;
        Some(Ack {
            next_expected: base as u32,
            ranges: self.sack_ranges(),
        })
    }

    /// Runs of received seqs after `next_expected`, up to
    /// [`MAX_ACK_RANGES`]. A run longer than `u16::MAX` is cut and ends
    /// the list (two ranges may not touch).
    pub(super) fn sack_ranges(&self) -> Vec<SeqRange> {
        let Some(base) = self.base else {
            return Vec::new();
        };
        let mut ranges = Vec::new();
        let mut run: Option<(u64, u64)> = None; // (start, len)
        for (i, slot) in self.slots.iter().enumerate() {
            if *slot == Slot::Received {
                match &mut run {
                    Some((_, len)) => *len += 1,
                    None => run = Some((base + i as u64, 1)),
                }
                if run.is_some_and(|(_, len)| len == u64::from(u16::MAX)) {
                    break;
                }
            } else if let Some((start, len)) = run.take() {
                ranges.push(SeqRange {
                    start: start as u32,
                    count: len as u16,
                });
                if ranges.len() == MAX_ACK_RANGES {
                    return ranges;
                }
            }
        }
        if let Some((start, len)) = run
            && ranges.len() < MAX_ACK_RANGES
        {
            ranges.push(SeqRange {
                start: start as u32,
                count: len as u16,
            });
        }
        ranges
    }

    /// Next time [`Self::poll`] or [`Self::poll_ack`] has work.
    pub fn next_timeout(&self) -> Option<u64> {
        let nack =
            (!self.missing.is_empty()).then_some(self.next_wake_us.max(self.scan_not_before_us));
        let ack = self.changed_since_ack.then_some(self.ack_due_us);
        match (nack, ack) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
    }
}
