// SPDX-License-Identifier: MIT
//! Tests of the playout clock. Simulated time; one packet per ms of true
//! time unless a test says otherwise.

use super::*;

mod queue_not_drift;
mod queued_baseline;

/// Tiny deterministic PRNG for jitter.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
}

fn clock() -> PlayoutClock {
    PlayoutClock::new(&ReliabilityConfig::default())
}

/// The follower as it was before SWIRL-189 (SWIRL-21): the raw window
/// minimum, slewed. The reference for "followed as today".
struct Legacy {
    warmup_us: u64,
    window_us: u64,
    bucket_us: u64,
    max_slew_ppm: u64,
    applied: Option<i64>,
    first_us: u64,
    last_adjust_us: u64,
    buckets: VecDeque<(u64, i64)>,
}

impl Legacy {
    fn new() -> Self {
        let c = ReliabilityConfig::default();
        Self {
            warmup_us: c.clock_warmup_us,
            window_us: c.clock_window_us,
            bucket_us: c.clock_window_us / BUCKETS,
            max_slew_ppm: u64::from(c.clock_max_slew_ppm),
            applied: None,
            first_us: 0,
            last_adjust_us: 0,
            buckets: VecDeque::new(),
        }
    }

    fn window_min(&self) -> Option<i64> {
        self.buckets.iter().map(|&(_, m)| m).min()
    }

    /// The old `offset_error_us` (raw window minimum − applied).
    fn error_us(&self) -> i64 {
        self.window_min().unwrap() - self.applied.unwrap()
    }

    fn observe(&mut self, now_us: u64, capture_ts: u64) {
        let d = offset(now_us, capture_ts);
        let Some(applied) = self.applied else {
            self.applied = Some(d);
            self.first_us = now_us;
            self.last_adjust_us = now_us;
            self.buckets.push_back((now_us, d));
            return;
        };
        match self.buckets.back_mut() {
            Some((start, min)) if now_us < *start + self.bucket_us => *min = (*min).min(d),
            _ => self.buckets.push_back((now_us, d)),
        }
        while self.buckets.len() > 1
            && self
                .buckets
                .front()
                .is_some_and(|&(start, _)| start + self.window_us <= now_us)
        {
            self.buckets.pop_front();
        }
        if now_us - self.first_us < self.warmup_us {
            self.applied = Some(applied.min(d));
            self.last_adjust_us = now_us;
            return;
        }
        let target = self.window_min().unwrap();
        if target == applied {
            self.last_adjust_us = now_us;
            return;
        }
        let elapsed = (now_us - self.last_adjust_us).min(self.bucket_us);
        let allowed = (elapsed * self.max_slew_ppm / 1_000_000) as i64;
        if allowed == 0 {
            return;
        }
        let wanted = target - applied;
        let step = wanted.clamp(-allowed, allowed);
        self.applied = Some(applied + step);
        if step != wanted {
            let used = (step.unsigned_abs() * 1_000_000).div_ceil(self.max_slew_ppm);
            self.last_adjust_us = now_us - elapsed + used.min(elapsed);
        } else {
            self.last_adjust_us = now_us;
        }
    }
}

/// One simulated packet stream. True time `t` in µs; the receiver clock
/// runs `ppm` fast against the sender (negative: slow): local = `t + t ×
/// ppm / 10^6 + 1 s`. The packet sent... arriving at true time `t` has
/// one-way delay 5 ms + uniform jitter in `0..jitter_us` + `extra(t)`
/// (queueing): `capture_ts = t + 1 s − delay`. So the true minimum offset
/// at `t` is `5 ms + t × ppm / 10^6` ([`floor_us`]).
struct Stream {
    rng: Rng,
    ppm: i64,
    jitter_us: u64,
}

impl Stream {
    fn new(seed: u64, ppm: i64, jitter_us: u64) -> Self {
        Self {
            rng: Rng(seed),
            ppm,
            jitter_us,
        }
    }

    /// `(local arrival, capture_ts)` of the packet arriving at true `t`.
    fn packet(&mut self, t: u64, extra_us: u64) -> (u64, u64) {
        let local = (t as i64 + t as i64 * self.ppm / 1_000_000 + 1_000_000) as u64;
        let jitter = if self.jitter_us > 0 {
            self.rng.next() % self.jitter_us
        } else {
            0
        };
        let delay = 5_000 + jitter + extra_us;
        (local, t + 1_000_000 - delay)
    }

