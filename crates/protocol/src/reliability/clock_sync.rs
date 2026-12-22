// SPDX-License-Identifier: MIT
//! Probe-based clock sync (§4.8): an NTP-style estimate of the peer's
//! clock from `PROBE` round trips.
//!
//! Each matched probe reply gives one [`ProbeSample`]: the local send time
//! `t1`, the peer's clock in the reply `t3` (the peer stamps the reply when
//! it handles the request and sends it right away, so `t2 ≈ t3`) and the
//! local receive time `t4`. With `rtt = t4 − t1`:
//!
//! ```text
//! offset = t3 − (t1 + t4) / 2        peer_time ≈ local_time + offset
//! ```
//!
//! **Error bound.** The peer stamped `t3` somewhere between `t1` and `t4`
//! (causality), so the true offset lies within `offset ± rtt / 2`, whatever
//! the path does. Within that bound the error is `(up − down) / 2`, half
//! the asymmetry of the two one-way delays. No two-way method can measure
//! asymmetry, so this part of the error cannot be removed; a constant
//! asymmetry gives a constant error.
//!
//! **Filter** ([`ClockSync`]):
//!
//! - *Trust:* a sample is trusted when its RTT is at most the minimum RTT
//!   of the last [`RECENT_RTT_WINDOW_US`] (10 s) plus a margin of
//!   `max(500 µs, min RTT / 4)`. Low-RTT samples have the tightest error
//!   bound and the least queueing in them. Within the margin the weight is
//!   `(1 − q)²`, `q` = queueing above the minimum as a share of the
//!   margin: 1 at the minimum, fading to 0 at the margin, so a sample that
//!   crosses the margin moves nothing.
//! - *Standing queues* (SWIRL-195): a queue on either direction of the
//!   path adds its delay `q` to the RTT and up to `±q / 2` to the offset
//!   (all of it on one side: the probe requests and the replies cross
//!   different directions; a queue on both sides cancels in the offset but
//!   still widens the RTT). Once a queue has lasted the 10 s, the recent
//!   minimum is queued too, so it is checked against the **RTT floor**,
//!   the minimum RTT of the last [`MIN_RTT_WINDOW_US`] (10 min, kept per
//!   10 s bucket): when the recent minimum is more than the margin above
//!   the floor, the floor is the minimum instead and the queued samples
//!   are not trusted. While no sample is trusted the fit is **held**: the
//!   line through the samples from before (offset and drift) stays in use,
//!   extrapolated with its drift, exactly as through an outage. The queued
//!   samples still count for the consistency check below.
//! - *Window:* the trusted samples (once there is a fit; before, every
//!   sample) of the last [`FIT_WINDOW_US`] (60 s, at most
//!   [`MAX_SAMPLES`]), by local receive time, except that a gap of more
//!   than [`HOLD_GAP_US`] (5 s) between two of them does not count: after
//!   a hold or an outage the samples from before it stay in the fit until
//!   60 s of new ones are in, so the slope keeps the long baseline instead
//!   of being refitted to a few seconds of new samples. Nothing older than
//!   [`MAX_SAMPLE_AGE_US`] (11 min) stays.
//! - *Fit:* a weighted least-squares line `offset(t) = a + drift × t` over
//!   the trusted samples, so a rate difference between the clocks
//!   (crystals: up to ~100 ppm; designed for 500 ppm, slope capped at
//!   [`MAX_DRIFT_PPM`]) is followed without lag and without steps: each new
//!   sample moves the line only by its share of the fit. The slope is
//!   pulled toward the previous fit's (0 at the start) as if every sample
//!   had [`SLOPE_PRIOR_S2`] (25 s²) more spread in time: while the samples
//!   span a few seconds (start-up, after a reset) the slope stays near the
//!   previous one instead of following noise; over a full window (spread
//!   300 s²) a refit moves it 92 % of the way to plain least squares, and
//!   repeated refits converge to it.
//! - *Consistency:* once there is a fit, a sample whose bound
//!   `offset ± rtt / 2` misses the fitted offset by more than the
//!   estimate's uncertainty plus [`STEP_MARGIN_US`] (1 ms) cannot be
//!   explained by the path. It is held back, not fitted. After
//!   [`STEP_CONFIRM_SAMPLES`] (8) such samples in a row, the clock really
//!   stepped (or the fit is wrong): the window and the RTT floor restart
//!   from those samples (`resets`), keeping the previous slope as the
//!   prior. One consistent sample in between drops the held ones, so one
//!   odd reply changes nothing.
//! - *Uncertainty:* half the largest RTT among the trusted samples (each
//!   one's hard bound, so also the fit's, plus the small extrapolation
//!   error of the slope). While the fit is held (no trusted sample for
//!   more than [`HOLD_GAP_US`]) it grows by [`HOLD_DRIFT_PPM`] (250 µs
//!   per s) for the error of the held slope, and the consistency bound
//!   with it: a held line that drifts off on a path whose delays wander is
//!   not taken for a clock step (a restart would also drop the playout
//!   clock's baseline, SWIRL-189).
//!
//! **Bounds**, with the 250 ms probe interval:
//!
//! - Established after [`MIN_SAMPLES`] (4) samples: about 1 s.
//! - A clock step larger than `rtt / 2 + uncertainty + 1 ms` is followed
//!   after 8 replies (2 s at 250 ms) plus their round trip. A smaller step
//!   stays within the samples' bounds and is followed as a ramp within one
//!   fit window (60 s). During a standing queue the bound is the queued
//!   samples' `rtt / 2` plus the hold's growth: a step that does not
//!   stand out of it is seen within 8 replies after the queue drains.
//! - A standing queue on either direction, of any length up to the RTT
//!   floor's 10 min, moves neither the offset nor the drift (simulation:
//!   1–2 s for 25 s and 120 s, ≤ 0.41 ms and ≤ 3.5 ppm). One that builds
//!   up slower than the margin per 10 s (8 ms per 10 s on a 32 ms path)
//!   is trusted as it goes until the recent minimum is the margin above
//!   the floor, so it moves the offset by up to about the margin
//!   (simulation, 0.5 ms/s: ≤ 7.1 ms, drift off by up to 60 ppm while it
//!   builds); before SWIRL-195 it was followed without bound.
//! - A path change that raises the minimum RTT (Wi-Fi → LTE, the fast link
//!   of a bond gone) looks the same to the probes: the line is held until
//!   the old minimum leaves the RTT floor, 10 min (plus one 10 s bucket),
//!   like the playout clock's baseline (SWIRL-189). Error meanwhile: the
//!   drift error of the held fit times the hold (simulation, 100 ppm:
//!   0.2 ms after 10 min, against a reported uncertainty that grew to
//!   152 ms). Afterwards old and new samples
//!   share the fit until 60 s of new ones are in, so the estimate ramps to
//!   the new path's asymmetry error. A lower minimum RTT is used at once
//!   (so a session that starts inside a queue is right as soon as it
//!   drains).
//! - Lost replies only thin out the samples. Without any reply the last
//!   fit stays in use (extrapolated with its drift).
//! - Drift beyond [`MAX_DRIFT_PPM`] (SWIRL-334) is a broken clock, not one
//!   to follow: crystals stay under 100 ppm, the kernel slews a clock by
//!   at most 500 ppm, and the playout clock follows at most 500 ppm
//!   (§4.5). The capped line falls behind the samples, so they turn
//!   inconsistent and the sync restarts again and again (every ~30 s at
//!   2000 ppm, every 2 s at 20 000 ppm); each restart also restarts the
//!   playout clock's baseline, so its drift stays unknown. The fit stays
//!   at the cap; after [`OUT_OF_RANGE_AFTER_US`] (10 s) there
//!   [`ClockEstimate::drift_out_of_range`] is set. (A working clock on a
//!   harsh path touched the cap for under 1 s while the window was still
//!   short.) The cap is reached about 5 s in at 2000 ppm on a path with
//!   ms of jitter, about 10 s in at 20 000 ppm, but only after up to
//!   ~2 min at 2000 ppm on a sub-ms path (loopback): there the slope prior
//!   moves the slope only a little per restart.
//!
//! Clocks are monotonic `u64` µs with arbitrary, unrelated epochs. Offsets
//! are kept modulo 2^64: `peer = local.wrapping_add(offset as u64)` is
//! exact for any two epochs, and the `i64` value is the real signed
//! difference whenever that fits in an `i64` (clocks less than 292 000
//! years apart). Nothing here panics on overflow.

