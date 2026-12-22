// SPDX-License-Identifier: MIT
use super::*;

impl GapTracker {
    /// Records an arrived `DATA` packet (`frag_index` from its media
    /// header, `tx_counter` from its clear header).
    pub fn on_packet(
        &mut self,
        seq: u32,
        frag_index: u16,
        capture_ts: u64,
        tx_counter: u64,
        now_us: u64,
    ) -> SeqStatus {
        let status = self.track(seq, frag_index, capture_ts, Some(tx_counter), now_us);
        self.max_counter = self.max_counter.max(tx_counter);
        status
    }

    /// Records a `DATA` packet FEC rebuilt (§4.5): received for the ACK,
    /// never NACKed again, but no reorder or repair-time sample and no
    /// transmit counter.
    pub(crate) fn on_rebuilt(
        &mut self,
        seq: u32,
        frag_index: u16,
        capture_ts: u64,
        now_us: u64,
    ) -> SeqStatus {
        self.track(seq, frag_index, capture_ts, None, now_us)
    }

    /// `seq` extended relative to the window (`None` before the first
    /// packet).
    pub(crate) fn ext(&self, seq: u32) -> Option<u64> {
        self.base.map(|b| extend(seq, b))
    }

    /// Makes the next poll look at every missing seq (FEC state changed).
    pub(crate) fn wake(&mut self, now_us: u64) {
        self.next_wake_us = self.next_wake_us.min(now_us);
    }

    /// `tx_counter` is `None` for a packet FEC rebuilt.
    pub(super) fn track(
        &mut self,
        seq: u32,
        frag_index: u16,
        capture_ts: u64,
        tx_counter: Option<u64>,
        now_us: u64,
    ) -> SeqStatus {
        let counter = tx_counter.unwrap_or(u64::MAX);
        let Some(base) = self.base else {
            let ext = first_ext(seq);
            let mut start = ext - u64::from(frag_index);
            if let Some(first) = self.pending_first_seq.take() {
                let first = extend(first, ext);
                if first <= start && ext - first < self.max_tracked {
                    start = first;
                    self.start_known = true;
                }
            }
            self.base = Some(start);
            self.floor = start;
            self.first_us = now_us;
            self.floor_capture = capture_ts;
            // The hint for the missing head is this frame's own capture.
            self.newest_capture = capture_ts;
            self.newest_lateness = lateness(now_us, capture_ts);
            self.on_new_packet(ext, capture_ts, counter, now_us);
            return SeqStatus::New;
        };
        let ext = extend(seq, base);
        if ext < base {
            if ext < self.floor && self.can_backfill(ext) {
                // The packet that showed the gap is older than the gap's
                // fillers: no counter limit (as for `first_seq`).
                self.backfill(ext, true, capture_ts, u64::MAX, now_us);
                self.floor_capture = capture_ts;
                return SeqStatus::New;
            }
            // Still ACK: the sender may have missed the last ACK.
            self.stats.old += 1;
            self.changed_since_ack = true;
            if let Some(c) = tx_counter {
                self.late_original(ext, c, now_us);
            }
            return SeqStatus::Old;
        }
        let end = base + self.slots.len() as u64;
        if ext >= end {
            self.on_new_packet(ext, capture_ts, counter, now_us);
            return SeqStatus::New;
        }
        let i = (ext - base) as usize;
        let status = match self.slots[i] {
            Slot::Received => {
                self.stats.duplicates += 1;
                self.changed_since_ack = true;
                if let Some(c) = tx_counter {
                    self.late_original(ext, c, now_us);
                }
                return SeqStatus::Duplicate;
            }
            Slot::Missing => {
                if let Some(m) = self.missing.remove(&ext)
                    && let Some(c) = tx_counter
                {
                    self.filled(ext, m, c, now_us);
                }
                self.stats.recovered += 1;
                SeqStatus::Recovered
            }
            Slot::GivenUp => {
                self.stats.late_recovered += 1;
                SeqStatus::LateRecovered
            }
        };
        self.slots[i] = Slot::Received;
        if i > 0 && self.slots[i - 1] != Slot::Received {
            // A tighter bound for the missing seqs before it: the next poll
            // may give some up (the head of an outage that the sender no
            // longer holds).
            self.above.insert(ext, capture_ts);
            self.next_wake_us = self.next_wake_us.min(now_us);
        }
        self.stats.received += 1;
        self.changed_since_ack = true;
        self.advance();
        status
    }

