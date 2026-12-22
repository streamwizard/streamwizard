// SPDX-License-Identifier: MIT
//! Playout clock: maps `capture_ts` to the receiver clock.
//!
//! The receiver works like SRT's TSBPD: the offset between the two clocks
//! is the smallest `arrival − capture_ts` seen. That is the clock
//! difference plus the fastest one-way delay. A frame is released at
//! `capture_ts + offset + latency`, so every packet gets `latency` on top
//! of the fastest path for jitter and retransmits. (The probe-based clock
//! sync of §4.8 is measured beside it; it only tells this clock about a
//! peer clock step, see below.)
//!
//! - **Warm-up** (`clock_warmup_us`, default 1 s after the first packet):
//!   every new minimum is taken at once. The first packets set the base.
//! - **After warm-up** the clock follows the minimum over a sliding window
//!   (`clock_window_us`, default 10 s, kept as ten 1 s buckets), but moves
//!   at most `clock_max_slew_ppm` (default 500 µs per second) per elapsed
//!   time, in both directions. This tracks crystal drift between phone and
//!   server (typically under 100 ppm) without jumps in the release times.
//!   Jitter does not raise the window minimum.
//!
//! **Queueing is not drift** (SWIRL-189). A path that is congested for
//! longer than the window makes every packet of the window late by the
//! queueing delay, so the window minimum rises like a drifting clock.
//! Clock drift is slow and steady (at most a few hundred ppm: 5 ms in
//! 10 s at 500 ppm); queueing rises by tens of ms to seconds. So every
//! 1 s bucket is checked against a **baseline**: the floor of the accepted
//! bucket minima of the last `clock_baseline_us` (default 10 min), each
//! projected to now with the fitted drift. Closed buckets
//! whose minimum is more than `clock_queue_threshold_us` (default 25 ms)
//! above the baseline are *queued*: they are not followed and not used for
//! the drift. The window minimum the clock follows is taken over the
//! accepted buckets only; when the window holds none (the path has been
//! queueing for a whole window, or packets came back after an outage as a
//! late burst) the clock *holds*: it follows the baseline, which keeps
//! moving with the fitted drift. When the queue drains the minima are back
//! at the baseline and the clock never moved away from it.
//!
//! - *Drift* is the Theil–Sen slope (median of the pairwise slopes) of the
//!   accepted minima of the baseline (consecutive ones merged into their
//!   minimum beyond 64 points), so one bucket with only slow packets does
//!   not move it. `None` (taken as 0) until four buckets are accepted.
//!   Positive: the receiver clock runs fast. Bounded to ±[`MAX_DRIFT_PPM`]
//!   (1 %).
//! - Drift faster than the slew limit (a badly calibrated VM clock) is
//!   followed by the baseline and the accepted minima, so it is still
//!   reported (below), and the applied offset still moves at the slew
//!   limit, as before.
//! - A path that stays more than the threshold slower for the whole
//!   baseline (a lasting path change, or a queue that never drains) runs
//!   the baseline out of accepted minima; the next bucket starts a new
//!   baseline and the clock slews to it.
//! - A step of the peer clock (the clock sync restarts, §4.8:
//!   [`Self::on_peer_clock_step`]) is not a path change: the baseline is
//!   dropped and the next bucket starts a new one.
//!
//! **A baseline taken inside a queue** (SWIRL-196): a session that starts
//! in one (the warm-up takes the queued minima), a peer clock step in one,
//! or a baseline that ran empty in one. When the queue drains, the minima
//! fall, and a drift fitted over the queued and the clear minima would
//! read the fall as drift and take the baseline away from the clear
//! minima. Against that, the **recent floor** is the floor of the newest
//! ten accepted minima (back to one window before the newest), projected
//! with the fitted drift when that is within the slew limit and *up* at
//! the slew limit otherwise (no fit yet, or a fit no crystal makes):
//!
//! - A bucket is queued only when it is more than the threshold above the
//!   baseline *and* the recent floor: queueing raises the minima against
//!   the ones accepted just before; a wrong drift only moves the line.
//! - The baseline restarts from a bucket (*re-base*, `rebases`) that is
//!   more than the threshold below one of the recent accepted minima
//!   (those were queued), or above the baseline but not above the recent
//!   floor (the fit took the baseline away from the minima). The minima
//!   before it leave the baseline and the drift fit.
//! - While holding, the clock follows the baseline but never goes below the
//!   recent floor, so it never runs below the fastest path seen on a wrong
//!   drift (frames released early); at worst it rises at the slew limit
//!   (frames later).
//! - The extra latency a queued start leaves (the warm-up took it) is
//!   slewed out at the slew limit, as before SWIRL-189: about 2000 s per
//!   second of queue (`queue / (500 ppm − |drift|)` at most). Faster is not
//!   safe downstream (see §4.5).
//!
//! Limits: a path that gets faster, or slower by less than the threshold,
//! is followed only at the slew rate, so for a while the effective latency
//! is a bit larger or smaller than configured. A path that gets slower by
//! more than the threshold is not followed until it has lasted for the
//! baseline (the budget left for jitter is that much smaller meanwhile).
//! The offset contains the one-way delay, so the receiver cannot know the
//! absolute end-to-end latency; that needs the probe-based clock offset of
//! §4.8.
//!
//! **Health** ([`PlayoutClock::health`]) makes the limits visible without
//! changing the release times:
//!
//! - `offset_error_us = target − applied offset`, the target being the
//!   minimum the clock follows (the accepted window minimum, or the
//!   baseline while holding). Negative: frames are released
//!   `−offset_error_us` later than the latency budget asks (the receiver
//!   clock runs slow against the sender, or the path got faster);
//!   positive: earlier (more late frames). Queueing does not count.
//! - `drift_ppm`: the fitted drift, see above.
//! - `slew_limited`: the last adjustment was capped by the slew limit;
//!   `slew_limited_us` is the total time spent capped. Short capped spells
//!   are normal (every bucket that leaves the window moves the minimum a
//!   little).
//! - [`ClockHealth::falling_behind`]: `|offset_error_us|` above
//!   [`CLOCK_ERROR_WARN_US`] (100 ms). Jitter, queueing and drift within
//!   the slew rate stay far below it; drift above the slew rate (for
//!   example a VM clock running 0.5 % slow) crosses it within a minute.
//!
//! The queueing itself is in [`PlayoutClock::queueing`]: how far the raw
//! window minimum is above the target, whether the clock holds, and for
//! how long it held in total.

