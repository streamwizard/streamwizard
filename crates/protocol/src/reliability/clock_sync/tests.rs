// SPDX-License-Identifier: MIT
use super::*;

/// Standing queues, drift through them and clock steps (SWIRL-195).
mod queue;
mod robustness;

const INTERVAL_US: u64 = 250_000;

/// SplitMix64, as in the fake phone.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    /// Uniform in `0..n` (0 for n = 0).
    fn below(&mut self, n: u64) -> u64 {
        if n == 0 { 0 } else { self.next() % n }
    }
    /// Exponential with the given mean, µs.
    fn exp(&mut self, mean_us: f64) -> u64 {
        let u = ((self.next() >> 11) as f64 + 1.0) / (1u64 << 53) as f64;
        (-mean_us * u.ln()) as u64
    }
    fn chance(&mut self, p: f64) -> bool {
        ((self.next() >> 11) as f64 / (1u64 << 53) as f64) < p
    }
}

/// One-way delays `(up, down)` in µs at true time t.
type DelayFn = dyn FnMut(u64, &mut Rng) -> (u64, u64);

/// A simulated link and two clocks. True time `t` is µs since the
/// start; local = `local_epoch + t`, peer = `peer_epoch + t + t × ppm
/// / 10^6 (+ step after step_at)`.
struct Link {
    local_epoch: u64,
    peer_epoch: u64,
    drift_ppm: i64,
    /// `(true time, step µs)`: the peer clock jumps by `step` then.
    step: Option<(u64, i64)>,
    /// One-way delays at true time t: `(up, down)` in µs.
    delay: Box<DelayFn>,
    /// Chance that a reply is lost.
    loss: f64,
    /// Replies lost for true time in this range.
    outage: Option<(u64, u64)>,
    rng: Rng,
}

impl Link {
    fn constant(up: u64, down: u64) -> Self {
        Self {
            local_epoch: 1_000_000_000,
            peer_epoch: 7_000_000_000_000,
            drift_ppm: 0,
            step: None,
            delay: Box::new(move |_, _| (up, down)),
            loss: 0.0,
            outage: None,
            rng: Rng(42),
        }
    }

    fn local(&self, t: u64) -> u64 {
        self.local_epoch.wrapping_add(t)
    }

    fn peer(&self, t: u64) -> u64 {
        let drift = i128::from(t) * i128::from(self.drift_ppm) / 1_000_000;
        let step = match self.step {
            Some((at, s)) if t >= at => s,
            _ => 0,
        };
        self.peer_epoch
            .wrapping_add(t)
            .wrapping_add((drift + i128::from(step)) as i64 as u64)
    }

    /// True `peer − local` at true time t (modulo 2^64).
    fn true_offset(&self, t: u64) -> i64 {
        self.peer(t).wrapping_sub(self.local(t)) as i64
    }

    /// The sample of a probe sent at true time t, unless lost.
    fn probe(&mut self, t: u64) -> Option<ProbeSample> {
        let (up, down) = (self.delay)(t, &mut self.rng);
        let lost = self.loss > 0.0 && self.rng.chance(self.loss);
        if lost || self.outage.is_some_and(|(a, b)| (a..b).contains(&t)) {
            return None;
        }
        Some(ProbeSample {
            sent_us: self.local(t),
            peer_us: self.peer(t + up),
            received_us: self.local(t + up + down),
        })
    }
}

/// One check of the estimate, right after a sample arrived.
#[derive(Debug, Clone, Copy)]
struct Point {
    t: u64,
    error_us: i64,
    uncertainty_us: u64,
    offset_us: i64,
    drift_ppm: f64,
    min_rtt_us: u64,
    resets: u64,
    out_of_range: bool,
}

/// Runs `secs` of probes every 250 ms; returns the estimate error
/// after every sample (once established).
fn run(link: &mut Link, sync: &mut ClockSync, from_s: u64, secs: u64) -> Vec<Point> {
    let mut out = Vec::new();
    let mut t = from_s * 1_000_000;
    let end = (from_s + secs) * 1_000_000;
    while t < end {
        if let Some(s) = link.probe(t) {
            sync.on_sample(&s);
            let at = t + s.rtt_us();
            if let Some(e) = sync.estimate(link.local(at)) {
                out.push(Point {
                    t: at,
                    error_us: e.offset_us.wrapping_sub(link.true_offset(at)),
                    uncertainty_us: e.uncertainty_us,
                    offset_us: e.offset_us,
                    drift_ppm: e.drift_ppm,
                    min_rtt_us: e.min_rtt_us,
                    resets: sync.stats().resets,
                    out_of_range: e.drift_out_of_range,
                });
            }
        }
        t += INTERVAL_US;
    }
    out
}

fn max_abs_error(points: &[Point]) -> u64 {
    points
        .iter()
        .map(|p| p.error_us.unsigned_abs())
        .max()
        .unwrap_or(0)
}

/// Largest change of the estimate error between two checks: a step in
/// the estimate (drift alone does not change the error).
fn max_error_step(points: &[Point]) -> u64 {
    points
        .windows(2)
        .map(|w| w[1].error_us.abs_diff(w[0].error_us))
        .max()
        .unwrap_or(0)
}

