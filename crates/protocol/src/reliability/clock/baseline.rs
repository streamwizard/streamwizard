// SPDX-License-Identifier: MIT
use super::*;

impl PlayoutClock {
    /// How a bucket's minimum compares with the baseline: `(queued,
    /// rebase)`. A bucket is queued only when it is more than the queue
    /// threshold above both the baseline and the recent floor: queueing
    /// raises the minima against the ones accepted just before, while a
    /// baseline projected with a wrong drift moves away under minima that
    /// stay where they were. The baseline restarts from the bucket
    /// (SWIRL-196) when it shows that the baseline was wrong:
    ///
    /// - it is more than the threshold below a recent accepted minimum
    ///   (projected with the fitted drift): that one was queued, so the
    ///   baseline was taken inside a queue (a session that starts in one, a
    ///   peer clock step in one);
    /// - or it is more than the threshold above the baseline but not above
    ///   the recent floor: the fitted drift took the baseline away from the
    ///   minima (a draining queue read as drift).
    pub(super) fn classify(&self, b: &Bucket) -> (bool, bool) {
        let thr = self.queue_threshold_us;
        let above = |v: Option<i64>| v.is_some_and(|v| b.min > v.saturating_add(thr));
        let over_base = above(self.baseline_us(b.min_at_us));
        let over_floor = above(self.recent_floor(b.min_at_us));
        let ppb = self.drift_ppb.unwrap_or(0);
        let below = self
            .recent()
            .map(|(t, m)| project(m, t, b.min_at_us, ppb))
            .max()
            .is_some_and(|c| b.min < c.saturating_sub(thr));
        (over_base && over_floor, below || (over_base && !over_floor))
    }

    /// Whether a bucket's minimum is within the queue threshold of the
    /// baseline (always, while there is no baseline), see
    /// [`Self::classify`].
    pub(super) fn within_baseline(&self, b: &Bucket) -> bool {
        !self.classify(b).0
    }

    /// The newest [`RECENT`] accepted minima, newest first, back to one
    /// window before the newest (so a hold or an outage in between does
    /// not mix old minima in).
    pub(super) fn recent(&self) -> impl Iterator<Item = (u64, i64)> + '_ {
        let newest = self.history.back().map_or(0, |&(t, _)| t);
        self.history
            .iter()
            .rev()
            .take(RECENT)
            .take_while(move |&&(t, _)| t.saturating_add(self.window_us) >= newest)
            .copied()
    }

    /// The floor of the recent accepted minima ([`Self::recent`]) at
    /// `at_us`: the fastest path seen lately, projected with the fitted
    /// drift when that is within the slew limit. Without a fit (the first
    /// buckets after a restart), or with one beyond the slew limit (a
    /// draining queue taken for drift, or a VM clock, which the clock
    /// cannot follow anyway and the health reports), the floor is projected
    /// *up* at the slew limit: a hold on it can make frames later, never
    /// earlier. `None` while there are no accepted minima.
    pub(super) fn recent_floor(&self, at_us: u64) -> Option<i64> {
        let cap = i64::try_from(self.max_slew_ppm.saturating_mul(1_000)).unwrap_or(i64::MAX);
        let ppb = self.drift_ppb.filter(|p| p.abs() <= cap).unwrap_or(cap);
        self.recent().map(|(t, m)| project(m, t, at_us, ppb)).min()
    }

    /// What the clock follows while holding: the baseline, but never below
    /// the recent floor, so a wrong drift cannot take the offset below the
    /// fastest path seen (frames released early, SWIRL-196).
    pub(super) fn hold_us(&self, at_us: u64) -> Option<i64> {
        let base = self.baseline_us(at_us)?;
        Some(self.recent_floor(at_us).map_or(base, |f| base.max(f)))
    }

    /// The minimum the clock follows at `now_us`, and whether that is the
    /// baseline because the window holds no accepted bucket.
    pub(super) fn target(&self, now_us: u64) -> Option<(i64, bool)> {
        let closed = self
            .buckets
            .iter()
            .filter(|b| b.accepted == Some(true))
            .map(|b| b.min)
            .min();
        let open = self
            .buckets
            .back()
            .filter(|b| b.accepted.is_none() && self.within_baseline(b))
            .map(|b| b.min);
        if let Some(c) = closed {
            return Some((open.map_or(c, |o| c.min(o)), false));
        }
        match (self.hold_us(now_us), open) {
            // The first packets after a hold (the tail of a draining
            // queue) only lower the target; the bucket counts in full
            // once it is closed.
            (Some(base), Some(o)) => Some((base.min(o), false)),
            (Some(base), None) => Some((base, true)),
            // At the start, or after a peer clock step dropped the
            // baseline.
            (None, Some(o)) => Some((o, false)),
            (None, None) => self.window_min_us().map(|m| (m, false)),
        }
    }

    /// Closes the open bucket: accepts it into the baseline or counts it as
    /// queued, then refits the drift and the baseline.
    pub(super) fn close_bucket(&mut self, now_us: u64) {
        let Some(&b) = self.buckets.back() else {
            return;
        };
        let (queued, rebase) = self.classify(&b);
        let accepted = rebase || !queued;
        if let Some(last) = self.buckets.back_mut() {
            last.accepted = Some(accepted);
        }
        if rebase {
            // The minima before this one were queued: they leave the
            // baseline and the drift fit.
            self.history.clear();
            self.rebases += 1;
        }
        if accepted {
            self.history.push_back((b.min_at_us, b.min));
        } else {
            self.queued_buckets += 1;
        }
        while self
            .history
            .front()
            .is_some_and(|&(t, _)| t.saturating_add(self.baseline_us) <= now_us)
        {
            self.history.pop_front();
        }
        let fit = fit_drift_ppb(&self.history);
        // Old minima leaving the baseline do not make the drift unknown:
        // the last fit stays until the baseline restarts or runs empty.
        self.drift_ppb = if rebase || self.history.is_empty() {
            fit
        } else {
            fit.or(self.drift_ppb)
        };
        let ppb = self.drift_ppb.unwrap_or(0);
        self.baseline = self
            .history
            .iter()
            .map(|&(t, m)| project(m, t, now_us, ppb))
            .min()
            .map(|v| (now_us, v));
    }
}