use std::collections::VecDeque;

use super::rtt::ProbeSample;

/// Samples before the first estimate.
pub const MIN_SAMPLES: usize = 4;
/// The fit uses the samples of this long (by local receive time).
pub const FIT_WINDOW_US: u64 = 60_000_000;
/// The minimum RTT that decides which samples are trusted is taken over
/// this long.
pub const RECENT_RTT_WINDOW_US: u64 = 10_000_000;
/// The RTT floor that tells a standing queue apart is taken over this long
/// (SWIRL-195; the playout clock's queueing baseline, `clock_baseline_us`,
/// has the same default).
pub const MIN_RTT_WINDOW_US: u64 = 600_000_000;
/// The RTT floor is kept per bucket of this long.
pub const MIN_RTT_BUCKET_US: u64 = 10_000_000;
/// At most this many buckets are kept (the window needs 60).
const MAX_RTT_BUCKETS: usize = 64;
/// A gap of more than this between two trusted samples (a standing queue,
/// a path change, an outage) is a *hold*: it does not age the fit window,
/// so the samples from before it stay in the fit until as much trusted
/// time has passed after it.
pub const HOLD_GAP_US: u64 = 5_000_000;
/// Samples older than this leave the window even after a hold.
pub const MAX_SAMPLE_AGE_US: u64 = MIN_RTT_WINDOW_US + FIT_WINDOW_US;
/// While no sample has been trusted for more than [`HOLD_GAP_US`], the
/// uncertainty (and with it the consistency bound) grows by this per
/// second beyond it (µs per s): the error of the held line's slope. A
/// slope fitted over 60 s of a path whose delays wander (the simulation's
/// random-walk jitter, 5–45 ms each way) was off by up to ~140 ppm.
pub const HOLD_DRIFT_PPM: u64 = 250;
/// At most this many samples are kept (60 s at 250 ms is 240).
pub const MAX_SAMPLES: usize = 512;
/// Smallest trust margin above the minimum RTT.
pub const TRUST_MARGIN_MIN_US: u64 = 500;
/// The trust margin is at least the minimum RTT divided by this.
pub const TRUST_MARGIN_DIV: u64 = 4;
/// The fitted drift is capped at this (µs per second): twice the most a
/// working clock drifts (see the module docs, SWIRL-334).
pub const MAX_DRIFT_PPM: f64 = 1_000.0;
/// A fit at [`MAX_DRIFT_PPM`] for this long is out of range.
pub const OUT_OF_RANGE_AFTER_US: u64 = 10_000_000;
/// Slope prior: extra spread in time per sample, s², pulling the slope
/// toward the previous fit.
pub const SLOPE_PRIOR_S2: f64 = 25.0;
/// Inconsistent samples in a row that restart the window (a clock step).
pub const STEP_CONFIRM_SAMPLES: usize = 8;
/// Slack on top of `rtt / 2 + uncertainty` before a sample is
/// inconsistent.
pub const STEP_MARGIN_US: u64 = 1_000;