fn assert_within_uncertainty(points: &[Point]) {
    for p in points {
        assert!(
            p.error_us.unsigned_abs() <= p.uncertainty_us,
            "error {} µs beyond the bound {} µs at {} s",
            p.error_us,
            p.uncertainty_us,
            p.t as f64 / 1e6
        );
    }
}

#[test]
fn sample_offset_and_rtt() {
    let s = ProbeSample {
        sent_us: 1_000,
        peer_us: 50_000,
        received_us: 1_100,
    };
    assert_eq!(s.rtt_us(), 100);
    assert_eq!(s.offset_us(), 50_000 - 1_050);
    // Peer behind local, across the wrap.
    let s = ProbeSample {
        sent_us: 10,
        peer_us: u64::MAX - 9, // −10
        received_us: 30,
    };
    assert_eq!(s.offset_us(), -30);
}

#[test]
fn none_until_enough_samples() {
    let mut link = Link::constant(5_000, 5_000);
    let mut sync = ClockSync::new();
    for i in 0..MIN_SAMPLES as u64 - 1 {
        sync.on_sample(&link.probe(i * INTERVAL_US).unwrap());
        assert!(sync.estimate(link.local(i * INTERVAL_US)).is_none());
        assert_eq!(sync.to_local(0), None);
    }
    sync.on_sample(&link.probe(INTERVAL_US * 3).unwrap());
    assert!(sync.is_synced());
    assert_eq!(sync.stats().samples, MIN_SAMPLES as u64);
}

#[test]
fn constant_delay_is_exact() {
    let mut link = Link::constant(10_000, 10_000);
    let mut sync = ClockSync::new();
    let points = run(&mut link, &mut sync, 0, 60);
    assert!(max_abs_error(&points) <= 1, "{}", max_abs_error(&points));
    assert_within_uncertainty(&points);
    let e = sync.estimate(link.local(60_000_000)).unwrap();
    assert_eq!(e.uncertainty_us, 10_000);
    assert_eq!(e.min_rtt_us, 20_000);
    assert!(e.drift_ppm.abs() < 0.01, "{}", e.drift_ppm);
    assert_eq!(sync.stats().inconsistent, 0);
    // Conversions both ways.
    let t = 30_000_000;
    assert!(sync.to_peer(link.local(t)).unwrap().abs_diff(link.peer(t)) <= 1);
    assert!(sync.to_local(link.peer(t)).unwrap().abs_diff(link.local(t)) <= 1);
}

/// 20 ms each way plus independent jitter of 0–30 ms per direction.
fn jittery() -> Link {
    let mut link = Link::constant(0, 0);
    link.delay = Box::new(|_, rng| (20_000 + rng.below(30_000), 20_000 + rng.below(30_000)));
    link
}

#[test]
fn jittery_delay_uses_the_fast_samples() {
    for seed in 1..=8 {
        let mut link = jittery();
        link.rng = Rng(seed);
        let mut sync = ClockSync::new();
        let points = run(&mut link, &mut sync, 0, 300);
        assert_within_uncertainty(&points);
        // After the first window: a fifth of the RTT bound (±23 ms or
        // more). A new fastest sample moves the line by its share of
        // the fit, which on this harsh link is a few ms at most.
        let settled: Vec<_> = points
            .iter()
            .copied()
            .filter(|p| p.t > 30_000_000)
            .collect();
        let err = max_abs_error(&settled);
        let step = max_error_step(&settled);
        eprintln!("jitter seed {seed}: max error {err} µs, max step {step} µs");
        assert!(err <= 4_500, "seed {seed}: max error {err} µs");
        assert!(step <= 3_000, "seed {seed}: max step {step} µs");
    }
}

#[test]
fn wifi_like_jitter_gives_no_steps() {
    // 3 ms each way, exponential queueing (mean 2 ms per direction)
    // and a 30 ms spike on 5 % of the packets, 80 ppm drift.
    for seed in 1..=8 {
        let mut link = Link::constant(0, 0);
        link.rng = Rng(seed);
        link.delay = Box::new(|_, rng| {
            let spike = |rng: &mut Rng| if rng.chance(0.05) { 30_000 } else { 0 };
            (
                3_000 + rng.exp(2_000.0) + spike(rng),
                3_000 + rng.exp(2_000.0) + spike(rng),
            )
        });
        link.drift_ppm = 80;
        let mut sync = ClockSync::new();
        let points = run(&mut link, &mut sync, 0, 300);
        assert_within_uncertainty(&points);
        let settled: Vec<_> = points
            .iter()
            .copied()
            .filter(|p| p.t > 10_000_000)
            .collect();
        let err = max_abs_error(&settled);
        let step = max_error_step(&settled);
        eprintln!("wifi seed {seed}: max error {err} µs, max step {step} µs");
        assert!(err <= 750, "seed {seed}: max error {err} µs");
        assert!(step <= 300, "seed {seed}: max step {step} µs");
        assert_eq!(sync.stats().resets, 0);
    }
}

