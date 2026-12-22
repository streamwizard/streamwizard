// SPDX-License-Identifier: MIT
use super::*;

// ---------------------------------------------------------------------
// SWIRL-196: a baseline taken inside a queue (a session that starts in
// one, a peer clock step in one, a resume after an outage into one).

/// A path whose 1 s minima move like a real one: one packet every 4 ms
/// (250 per second), per-packet jitter 0–20 ms, and on top a delay that
/// changes every second of true time, uniform in 0–4 ms, so the bucket
/// minima wobble by ±2 ms. The fastest path is still [`floor_us`].
struct Wobbly {
    rng: Rng,
    ppm: i64,
    sec: u64,
    wobble: u64,
}

const WOBBLY_STEP_US: u64 = 4_000;

impl Wobbly {
    fn new(seed: u64, ppm: i64) -> Self {
        Self {
            rng: Rng(seed),
            ppm,
            sec: u64::MAX,
            wobble: 0,
        }
    }

    /// `(local arrival, capture_ts)` of the packet arriving at true `t` on
    /// the clear path; a queue of `q` makes its `capture_ts` `q` smaller.
    /// (Both clocks start at 10 s, so a queue of seconds at the start does
    /// not take `capture_ts` below 0; the offsets are as in [`Stream`].)
    fn packet(&mut self, t: u64) -> (u64, u64) {
        if t / S != self.sec {
            self.sec = t / S;
            self.wobble = self.rng.next() % 4_000;
        }
        let local = (t as i64 + t as i64 * self.ppm / 1_000_000 + 10_000_000) as u64;
        let delay = 5_000 + self.wobble + self.rng.next() % 20_000;
        (local, t + 10 * S - delay)
    }
}

/// What one queued run saw, against a clock on the same path without the
/// queue (the clear-path value).
#[derive(Debug, Default)]
struct QueuedRun {
    /// Largest `|fitted drift|`, ppm.
    max_drift_ppm: i64,
    /// Smallest `applied − fastest path` from 2 s on, µs (negative: frames
    /// released early).
    min_margin_us: i64,
    /// Largest `applied − clear-path applied`, µs.
    max_excess_us: i64,
    /// Last time `|applied − clear-path applied|` was above 10 ms, s.
    settled_s: f64,
    /// Last time the health warned, s.
    last_warning_s: f64,
    /// Fitted drift at the end, ppm.
    final_drift_ppm: Option<i64>,
    /// `applied − clear-path applied` every 100 s, ms.
    excess_ms: Vec<i64>,
    rebases: u64,
}

/// Runs `[0, end_s)`: `extra(t)` is the queue at true `t` (`None`: no
/// packet, an outage, for both clocks); `step_at` calls
/// [`PlayoutClock::on_peer_clock_step`] on both clocks at that true time.
fn run_queued(
    seed: u64,
    ppm: i64,
    end_s: u64,
    extra: impl Fn(u64) -> Option<u64>,
    step_at: Option<u64>,
) -> QueuedRun {
    let mut c = clock();
    let mut reference = clock();
    let mut path = Wobbly::new(seed, ppm);
    let mut r = QueuedRun {
        min_margin_us: i64::MAX,
        ..QueuedRun::default()
    };
    let mut stepped = false;
    let mut t = 0;
    while t < end_s * S {
        if step_at.is_some_and(|s| !stepped && t >= s) {
            stepped = true;
            c.on_peer_clock_step();
            reference.on_peer_clock_step();
        }
        let (local, capture) = path.packet(t);
        let Some(q) = extra(t) else {
            t += WOBBLY_STEP_US;
            continue;
        };
        c.observe(local, capture - q);
        reference.observe(local, capture);
        if t >= 2 * S {
            let o = c.offset_us().unwrap();
            let excess = o - reference.offset_us().unwrap();
            r.min_margin_us = r.min_margin_us.min(o - floor_us(t, ppm));
            r.max_excess_us = r.max_excess_us.max(excess);
            if excess.abs() > 10_000 {
                r.settled_s = t as f64 / S as f64;
            }
            if t % (100 * S) == 0 {
                r.excess_ms.push(excess / 1_000);
            }
            if t % 100_000 == 0 {
                let h = c.health().unwrap();
                if h.falling_behind() {
                    r.last_warning_s = t as f64 / S as f64;
                }
                if let Some(d) = h.drift_ppm {
                    r.max_drift_ppm = r.max_drift_ppm.max(d.abs());
                }
            }
        }
        t += WOBBLY_STEP_US;
    }
    r.final_drift_ppm = c.drift_ppm();
    r.rebases = c.queueing().unwrap().rebases;
    r
}