use std::collections::VecDeque;

use super::config::ReliabilityConfig;

mod baseline;

/// Buckets per window.
const BUCKETS: u64 = 10;

/// Accepted buckets needed for a drift estimate.
const MIN_DRIFT_POINTS: usize = 4;

/// The drift fit merges consecutive accepted buckets beyond this many.
const MAX_FIT_POINTS: usize = 64;

/// Accepted minima the recent floor and ceiling look at (SWIRL-196).
const RECENT: usize = BUCKETS as usize;

/// Largest drift the fit reports, ppm: 1 %, about twice the worst clock
/// seen (a WSL2 VM clock ~0.56 % slow, §4.5). A crystal stays below
/// 100 ppm; larger fits only came from queues taken for drift (SWIRL-196).
pub const MAX_DRIFT_PPM: i64 = 10_000;

/// [`MAX_DRIFT_PPM`] in ppb.
const MAX_DRIFT_PPB: i128 = MAX_DRIFT_PPM as i128 * 1_000;

/// `|offset_error_us|` above which [`ClockHealth::falling_behind`] is true.
pub const CLOCK_ERROR_WARN_US: u64 = 100_000;

/// How well the playout clock keeps up with the minimum it follows (see the
/// module docs).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClockHealth {
    /// Target (accepted window minimum, or the baseline while holding)
    /// minus the applied offset, µs. Negative: frames are released this
    /// much later than the latency budget; positive: earlier.
    pub offset_error_us: i64,
    /// Fitted drift between the clocks in ppm (µs per second); positive
    /// when the receiver clock runs fast against the sender. `None` until
    /// four buckets are accepted.
    pub drift_ppm: Option<i64>,
    /// The last adjustment was capped by the slew limit.
    pub slew_limited: bool,
    /// Total time the clock spent capped by the slew limit, µs.
    pub slew_limited_us: u64,
    /// The slew limit in use (`clock_max_slew_ppm`).
    pub max_slew_ppm: u64,
}

