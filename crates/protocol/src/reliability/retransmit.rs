// SPDX-License-Identifier: MIT
//! Sender-side retransmit buffer.
//!
//! Keeps an owned copy of every sent `DATA` packet (media header and
//! payload, plaintext) by `seq` until one of these happens:
//!
//! - the receiver ACKs it (cumulative `next_expected` or a SACK range);
//! - it can no longer arrive in time: `now > capture_ts + latency −
//!   SRTT/2` on the sender clock (the clock `capture_ts` is on);
//! - the buffer is over its byte cap (the oldest go first).
//!
//! On a NACK it returns the seqs worth resending. A seq is resent at most
//! once per SRTT, so duplicate NACKs (repeated, or the same NACK on several
//! links) do not cause a storm. The first retransmit is never held back by
//! the original send: only retransmits count. A seq still waiting to be
//! resent is not queued again, and its SRTT counts from the moment it is
//! actually sent ([`RetransmitBuffer::mark_sent`], SWIRL-344).
//!
//! Tail-loss probe: if nothing new was sent for one probe timeout and
//! packets are still un-ACKed, the newest one is resent (the timing is in
//! [`Sender::pto_us`](super::Sender::pto_us)). Without it a lost last
//! packet before a pause or at the end of a stream would go unnoticed: the
//! receiver only sees a gap when a later packet arrives.
//!
//! Video whose chain is broken (the head of the gap is no longer held) is
//! not resent; see [`undecodable`]. The NACKed seqs it will not resend
//! (that video and packets dropped un-ACKed) are reported by
//! [`RetransmitBuffer::take_gone`] so the receiver stops asking (SWIRL-284).
//!
//! The caller seals each retransmit again with the [`Sealer`](crate::Sealer),
//! which gives it a new `tx_counter`. A retransmit keeps its `seq` but never
//! its counter: reusing a counter would reuse the AEAD nonce.

use std::collections::BTreeMap;

use crate::body::{Ack, Nack};
use crate::media::{MediaHeader, MediaPacket};

use super::gaps::pack_nacks;
use super::seq::{extend, first_ext};

mod undecodable;

use undecodable::Chains;

/// Bytes counted per stored packet on top of its payload (header, map
/// entry, allocation).
pub const ENTRY_OVERHEAD: usize = 64;

/// Counters since creation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RetransmitStats {
    /// Packets stored (original sends).
    pub sent: u64,
    /// Retransmits queued (each seq at most once until it is sent), the
    /// packets the socket refused included ([`RetransmitBuffer::requeue`]).
    pub retransmitted: u64,
    /// Packets removed because they can no longer arrive in time.
    pub expired: u64,
    /// Packets removed because the receiver ACKed them.
    pub acked: u64,
    /// NACKed seqs not resent because they were resent less than one SRTT
    /// ago or still wait in the resend queue.
    pub suppressed: u64,
    /// Packets removed to stay under the byte cap.
    pub evicted_full: u64,
    /// NACKed seqs that were not (or no longer) in the buffer.
    pub not_found: u64,
    /// Retransmits of the newest packet after a quiet probe timeout
    /// (included in `retransmitted`).
    pub tail_probes: u64,
    /// NACKed video seqs not resent because their chain is broken
    /// (SWIRL-182).
    pub skipped_undecodable: u64,
}

#[derive(Debug)]
struct Entry {
    header: MediaHeader,
    /// Extended `frame_seq`.
    frame: u64,
    payload: Box<[u8]>,
    /// Time of the last retransmit, `None` if never retransmitted.
    last_retransmit_us: Option<u64>,
    /// Queued for resend and not yet sent.
    queued: bool,
}

impl Entry {
    fn mem(&self) -> usize {
        self.payload.len() + ENTRY_OVERHEAD
    }
}

/// See the module docs.
#[derive(Debug)]
pub struct RetransmitBuffer {
    latency_us: u64,
    cap_bytes: usize,
    entries: BTreeMap<u64, Entry>,
    /// Extended seq of the most recent insert, the reference for extending
    /// wire seqs.
    reference: Option<u64>,
    bytes: usize,
    stats: RetransmitStats,
    chains: Chains,
    /// Extended seqs the last NACK asked for that it will not resend.
    gone: Vec<u64>,
}

impl RetransmitBuffer {
    pub fn new(latency_us: u64, cap_bytes: usize) -> Self {
        Self {
            latency_us,
            cap_bytes,
            entries: BTreeMap::new(),
            reference: None,
            bytes: 0,
            stats: RetransmitStats::default(),
            chains: Chains::default(),
            gone: Vec::new(),
        }
    }

    pub fn stats(&self) -> RetransmitStats {
        self.stats
    }

    /// Packets held.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Bytes held (payload plus [`ENTRY_OVERHEAD`] per packet).
    pub fn bytes(&self) -> usize {
        self.bytes
    }