/// The time the extra latency of a queue taken into the baseline needs to
/// go: it is slewed out at the slew limit, less the drift.
fn catch_down_s(excess_us: u64, ppm: i64) -> u64 {
    let slew = i64::from(ReliabilityConfig::default().clock_max_slew_ppm);
    excess_us / (slew - ppm.abs()) as u64
}

/// Checks (a)–(d) of SWIRL-196: the drift bound, never early, the clear
/// path value by `promise_s`, no warning after it, and the drift right
/// again at the end.
fn check_queued(name: &str, r: &QueuedRun, ppm: i64, promise_s: u64) -> Vec<String> {
    eprintln!(
        "{name}: drift max {} ppm (end {:?}), margin min {:.1} ms, excess max {:.1} ms, \
         settled {:.0} s (promise {promise_s} s), last warning {:.0} s, rebases {}, \
         excess every 100 s {:?} ms",
        r.max_drift_ppm,
        r.final_drift_ppm,
        r.min_margin_us as f64 / 1e3,
        r.max_excess_us as f64 / 1e3,
        r.settled_s,
        r.last_warning_s,
        r.rebases,
        r.excess_ms,
    );
    let mut failed = Vec::new();
    if r.max_drift_ppm > MAX_DRIFT_PPM {
        failed.push(format!("{name}: drift {} ppm", r.max_drift_ppm));
    }
    if r.min_margin_us < -5_000 {
        failed.push(format!("{name}: early by {} µs", -r.min_margin_us));
    }
    if r.settled_s > promise_s as f64 {
        failed.push(format!("{name}: settled at {} s", r.settled_s));
    }
    if r.last_warning_s > promise_s as f64 {
        failed.push(format!("{name}: warned at {} s", r.last_warning_s));
    }
    if r.final_drift_ppm.is_none_or(|d| (d - ppm).abs() > 50) {
        failed.push(format!("{name}: final drift {:?}", r.final_drift_ppm));
    }
    failed
}

/// A session that starts inside a queue of `q_us` that drains after 5,
/// 30 and 120 s, at 0 and +80 ppm.
fn start_in_queue(q_us: u64) {
    let mut failed = Vec::new();
    for ppm in [0i64, 80] {
        for drain_s in [5u64, 30, 120] {
            let promise = drain_s + catch_down_s(q_us, ppm);
            let r = run_queued(
                drain_s + q_us,
                ppm,
                promise + 60,
                |t| Some(if t < drain_s * S { q_us } else { 0 }),
                None,
            );
            let name = format!("start in {} ms for {drain_s} s, {ppm} ppm", q_us / 1_000);
            failed.extend(check_queued(&name, &r, ppm, promise));
        }
    }
    assert!(failed.is_empty(), "{failed:#?}");
}

#[test]
fn start_in_100ms_queue() {
    start_in_queue(100_000);
}

#[test]
fn start_in_1s_queue() {
    start_in_queue(1_000_000);
}

#[test]
fn start_in_2s_queue() {
    start_in_queue(2_000_000);
}

/// A clear path for 60 s, then a queue of `q_us` for 120 s; the peer clock
/// step (a clock sync restart) drops the baseline 30 s into the queue, so
/// the next baseline is taken inside it.
#[test]
fn peer_clock_step_inside_a_queue() {
    let mut failed = Vec::new();
    for q_us in [100_000u64, 1_000_000, 2_000_000] {
        for ppm in [0i64, 80] {
            // Until the drain the clock slews toward the queued minima (at
            // most 90 s at the slew limit), then back.
            let slew = i64::from(ReliabilityConfig::default().clock_max_slew_ppm);
            let rise = q_us.min(90 * (slew + ppm.abs()) as u64);
            let promise = 180 + catch_down_s(rise, ppm);
            let r = run_queued(
                q_us + 7,
                ppm,
                promise + 60,
                |t| {
                    Some(if (60 * S..180 * S).contains(&t) {
                        q_us
                    } else {
                        0
                    })
                },
                Some(90 * S),
            );
            let name = format!("peer step in {} ms queue, {ppm} ppm", q_us / 1_000);
            failed.extend(check_queued(&name, &r, ppm, promise));
        }
    }
    assert!(failed.is_empty(), "{failed:#?}");
}

