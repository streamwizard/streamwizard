// SPDX-License-Identifier: MIT
//! Adaptive reorder window of the receiver (§4.5), after RACK (RFC 8985
//! §6.2) and QUIC's time threshold (RFC 9002 §6.1.2).
//!
//! The window is how long the receiver waits after it sees a gap before the
//! first NACK. Too short and packets that are only late (jitter, or bonded
//! links with different delays) are retransmitted anyway; too long and a
//! real loss is repaired later, which leaves fewer NACK rounds before the
//! deadline. The latency budget is fixed, so waiting a bit longer costs no
//! playout latency, only retry rounds; the cap and the deadline rule in
//! [`GapTracker`](super::GapTracker) bound that.
//!
//! **Samples.** Whenever an original packet (not a retransmit) fills a gap,
//! the time from when the gap was first seen to its arrival is a reorder
//! sample. Retransmits are told apart by the transmit counter (see
//! [`GapTracker`](super::GapTracker)). A sample from a packet that was
//! already NACKed is a spurious NACK: the window was too short.
//!
//! **Window** = `clamp(max(learned, min_window, min_rtt / 4), cap)`:
//!
//! - `learned` grows at once to `5/4 × sample` whenever a sample needs it,
//!   whether or not it was NACKed already, so a sample close to the edge
//!   raises the window before it costs a spurious retransmit.
//! - It shrinks only at the end of a hold period (default 5 s), at most by
//!   half per period and never below `5/4 ×` the largest sample of the
//!   period that just ended. So at any time the window covers every sample
//!   of the current and the previous period (5 to 10 s of history).
//!   Reordering that stops is forgotten in a few periods; reordering that
//!   goes on keeps the window where it is.
//! - `min_rtt / 4` is RACK's starting window: reordering tends to grow
//!   with path delay. Before the first RTT sample only `min_window` holds.
//! - The cap is `min(max_reorder_window_us, latency / 8)`.

use super::config::ReliabilityConfig;

/// Counters since creation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ReorderStats {
    /// Originals that filled a gap (reorder samples).
    pub samples: u64,
    /// Of those, the ones that arrived after their seq was NACKed (the
    /// NACK was spurious). A seq counts once.
    pub spurious: u64,
    /// Largest sample, µs.
    pub max_sample_us: u64,
}

/// See the module docs.
#[derive(Debug, Clone)]
pub struct ReorderWindow {
    min_us: u64,
    cap_us: u64,
    hold_us: u64,
    /// Window learned from samples (before the floor and the cap).
    learned_us: u64,
    /// Largest sample of the current hold period.
    cur_max_us: u64,
    /// End of the current hold period; `None` before the first sample.
    period_end_us: Option<u64>,
    stats: ReorderStats,
}

/// `5/4 × sample`, rounded up.
fn with_margin(sample_us: u64) -> u64 {
    sample_us.saturating_add(sample_us.div_ceil(4))
}

impl ReorderWindow {
    pub fn new(config: &ReliabilityConfig) -> Self {
        Self {
            min_us: config.min_reorder_window_us,
            cap_us: config.reorder_window_cap_us(),
            hold_us: config.reorder_window_hold_us.max(1),
            learned_us: 0,
            cur_max_us: 0,
            period_end_us: None,
            stats: ReorderStats::default(),
        }
    }

    pub fn stats(&self) -> ReorderStats {
        self.stats
    }

    /// The window to use now, given the minimum RTT seen (if any).
    pub fn window_us(&self, min_rtt_us: Option<u64>) -> u64 {
        let floor = self.min_us.max(min_rtt_us.map_or(0, |r| r / 4));
        self.learned_us.max(floor).min(self.cap_us)
    }

    /// Records one reorder sample: an original arrived `sample_us` after
    /// its gap was seen. `spurious`: it had been NACKed already.
    pub fn on_sample(&mut self, sample_us: u64, spurious: bool, now_us: u64) {
        self.roll(now_us);
        self.stats.samples += 1;
        if spurious {
            self.stats.spurious += 1;
        }
        self.stats.max_sample_us = self.stats.max_sample_us.max(sample_us);
        self.cur_max_us = self.cur_max_us.max(sample_us);
        self.learned_us = self.learned_us.max(with_margin(sample_us).min(self.cap_us));
    }