    /// Feeds one packet per ms of true time in `[from_s, to_s)` to `f`,
    /// with queueing `extra(t)`.
    fn run(
        &mut self,
        from_s: u64,
        to_s: u64,
        extra: impl Fn(u64) -> u64,
        mut f: impl FnMut(u64, u64, u64),
    ) {
        for i in from_s * 1_000..to_s * 1_000 {
            let t = i * 1_000;
            let (local, capture) = self.packet(t, extra(t));
            f(t, local, capture);
        }
    }
}

/// True minimum offset at true time `t` (see [`Stream`]).
fn floor_us(t: u64, ppm: i64) -> i64 {
    5_000 + t as i64 * ppm / 1_000_000
}

const S: u64 = 1_000_000;

/// Extra one-way delay of `extra_us` for true time in `[from_s, to_s)`.
fn squeeze(from_s: u64, to_s: u64, extra_us: u64) -> impl Fn(u64) -> u64 {
    move |t| {
        if (from_s * S..to_s * S).contains(&t) {
            extra_us
        } else {
            0
        }
    }
}

/// Feeds the old tests' stream (5 ms + jitter, receiver `ppm` fast).
fn feed(c: &mut PlayoutClock, rng: &mut Rng, from_s: u64, to_s: u64, ppm: i64, jitter_us: u64) {
    for i in from_s * 1_000..to_s * 1_000 {
        let t = i * 1_000; // true time, µs
        let local = (t as i64 + t as i64 * ppm / 1_000_000 + 1_000_000) as u64;
        let delay = 5_000
            + if jitter_us > 0 {
                rng.next() % jitter_us
            } else {
                0
            };
        c.observe(local, t + 1_000_000 - delay);
    }
}

// ---------------------------------------------------------------------
// Behaviour kept from SWIRL-21.

#[test]
fn first_packet_sets_base_and_warmup_takes_minimum() {
    let mut c = clock();
    assert_eq!(c.offset_us(), None);
    assert_eq!(c.release_at(0, 1), None);
    assert_eq!(c.queueing(), None);
    // Sender clock is 10 s ahead; one-way delay 40 ms, then 5 ms.
    c.observe(1_000_000, 10_960_000);
    assert_eq!(c.offset_us(), Some(-9_960_000));
    c.observe(1_100_000, 11_095_000);
    assert_eq!(c.offset_us(), Some(-9_995_000));
    // Slower packets do not raise it.
    c.observe(1_200_000, 11_150_000);
    assert_eq!(c.offset_us(), Some(-9_995_000));
    assert_eq!(c.release_at(11_150_000, 2_000_000), Some(3_155_000));
    assert_eq!(c.capture_cutoff(3_155_001, 2_000_000), Some(11_150_001));
}

#[test]
fn jitter_does_not_move_the_clock_after_warmup() {
    let mut c = clock();
    let mut rng = Rng(1);
    let base = 5_000i64;
    for i in 0..60_000u64 {
        let now = i * 1_000;
        let delay = base as u64 + rng.next() % 40_000;
        c.observe(now + 1_000_000, now + 1_000_000 - delay);
    }
    // True minimum is 5 ms; samples every 1 ms get very close to it.
    let off = c.offset_us().unwrap();
    assert!((5_000..5_100).contains(&off), "{off}");
    assert_eq!(c.queueing().unwrap().queued_buckets, 0);
}

#[test]
fn follows_drift_within_slew() {
    let mut c = clock();
    // Receiver clock runs 100 ppm fast: the offset grows 100 µs/s.
    let mut rng = Rng(2);
    for i in 0..120_000u64 {
        let t = i * 1_000; // true time
        let local = t + t / 10_000 + 1_000_000;
        let delay = 5_000 + rng.next() % 20_000;
        c.observe(local, t.saturating_sub(delay) + 1_000_000);
    }
    // After 120 s the true min offset is 5 ms + 12 ms. The window
    // minimum lags by about one window of drift (1 ms).
    let off = c.offset_us().unwrap();
    assert!((15_500..17_200).contains(&off), "{off}");
}

#[test]
fn faster_path_after_warmup_is_slewed_down() {
    let mut c = clock();
    for i in 0..5_000u64 {
        let now = i * 1_000 + 100_000;
        c.observe(now, now - 50_000);
    }
    assert_eq!(c.offset_us(), Some(50_000));
    let now = 5_100_000;
    c.observe(now, now - 10_000);
    let o = c.offset_us().unwrap();
    assert!((49_999..=50_000).contains(&o), "{o}");
}