/// The current estimate of the peer's clock (see [`ClockSync`]).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ClockEstimate {
    /// `peer_time ≈ local_time + offset_us`, modulo 2^64 (see the module
    /// docs), at the local time the estimate was asked for.
    pub offset_us: i64,
    /// Rate of the peer clock against the local one in ppm (µs per
    /// second): positive when the peer clock runs fast.
    pub drift_ppm: f64,
    /// Error bound: half the largest RTT among the trusted samples. The
    /// true error is half the path asymmetry, which is within this bound.
    /// While the fit is held (no trusted sample for more than 5 s, a
    /// standing queue or an outage) it grows by 250 µs per second.
    pub uncertainty_us: u64,
    /// Minimum RTT the trust decision used.
    pub min_rtt_us: u64,
    /// Trusted samples in the fit.
    pub trusted_samples: usize,
    /// The fitted drift has been at [`MAX_DRIFT_PPM`] for
    /// [`OUT_OF_RANGE_AFTER_US`]: the clocks drift apart at least that
    /// fast, more than any working clock (SWIRL-334, see the module docs).
    pub drift_out_of_range: bool,
}

/// Counters since creation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ClockSyncStats {
    /// Samples handed to [`ClockSync::on_sample`].
    pub samples: u64,
    /// Samples outside the current estimate's bound (held back).
    pub inconsistent: u64,
    /// Window restarts after [`STEP_CONFIRM_SAMPLES`] inconsistent
    /// samples in a row (clock steps).
    pub resets: u64,
}