#[test]
fn asymmetric_delay_error_is_half_the_asymmetry() {
    // 30 ms up, 10 ms down: every sample is 10 ms off, and no two-way
    // method can tell. The bound (rtt / 2 = 20 ms) still holds.
    let mut link = Link::constant(30_000, 10_000);
    let mut sync = ClockSync::new();
    let points = run(&mut link, &mut sync, 0, 60);
    for p in &points {
        assert!(p.error_us.abs_diff(10_000) <= 1, "{p:?}");
    }
    assert_within_uncertainty(&points);
}

fn check_drift(ppm: i64) {
    let mut link = jittery();
    link.delay = Box::new(|_, rng| (5_000 + rng.below(3_000), 5_000 + rng.below(3_000)));
    link.drift_ppm = ppm;
    let mut sync = ClockSync::new();
    let points = run(&mut link, &mut sync, 0, 300);
    assert_within_uncertainty(&points);
    let settled: Vec<_> = points
        .iter()
        .copied()
        .filter(|p| p.t > 30_000_000)
        .collect();
    let err = max_abs_error(&settled);
    let step = max_error_step(&settled);
    let e = sync.estimate(link.local(300_000_000)).unwrap();
    eprintln!(
        "{ppm} ppm: max error {err} µs, max step {step} µs, fitted {:.1} ppm",
        e.drift_ppm
    );
    // The true offset moves 25 µs (100 ppm) or 125 µs (500 ppm) per
    // probe interval; the estimate follows without lag or jumps.
    assert!(err <= 1_000, "{ppm} ppm: max error {err} µs");
    assert!(step <= 300, "{ppm} ppm: max step {step} µs");
    assert!((e.drift_ppm - ppm as f64).abs() < 10.0, "{}", e.drift_ppm);
    assert_eq!(sync.stats().resets, 0);
    assert!(points.iter().all(|p| !p.out_of_range));
    // The offset itself moved by the drift over 5 minutes.
    let moved = points.last().unwrap().offset_us - points[0].offset_us;
    assert!(moved.abs_diff(ppm * 300) < 2_000, "moved {moved} µs");
}

#[test]
fn follows_100_ppm_drift() {
    check_drift(100);
    check_drift(-100);
}

#[test]
fn follows_500_ppm_drift() {
    check_drift(500);
    check_drift(-500);
}

/// A clock 2000 or 20 000 ppm off (SWIRL-334) is not followed: the fit
/// reaches the cap, stays there, and 10 s later says the drift is out of
/// range.
#[test]
fn drift_beyond_the_cap_is_out_of_range() {
    // (one-way delay, ppm, flagged within s): a phone path with ms of
    // jitter, and a sub-ms one like loopback.
    for (delay_us, ppm, within_s) in [
        (5_000, 2_000i64, 20),
        (5_000, -2_000, 20),
        (5_000, 20_000, 25),
        (5_000, -20_000, 25),
        (40, 20_000, 25),
        (40, -20_000, 25),
    ] {
        let mut link = Link::constant(0, 0);
        link.delay = Box::new(move |_, rng| {
            let mut d = || delay_us + rng.below(delay_us * 3 / 5 + 40);
            (d(), d())
        });
        link.drift_ppm = ppm;
        let mut sync = ClockSync::new();
        let points = run(&mut link, &mut sync, 0, 120);
        let case = format!("{delay_us} µs, {ppm} ppm");
        let capped = points
            .iter()
            .position(|p| p.drift_ppm.abs() >= MAX_DRIFT_PPM)
            .unwrap_or_else(|| panic!("{case}: never at the cap"));
        let first = points
            .iter()
            .position(|p| p.out_of_range)
            .unwrap_or_else(|| panic!("{case}: never out of range"));
        let at_s = points[first].t / 1_000_000;
        eprintln!(
            "{case}: at the cap after {} s, out of range after {at_s} s, {} restarts",
            points[capped].t / 1_000_000,
            sync.stats().resets
        );
        assert!(at_s < within_s, "{case}: out of range at {at_s} s");
        let held = points[first].t - points[capped].t;
        assert!(held >= OUT_OF_RANGE_AFTER_US, "{case}: after {held} µs");
        // The cap holds through the restarts, and so does the flag.
        let cap = MAX_DRIFT_PPM * ppm.signum() as f64;
        assert!(
            points[capped..].iter().all(|p| p.drift_ppm == cap),
            "{case}"
        );
        assert!(points[first..].iter().all(|p| p.out_of_range), "{case}");
        assert!(sync.stats().resets > 1, "{case}");
    }
    // Working clocks on the harsh path (20–50 ms each way) never are,
    // although at +500 ppm the fit touches the cap for a moment while the
    // window is short.
    for ppm in [100, -500, 500] {
        let mut link = jittery();
        link.drift_ppm = ppm;
        let mut sync = ClockSync::new();
        let points = run(&mut link, &mut sync, 0, 300);
        assert!(points.iter().all(|p| !p.out_of_range), "{ppm} ppm");
    }
}
