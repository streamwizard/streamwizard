//! Auto-grow of the latency budget while the phone is silent (SWIRL-375
//! prototype; the jump back to the start budget is [`reset`](super::reset)).
//! Opt-in per
//! session: only with the lookup's `latency_max_ms` ([`Budget::max_us`]);
//! without it the budget stays fixed, as before.
//!
//! - **Grow**: while no authentic packet arrives from the phone. When
//!   the silence plus [`GROW_MARGIN_US`] passes the budget, the budget goes
//!   to that, rounded up to [`GROW_STEP_US`], at most the max. Never lower.
//! - **Grow while the backlog drains** (SWIRL-444): a silence of
//!   [`GROW_AFTER_US`] after media opens an outage episode. Until the gaps
//!   that opened up to the silence are filled or given up, the oldest
//!   missing packet keeps [`GROW_MARGIN_US`] before its deadline, the one
//!   the receiver gives it up at (the release time of the nearest packet
//!   received after it, which tightens as the resends come in): when its
//!   time left drops below the margin, the budget grows by the shortfall,
//!   in the same steps. A slow link that resends the outage backlog no
//!   longer runs past the deadlines once the silence is over. Loss on a
//!   working link opens no episode, so it never grows the budget.

use super::*;

/// The budget is kept this far ahead of the time without packets: the
/// frames captured at the start of the silence still have this long to be
/// resent after it.
pub(super) const GROW_MARGIN_US: u64 = 1_000_000;
/// Grown budgets are whole multiples of this.
pub(super) const GROW_STEP_US: u64 = 500_000;
/// No grow before this long without packets: an outage, not a gap in a
/// working link (home Wi-Fi had gaps up to 401 ms, §4.5; a single-link
/// stall counts from about 1 s, §6). Matters for budgets under 2 s.
pub(super) const GROW_AFTER_US: u64 = 1_000_000;

/// The budget for `silent_us` without packets: `None` while `current_us`
/// still covers it. Never lower than `current_us`, never above `max_us`.
pub(super) fn grown_budget(current_us: u64, max_us: u64, silent_us: u64) -> Option<u64> {
    if silent_us < GROW_AFTER_US {
        return None;
    }
    step_up(current_us, max_us, silent_us.saturating_add(GROW_MARGIN_US))
}

/// The budget that gives the oldest missing packet of an outage backlog
/// [`GROW_MARGIN_US`] again; `left_us` is the time before its deadline
/// under `current_us` (negative: past). `None` while the margin holds.
pub(super) fn backlog_budget(current_us: u64, max_us: u64, left_us: i64) -> Option<u64> {
    let short = (GROW_MARGIN_US as i64).saturating_sub(left_us);
    if short <= 0 {
        return None;
    }
    step_up(current_us, max_us, current_us.saturating_add(short as u64))
}

/// The deadline capture of the oldest gap if it belongs to the outage
/// backlog: an episode is open (`edge`, the newest capture before its
/// silence) and the gap opened up to it (`oldest_gap`: its capture before
/// the gap, its deadline capture). Loss outside an episode or after its
/// silence is not the backlog.
pub(super) fn backlog_gap(edge: Option<u64>, oldest_gap: Option<(u64, u64)>) -> Option<u64> {
    let edge = edge?;
    // Wrapping order: the phone clock may be anywhere.
    oldest_gap
        .filter(|&(before, _)| before.wrapping_sub(edge) as i64 <= 0)
        .map(|(_, deadline)| deadline)
}

/// `want` rounded up to [`GROW_STEP_US`], at most `max_us`; `None` unless
/// that is above `current_us`.
fn step_up(current_us: u64, max_us: u64, want: u64) -> Option<u64> {
    if want <= current_us {
        return None;
    }
    let new = want
        .div_ceil(GROW_STEP_US)
        .saturating_mul(GROW_STEP_US)
        .min(max_us);
    (new > current_us).then_some(new)
}

impl Live {
    /// The budget in use (the start one unless it grew).
    pub(super) fn latency_us(&self) -> u64 {
        self.receiver.latency_us()
    }

    fn may_grow(&self) -> Option<u64> {
        let max = self.budget.max_us?;
        (self.drain_until.is_none() && self.reply_link.is_some() && self.latency_us() < max)
            .then_some(max)
    }

    /// When [`Self::grow_step`] next has work.
    pub(super) fn next_grow(&self) -> Option<Instant> {
        self.may_grow()?;
        // Outside an episode, after media: when a silence opens one.
        let silence = if self.backlog_edge.is_none() && self.newest_capture.is_some() {
            GROW_AFTER_US
        } else {
            self.latency_us()
                .saturating_sub(GROW_MARGIN_US)
                .max(GROW_AFTER_US)
        };
        let mut t = self.last_auth + Duration::from_micros(silence + 1);
        // Checked: the release time comes from the phone's capture_ts.
        if let Some(due) = self.backlog_release_us().and_then(|at| {
            let wait = at.saturating_sub(GROW_MARGIN_US) + 1;
            self.epoch.checked_add(Duration::from_micros(wait))
        }) {
            t = t.min(due);
        }
        Some(t)
    }

    /// Release time (session clock) of the oldest missing packet of the
    /// outage backlog, by the bound its give-up uses; `None`: no episode or
    /// none missing.
    fn backlog_release_us(&self) -> Option<u64> {
        let c = backlog_gap(self.backlog_edge, self.receiver.oldest_gap_bounds())?;
        self.receiver.release_at(c)
    }

