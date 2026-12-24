//! Per-link flight of originals (SWIRL-36, architecture §4.6 "Per-link
//! estimation"), sans-IO: which links each original `DATA` packet went on,
//! and from the ingest's `ACK`s and `NACK`s, per link:
//!
//! - **in flight**: datagrams and bytes of originals sent on the link that
//!   no `ACK` covered yet and that are not given up. Given up: older than
//!   the latency budget since they were sent (the ingest can no longer use
//!   them), or pushed out of the remembered window.
//! - **delivered rate**: bytes of the link's originals that an `ACK`
//!   covered, per second over the last [`DELIVERED_WINDOW_US`] of `ACK`
//!   arrivals. An `ACK` does not say how a seq arrived: an original that
//!   was lost on the link and repaired by a retransmit (on any link)
//!   counts too, so with loss the rate reads high by about the link's loss
//!   share; one given up (by age, below) does not. Originals that were
//!   only late (NACKed while queued on a slow link) count when they
//!   arrive. The ingest's receive rate per link (`FEEDBACK`) is exact and
//!   needs no `ACK`; this one is the phone's own view.
//! - **NACKed originals** (first NACK only), for the link's loss.
//!
//! A packet sent on several links (audio, config: one copy per link) counts
//! on each of them, as each carried a copy; an `ACK` does not say which
//! copy arrived. Bytes are datagram bytes on the wire. A cumulative `ACK`
//! also covers seqs the ingest gave up (§4.5), at their deadline; the
//! phone gives an original up at the same age (the latency budget after it
//! was sent, [`Flight::expire`]), so those mostly do not count.

use std::collections::VecDeque;

use protocol::{Ack, Nack};

use crate::links::{LinkSet, MAX_LINKS};

/// Media seqs remembered (NACK attribution, flight).
pub const MAX_ORIGINALS: usize = 32_768;
/// Window of the delivered rate.
pub const DELIVERED_WINDOW_US: u64 = 500_000;

/// Bytes over a sliding time window.
#[derive(Debug, Clone, Default)]
pub struct RateWindow {
    q: VecDeque<(u64, u64)>,
    sum: u64,
}

impl RateWindow {
    pub fn push(&mut self, t: u64, bytes: u64) {
        self.q.push_back((t, bytes));
        self.sum += bytes;
    }

    /// Bit/s over the `window_us` before `now`.
    pub fn bps(&mut self, now: u64, window_us: u64) -> u64 {
        while self.q.front().is_some_and(|&(t, _)| t + window_us <= now) {
            let (_, b) = self.q.pop_front().expect("front");
            self.sum -= b;
        }
        self.sum * 8 * 1_000_000 / window_us.max(1)
    }

    pub fn clear(&mut self) {
        self.q.clear();
        self.sum = 0;
    }
}

#[derive(Debug, Clone, Copy)]
struct Entry {
    set: LinkSet,
    bytes: u32,
    sent_us: u64,
    nacked: bool,
    /// Covered by an `ACK`, or given up.
    done: bool,
}

/// See the module docs.
#[derive(Debug, Default)]
pub struct Flight {
    entries: VecDeque<Entry>,
    /// Seq of `entries[0]`.
    base: u32,
    /// Every entry before this index is done (the cumulative `ACK` point).
    done_upto: usize,
    /// Entries before this index were looked at for giving up.
    expire_from: usize,
    packets: [u64; MAX_LINKS],
    bytes: [u64; MAX_LINKS],
    delivered: [RateWindow; MAX_LINKS],
}

impl Flight {
    /// An original of `seq` sealed for the links of `set`, `bytes` per
    /// copy. Seqs come in order; a jump starts the record afresh.
    pub fn record(&mut self, seq: u32, set: LinkSet, bytes: usize, now_us: u64) {
        if self.entries.is_empty() || seq != self.base.wrapping_add(self.entries.len() as u32) {
            self.entries.clear();
            self.base = seq;
            self.done_upto = 0;
            self.expire_from = 0;
            self.packets = [0; MAX_LINKS];
            self.bytes = [0; MAX_LINKS];
        }
        let bytes = u32::try_from(bytes).unwrap_or(u32::MAX);
        self.entries.push_back(Entry {
            set,
            bytes,
            sent_us: now_us,
            nacked: false,
            done: false,
        });
        for slot in set.iter() {
            let s = usize::from(slot);
            self.packets[s] += 1;
            self.bytes[s] += u64::from(bytes);
        }
        if self.entries.len() > MAX_ORIGINALS {
            self.finish(0, false, now_us);
            self.entries.pop_front();
            self.base = self.base.wrapping_add(1);
            self.done_upto = self.done_upto.saturating_sub(1);
            self.expire_from = self.expire_from.saturating_sub(1);
        }
    }

