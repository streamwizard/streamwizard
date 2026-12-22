//! Per-link lateness estimate that sets the reorder hold time (design §4.4).
//!
//! The *frontier* is the highest SRT sequence number seen so far; every
//! time it moves, the buffer notes `(seq, arrival time)`. When an original
//! packet arrives behind the frontier, its lateness is the time since the
//! frontier first moved past its number, so the leading (fastest) link has
//! lateness ~0 and a slower link has its delay difference to the leader.
//! Per link the largest lateness of the last 5 to 10 s is kept (two 5 s
//! buckets). Hold = largest lateness of the non-stale links × 1.25 + 5 ms,
//! clamped to `10 ms ..= min(max_hold, latency / 8)`, the upper bound
//! winning when `latency / 8` is below 10 ms; 100 ms for the first 200
//! data packets of a group. A link not seen for 10 s is forgotten.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use super::ReorderConfig;
use crate::LinkId;
use crate::srt::seq_lt;

/// Lower bound of the hold time.
pub const MIN_HOLD: Duration = Duration::from_millis(10);
/// Hold time until [`START_PACKETS`] data packets were seen.
pub const START_HOLD: Duration = Duration::from_millis(100);
/// Data packets after which the measured hold replaces [`START_HOLD`].
pub const START_PACKETS: u64 = 200;
/// Added on top of the scaled lateness.
const MARGIN: Duration = Duration::from_millis(5);
/// One of the two buckets of the per-link maximum.
const BUCKET: Duration = Duration::from_secs(5);
/// A link without packets for this long no longer counts (design §4.6).
const STALE: Duration = Duration::from_millis(2500);
/// A link not seen this long is dropped from the list (its buckets are
/// empty by then anyway).
const FORGET: Duration = Duration::from_secs(10);
/// How long frontier moves are kept: lateness beyond this is capped anyway.
const FRONTIER_SPAN: Duration = Duration::from_secs(1);

struct LinkLate {
    link: LinkId,
    last_seen: Instant,
    bucket_start: Instant,
    cur: Duration,
    prev: Duration,
}

impl LinkLate {
    fn rotate(&mut self, now: Instant) {
        let age = now.saturating_duration_since(self.bucket_start);
        if age >= BUCKET {
            self.prev = if age >= 2 * BUCKET {
                Duration::ZERO
            } else {
                self.cur
            };
            self.cur = Duration::ZERO;
            self.bucket_start = now;
        }
    }

    /// Largest lateness of the last 5 to 10 s, as of `now`.
    fn max(&self, now: Instant) -> Duration {
        let age = now.saturating_duration_since(self.bucket_start);
        if age >= 2 * BUCKET {
            Duration::ZERO
        } else if age >= BUCKET {
            self.cur
        } else {
            self.cur.max(self.prev)
        }
    }
}

#[derive(Default)]
pub(super) struct Lateness {
    frontier: VecDeque<(u32, Instant)>,
    links: Vec<LinkLate>,
    seen: u64,
}

impl Lateness {
    /// An original data packet `seq` arrived on `link`.
    pub(super) fn observe(&mut self, now: Instant, link: LinkId, seq: u32) {
        self.seen += 1;
        let i = match self.links.iter().position(|l| l.link == link) {
            Some(i) => i,
            None => {
                self.links
                    .retain(|l| now.saturating_duration_since(l.last_seen) < FORGET);
                self.links.push(LinkLate {
                    link,
                    last_seen: now,
                    bucket_start: now,
                    cur: Duration::ZERO,
                    prev: Duration::ZERO,
                });
                self.links.len() - 1
            }
        };
        let l = &mut self.links[i];
        l.rotate(now);
        l.last_seen = now;
        match self.frontier.back() {
            Some(&(top, _)) if !seq_lt(top, seq) => {
                // First frontier move past `seq`; none when `seq` is the top.
                let j = self.frontier.partition_point(|&(s, _)| !seq_lt(seq, s));
                if let Some(&(_, t)) = self.frontier.get(j) {
                    l.cur = l.cur.max(now.saturating_duration_since(t));
                }
            }
            _ => self.frontier.push_back((seq, now)),
        }
        while self.frontier.len() > 1 && self.frontier[0].1 + FRONTIER_SPAN < now {
            self.frontier.pop_front();
        }
    }

    /// Forget the frontier: the sequence space changed (reset or resync).
    pub(super) fn clear_frontier(&mut self) {
        self.frontier.clear();
    }

    #[cfg(test)]
    pub(super) fn tracked_links(&self) -> usize {
        self.links.len()
    }

    pub(super) fn remove_link(&mut self, link: LinkId) {
        self.links.retain(|l| l.link != link);
    }

    /// The hold time as of `now`.
    pub(super) fn hold(&self, now: Instant, cfg: &ReorderConfig) -> Duration {
        let hold = if self.seen < START_PACKETS {
            START_HOLD
        } else {
            let worst = self
                .links
                .iter()
                .filter(|l| now.saturating_duration_since(l.last_seen) <= STALE)
                .map(|l| l.max(now))
                .max()
                .unwrap_or_default();
            worst * 5 / 4 + MARGIN
        };
        hold.max(MIN_HOLD).min(cfg.max_hold).min(cfg.latency / 8)
    }
}
