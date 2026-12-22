//! When a plugin connection sends `CLOCK_MAP` (SWIRL-101, §4.4, §11.3).
//!
//! The connection re-stamps `capture_ts` to the scheduled release on its
//! own clock (§5.3). Per slot it keeps the mapping it last sent for the
//! slot's current source feed: `ts_offset` (original − re-stamped
//! `capture_ts`) and `clock_offset` (phone clock − connection clock, once
//! the session has the phone clock in sync). Rules, per slot, for the
//! frames the start gate lets through:
//!
//! 1. **First media:** the first frame after a new subscription, a new
//!    source feed or a forgotten mapping gets a new entry with
//!    `valid_from` = its re-stamped `capture_ts`.
//! 2. **Change:** `ts_offset` or `clock_offset` at least
//!    [`CHANGE_THRESHOLD_US`] (1 ms) away from the value sent, or
//!    `clock_offset` going `None` ↔ `Some`: a new entry, `valid_from` =
//!    the re-stamped `capture_ts` of the frame it first applies to.
//! 3. **Repeat:** at most every [`REPEAT_INTERVAL`] (1 s) while media flows
//!    the entry goes out again unchanged (same `valid_from`; loss repair
//!    without ACKs). The heartbeat repeats every slot's entry
//!    ([`ClockMaps::current`]).
//!
//! So a mapping the plugin uses is less than 1 ms off the frame's own: the
//! playout clock slews the release (and so `ts_offset`) by up to
//! 500 µs/s, and the phone-clock estimate moves `clock_offset` by a few µs.
//!
//! Entries go out before the frame's `DATA`. The mapping is forgotten when
//! the slot leaves the set or changes its key, when its feed is no longer
//! live, and when the connection goes idle.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use protocol::plugin::MAX_CONTROL_PAYLOAD;
use protocol::{ClockMap, ClockMapEntry, MAX_CLOCK_MAP_ENTRIES};

use super::registry::FeedHandle;

/// A mapping that moved by this much (µs) is sent at once.
pub(crate) const CHANGE_THRESHOLD_US: i64 = 1_000;
/// A slot's entry is repeated at most this often while media flows.
pub(crate) const REPEAT_INTERVAL: Duration = Duration::from_secs(1);

/// One frame's mapping on a connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Mapping {
    pub ts_offset: i64,
    pub clock_offset: Option<i64>,
}

impl Mapping {
    /// From a frame's original `capture_ts` (phone clock), its re-stamped
    /// `capture_ts` and, if the phone clock is in sync, its capture time
    /// on the connection clock (signed µs: it may be before the
    /// connection's epoch). `None` if an offset does not fit an `i64`
    /// (clocks more than 292 000 years apart).
    pub(crate) fn new(
        original: u64,
        restamped: u64,
        captured_conn_us: Option<i128>,
    ) -> Option<Self> {
        let ts_offset = i64::try_from(i128::from(original) - i128::from(restamped)).ok()?;
        let clock_offset = match captured_conn_us {
            Some(c) => Some(i64::try_from(i128::from(original) - c).ok()?),
            None => None,
        };
        Some(Self {
            ts_offset,
            clock_offset,
        })
    }

    fn of(e: &ClockMapEntry) -> Self {
        Self {
            ts_offset: e.ts_offset,
            clock_offset: e.clock_offset,
        }
    }

    /// Rule 2: worth a new entry at once.
    fn moved(&self, sent: &Self) -> bool {
        let far = |a: i64, b: i64| a.abs_diff(b) >= CHANGE_THRESHOLD_US.unsigned_abs();
        far(self.ts_offset, sent.ts_offset)
            || match (self.clock_offset, sent.clock_offset) {
                (Some(a), Some(b)) => far(a, b),
                (None, None) => false,
                _ => true,
            }
    }
}

#[derive(Debug)]
struct SlotClock {
    feed: FeedHandle,
    sent: ClockMapEntry,
    last_sent: Instant,
}

/// The mapping last sent per slot (see the module docs).
#[derive(Debug, Default)]
pub(crate) struct ClockMaps {
    slots: BTreeMap<u8, SlotClock>,
}