    /// Ends hold periods that are over at `now_us` and shrinks the window
    /// for each (at most by half, never below what the period that just
    /// ended needed).
    pub fn roll(&mut self, now_us: u64) {
        let Some(end) = self.period_end_us else {
            self.period_end_us = Some(now_us.saturating_add(self.hold_us));
            return;
        };
        if now_us < end {
            return;
        }
        let periods = (now_us - end) / self.hold_us + 1;
        // Bound the work after a long pause; 64 halvings reach 0 anyway.
        for _ in 0..periods.min(64) {
            let recent = with_margin(self.cur_max_us).min(self.cap_us);
            self.learned_us = (self.learned_us / 2).max(recent);
            self.cur_max_us = 0;
        }
        self.period_end_us = Some(end.saturating_add(periods.saturating_mul(self.hold_us)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reliability::MIN_LATENCY_US;

    const HOLD: u64 = 5_000_000;

    fn window() -> ReorderWindow {
        ReorderWindow::new(&ReliabilityConfig::default())
    }

    #[test]
    fn starts_at_the_floor_or_a_quarter_of_min_rtt() {
        let w = window();
        assert_eq!(w.window_us(None), 10_000);
        assert_eq!(w.window_us(Some(20_000)), 10_000, "5 ms is below the floor");
        assert_eq!(w.window_us(Some(200_000)), 50_000);
        // A quarter of a huge RTT is capped.
        assert_eq!(w.window_us(Some(4_000_000)), 250_000);
    }

    #[test]
    fn grows_at_once_to_cover_a_sample_with_margin() {
        let mut w = window();
        w.on_sample(4_000, false, 0);
        assert_eq!(w.window_us(None), 10_000, "covered by the floor");
        w.on_sample(60_000, true, 1_000);
        assert_eq!(w.window_us(None), 75_000);
        // A smaller sample does not shrink it.
        w.on_sample(30_000, false, 2_000);
        assert_eq!(w.window_us(None), 75_000);
        // A sample close to the edge (not NACKed) raises it too.
        w.on_sample(70_000, false, 3_000);
        assert_eq!(w.window_us(None), 87_500);
        let s = w.stats();
        assert_eq!((s.samples, s.spurious, s.max_sample_us), (4, 1, 70_000));
    }

    #[test]
    fn clamped_to_the_cap() {
        let mut w = window();
        w.on_sample(1_000_000, true, 0);
        assert_eq!(w.window_us(None), 250_000);
        // 0.8 s budget: the cap is latency / 8.
        let mut w = ReorderWindow::new(&ReliabilityConfig::with_latency(MIN_LATENCY_US));
        w.on_sample(1_000_000, true, 0);
        assert_eq!(w.window_us(None), 100_000);
        assert_eq!(w.window_us(Some(10_000_000)), 100_000);
    }

    #[test]
    fn holds_while_reordering_goes_on() {
        let mut w = window();
        let mut t = 0;
        // 80 ms samples now and then for a minute: the window stays.
        while t < 60_000_000 {
            w.on_sample(80_000, false, t);
            t += 1_700_000;
            w.roll(t);
            assert_eq!(w.window_us(None), 100_000, "at {t}");
        }
    }

    #[test]
    fn decays_by_half_per_period_when_reordering_stops() {
        let mut w = window();
        w.on_sample(160_000, true, 0); // period 0..5 s; window 200 ms
        assert_eq!(w.window_us(None), 200_000);
        // Kept for the rest of this period and all of the next one.
        w.roll(HOLD - 1);
        assert_eq!(w.window_us(None), 200_000);
        w.roll(HOLD);
        assert_eq!(w.window_us(None), 200_000, "the ended period had it");
        w.roll(2 * HOLD - 1);
        assert_eq!(w.window_us(None), 200_000);
        // Then it halves per period, down to the floor.
        w.roll(2 * HOLD);
        assert_eq!(w.window_us(None), 100_000);
        w.roll(3 * HOLD);
        assert_eq!(w.window_us(None), 50_000);
        w.roll(4 * HOLD);
        assert_eq!(w.window_us(None), 25_000);
        w.roll(5 * HOLD);
        assert_eq!(w.window_us(None), 12_500);
        w.roll(6 * HOLD);
        assert_eq!(w.window_us(None), 10_000);
    }

    #[test]
    fn decay_stops_at_what_recent_samples_need() {
        let mut w = window();
        w.on_sample(160_000, true, 0); // window 200 ms
        // Smaller reordering goes on: 40 ms samples (need 50 ms).
        for p in 1..8 {
            w.on_sample(40_000, false, p * HOLD + 1);
        }
        w.roll(8 * HOLD);
        assert_eq!(w.window_us(None), 50_000);
    }

    #[test]
    fn long_pause_rolls_many_periods_at_once() {
        let mut w = window();
        w.on_sample(160_000, true, 0);
        w.roll(1_000 * HOLD);
        assert_eq!(w.window_us(None), 10_000);
        // Periods stay aligned.
        assert_eq!(w.period_end_us, Some(1_001 * HOLD));
        w.roll(u64::MAX);
        assert_eq!(w.window_us(None), 10_000);
    }
}