    /// The grow rules, before the receiver's poll.
    pub(super) fn grow_step(&mut self, now: Instant) {
        let Some(max) = self.may_grow() else {
            return;
        };
        let silent_us = now.saturating_duration_since(self.last_auth).as_micros() as u64;
        let now_us = self.now_us(now);
        if silent_us >= GROW_AFTER_US && self.newest_capture.is_some() {
            self.backlog_edge = self.newest_capture;
        }
        if let Some(new) = grown_budget(self.latency_us(), max, silent_us) {
            self.grow_to(new, now_us, silent_us, "no packets from the phone");
        }
        let left = self
            .backlog_release_us()
            .map(|at| i64::try_from(i128::from(at) - i128::from(now_us)).unwrap_or(i64::MAX));
        if left.is_none() && silent_us < GROW_AFTER_US {
            // Packets flow and the outage's gaps are filled or given up.
            self.backlog_edge = None;
        }
        if let Some(new) = left.and_then(|l| backlog_budget(self.latency_us(), max, l)) {
            self.grow_to(new, now_us, silent_us, "backlog after outage");
        }
    }

    fn grow_to(&mut self, new: u64, now_us: u64, silent_us: u64, reason: &'static str) {
        let old = self.latency_us();
        self.receiver.set_latency_us(new, now_us);
        self.step_outputs(old, new);
        info!(
            session = %self.id,
            from_ms = old / 1000,
            to_ms = new / 1000,
            silent_ms = silent_us / 1000,
            reason,
            "latency budget grew"
        );
    }

    /// The outputs take the step: the SRT output's release-clock
    /// timestamps at once (they follow drift only at a slew rate), the
    /// plugin feed's keyframe-pending timeout (SWIRL-394). A grow and a
    /// reset alike.
    pub(super) fn step_outputs(&mut self, old: u64, new: u64) {
        if let Some((out, _)) = self.obs.as_mut() {
            out.step_clock(new as i64 - old as i64);
        }
        if let Some(feed) = &self.plugin {
            feed.set_latency(Duration::from_micros(new));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: u64 = 1_000_000;

    #[test]
    fn grows_only_past_the_margin_in_half_seconds() {
        // 2 s budget: covered up to 1 s of silence.
        assert_eq!(grown_budget(2 * S, 10 * S, S), None);
        assert_eq!(grown_budget(2 * S, 10 * S, S + 1), Some(2_500_000));
        assert_eq!(grown_budget(2_500_000, 10 * S, 1_600_000), Some(3 * S));
        // A 6 s outage ends at 7 s.
        assert_eq!(grown_budget(6_500_000, 10 * S, 6 * S - 1), Some(7 * S));
        assert_eq!(grown_budget(7 * S, 10 * S, 6 * S), None);
    }

    #[test]
    fn never_above_the_max_nor_lower() {
        assert_eq!(grown_budget(9_500_000, 10 * S, 9_400_000), Some(10 * S));
        assert_eq!(grown_budget(10 * S, 10 * S, 30 * S), None);
        assert_eq!(grown_budget(5 * S, 10 * S, 0), None);
        // A max equal to the start: fixed.
        assert_eq!(grown_budget(2 * S, 2 * S, 5 * S), None);
    }

    #[test]
    fn backlog_keeps_the_margin_in_half_seconds() {
        // 8 s budget, the oldest missing packet still has the margin.
        assert_eq!(backlog_budget(8 * S, 10 * S, S as i64), None);
        assert_eq!(backlog_budget(8 * S, 10 * S, 3 * S as i64), None);
        // 1 µs short: one step.
        assert_eq!(backlog_budget(8 * S, 10 * S, S as i64 - 1), Some(8_500_000));
        assert_eq!(backlog_budget(8 * S, 10 * S, 400_000), Some(9 * S));
        // Past its deadline: the whole shortfall, at most the max.
        assert_eq!(backlog_budget(8 * S, 10 * S, -500_000), Some(9_500_000));
        assert_eq!(backlog_budget(8 * S, 10 * S, -5 * S as i64), Some(10 * S));
        assert_eq!(backlog_budget(10 * S, 10 * S, -5 * S as i64), None);
    }

    #[test]
    fn normal_loss_is_no_backlog() {
        // No outage episode: a gap on a working link, however old.
        assert_eq!(backlog_gap(None, Some((5 * S, 6 * S))), None);
        assert_eq!(backlog_gap(None, None), None);
        // In an episode (newest capture before the silence at 20 s): only
        // gaps that opened up to it, by their give-up bound; loss after
        // the outage is not.
        let edge = Some(20 * S);
        assert_eq!(backlog_gap(edge, Some((20 * S, 26 * S))), Some(26 * S));
        assert_eq!(backlog_gap(edge, Some((19 * S, 21 * S))), Some(21 * S));
        assert_eq!(backlog_gap(edge, Some((20 * S + 1, 27 * S))), None);
        assert_eq!(backlog_gap(edge, None), None);
        // Across the phone clock's wrap.
        assert_eq!(backlog_gap(Some(5), Some((u64::MAX - 5, 3))), Some(3));
        assert_eq!(backlog_gap(Some(u64::MAX - 5), Some((5, 9))), None);
    }

    #[test]
    fn short_budgets_wait_for_an_outage() {
        // Review finding: 0.8 s and 1 s grew while packets still flowed.
        for start in [800_000, S] {
            assert_eq!(grown_budget(start, 10 * S, 0), None);
            assert_eq!(grown_budget(start, 10 * S, 400_000), None);
            assert_eq!(grown_budget(start, 10 * S, S - 1), None);
            assert_eq!(grown_budget(start, 10 * S, S), Some(2 * S));
        }
    }
}