#[test]
fn health_before_and_during_warmup() {
    let mut c = clock();
    assert_eq!(c.health(), None);
    let mut rng = Rng(3);
    feed(&mut c, &mut rng, 0, 3, 0, 20_000);
    let h = c.health().unwrap();
    // Three seconds: at most two complete buckets, no estimate yet.
    assert_eq!(h.drift_ppm, None);
    assert_eq!(h.max_slew_ppm, 500);
    assert!(!h.falling_behind());
}

#[test]
fn jitter_alone_gives_no_warning() {
    let mut c = clock();
    let mut rng = Rng(4);
    for s in (0..120).step_by(5) {
        feed(&mut c, &mut rng, s, s + 5, 0, 20_000);
        let h = c.health().unwrap();
        assert!(!h.falling_behind(), "{s} s: {h:?}");
        assert!(h.offset_error_us.abs() < 1_000, "{s} s: {h:?}");
        if let Some(ppm) = h.drift_ppm {
            assert!(ppm.abs() < 20, "{s} s: {h:?}");
        }
    }
}

#[test]
fn drift_within_slew_is_followed_without_error() {
    let mut c = clock();
    let mut rng = Rng(5);
    for s in (0..120).step_by(5) {
        feed(&mut c, &mut rng, s, s + 5, 50, 20_000);
        let h = c.health().unwrap();
        assert!(!h.falling_behind(), "{s} s: {h:?}");
        assert!(h.offset_error_us.abs() < 1_000, "{s} s: {h:?}");
    }
    let ppm = c.health().unwrap().drift_ppm.unwrap();
    assert!((35..=65).contains(&ppm), "{ppm}");
}

#[test]
fn drift_above_slew_is_reported() {
    // 5000 ppm fast and slow (the test PC's clock ran ~5600 ppm slow).
    for ppm in [5_000i64, -5_000] {
        let mut c = clock();
        let mut rng = Rng(6);
        feed(&mut c, &mut rng, 0, 30, ppm, 20_000);
        let at30 = c.health().unwrap();
        let off30 = c.offset_us().unwrap();
        feed(&mut c, &mut rng, 30, 60, ppm, 20_000);
        let at60 = c.health().unwrap();
        let off60 = c.offset_us().unwrap();

        let drift = at60.drift_ppm.unwrap();
        assert!((drift - ppm).abs() <= 250, "{ppm}: {at60:?}");
        // The error has the sign of the drift and keeps growing at
        // about (5000 − 500) µs per second.
        let (e30, e60) = (at30.offset_error_us, at60.offset_error_us);
        assert_eq!(e60.signum(), ppm.signum(), "{ppm}: {at60:?}");
        assert!(e60.abs() > e30.abs() + 100_000, "{ppm}: {e30} -> {e60}");
        assert!(at60.falling_behind());
        assert!(at60.slew_limited);
        assert!(at60.slew_limited_us > 50_000_000, "{at60:?}");
        // Release timing is unchanged: the applied offset moves at most
        // at the slew limit (500 µs/s for 30 s). Steps are whole µs,
        // but the unused time is carried, so frequent packets still get
        // the full rate.
        let moved = (off60 - off30) * ppm.signum();
        assert!((14_800..=15_100).contains(&moved), "{ppm}: {moved}");
        // Drift is not queueing: every bucket followed.
        let q = c.queueing().unwrap();
        assert_eq!(q.queued_buckets, 0, "{ppm}: {q:?}");
        assert!(!q.holding);
    }
}

#[test]
fn extreme_values_do_not_panic() {
    let mut c = clock();
    c.observe(0, u64::MAX);
    c.observe(u64::MAX, 0);
    assert!(c.release_at(u64::MAX, 5_000_000).is_some());
    assert!(c.capture_cutoff(0, 5_000_000).is_some());
    assert!(c.health().is_some());
    assert!(c.queueing().is_some());
    for (now, cap) in [(1 << 40, 0), (u64::MAX - 1, u64::MAX), (5, 1 << 63)] {
        c.observe(now, cap);
        let _ = c.health();
        let _ = c.queueing();
    }
    c.on_peer_clock_step();
    c.observe(u64::MAX, u64::MAX / 2);
    assert!(c.health().is_some());
}