/// A session that starts inside a queue that drains slowly (5 ms/s to
/// 200 ms/s from 30 s on): the minima of the drain fall like a fast
/// clock, so the drift fit must not take them for one.
#[test]
fn start_in_queue_that_drains_slowly() {
    let mut failed = Vec::new();
    for q_us in [100_000u64, 1_000_000] {
        for rate_us in [5_000u64, 10_000, 20_000, 50_000, 200_000] {
            for ppm in [0i64, 80] {
                let promise = 30 + catch_down_s(q_us, ppm);
                let r = run_queued(
                    q_us + rate_us,
                    ppm,
                    (30 + q_us / rate_us).max(promise) + 60,
                    |t| Some(q_us.saturating_sub(t.saturating_sub(30 * S) * rate_us / S)),
                    None,
                );
                let name = format!(
                    "start in {} ms, drains at {} ms/s, {ppm} ppm",
                    q_us / 1_000,
                    rate_us / 1_000
                );
                failed.extend(check_queued(&name, &r, ppm, promise));
            }
        }
    }
    assert!(failed.is_empty(), "{failed:#?}");
}

/// The worst case for a hold: a slow drain at the start (5–20 ms/s) has the
/// drift fit read thousands of ppm, and soon after it a real 1 s queue for
/// 120 s makes the clock hold on that drift. The hold must not run below
/// the fastest path. `(start queue, drain rate, drain from, hold from)`.
#[test]
fn hold_right_after_a_slow_drain_is_never_early() {
    let cases = [
        (100_000u64, 5_000u64, 30u64, 50u64),
        (100_000, 10_000, 30, 40),
        (100_000, 20_000, 30, 35),
        // Small start queues: the offset is near the fastest path when
        // the hold starts, so a hold on the wrong drift would go below it.
        (30_000, 5_000, 2, 9),
        (50_000, 10_000, 2, 8),
    ];
    let slew = u64::from(ReliabilityConfig::default().clock_max_slew_ppm);
    let mut failed = Vec::new();
    for (q_us, rate_us, drain_s, hold_s) in cases {
        for ppm in [0i64, 80] {
            // A hold on a drift beyond the slew limit rises at most at the
            // slew limit (late, never early) and is slewed out after it.
            let rise = 120 * (slew + ppm.unsigned_abs());
            let promise = hold_s + 120 + catch_down_s(q_us + rise, ppm);
            let r = run_queued(
                rate_us + hold_s,
                ppm,
                promise + 60,
                |t| {
                    if (hold_s * S..(hold_s + 120) * S).contains(&t) {
                        Some(1_000_000)
                    } else {
                        Some(q_us.saturating_sub(t.saturating_sub(drain_s * S) * rate_us / S))
                    }
                },
                None,
            );
            let name = format!(
                "{} ms drain at {} ms/s from {drain_s} s, 1 s queue from {hold_s} s, {ppm} ppm",
                q_us / 1_000,
                rate_us / 1_000
            );
            // The catch-down of the start queue may pause during the hold.
            failed.extend(check_queued(&name, &r, ppm, promise));
        }
    }
    assert!(failed.is_empty(), "{failed:#?}");
}

/// A queue before the drift fit exists (a clear start, then 1 s of queue
/// for 120 s from 2.5 s): the hold has no drift to go by and must not end
/// up below the fastest path when the receiver clock runs fast.
#[test]
fn hold_before_a_drift_fit_is_never_early() {
    let mut failed = Vec::new();
    let slew = u64::from(ReliabilityConfig::default().clock_max_slew_ppm);
    for ppm in [0i64, 80, -80] {
        let rise = 120 * (slew + ppm.unsigned_abs());
        let promise = 2 + 120 + catch_down_s(rise, ppm);
        let r = run_queued(
            31,
            ppm,
            promise + 60,
            |t| {
                Some(if (2_500_000..122_500_000).contains(&t) {
                    1_000_000
                } else {
                    0
                })
            },
            None,
        );
        let name = format!("hold before a fit, {ppm} ppm");
        failed.extend(check_queued(&name, &r, ppm, promise));
    }
    assert!(failed.is_empty(), "{failed:#?}");
}