impl ClockHealth {
    /// The applied offset trails the target by more than
    /// [`CLOCK_ERROR_WARN_US`]: the clocks drift apart faster than the
    /// slew limit follows (or the path delay made a large step).
    pub fn falling_behind(&self) -> bool {
        self.offset_error_us.unsigned_abs() > CLOCK_ERROR_WARN_US
    }
}

/// Queueing the playout clock sees and does not follow (SWIRL-189, see the
/// module docs).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClockQueueing {
    /// Raw window minimum (all buckets) minus the target, µs: the one-way
    /// delay above the baseline that the clock leaves alone. About 0 on a
    /// clear path.
    pub queue_us: i64,
    /// The window holds no accepted bucket: the clock follows the
    /// baseline.
    pub holding: bool,
    /// Total time the clock held, µs.
    pub held_us: u64,
    /// Closed buckets taken for queueing.
    pub queued_buckets: u64,
    /// Times the baseline restarted from a bucket that showed it was taken
    /// inside a queue or moved away by a wrong drift (SWIRL-196).
    pub rebases: u64,
}

/// One bucket of the window.
#[derive(Debug, Clone, Copy)]
struct Bucket {
    start_us: u64,
    /// Smallest offset in the bucket and when it arrived.
    min: i64,
    min_at_us: u64,
    /// Set when the bucket closes: within the queue threshold of the
    /// baseline.
    accepted: Option<bool>,
}

/// See the module docs.
#[derive(Debug, Clone)]
pub struct PlayoutClock {
    warmup_us: u64,
    window_us: u64,
    bucket_us: u64,
    max_slew_ppm: u64,
    queue_threshold_us: i64,
    baseline_us: u64,
    /// Offset in use: local time minus capture time, µs.
    applied: Option<i64>,
    first_us: u64,
    last_adjust_us: u64,
    /// Time of the newest packet.
    last_us: u64,
    /// The window's buckets, oldest first; the last one is open.
    buckets: VecDeque<Bucket>,
    /// Accepted bucket minima `(time of the minimum, minimum)` of the last
    /// `baseline_us`, oldest first.
    history: VecDeque<(u64, i64)>,
    /// Drift fitted over `history`, parts per billion.
    drift_ppb: Option<i64>,
    /// The baseline `(at, value)` when the last bucket closed; it moves
    /// with `drift_ppb`. `None` while `history` is empty.
    baseline: Option<(u64, i64)>,
    slew_limited: bool,
    slew_limited_us: u64,
    holding: bool,
    held_us: u64,
    queued_buckets: u64,
    rebases: u64,
}

impl PlayoutClock {
    pub fn new(config: &ReliabilityConfig) -> Self {
        Self {
            warmup_us: config.clock_warmup_us,
            window_us: config.clock_window_us,
            bucket_us: (config.clock_window_us / BUCKETS).max(1),
            max_slew_ppm: u64::from(config.clock_max_slew_ppm),
            queue_threshold_us: config.clock_queue_threshold_us.min(i64::MAX as u64) as i64,
            baseline_us: config.clock_baseline_us,
            applied: None,
            first_us: 0,
            last_adjust_us: 0,
            last_us: 0,
            buckets: VecDeque::new(),
            history: VecDeque::new(),
            drift_ppb: None,
            baseline: None,
            slew_limited: false,
            slew_limited_us: 0,
            holding: false,
            held_us: 0,
            queued_buckets: 0,
            rebases: 0,
        }
    }

    /// The offset in use (`local − capture`), `None` before the first
    /// packet.
    pub fn offset_us(&self) -> Option<i64> {
        self.applied
    }