    /// The original of `seq` did not go out on `slot` after all.
    pub fn forget(&mut self, seq: u32, slot: u8) {
        let Some(i) = self.index(seq) else { return };
        let e = &mut self.entries[i];
        if !e.set.contains(slot) {
            return;
        }
        e.set.remove(slot);
        if !e.done {
            let (s, bytes) = (usize::from(slot), u64::from(e.bytes));
            self.packets[s] = self.packets[s].saturating_sub(1);
            self.bytes[s] = self.bytes[s].saturating_sub(bytes);
        }
    }

    /// Index of `seq`, if remembered.
    fn index(&self, seq: u32) -> Option<usize> {
        let i = seq.wrapping_sub(self.base) as usize;
        (i < self.entries.len()).then_some(i)
    }

    fn finish(&mut self, i: usize, acked: bool, now_us: u64) {
        let e = &mut self.entries[i];
        if e.done {
            return;
        }
        e.done = true;
        let (set, bytes, delivered) = (e.set, u64::from(e.bytes), acked);
        for slot in set.iter() {
            let s = usize::from(slot);
            self.packets[s] = self.packets[s].saturating_sub(1);
            self.bytes[s] = self.bytes[s].saturating_sub(bytes);
            if delivered {
                self.delivered[s].push(now_us, bytes);
            }
        }
    }

    /// An `ACK` arrived: everything it covers is no longer in flight.
    pub fn on_ack(&mut self, ack: &Ack, now_us: u64) {
        let len = self.entries.len();
        // Before `next_expected`: received or given up by the ingest.
        let cum = ack.next_expected.wrapping_sub(self.base) as usize;
        if cum <= len {
            for i in self.done_upto..cum {
                self.finish(i, true, now_us);
            }
            self.done_upto = self.done_upto.max(cum);
        }
        for r in &ack.ranges {
            let start = r.start.wrapping_sub(self.base) as usize;
            if start >= len {
                continue;
            }
            let end = (start + usize::from(r.count)).min(len);
            for i in start.max(self.done_upto)..end {
                self.finish(i, true, now_us);
            }
        }
    }

    /// A `NACK` arrived: per link, the originals it names the first time
    /// that went on that link (`.0`) and those that went on that link
    /// alone (`.1`: lost there; a packet with copies on several links is
    /// only NACKed when every copy is missing).
    pub fn on_nack(&mut self, nack: &Nack) -> ([u64; MAX_LINKS], [u64; MAX_LINKS]) {
        let mut out = [0; MAX_LINKS];
        let mut alone = [0; MAX_LINKS];
        for r in &nack.ranges {
            for k in 0..u32::from(r.count) {
                let Some(i) = self.index(r.start.wrapping_add(k)) else {
                    continue;
                };
                let e = &mut self.entries[i];
                if e.nacked {
                    continue;
                }
                e.nacked = true;
                let single = e.set.len() == 1;
                for slot in e.set.iter() {
                    out[usize::from(slot)] += 1;
                    alone[usize::from(slot)] += u64::from(single);
                }
            }
        }
        (out, alone)
    }

    /// Gives up the originals sent more than `max_age_us` ago.
    pub fn expire(&mut self, now_us: u64, max_age_us: u64) {
        let mut i = self.expire_from.max(self.done_upto);
        while i < self.entries.len() && self.entries[i].sent_us.saturating_add(max_age_us) < now_us
        {
            self.finish(i, false, now_us);
            i += 1;
        }
        self.expire_from = i;
    }

    /// A slot gets another link: forget what the old one carried.
    pub fn clear_slot(&mut self, slot: u8) {
        let bit = LinkSet::one(slot).0;
        for e in &mut self.entries {
            e.set.0 &= !bit;
        }
        let s = usize::from(slot);
        self.packets[s] = 0;
        self.bytes[s] = 0;
        self.delivered[s].clear();
    }

    /// In flight on `slot`: (datagrams, bytes).
    pub fn in_flight(&self, slot: u8) -> (u64, u64) {
        let s = usize::from(slot);
        (self.packets[s], self.bytes[s])
    }