    /// A missing seq arrived: a reorder sample if it is an original (or
    /// another copy that no NACK caused); else a repair-time sample, and
    /// the seq is remembered in case the original still comes.
    pub(super) fn filled(&mut self, ext: u64, m: Missing, tx_counter: u64, now_us: u64) {
        let sample = now_us.saturating_sub(m.seen_us);
        if m.nacks == 0 {
            // Sealed after the packet that showed the gap: a copy or a
            // resend (the FEC audio copy, a tail-loss probe), not reordering.
            if tx_counter <= m.seen_counter {
                self.reorder.on_sample(sample, false, now_us);
            }
            return;
        }
        if tx_counter < m.first_nack_counter {
            self.reorder.on_sample(sample, true, now_us);
            return;
        }
        // Which NACK this retransmit answers: the last one if it was sealed
        // after that NACK was sent, the first one if there were only two.
        // Otherwise it is ambiguous (Karn) and gives no sample.
        let answered = if tx_counter > m.last_nack_counter {
            Some(m.last_nack_us)
        } else if m.nacks == 2 {
            Some(m.first_nack_us)
        } else {
            None
        };
        if let Some(t) = answered {
            self.repair.on_sample(now_us.saturating_sub(t));
        }
        if self.remembered.len() >= MAX_REMEMBERED {
            self.remembered.pop_first();
        }
        self.remembered.insert(
            ext,
            Remembered {
                seen_us: m.seen_us,
                nack_counter: m.first_nack_counter,
            },
        );
    }

    /// A copy of a seq already received: if a retransmit filled it and this
    /// is the original, the NACK was spurious.
    pub(super) fn late_original(&mut self, ext: u64, tx_counter: u64, now_us: u64) {
        let Some(r) = self.remembered.get(&ext) else {
            return;
        };
        if tx_counter < r.nack_counter {
            let sample = now_us.saturating_sub(r.seen_us);
            self.remembered.remove(&ext);
            self.reorder.on_sample(sample, true, now_us);
        }
    }

    /// Takes the sender's first media seq of the session (`first_seq` from
    /// `LINK_HELLO`, which may arrive several times). See the module docs
    /// for when it is used and when it is ignored.
    pub fn set_first_seq(&mut self, first_seq: u32, now_us: u64) {
        let Some(base) = self.base else {
            self.pending_first_seq = Some(first_seq);
            return;
        };
        if self.start_known {
            return;
        }
        let first = extend(first_seq, base);
        if first == self.floor {
            self.start_known = true;
        } else if first < self.floor && self.can_backfill(first) {
            self.backfill(first, false, self.floor_capture, u64::MAX, now_us);
            self.start_known = true;
        }
    }

    /// `counter`: its `tx_counter` (`u64::MAX`: unknown or rebuilt).
    pub(super) fn on_new_packet(&mut self, ext: u64, capture_ts: u64, counter: u64, now_us: u64) {
        let mut base = self.base.unwrap_or(ext);
        let gap = ext.saturating_sub(base + self.slots.len() as u64);
        if ext - base >= self.max_tracked || !self.spend_budget(gap, now_us) {
            // Seq jump beyond the window or the missing-seq budget: give
            // everything up and restart.
            self.stats.given_up += self.missing.len() as u64;
            self.stats.resets += 1;
            self.missing.clear();
            self.slots.clear();
            self.above.clear();
            base = ext;
            self.base = Some(ext);
            self.floor = ext;
        }
        let end = base + self.slots.len() as u64;
        if ext > end {
            for m in end..ext {
                self.slots.push_back(Slot::Missing);
                self.missing
                    .insert(m, Missing::new(self.newest_capture, now_us, counter));
            }
            self.stats.missing += ext - end;
            self.above.insert(ext, capture_ts);
            // The next poll schedules the first NACK (it knows the window
            // and the deadline).
            self.next_wake_us = self.next_wake_us.min(now_us);
        }
        self.slots.push_back(Slot::Received);
        self.newest_capture = capture_ts;
        self.newest_lateness = lateness(now_us, capture_ts);
        if self.recheck_below.is_some_and(|r| self.newest_lateness < r) {
            self.recheck_below = None;
            self.next_wake_us = self.next_wake_us.min(now_us);
        }
        self.stats.received += 1;
        self.changed_since_ack = true;
        self.advance();
    }