#[derive(Debug, Clone, Copy)]
struct Entry {
    /// Local receive time `t4`.
    at_us: u64,
    /// `at_us` minus the time held before it (see [`HOLD_GAP_US`]): the
    /// window ages by this, so a hold does not age it.
    fit_us: u64,
    rtt_us: u64,
    /// `t3 − (t1 + t4) / 2`, modulo 2^64.
    offset_us: i64,
}

impl Entry {
    fn from_sample(s: &ProbeSample) -> Self {
        Self {
            at_us: s.received_us,
            fit_us: s.received_us,
            rtt_us: s.rtt_us(),
            offset_us: s.offset_us(),
        }
    }
}

/// A fitted line, relative to a reference sample so the `f64` part stays
/// small whatever the epochs.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Fit {
    /// Local time of the newest sample when fitted.
    ref_us: u64,
    /// Offset of a trusted sample; the line is relative to it.
    base_us: i64,
    /// Fitted offset at `ref_us`, relative to `base_us`, µs.
    at_ref_us: f64,
    drift_ppm: f64,
    uncertainty_us: u64,
    min_rtt_us: u64,
    trusted: usize,
}

impl Fit {
    fn offset_at(&self, local_us: u64) -> i64 {
        let dt_us = local_us.wrapping_sub(self.ref_us) as i64 as f64;
        let rel = self.at_ref_us + self.drift_ppm * dt_us / 1e6;
        // `as` saturates for out-of-range floats; offsets wrap.
        self.base_us.wrapping_add(rel.round() as i64)
    }

    /// The uncertainty at `local_us`: grows by [`HOLD_DRIFT_PPM`] once
    /// the newest fitted sample is more than [`HOLD_GAP_US`] old (a hold
    /// or an outage), for the error of the slope it is extrapolated with.
    fn uncertainty_at(&self, local_us: u64) -> u64 {
        let held = age_us(self.ref_us, local_us).saturating_sub(HOLD_GAP_US);
        let growth = u128::from(held) * u128::from(HOLD_DRIFT_PPM) / 1_000_000;
        self.uncertainty_us
            .saturating_add(growth.min(u128::from(u64::MAX)) as u64)
    }
}

/// Estimates the peer's clock from probe samples. Sans-IO: feed it every
/// [`ProbeSample`] from [`Prober::on_reply_sample`](super::Prober::on_reply_sample)
/// and ask with the local `now_us`. See the module docs for the filter and
/// its bounds.
#[derive(Debug, Clone, Default)]
pub struct ClockSync {
    window: VecDeque<Entry>,
    /// Smallest RTT per [`MIN_RTT_BUCKET_US`], `(bucket start, min RTT)`,
    /// of the last [`MIN_RTT_WINDOW_US`], oldest first.
    rtt_floor: VecDeque<(u64, u64)>,
    /// `(receive time, RTT)` of every consistent sample of the last
    /// [`RECENT_RTT_WINDOW_US`], oldest first.
    recent_rtt: VecDeque<(u64, u64)>,
    /// Inconsistent samples in a row, oldest first.
    suspects: Vec<Entry>,
    /// Total time held (gaps of more than [`HOLD_GAP_US`] between the
    /// samples of the window).
    held_us: u64,
    fit: Option<Fit>,
    /// Since when the fit has been at [`MAX_DRIFT_PPM`], restarts included.
    capped_since_us: Option<u64>,
    stats: ClockSyncStats,
}

impl ClockSync {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn stats(&self) -> ClockSyncStats {
        self.stats
    }

    /// Whether there is an estimate (after [`MIN_SAMPLES`] samples).
    pub fn is_synced(&self) -> bool {
        self.fit.is_some()
    }

    /// The estimate at local time `now_us`, `None` before
    /// [`MIN_SAMPLES`] samples.
    pub fn estimate(&self, now_us: u64) -> Option<ClockEstimate> {
        let fit = self.fit?;
        Some(ClockEstimate {
            offset_us: fit.offset_at(now_us),
            drift_ppm: fit.drift_ppm,
            uncertainty_us: fit.uncertainty_at(now_us),
            min_rtt_us: fit.min_rtt_us,
            trusted_samples: fit.trusted,
            drift_out_of_range: self
                .capped_since_us
                .is_some_and(|s| age_us(s, now_us) >= OUT_OF_RANGE_AFTER_US),
        })
    }

    /// `peer − local` at local time `now_us` (modulo 2^64).
    pub fn offset_us(&self, now_us: u64) -> Option<i64> {
        Some(self.fit?.offset_at(now_us))
    }