/// A cellular-like uplink: from the start, queues of up to 1.5 s that build
/// up in 0–3 s, stand 0–60 s and drain at 20–500 ms/s, 20–120 s apart.
/// Never early, the drift stays near the truth, and the start queue (the
/// only one taken into the offset) is slewed out as promised.
#[test]
fn random_queues_from_the_start() {
    let mut failed = Vec::new();
    for seed in 1..=6u64 {
        for ppm in [0i64, 80] {
            // (start, rise end, drain start, top, drain rate) per queue.
            let mut rng = Rng(seed * 1_000 + 77);
            let mut episodes = Vec::new();
            let mut at = 0u64;
            while at < 1_200 * S {
                let top = 50_000 + rng.next() % 1_450_000;
                let rise = rng.next() % (3 * S);
                let stand = rng.next() % (60 * S);
                let rate = 20_000 + rng.next() % 480_000;
                episodes.push((at, at + rise, at + rise + stand, top, rate));
                let drained = at + rise + stand + top * S / rate;
                at = drained + 20 * S + rng.next() % (100 * S);
            }
            let queue = move |t: u64| -> u64 {
                episodes
                    .iter()
                    .map(|&(start, up, down, top, rate)| {
                        if t < start {
                            0
                        } else if t < up {
                            // At the very start the queue is already full.
                            if start == 0 {
                                top
                            } else {
                                top * (t - start) / (up - start)
                            }
                        } else if t < down {
                            top
                        } else {
                            top.saturating_sub((t - down) * rate / S)
                        }
                    })
                    .max()
                    .unwrap_or(0)
            };
            let start_top = queue(0);
            let promise = 120 + catch_down_s(start_top, ppm);
            let r = run_queued(seed, ppm, promise.max(1_200) + 60, |t| Some(queue(t)), None);
            let name = format!(
                "random queues seed {seed}, start {} ms, {ppm} ppm",
                start_top / 1_000
            );
            // (c) and (d) do not apply while later queues come and go; only
            // the end is checked.
            let mut f = check_queued(&name, &r, ppm, u64::MAX);
            let end = r.excess_ms.last().copied().unwrap_or(0);
            if end.abs() > 10 {
                f.push(format!("{name}: excess at the end {end} ms"));
            }
            failed.extend(f);
        }
    }
    assert!(failed.is_empty(), "{failed:#?}");
}

/// A VM clock far above the slew limit (±5000 ppm) and a session that
/// starts in a 1 s queue for 30 s: the drift is still found and reported.
#[test]
fn vm_clock_drift_after_a_queued_start_is_reported() {
    for ppm in [5_000i64, -5_000] {
        let mut c = clock();
        let mut path = Wobbly::new(21, ppm);
        let mut t = 0;
        while t < 120 * S {
            let (local, capture) = path.packet(t);
            let q = if t < 30 * S { 1_000_000 } else { 0 };
            c.observe(local, capture - q);
            t += WOBBLY_STEP_US;
        }
        let h = c.health().unwrap();
        eprintln!("{ppm} ppm after a queued start: {h:?}, {:?}", c.queueing());
        let drift = h.drift_ppm.unwrap();
        assert!((drift - ppm).abs() <= 250, "{ppm}: {h:?}");
        assert!(h.falling_behind(), "{ppm}: {h:?}");
    }
}

/// A clear path for 120 s, an outage of 60 s, then the path comes back
/// queued by `q_us` for 30 s.
#[test]
fn resume_after_outage_into_a_queue() {
    let mut failed = Vec::new();
    for q_us in [100_000u64, 1_000_000, 2_000_000] {
        for ppm in [0i64, 80] {
            let promise = 220;
            let r = run_queued(
                q_us + 11,
                ppm,
                promise + 120,
                |t| {
                    if (120 * S..180 * S).contains(&t) {
                        None
                    } else if (180 * S..210 * S).contains(&t) {
                        Some(q_us)
                    } else {
                        Some(0)
                    }
                },
                None,
            );
            let name = format!("resume into {} ms queue, {ppm} ppm", q_us / 1_000);
            failed.extend(check_queued(&name, &r, ppm, promise));
        }
    }
    assert!(failed.is_empty(), "{failed:#?}");
}