    /// The minimum over the current window, queued buckets included.
    pub fn window_min_us(&self) -> Option<i64> {
        self.buckets.iter().map(|b| b.min).min()
    }

    /// Drift between the clocks in ppm, fitted over the accepted minima of
    /// the baseline (Theil–Sen, see the module docs).
    pub fn drift_ppm(&self) -> Option<i64> {
        self.drift_ppb.map(|p| p / 1_000)
    }

    /// The baseline at local time `at_us`: the floor of the accepted
    /// minima, projected with the fitted drift. `None` while there are no
    /// accepted minima.
    pub fn baseline_us(&self, at_us: u64) -> Option<i64> {
        let (t, v) = self.baseline?;
        Some(project(v, t, at_us, self.drift_ppb.unwrap_or(0)))
    }

    /// Offset error, drift and slew limiting; `None` before the first
    /// packet.
    pub fn health(&self) -> Option<ClockHealth> {
        let applied = self.applied?;
        let (target, _) = self.target(self.last_us)?;
        Some(ClockHealth {
            offset_error_us: target.saturating_sub(applied),
            drift_ppm: self.drift_ppm(),
            slew_limited: self.slew_limited,
            slew_limited_us: self.slew_limited_us,
            max_slew_ppm: self.max_slew_ppm,
        })
    }

    /// The queueing the clock does not follow; `None` before the first
    /// packet.
    pub fn queueing(&self) -> Option<ClockQueueing> {
        let (target, holding) = self.target(self.last_us)?;
        let raw = self.window_min_us()?;
        Some(ClockQueueing {
            queue_us: raw.saturating_sub(target),
            holding,
            held_us: self.held_us,
            queued_buckets: self.queued_buckets,
            rebases: self.rebases,
        })
    }

    /// The peer clock stepped (the clock sync restarted, §4.8): the
    /// one-way delays before the step say nothing about the ones after
    /// it. Drops the baseline, so the next bucket starts a new one and the
    /// clock slews to it instead of holding the old one.
    pub fn on_peer_clock_step(&mut self) {
        self.history.clear();
        self.drift_ppb = None;
        self.baseline = None;
    }

    /// Records one received media packet.
    pub fn observe(&mut self, now_us: u64, capture_ts: u64) {
        let d = offset(now_us, capture_ts);
        let Some(applied) = self.applied else {
            self.applied = Some(d);
            self.first_us = now_us;
            self.last_adjust_us = now_us;
            self.last_us = now_us;
            self.buckets.push_back(Bucket::new(now_us, d));
            return;
        };
        let since_last = now_us.saturating_sub(self.last_us);
        self.last_us = self.last_us.max(now_us);

        match self.buckets.back_mut() {
            Some(b) if now_us < b.start_us.saturating_add(self.bucket_us) => {
                if d < b.min {
                    b.min = d;
                    b.min_at_us = now_us;
                }
            }
            _ => {
                self.close_bucket(now_us);
                self.buckets.push_back(Bucket::new(now_us, d));
            }
        }
        while self.buckets.len() > 1
            && self
                .buckets
                .front()
                .is_some_and(|b| b.start_us.saturating_add(self.window_us) <= now_us)
        {
            self.buckets.pop_front();
        }

        if now_us.saturating_sub(self.first_us) < self.warmup_us {
            self.applied = Some(applied.min(d));
            self.last_adjust_us = now_us;
            self.slew_limited = false;
            self.holding = false;
            return;
        }

        let Some((target, holding)) = self.target(now_us) else {
            return;
        };
        if holding && self.holding {
            self.held_us = self.held_us.saturating_add(since_last);
        }
        self.holding = holding;
        if target == applied {
            self.last_adjust_us = now_us;
            self.slew_limited = false;
            return;
        }
        let elapsed = now_us
            .saturating_sub(self.last_adjust_us)
            .min(self.bucket_us);
        let allowed = (elapsed * self.max_slew_ppm / 1_000_000) as i64;
        if allowed == 0 {
            return;
        }
        let wanted = target.saturating_sub(applied);
        let step = wanted.clamp(-allowed, allowed);
        self.slew_limited = step != wanted;
        self.applied = Some(applied + step);
        if self.slew_limited {
            self.slew_limited_us = self.slew_limited_us.saturating_add(elapsed);
            // Carry the time the whole-µs step did not use, so frequent
            // small steps add up to the full slew rate instead of losing
            // the rounded-off fraction every time.
            let used = (step.unsigned_abs() * 1_000_000).div_ceil(self.max_slew_ppm);
            self.last_adjust_us = now_us - elapsed + used.min(elapsed);
        } else {
            self.last_adjust_us = now_us;
        }
    }