    /// Whether `seq` is held.
    pub fn contains(&self, seq: u32) -> bool {
        self.ext(seq).is_some_and(|e| self.entries.contains_key(&e))
    }

    fn ext(&self, seq: u32) -> Option<u64> {
        self.reference.map(|r| extend(seq, r))
    }

    /// Stores a copy of a packet that was just sent for the first time. A
    /// seq that is already held is left as it is.
    pub fn insert(&mut self, packet: &MediaPacket<'_>) {
        let seq = packet.header.seq;
        let ext = match self.reference {
            None => first_ext(seq),
            Some(r) => extend(seq, r),
        };
        if self.entries.contains_key(&ext) {
            return;
        }
        self.reference = Some(self.reference.map_or(ext, |r| r.max(ext)));
        let entry = Entry {
            header: packet.header,
            frame: self.chains.on_insert(&packet.header),
            payload: packet.payload.into(),
            last_retransmit_us: None,
            queued: false,
        };
        self.bytes += entry.mem();
        self.entries.insert(ext, entry);
        self.stats.sent += 1;
        while self.bytes > self.cap_bytes {
            let Some((seq, old)) = self.entries.pop_first() else {
                break;
            };
            self.bytes -= old.mem();
            self.chains.bury(seq, &old.header, old.frame);
            self.stats.evicted_full += 1;
        }
    }

    /// Removes every seq the ACK covers: everything before `next_expected`
    /// and every SACK range.
    pub fn on_ack(&mut self, ack: &Ack) {
        let Some(next) = self.ext(ack.next_expected) else {
            return;
        };
        let keep = self.entries.split_off(&next);
        let acked = std::mem::replace(&mut self.entries, keep);
        self.remove_acked(acked.into_values());
        for range in &ack.ranges {
            let start = extend(range.start, next);
            let end = start + u64::from(range.count);
            let keys: Vec<u64> = self.entries.range(start..end).map(|(k, _)| *k).collect();
            for k in keys {
                if let Some(e) = self.entries.remove(&k) {
                    self.bytes -= e.mem();
                    self.stats.acked += 1;
                }
            }
        }
    }

    fn remove_acked(&mut self, entries: impl Iterator<Item = Entry>) {
        for e in entries {
            self.bytes -= e.mem();
            self.stats.acked += 1;
        }
    }

    /// Handles a NACK: returns the seqs to resend now, in NACK order, and
    /// marks them as queued until [`Self::mark_sent`]. Expired seqs are
    /// removed instead; seqs still queued or resent less than one SRTT ago
    /// are skipped.
    ///
    /// Only seqs actually held are visited, so a NACK with huge ranges
    /// costs no more than the buffer size.
    pub fn on_nack(&mut self, nack: &Nack, now_us: u64, srtt_us: u64) -> Vec<u32> {
        let mut out = Vec::new();
        self.gone.clear();
        let Some(reference) = self.reference else {
            self.stats.not_found += nack.ranges.iter().map(|r| u64::from(r.count)).sum::<u64>();
            return out;
        };
        let min_gap = srtt_us.max(1);
        for range in &nack.ranges {
            let start = extend(range.start, reference);
            self.chains.on_nacked(start, start + u64::from(range.count));
        }
        for range in &nack.ranges {
            let start = extend(range.start, reference);
            let end = start + u64::from(range.count);
            let keys: Vec<u64> = self.entries.range(start..end).map(|(k, _)| *k).collect();
            self.stats.not_found += u64::from(range.count) - keys.len() as u64;
            for k in keys {
                let Some(e) = self.entries.get_mut(&k) else {
                    continue;
                };
                let deadline = send_deadline(e.header.capture_ts, self.latency_us, srtt_us);
                if now_us > deadline {
                    self.remove_expired(k);
                    continue;
                }
                if self.chains.undecodable(&e.header, e.frame) {
                    self.stats.skipped_undecodable += 1;
                    self.gone.push(k);
                    continue;
                }
                if e.queued
                    || e.last_retransmit_us
                        .is_some_and(|t| now_us.saturating_sub(t) < min_gap)
                {
                    self.stats.suppressed += 1;
                    continue;
                }
                e.queued = true;
                self.stats.retransmitted += 1;
                out.push(e.header.seq);
            }
        }
        // After the loop: a seq that just expired is a tombstone too.
        for range in &nack.ranges {
            let start = extend(range.start, reference);
            let end = start + u64::from(range.count);
            self.gone.extend(self.chains.tombstoned(start, end));
        }
        out
    }