impl ClockMaps {
    /// The entry to send for `slot` before a frame of `feed` with
    /// re-stamped `capture_ts` `restamped` and mapping `m`, if any (rules 1
    /// to 3). The caller sends it before the frame's `DATA`.
    pub(crate) fn before_frame(
        &mut self,
        slot: u8,
        feed: FeedHandle,
        restamped: u64,
        m: Mapping,
        now: Instant,
    ) -> Option<ClockMapEntry> {
        let fresh = ClockMapEntry {
            slot,
            valid_from: restamped,
            ts_offset: m.ts_offset,
            clock_offset: m.clock_offset,
        };
        let entry = match self.slots.get(&slot) {
            Some(s) if s.feed == feed => {
                let sent = Mapping::of(&s.sent);
                if m.moved(&sent) {
                    fresh
                } else if now.saturating_duration_since(s.last_sent) >= REPEAT_INTERVAL {
                    s.sent
                } else {
                    return None;
                }
            }
            _ => fresh,
        };
        self.slots.insert(
            slot,
            SlotClock {
                feed,
                sent: entry,
                last_sent: now,
            },
        );
        Some(entry)
    }

    /// Every slot's entry, for the heartbeat repeat; counts as sent.
    pub(crate) fn current(&mut self, now: Instant) -> Vec<ClockMapEntry> {
        self.slots
            .values_mut()
            .map(|s| {
                s.last_sent = now;
                s.sent
            })
            .collect()
    }

    pub(crate) fn remove(&mut self, slot: u8) {
        self.slots.remove(&slot);
    }

    pub(crate) fn retain(&mut self, mut keep: impl FnMut(u8) -> bool) {
        self.slots.retain(|&slot, _| keep(slot));
    }

    pub(crate) fn clear(&mut self) {
        self.slots.clear();
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.slots.len()
    }
}