    /// Local time at which a frame captured at `capture_ts` is released.
    pub fn release_at(&self, capture_ts: u64, latency_us: u64) -> Option<u64> {
        let applied = self.applied?;
        let t = i128::from(capture_ts) + i128::from(applied) + i128::from(latency_us);
        Some(t.clamp(0, i128::from(u64::MAX)) as u64)
    }

    /// Frames captured before this are past their release time at
    /// `now_us` (`release_at < now`).
    pub fn capture_cutoff(&self, now_us: u64, latency_us: u64) -> Option<u64> {
        let applied = self.applied?;
        let t = i128::from(now_us) - i128::from(applied) - i128::from(latency_us);
        Some(t.clamp(0, i128::from(u64::MAX)) as u64)
    }
}

impl Bucket {
    fn new(now_us: u64, d: i64) -> Self {
        Self {
            start_us: now_us,
            min: d,
            min_at_us: now_us,
            accepted: None,
        }
    }
}

/// `v` measured at `from_us`, moved to `to_us` with a drift of `ppb`.
fn project(v: i64, from_us: u64, to_us: u64, ppb: i64) -> i64 {
    let dt = i128::from(to_us) - i128::from(from_us);
    let moved = i128::from(v) + i128::from(ppb) * dt / 1_000_000_000;
    moved.clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64
}

/// Theil–Sen slope of the accepted minima in ppb: the median of the slopes
/// between every pair of points, after merging consecutive points into
/// their minimum so at most [`MAX_FIT_POINTS`] remain. `None` below
/// [`MIN_DRIFT_POINTS`].
fn fit_drift_ppb(history: &VecDeque<(u64, i64)>) -> Option<i64> {
    if history.len() < MIN_DRIFT_POINTS {
        return None;
    }
    let chunk = history.len().div_ceil(MAX_FIT_POINTS);
    let points: Vec<(u64, i64)> = if chunk == 1 {
        history.iter().copied().collect()
    } else {
        let all: Vec<(u64, i64)> = history.iter().copied().collect();
        all.chunks(chunk)
            .filter_map(|c| c.iter().copied().min_by_key(|&(_, m)| m))
            .collect()
    };
    let mut slopes = Vec::with_capacity(points.len() * (points.len() - 1) / 2);
    for (i, &(t0, m0)) in points.iter().enumerate() {
        for &(t1, m1) in &points[i + 1..] {
            let dt = i128::from(t1) - i128::from(t0);
            if dt == 0 {
                continue;
            }
            let dm = i128::from(m1) - i128::from(m0);
            slopes.push((dm * 1_000_000_000 / dt).clamp(-MAX_DRIFT_PPB, MAX_DRIFT_PPB));
        }
    }
    if slopes.is_empty() {
        return None;
    }
    slopes.sort_unstable();
    let mid = slopes.len() / 2;
    let median = if slopes.len() % 2 == 1 {
        slopes[mid]
    } else {
        (slopes[mid - 1] + slopes[mid]) / 2
    };
    Some(median as i64)
}

fn offset(now_us: u64, capture_ts: u64) -> i64 {
    (i128::from(now_us) - i128::from(capture_ts)).clamp(i128::from(i64::MIN), i128::from(i64::MAX))
        as i64
}

#[cfg(test)]
mod tests;