    /// The seqs the last NACK asked for that it will not resend: video of
    /// a broken chain and packets dropped un-ACKed (not those held back
    /// only because they were resent within one SRTT or still wait in the
    /// resend queue). A seq an earlier
    /// NACK queued for resend may still go out once. `None` if there are
    /// none.
    ///
    /// shortcut: only the first NACK's worth of ranges; the rest are asked
    /// for again and reported on the next NACK.
    pub fn take_gone(&mut self) -> Option<Nack> {
        self.gone.sort_unstable();
        self.gone.dedup();
        let first = pack_nacks(&self.gone).into_iter().next();
        self.gone.clear();
        first
    }

    /// A packet the socket did not take goes again without waiting for a
    /// `NACK`: marks `seq` queued. False if it is no longer held or is
    /// queued already.
    pub fn requeue(&mut self, seq: u32) -> bool {
        let Some(e) = self.ext(seq).and_then(|k| self.entries.get_mut(&k)) else {
            return false;
        };
        if e.queued {
            return false;
        }
        e.queued = true;
        self.stats.retransmitted += 1;
        true
    }

    /// The newest held seq, if it is not queued already, was not resent
    /// within the last `srtt_us` and can still arrive in time; marks it
    /// queued. Used for the tail-loss probe.
    pub fn take_tail_probe(&mut self, now_us: u64, srtt_us: u64) -> Option<u32> {
        let latency_us = self.latency_us;
        let mut entry = self.entries.last_entry()?;
        let e = entry.get_mut();
        if now_us > send_deadline(e.header.capture_ts, latency_us, srtt_us)
            || self.chains.undecodable(&e.header, e.frame)
            || e.queued
            || e.last_retransmit_us
                .is_some_and(|t| now_us.saturating_sub(t) < srtt_us.max(1))
        {
            return None;
        }
        e.queued = true;
        self.stats.retransmitted += 1;
        self.stats.tail_probes += 1;
        Some(e.header.seq)
    }

    /// Records that `seq` was resent at `now_us`: it leaves the queue and
    /// its once-per-SRTT timer starts here, not at the NACK (SWIRL-344).
    pub fn mark_sent(&mut self, seq: u32, now_us: u64) {
        if let Some(e) = self.ext(seq).and_then(|k| self.entries.get_mut(&k)) {
            e.queued = false;
            e.last_retransmit_us = Some(now_us);
        }
    }

    /// The held packet for `seq`, borrowed from the buffer.
    pub fn get(&self, seq: u32) -> Option<MediaPacket<'_>> {
        let e = self.entries.get(&self.ext(seq)?)?;
        Some(MediaPacket {
            header: e.header,
            payload: &e.payload,
        })
    }

    /// Whether `seq` is held and can still arrive in time. Removes it if it
    /// is held but expired.
    pub fn check_live(&mut self, seq: u32, now_us: u64, srtt_us: u64) -> bool {
        let Some(ext) = self.ext(seq) else {
            return false;
        };
        let Some(e) = self.entries.get(&ext) else {
            return false;
        };
        if now_us <= send_deadline(e.header.capture_ts, self.latency_us, srtt_us) {
            return true;
        }
        self.remove_expired(ext);
        false
    }

    fn remove_expired(&mut self, ext: u64) {
        if let Some(e) = self.entries.remove(&ext) {
            self.bytes -= e.mem();
            self.stats.expired += 1;
            self.chains.bury(ext, &e.header, e.frame);
        }
    }

    /// Removes expired packets from the front (the oldest seqs). Capture
    /// times rise with seq within a feed, so the front is where packets
    /// expire; a straggler behind a newer packet goes at the next NACK,
    /// ACK or the byte cap.
    pub fn expire(&mut self, now_us: u64, srtt_us: u64) {
        while let Some(entry) = self.entries.first_entry() {
            let deadline = send_deadline(entry.get().header.capture_ts, self.latency_us, srtt_us);
            if now_us <= deadline {
                break;
            }
            let (seq, e) = entry.remove_entry();
            self.bytes -= e.mem();
            self.stats.expired += 1;
            self.chains.bury(seq, &e.header, e.frame);
        }
        self.chains.prune(now_us, self.latency_us);
    }

    /// A feed whose video chain broke on a NACK (SWIRL-182): its encoder
    /// should make a keyframe. Each break is reported once, and not again
    /// until a keyframe of that feed was stored.
    pub fn take_keyframe_needed(&mut self) -> Option<u8> {
        self.chains.take_keyframe_needed()
    }

    /// When the oldest held packet expires.
    pub fn next_expiry_us(&self, srtt_us: u64) -> Option<u64> {
        let (_, e) = self.entries.first_key_value()?;
        Some(send_deadline(e.header.capture_ts, self.latency_us, srtt_us).saturating_add(1))
    }
}

/// Last time a packet captured at `capture_ts` can be sent and still
/// arrive in time.
fn send_deadline(capture_ts: u64, latency_us: u64, srtt_us: u64) -> u64 {
    capture_ts
        .saturating_add(latency_us)
        .saturating_sub(srtt_us / 2)
}

#[cfg(test)]
mod tests;