/// `CLOCK_MAP` payloads for `entries` (any order, one per slot): sorted by
/// slot, at most [`MAX_CLOCK_MAP_ENTRIES`] per message. Each payload comes
/// with its entry count.
pub(crate) fn encode(entries: &mut [ClockMapEntry]) -> Vec<(Vec<u8>, usize)> {
    entries.sort_by_key(|e| e.slot);
    entries
        .chunks(MAX_CLOCK_MAP_ENTRIES)
        .filter_map(|chunk| {
            let map = ClockMap {
                entries: chunk.to_vec(),
            };
            let mut buf = vec![0u8; MAX_CONTROL_PAYLOAD];
            // Valid by construction: 1..=40 entries, ascending unique slots.
            let len = map.encode(&mut buf).ok()?;
            buf.truncate(len);
            Some((buf, chunk.len()))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use protocol::{CMD_CLOCK_MAP, Control};

    use super::*;

    const SKEW: u64 = 1 << 60;

    fn m(ts: i64, clock: Option<i64>) -> Mapping {
        Mapping {
            ts_offset: ts,
            clock_offset: clock,
        }
    }

    #[test]
    fn mapping_from_huge_unrelated_epochs() {
        // Phone clock at 2^60 + 5 s, re-stamped at 3 s, captured 1.1 s
        // before the release on the connection clock.
        let original = SKEW + 5_000_000;
        let mp = Mapping::new(original, 3_000_000, Some(1_900_000)).unwrap();
        assert_eq!(mp.ts_offset, (SKEW + 2_000_000) as i64);
        assert_eq!(mp.clock_offset, Some((SKEW + 3_100_000) as i64));
        let e = ClockMapEntry {
            slot: 0,
            valid_from: 3_000_000,
            ts_offset: mp.ts_offset,
            clock_offset: mp.clock_offset,
        };
        assert_eq!(e.original_capture_ts(3_000_000), Some(original));
        assert_eq!(e.capture_to_release_us(), Some(1_100_000));
        // Captured before the connection's epoch.
        let early = Mapping::new(100, 2_000, Some(-500)).unwrap();
        assert_eq!(early, m(-1_900, Some(600)));
        // Does not fit.
        assert_eq!(Mapping::new(u64::MAX, 0, None), None);
        assert_eq!(Mapping::new(0, 0, Some(i128::from(i64::MIN))), None);
    }

    #[test]
    fn first_frame_change_and_none_to_some() {
        let t0 = Instant::now();
        let mut c = ClockMaps::default();
        let e = c.before_frame(3, 1, 1_000, m(500, None), t0).unwrap();
        assert_eq!(
            (e.slot, e.valid_from, e.ts_offset, e.clock_offset),
            (3, 1_000, 500, None)
        );
        // Below the threshold within the second: nothing.
        let t = t0 + Duration::from_millis(30);
        assert_eq!(c.before_frame(3, 1, 1_033, m(1_499, None), t), None);
        // 1 ms: at once, from this frame.
        let e = c.before_frame(3, 1, 1_066, m(1_500, None), t).unwrap();
        assert_eq!((e.valid_from, e.ts_offset), (1_066, 1_500));
        // The phone clock syncs: None → Some at once.
        let e = c.before_frame(3, 1, 1_100, m(1_500, Some(7)), t).unwrap();
        assert_eq!((e.valid_from, e.clock_offset), (1_100, Some(7)));
        // Clock offset moves 999 µs: nothing; 1000: new entry.
        assert_eq!(c.before_frame(3, 1, 1_133, m(1_500, Some(1_006)), t), None);
        let e = c
            .before_frame(3, 1, 1_166, m(1_500, Some(-993)), t)
            .unwrap();
        assert_eq!((e.valid_from, e.clock_offset), (1_166, Some(-993)));
        // Some → None (the session lost its sync) too.
        let e = c.before_frame(3, 1, 1_200, m(1_500, None), t).unwrap();
        assert_eq!(e.clock_offset, None);
        assert_eq!(c.len(), 1);
    }

    #[test]
    fn repeats_once_per_second_while_media_flows() {
        let t0 = Instant::now();
        let mut c = ClockMaps::default();
        let first = c.before_frame(0, 1, 10, m(-5, Some(9)), t0).unwrap();
        let mut sent = vec![first];
        for i in 1..=90u64 {
            // 30 fps for 3 s, constant mapping.
            let t = t0 + Duration::from_micros(i * 33_333);
            if let Some(e) = c.before_frame(0, 1, 10 + i * 33_333, m(-5, Some(9)), t) {
                sent.push(e);
            }
        }
        assert_eq!(sent.len(), 3, "first + one repeat per second: {sent:?}");
        assert!(sent.iter().all(|e| *e == first), "unchanged valid_from");
        // Drift below the threshold changes nothing: the repeat is the
        // entry as sent.
        let t = t0 + Duration::from_secs(4);
        let e = c.before_frame(0, 1, 4_000_000, m(994, Some(-990)), t);
        assert_eq!(e, Some(first));
    }

    #[test]
    fn a_new_feed_or_forgotten_slot_starts_over() {
        let t0 = Instant::now();
        let mut c = ClockMaps::default();
        c.before_frame(0, 1, 10, m(1, None), t0).unwrap();
        c.before_frame(1, 1, 10, m(1, None), t0).unwrap();
        // Another session took the key: same mapping, new entry.
        let e = c.before_frame(0, 2, 20, m(1, None), t0).unwrap();
        assert_eq!(e.valid_from, 20);
        c.remove(0);
        assert_eq!(
            c.before_frame(0, 2, 30, m(1, None), t0).unwrap().valid_from,
            30
        );
        c.retain(|s| s != 1);
        assert_eq!(
            c.before_frame(1, 1, 40, m(1, None), t0).unwrap().valid_from,
            40
        );
        c.clear();
        assert_eq!(c.len(), 0);
        assert!(c.current(t0).is_empty(), "nothing for the heartbeat");
    }

    #[test]
    fn heartbeat_repeats_every_entry_and_counts_as_sent() {
        let t0 = Instant::now();
        let mut c = ClockMaps::default();
        let a = c.before_frame(2, 1, 10, m(1, None), t0).unwrap();
        let b = c.before_frame(0, 1, 11, m(2, Some(3)), t0).unwrap();
        let t = t0 + Duration::from_millis(900);
        assert_eq!(c.current(t), [b, a]);
        // The per-second repeat starts again from the heartbeat.
        let t2 = t0 + Duration::from_millis(1500);
        assert_eq!(c.before_frame(0, 1, 50, m(2, Some(3)), t2), None);
        let t3 = t + REPEAT_INTERVAL;
        assert_eq!(c.before_frame(0, 1, 60, m(2, Some(3)), t3), Some(b));
    }

    #[test]
    fn encode_sorts_and_splits_at_40() {
        let mut entries: Vec<ClockMapEntry> = (0..64u8)
            .rev()
            .map(|slot| ClockMapEntry {
                slot,
                valid_from: u64::from(slot),
                ts_offset: -i64::from(slot),
                clock_offset: (slot % 2 == 0).then_some(i64::MAX),
            })
            .collect();
        let msgs = encode(&mut entries);
        assert_eq!(msgs.len(), 2);
        assert_eq!((msgs[0].1, msgs[1].1), (40, 24));
        let decoded: Vec<ClockMap> = msgs
            .iter()
            .map(|(p, _)| {
                ClockMap::decode(&Control {
                    command: CMD_CLOCK_MAP,
                    payload: p,
                })
                .unwrap()
            })
            .collect();
        assert_eq!(decoded[0].entries.len(), 40);
        assert_eq!(decoded[1].entries.len(), 24);
        let all: Vec<ClockMapEntry> = decoded.into_iter().flat_map(|m| m.entries).collect();
        assert_eq!(all, entries, "every entry, ascending");
        assert!(encode(&mut []).is_empty());
        let mut one = [entries[5]];
        assert_eq!(encode(&mut one).len(), 1);
    }
}
