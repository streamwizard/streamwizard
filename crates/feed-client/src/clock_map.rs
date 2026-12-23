// SPDX-License-Identifier: MIT
//! The plugin's per-slot `CLOCK_MAP` entries (SWIRL-101, §11.3).
//!
//! A `CLOCK_MAP` arrives about one plugin latency budget (300 ms) before
//! the frames it applies to leave the jitter buffer, so a slot keeps a
//! short ordered list: an entry applies to the slot's frames with a
//! re-stamped `capture_ts` ≥ its `valid_from`, earlier frames keep the
//! entry before it.
//!
//! - An entry with the newest `valid_from` or a later one is taken
//!   ([`ClockMapEntry::supersedes`]): equal replaces (a repeat, or a
//!   refined mapping for the same start), later is appended.
//! - An entry older than the newest known one is ignored (a reordered
//!   older message).
//! - At most [`MAX_ENTRIES_PER_SLOT`] per slot; the oldest go first.
//! - The caller clears a slot when it leaves the set, gets another key or
//!   is not live, and every slot when the connection is lost.

use std::collections::{BTreeMap, VecDeque};

use protocol::ClockMapEntry;

/// Entries kept per slot. The ingest sends at most about one per second
/// (more only on real changes), and an entry waits about 300 ms, so a
/// few suffice.
pub const MAX_ENTRIES_PER_SLOT: usize = 8;

#[derive(Debug, Default)]
pub(crate) struct SlotMaps {
    slots: BTreeMap<u8, VecDeque<ClockMapEntry>>,
}

impl SlotMaps {
    /// Takes `e` unless it is older than the slot's newest entry. Returns
    /// whether it was taken.
    pub(crate) fn apply(&mut self, e: ClockMapEntry) -> bool {
        let list = self.slots.entry(e.slot).or_default();
        match list.back() {
            Some(newest) if !e.supersedes(newest) => return false,
            Some(newest) if newest.valid_from == e.valid_from => {
                list.pop_back();
            }
            _ => {}
        }
        list.push_back(e);
        if list.len() > MAX_ENTRIES_PER_SLOT {
            list.pop_front();
        }
        true
    }

    /// The entry for a frame of `slot` with re-stamped `capture_ts`
    /// `restamped`: the newest one with `valid_from` ≤ `restamped`.
    pub(crate) fn lookup(&self, slot: u8, restamped: u64) -> Option<&ClockMapEntry> {
        let list = self.slots.get(&slot)?;
        let n = list.partition_point(|e| e.valid_from <= restamped);
        n.checked_sub(1).map(|i| &list[i])
    }

    pub(crate) fn remove(&mut self, slot: u8) {
        self.slots.remove(&slot);
    }

    pub(crate) fn retain(&mut self, mut keep: impl FnMut(u8) -> bool) {
        self.slots.retain(|&s, _| keep(s));
    }

    pub(crate) fn clear(&mut self) {
        self.slots.clear();
    }

    #[cfg(test)]
    pub(crate) fn len(&self, slot: u8) -> usize {
        self.slots.get(&slot).map_or(0, VecDeque::len)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(slot: u8, valid_from: u64, ts_offset: i64) -> ClockMapEntry {
        ClockMapEntry {
            slot,
            valid_from,
            ts_offset,
            clock_offset: None,
        }
    }

    fn ts(m: &SlotMaps, slot: u8, r: u64) -> Option<i64> {
        m.lookup(slot, r).map(|e| e.ts_offset)
    }

    #[test]
    fn applies_only_from_valid_from() {
        let mut m = SlotMaps::default();
        assert!(m.apply(e(0, 1_000, 5)));
        assert_eq!(ts(&m, 0, 999), None, "before the first entry");
        assert_eq!(ts(&m, 0, 1_000), Some(5));
        // A newer entry arrives before its frames are released: earlier
        // frames keep the previous one.
        assert!(m.apply(e(0, 2_000, 7)));
        assert_eq!(ts(&m, 0, 1_999), Some(5));
        assert_eq!(ts(&m, 0, 2_000), Some(7));
        assert_eq!(ts(&m, 0, u64::MAX), Some(7));
        assert_eq!(ts(&m, 1, 2_000), None, "other slot");
    }

    #[test]
    fn older_is_ignored_and_equal_replaces() {
        let mut m = SlotMaps::default();
        m.apply(e(0, 1_000, 5));
        m.apply(e(0, 2_000, 7));
        // A reordered older message (also a repeat of the older entry).
        assert!(!m.apply(e(0, 1_000, 5)));
        assert!(!m.apply(e(0, 1_500, 6)));
        assert_eq!(m.len(0), 2);
        // Same start, refined (e.g. the clock offset arrived).
        let mut refined = e(0, 2_000, 7);
        refined.clock_offset = Some(3);
        assert!(m.apply(refined));
        assert_eq!(m.len(0), 2);
        assert_eq!(m.lookup(0, 2_500).unwrap().clock_offset, Some(3));
    }

    #[test]
    fn keeps_at_most_eight() {
        let mut m = SlotMaps::default();
        for i in 0..20u64 {
            m.apply(e(4, i * 1_000, i as i64));
        }
        assert_eq!(m.len(4), MAX_ENTRIES_PER_SLOT);
        assert_eq!(ts(&m, 4, 11_999), None, "the oldest went");
        assert_eq!(ts(&m, 4, 12_000), Some(12));
        assert_eq!(ts(&m, 4, 19_500), Some(19));
    }

    #[test]
    fn cleared_per_slot_and_all() {
        let mut m = SlotMaps::default();
        m.apply(e(0, 1, 1));
        m.apply(e(1, 1, 1));
        m.apply(e(2, 1, 1));
        m.remove(0);
        assert_eq!(ts(&m, 0, 5), None);
        m.retain(|s| s != 1);
        assert_eq!(ts(&m, 1, 5), None);
        assert_eq!(ts(&m, 2, 5), Some(1));
        m.clear();
        assert_eq!(ts(&m, 2, 5), None);
        // After a clear an older start is fine again (a new feed).
        assert!(m.apply(e(2, 0, 9)));
    }
}