    /// The peer's clock at local time `local_us`.
    pub fn to_peer(&self, local_us: u64) -> Option<u64> {
        let fit = self.fit?;
        Some(local_us.wrapping_add(fit.offset_at(local_us) as u64))
    }

    /// The local time at which the peer's clock read `peer_us` (for
    /// example a frame's `capture_ts` on the receiver clock).
    pub fn to_local(&self, peer_us: u64) -> Option<u64> {
        let fit = self.fit?;
        // One iteration is enough: the offset changes by at most
        // `MAX_DRIFT_PPM` per µs of error in the first guess.
        let guess = peer_us.wrapping_sub(fit.offset_at(fit.ref_us) as u64);
        Some(peer_us.wrapping_sub(fit.offset_at(guess) as u64))
    }

    /// Adds one sample (one matched probe reply).
    pub fn on_sample(&mut self, sample: &ProbeSample) {
        self.stats.samples += 1;
        let e = Entry::from_sample(sample);
        if let Some(fit) = self.fit {
            let miss = e
                .offset_us
                .wrapping_sub(fit.offset_at(e.at_us))
                .unsigned_abs();
            let bound = (e.rtt_us / 2)
                .saturating_add(fit.uncertainty_at(e.at_us))
                .saturating_add(STEP_MARGIN_US);
            if miss > bound {
                self.stats.inconsistent += 1;
                self.suspects.push(e);
                if self.suspects.len() >= STEP_CONFIRM_SAMPLES {
                    // Everything before the step is void, its minimum RTT
                    // too; the slope stays as the prior.
                    self.stats.resets += 1;
                    self.window.clear();
                    self.rtt_floor.clear();
                    self.recent_rtt.clear();
                    self.fit = None;
                    for s in std::mem::take(&mut self.suspects) {
                        self.add_to_floor(&s);
                        self.push(s);
                    }
                    self.refit(fit.drift_ppm);
                }
                return;
            }
            self.suspects.clear();
        }
        self.add_to_floor(&e);
        // Once synced, only trusted samples go into the window: the others
        // would not be fitted anyway, and while none are trusted (a
        // standing queue on either direction, SWIRL-195) the line through
        // the samples from before is held, extrapolated with its drift.
        if self.fit.is_some() && e.rtt_us > self.trust_limit_us(e.rtt_us).1 {
            return;
        }
        self.push(e);
        let prior = self.fit.map_or(0.0, |f| f.drift_ppm);
        self.refit(prior);
    }

    /// Appends a sample to the window, counts a gap before it as held
    /// time, and ages the window.
    fn push(&mut self, mut e: Entry) {
        if let Some(prev) = self.window.back() {
            let gap = age_us(prev.at_us, e.at_us);
            if gap > HOLD_GAP_US && gap <= MAX_SAMPLE_AGE_US {
                self.held_us = self.held_us.wrapping_add(gap);
            }
        }
        e.fit_us = e.at_us.wrapping_sub(self.held_us);
        self.window.push_back(e);
        while self.window.len() > MAX_SAMPLES
            || self.window.front().is_some_and(|f| {
                age_us(f.fit_us, e.fit_us) > FIT_WINDOW_US
                    || age_us(f.at_us, e.at_us) > MAX_SAMPLE_AGE_US
            })
        {
            self.window.pop_front();
        }
    }

    /// `(minimum RTT, trust limit)` that decides which samples are
    /// trusted: the smallest RTT of the last [`RECENT_RTT_WINDOW_US`] and
    /// that plus the trust margin, as long as that minimum is itself
    /// within the margin of the RTT floor (the smallest RTT of the last
    /// [`MIN_RTT_WINDOW_US`]). When it is not, the whole recent window
    /// queued (a standing queue on either direction, or a path that got
    /// slower): the floor is the minimum then, and the queued samples are
    /// not trusted (SWIRL-195). `fallback` without any samples.
    fn trust_limit_us(&self, fallback: u64) -> (u64, u64) {
        let with_margin = |m: u64| m.saturating_add(TRUST_MARGIN_MIN_US.max(m / TRUST_MARGIN_DIV));
        let floor = self.rtt_floor.iter().map(|&(_, m)| m).min();
        let recent = self.recent_rtt.iter().map(|&(_, r)| r).min();
        let min_rtt = match (recent, floor) {
            (Some(r), Some(f)) if r > with_margin(f) => f,
            (Some(r), _) => r,
            (None, Some(f)) => f,
            (None, None) => fallback,
        };
        (min_rtt, with_margin(min_rtt))
    }