    /// Delivered rate of `slot`, bit/s (see the module docs).
    pub fn delivered_bps(&mut self, slot: u8, now_us: u64) -> u64 {
        self.delivered[usize::from(slot)].bps(now_us, DELIVERED_WINDOW_US)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use protocol::SeqRange;

    fn ack(next_expected: u32, ranges: &[(u32, u16)]) -> Ack {
        Ack {
            next_expected,
            ranges: ranges
                .iter()
                .map(|&(start, count)| SeqRange { start, count })
                .collect(),
        }
    }

    #[test]
    fn in_flight_and_delivered_per_link() {
        let mut f = Flight::default();
        let (a, b) = (LinkSet::one(0), LinkSet::one(1));
        let both = LinkSet(0b11);
        // Seqs 100..110: even on link 0, odd on link 1, 1000 B; 110 on both.
        for s in 100..110u32 {
            f.record(s, if s % 2 == 0 { a } else { b }, 1000, 1_000);
        }
        f.record(110, both, 200, 1_000);
        assert_eq!(f.in_flight(0), (6, 5_200));
        assert_eq!(f.in_flight(1), (6, 5_200));
        // Cumulative to 104, and 106..=107 selectively.
        f.on_ack(&ack(104, &[(106, 2)]), 100_000);
        assert_eq!(f.in_flight(0), (3, 2_200)); // 104, 108, 110 left
        assert_eq!(f.in_flight(1), (3, 2_200)); // 105, 109, 110
        // 3 of link 0 delivered (100, 102, 106) in the 500 ms window.
        assert_eq!(f.delivered_bps(0, 100_000), 3_000 * 8 * 2);
        // The same ACK again changes nothing.
        f.on_ack(&ack(104, &[(106, 2)]), 150_000);
        assert_eq!(f.in_flight(0), (3, 2_200));
        assert_eq!(f.delivered_bps(1, 150_000), 3_000 * 8 * 2);
        // 108 NACKed (first NACK only), then covered: delivered (a late
        // original or a retransmit; an ACK does not tell).
        let nack = |start, count| Nack {
            ranges: vec![SeqRange { start, count }],
        };
        assert_eq!(f.on_nack(&nack(108, 1)).0[0], 1);
        assert_eq!(f.on_nack(&nack(108, 1)).0[0], 0, "first NACK only");
        f.on_ack(&ack(111, &[]), 200_000);
        assert_eq!(f.in_flight(0), (0, 0));
        assert_eq!(f.in_flight(1), (0, 0));
        // Link 0: 3000 + 104, 108 (2000) + 110 (200).
        assert_eq!(f.delivered_bps(0, 200_000), 5_200 * 8 * 2);
        // The window forgets.
        assert_eq!(f.delivered_bps(0, 650_000), 2_200 * 8 * 2);
        assert_eq!(f.delivered_bps(0, 700_001), 0);
        // 110 went on both links: counted on both, alone on neither.
        let (all, alone) = f.on_nack(&nack(109, 2));
        assert_eq!((all[0], all[1], alone[0], alone[1]), (1, 2, 0, 1));
    }

    #[test]
    fn old_originals_are_given_up_and_a_jump_restarts() {
        let mut f = Flight::default();
        let a = LinkSet::one(0);
        f.record(0, a, 1000, 0);
        f.record(1, a, 1000, 500_000);
        f.expire(2_000_001, 2_000_000);
        assert_eq!(f.in_flight(0), (1, 1000));
        // Given up: an ACK later does not count it as delivered.
        f.on_ack(&ack(1, &[]), 2_100_000);
        assert_eq!(f.delivered_bps(0, 2_100_000), 0);
        assert_eq!(f.in_flight(0), (1, 1000));
        // A seq jump starts afresh.
        f.record(50, a, 300, 2_200_000);
        assert_eq!(f.in_flight(0), (1, 300));
        // Wrapping seqs.
        let mut f = Flight::default();
        f.record(u32::MAX, a, 10, 0);
        f.record(0, a, 10, 0);
        f.on_ack(&ack(1, &[]), 1);
        assert_eq!(f.in_flight(0), (0, 0));
        // A slot that gets another link starts at 0.
        f.record(1, LinkSet(0b11), 10, 2);
        f.clear_slot(1);
        assert_eq!(f.in_flight(1), (0, 0));
        f.on_ack(&ack(2, &[]), 3);
        assert_eq!((f.in_flight(0), f.in_flight(1)), ((0, 0), (0, 0)));
    }

    #[test]
    fn the_record_is_bounded() {
        let mut f = Flight::default();
        for s in 0..(MAX_ORIGINALS as u32 + 10) {
            f.record(s, LinkSet::one(0), 1, 0);
        }
        assert_eq!(f.entries.len(), MAX_ORIGINALS);
        assert_eq!(f.in_flight(0).0, MAX_ORIGINALS as u64);
        f.on_ack(&ack(MAX_ORIGINALS as u32 + 10, &[]), 1);
        assert_eq!(f.in_flight(0), (0, 0));
    }
}