    /// Takes `n` new missing seqs from the budget; `false` (nothing taken)
    /// if fewer are left.
    fn spend_budget(&mut self, n: u64, now_us: u64) -> bool {
        let cap = self.max_tracked * 1_000_000;
        let refill = now_us
            .saturating_sub(self.budget_us)
            .saturating_mul(MISSING_BUDGET_PER_S);
        self.budget_micro = self.budget_micro.saturating_add(refill).min(cap);
        self.budget_us = self.budget_us.max(now_us);
        let Some(left) = self.budget_micro.checked_sub(n * 1_000_000) else {
            return false;
        };
        self.budget_micro = left;
        true
    }

    /// The window may grow backwards only before the first ACK (which told
    /// the sender everything before `next_expected` is done), while
    /// nothing was given up, so every seq between `floor` and `base` is
    /// known to have arrived, and while the start is not known from
    /// `first_seq`.
    pub(super) fn can_backfill(&self, ext: u64) -> bool {
        let end = self.base.unwrap_or(ext) + self.slots.len() as u64;
        !self.acked
            && !self.start_known
            && self.stats.given_up == 0
            && self.stats.resets == 0
            && end - ext < self.max_tracked
    }

    /// Grows the window back to `ext` (`ext < floor`): `ext` itself arrived
    /// (`received`) or is missing (the sender's `first_seq`), the seqs
    /// between it and `floor` are missing.
    pub(super) fn backfill(
        &mut self,
        ext: u64,
        received: bool,
        capture_hint: u64,
        counter: u64,
        now_us: u64,
    ) {
        let Some(base) = self.base else {
            return;
        };
        let floor = self.floor;
        let first_missing = if received { ext + 1 } else { ext };
        let mut front = Vec::with_capacity((base - ext) as usize);
        if received {
            front.push(Slot::Received);
        }
        for m in first_missing..floor {
            front.push(Slot::Missing);
            self.missing
                .insert(m, Missing::new(capture_hint, now_us, counter));
        }
        // [floor, base) were popped, so they arrived; `floor` belongs to
        // the oldest frame received, so its capture is `floor_capture`.
        front.extend((floor..base).map(|_| Slot::Received));
        if floor > first_missing && floor < base {
            self.above.insert(floor, self.floor_capture);
        }
        for slot in front.into_iter().rev() {
            self.slots.push_front(slot);
        }
        self.stats.missing += floor - first_missing;
        if floor > first_missing {
            self.next_wake_us = self.next_wake_us.min(now_us);
        }
        self.base = Some(ext);
        self.floor = ext;
        if received {
            self.stats.received += 1;
            self.changed_since_ack = true;
        }
        self.advance();
    }

    /// Pops received and given-up seqs off the front, and the bounds no
    /// missing seq can use any more.
    pub(super) fn advance(&mut self) {
        let Some(base) = self.base.as_mut() else {
            return;
        };
        while matches!(self.slots.front(), Some(Slot::Received | Slot::GivenUp)) {
            self.slots.pop_front();
            *base += 1;
        }
        // Every missing seq is at `base` or later, so its bound is after
        // `base`.
        let base = *base;
        while self
            .above
            .first_key_value()
            .is_some_and(|(&k, _)| k <= base)
        {
            self.above.pop_first();
        }
    }
}

/// Arrival less capture time, µs (two clocks).
fn lateness(now_us: u64, capture_ts: u64) -> i64 {
    (i128::from(now_us) - i128::from(capture_ts)).clamp(i128::from(i64::MIN), i128::from(i64::MAX))
        as i64
}