    /// Records a sample's RTT in the recent RTTs and the RTT floor, and
    /// drops what is older than their windows.
    fn add_to_floor(&mut self, e: &Entry) {
        self.recent_rtt.push_back((e.at_us, e.rtt_us));
        while self.recent_rtt.len() > MAX_SAMPLES
            || self
                .recent_rtt
                .front()
                .is_some_and(|&(at, _)| age_us(at, e.at_us) > RECENT_RTT_WINDOW_US)
        {
            self.recent_rtt.pop_front();
        }
        match self.rtt_floor.back_mut() {
            Some((start, min)) if age_us(*start, e.at_us) < MIN_RTT_BUCKET_US => {
                *min = (*min).min(e.rtt_us);
            }
            _ => self.rtt_floor.push_back((e.at_us, e.rtt_us)),
        }
        while self.rtt_floor.len() > MAX_RTT_BUCKETS
            || self
                .rtt_floor
                .front()
                .is_some_and(|&(start, _)| age_us(start, e.at_us) > MIN_RTT_WINDOW_US)
        {
            self.rtt_floor.pop_front();
        }
    }

    /// Fits the line over the trusted samples of the window. Keeps the
    /// previous fit while the window has fewer than [`MIN_SAMPLES`].
    fn refit(&mut self, prior_ppm: f64) {
        if self.window.len() < MIN_SAMPLES {
            return;
        }
        let Some(newest) = self.window.back().copied() else {
            return;
        };
        let ref_us = newest.at_us;
        let (min_rtt, limit) = self.trust_limit_us(newest.rtt_us);
        let margin = limit - min_rtt;
        let Some(base) = self
            .window
            .iter()
            .rev()
            .find(|e| e.rtt_us <= limit)
            .map(|e| e.offset_us)
        else {
            return; // cannot happen: the minimum is in the window
        };
        // (x: s relative to the newest sample, y: µs relative to `base`,
        // weight). The weight falls with the queueing a sample saw: 1 at
        // the minimum RTT, 1/4 at the trust limit.
        let points: Vec<(f64, f64, f64)> = self
            .window
            .iter()
            .filter(|e| e.rtt_us <= limit)
            .map(|e| {
                let x = e.at_us.wrapping_sub(ref_us) as i64 as f64 / 1e6;
                let y = e.offset_us.wrapping_sub(base) as f64;
                // Queueing above the minimum, as a share of the margin.
                let q = e.rtt_us.saturating_sub(min_rtt) as f64 / (margin + 1) as f64;
                let w = (1.0 - q).max(0.0);
                (x, y, (w * w).max(1e-6))
            })
            .collect();
        let max_rtt = self
            .window
            .iter()
            .filter(|e| e.rtt_us <= limit)
            .map(|e| e.rtt_us)
            .max()
            .unwrap_or(min_rtt);
        let w: f64 = points.iter().map(|p| p.2).sum();
        let mx = points.iter().map(|p| p.2 * p.0).sum::<f64>() / w;
        let my = points.iter().map(|p| p.2 * p.1).sum::<f64>() / w;
        let sxx: f64 = points.iter().map(|p| p.2 * (p.0 - mx) * (p.0 - mx)).sum();
        let sxy: f64 = points.iter().map(|p| p.2 * (p.0 - mx) * (p.1 - my)).sum();
        let prior = SLOPE_PRIOR_S2 * w;
        let slope =
            ((sxy + prior * prior_ppm) / (sxx + prior)).clamp(-MAX_DRIFT_PPM, MAX_DRIFT_PPM);
        self.capped_since_us = if slope.abs() >= MAX_DRIFT_PPM {
            self.capped_since_us.or(Some(ref_us))
        } else {
            None
        };
        self.fit = Some(Fit {
            ref_us,
            base_us: base,
            at_ref_us: my - slope * mx,
            drift_ppm: slope,
            uncertainty_us: max_rtt.div_ceil(2),
            min_rtt_us: min_rtt,
            trusted: points.len(),
        });
    }
}

/// How long before `newest_us` a sample at `at_us` arrived (wrapping, so a
/// local clock that wraps past `u64::MAX` works; a sample "after" the
/// newest counts as very old).
fn age_us(at_us: u64, newest_us: u64) -> u64 {
    newest_us.wrapping_sub(at_us)
}

#[cfg(test)]
mod tests;
