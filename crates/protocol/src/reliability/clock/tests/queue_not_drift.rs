// SPDX-License-Identifier: MIT
use super::*;

// ---------------------------------------------------------------------
// SWIRL-189: queueing is not followed as drift.

/// What one run of the new clock beside the old one saw.
#[derive(Debug, Default)]
struct Run {
    /// Largest `|applied − floor|` after warm-up, µs, new and old.
    max_error_us: i64,
    legacy_max_error_us: i64,
    /// Largest `|offset_error_us|` health reported, new and old.
    max_health_error_us: i64,
    legacy_max_health_error_us: i64,
    falling_behind: bool,
    legacy_falling_behind: bool,
    /// New and old applied offsets differed at some packet.
    diverged: bool,
}

/// Feeds `stream` over `[from_s, to_s)` to `c` and to `legacy`, checking
/// after every packet from 2 s on (health every 100 ms).
fn run_pair(
    c: &mut PlayoutClock,
    legacy: &mut Legacy,
    stream: &mut Stream,
    from_s: u64,
    to_s: u64,
    extra: impl Fn(u64) -> u64,
    out: &mut Run,
) {
    let ppm = stream.ppm;
    stream.run(from_s, to_s, extra, |t, local, capture| {
        c.observe(local, capture);
        legacy.observe(local, capture);
        if t < 2 * S {
            return;
        }
        let floor = floor_us(t, ppm);
        let (new, old) = (c.offset_us().unwrap(), legacy.applied.unwrap());
        out.diverged |= new != old;
        out.max_error_us = out.max_error_us.max((new - floor).abs());
        out.legacy_max_error_us = out.legacy_max_error_us.max((old - floor).abs());
        if t % 100_000 == 0 {
            let h = c.health().unwrap();
            out.max_health_error_us = out.max_health_error_us.max(h.offset_error_us.abs());
            out.falling_behind |= h.falling_behind();
            let e = legacy.error_us();
            out.legacy_max_health_error_us = out.legacy_max_health_error_us.max(e.abs());
            out.legacy_falling_behind |= e.unsigned_abs() > CLOCK_ERROR_WARN_US;
        }
    });
}

/// (a) No clock difference; the one-way delay rises by 2 s for 120 s,
/// then returns.
#[test]
fn congestion_2s_for_120s_does_not_move_the_offset() {
    for seed in 1..=4 {
        let mut c = clock();
        let mut legacy = Legacy::new();
        let mut stream = Stream::new(seed, 0, 20_000);
        let mut before = Run::default();
        run_pair(&mut c, &mut legacy, &mut stream, 0, 60, |_| 0, &mut before);
        assert!(!before.diverged, "same as before SWIRL-189 on a clear path");
        let at_start = c.offset_us().unwrap();

        // The squeeze: checked every packet.
        let mut during = Run::default();
        let mut held = false;
        let mut max_queue = 0;
        let extra = squeeze(60, 180, 2_000_000);
        stream.run(60, 180, &extra, |t, local, capture| {
            c.observe(local, capture);
            legacy.observe(local, capture);
            let o = c.offset_us().unwrap();
            during.max_error_us = during.max_error_us.max((o - at_start).abs());
            during.legacy_max_error_us = during
                .legacy_max_error_us
                .max((legacy.applied.unwrap() - at_start).abs());
            if t % 100_000 == 0 {
                let h = c.health().unwrap();
                assert!(!h.falling_behind(), "seed {seed} at {t}: {h:?}");
                during.max_health_error_us =
                    during.max_health_error_us.max(h.offset_error_us.abs());
                let q = c.queueing().unwrap();
                held |= q.holding;
                max_queue = max_queue.max(q.queue_us);
                during.legacy_falling_behind |=
                    legacy.error_us().unsigned_abs() > CLOCK_ERROR_WARN_US;
            }
        });
        let at_end = c.offset_us().unwrap();
        let legacy_at_end = legacy.applied.unwrap();
        let q = c.queueing().unwrap();

        // And back: 60 s of clear path.
        let mut after = Run::default();
        run_pair(
            &mut c,
            &mut legacy,
            &mut stream,
            180,
            240,
            |_| 0,
            &mut after,
        );
        let final_offset = c.offset_us().unwrap();
        eprintln!(
            "seed {seed}: offset before {at_start} µs, end of squeeze {at_end} µs, \
             60 s later {final_offset} µs; legacy end of squeeze {legacy_at_end} µs, \
             60 s later {} µs; queue {max_queue} µs, held {} s, health error ≤ {} µs, \
             legacy warned {}",
            legacy.applied.unwrap(),
            q.held_us / S,
            during.max_health_error_us,
            during.legacy_falling_behind,
        );
        // Within 5 ms of the value before, and no warning.
        assert!(during.max_error_us <= 5_000, "seed {seed}: {during:?}");
        assert!((at_end - at_start).abs() <= 5_000, "seed {seed}");
        assert!((final_offset - at_start).abs() <= 5_000, "seed {seed}");
        assert!(
            !during.falling_behind && !after.falling_behind,
            "seed {seed}"
        );
        assert!(
            during.max_health_error_us < 5_000,
            "seed {seed}: {during:?}"
        );
        // The clock saw the queue and held for most of the squeeze.
        assert!(held, "seed {seed}");
        assert!((1_990_000..=2_030_000).contains(&max_queue), "{max_queue}");
        assert!((100 * S..=121 * S).contains(&q.held_us), "{q:?}");
        // The old follower moved by the slew limit for ~110 s and warned.
        assert!(legacy_at_end - at_start > 50_000, "seed {seed}");
        assert!(during.legacy_falling_behind, "seed {seed}");
    }
}

/// (b) Real drift without congestion is followed exactly as before:
/// every applied offset equals the old follower's, so the old error bound
/// holds unchanged.
#[test]
fn drift_without_congestion_is_followed_as_before() {
    for ppm in [500i64, 80, -300] {
        for seed in 1..=2 {
            let mut c = clock();
            let mut legacy = Legacy::new();
            let mut stream = Stream::new(seed, ppm, 20_000);
            let mut run = Run::default();
            run_pair(&mut c, &mut legacy, &mut stream, 0, 300, |_| 0, &mut run);
            eprintln!("{ppm} ppm seed {seed}: {run:?}, drift {:?}", c.drift_ppm());
            assert!(!run.diverged, "{ppm} ppm: {run:?}");
            assert_eq!(run.max_error_us, run.legacy_max_error_us);
            // The old bound: the window minimum lags by up to one window
            // of drift (rising minimum), plus jitter and the start.
            let lag = ppm.max(0) * 10 + 1_000;
            assert!(run.max_error_us <= lag, "{ppm} ppm: {run:?}");
            assert!(!run.falling_behind);
            assert!(run.max_health_error_us <= lag, "{ppm} ppm: {run:?}");
            let drift = c.drift_ppm().unwrap();
            assert!((drift - ppm).abs() <= 5, "{ppm} ppm: fitted {drift}");
            assert_eq!(c.queueing().unwrap().queued_buckets, 0);
        }
    }
}

/// (c) Drift and congestion together: during and after the squeeze the
/// offset keeps following the drift.
#[test]
fn drift_and_congestion_together() {
    for ppm in [300i64, -300, 80] {
        let mut c = clock();
        let mut legacy = Legacy::new();
        let mut stream = Stream::new(7, ppm, 20_000);
        let mut run = Run::default();
        let extra = squeeze(90, 210, 2_000_000);
        run_pair(&mut c, &mut legacy, &mut stream, 0, 90, &extra, &mut run);
        let before = c.offset_us().unwrap() - floor_us(90 * S, ppm);
        run_pair(&mut c, &mut legacy, &mut stream, 90, 300, &extra, &mut run);
        let after = c.offset_us().unwrap() - floor_us(300 * S, ppm);
        eprintln!(
            "{ppm} ppm: error to the floor before {before} µs, after {after} µs, {run:?}, \
             drift {:?}",
            c.drift_ppm()
        );
        // Within the drift lag of the floor the whole time, as without
        // the squeeze, and no warning.
        let lag = ppm.max(0) * 10 + 1_000;
        assert!(run.max_error_us <= lag + 2_000, "{ppm} ppm: {run:?}");
        assert!(run.max_health_error_us <= lag + 2_000, "{ppm} ppm: {run:?}");
        assert!((after - before).abs() <= 5_000, "{ppm} ppm");
        assert!(!run.falling_behind, "{ppm} ppm: {run:?}");
        let drift = c.drift_ppm().unwrap();
        assert!((drift - ppm).abs() <= 5, "{ppm} ppm: fitted {drift}");
        assert!(run.legacy_falling_behind);
    }
}

/// A queue that builds up (at 100 ms/s to 3 s, or at 10 ms/s to 1 s),
/// stays 30 s and drains at 50 ms/s: the few buckets of the ramp that are
/// within the threshold drag the clock by a few ms at most.
#[test]
fn ramping_queue_drags_the_clock_by_a_few_ms_at_most() {
    for (rise_per_s, top) in [(100_000u64, 3_000_000u64), (10_000, 1_000_000)] {
        let up = 60 * S;
        let full = up + top / rise_per_s * S;
        let down = full + 30 * S;
        let ramp = move |t: u64| -> u64 {
            if t < up {
                0
            } else if t < full {
                (t - up) * rise_per_s / S
            } else if t < down {
                top
            } else {
                top.saturating_sub((t - down) / 20)
            }
        };
        let end_s = (down + top * 20) / S + 60;
        let mut c = clock();
        let mut legacy = Legacy::new();
        let mut stream = Stream::new(8, 0, 20_000);
        let mut run = Run::default();
        run_pair(&mut c, &mut legacy, &mut stream, 0, end_s, ramp, &mut run);
        eprintln!(
            "ramp {} ms/s: max error {} µs (legacy {} µs)",
            rise_per_s / 1_000,
            run.max_error_us,
            run.legacy_max_error_us
        );
        assert!(run.max_error_us <= 5_000, "{run:?}");
        assert!(!run.falling_behind);
        assert!((c.offset_us().unwrap() - 5_000).abs() <= 1_000);
    }
}

/// (d) Start-up congested: the first 30 s queue 500 ms; the drop of the
/// minimum is followed at the slew rate, as before.
#[test]
fn congested_start_is_followed_down_as_before() {
    let mut c = clock();
    let mut legacy = Legacy::new();
    let mut stream = Stream::new(9, 0, 20_000);
    let mut run = Run::default();
    run_pair(
        &mut c,
        &mut legacy,
        &mut stream,
        0,
        200,
        squeeze(0, 30, 500_000),
        &mut run,
    );
    assert!(!run.diverged, "{run:?}");
    // 500 ms down at 0.5 ms/s from 30 s on (a lower minimum is the
    // target at once): 85 ms by 200 s.
    let o = c.offset_us().unwrap();
    assert!((419_000..=421_000).contains(&o), "{o}");
}

/// (d) Resume: the stream pauses for 30 s and comes back; after an outage
/// of 20 s the held-back packets arrive as a late burst (3 s, draining in
/// 5 s) before the live ones.
#[test]
fn pause_outage_and_burst_resume_where_they_left() {
    let mut c = clock();
    let mut stream = Stream::new(10, 0, 20_000);
    let mut feed = |c: &mut PlayoutClock, from, to, extra: &dyn Fn(u64) -> u64| {
        stream.run(from, to, extra, |_, local, capture| {
            c.observe(local, capture)
        });
    };
    feed(&mut c, 0, 60, &|_| 0);
    let base = c.offset_us().unwrap();
    // Pause: nothing from 60 to 90 s.
    feed(&mut c, 90, 120, &|_| 0);
    assert!((c.offset_us().unwrap() - base).abs() <= 100);
    assert!(!c.health().unwrap().falling_behind());
    // Outage 120–140 s, then a burst whose delay drains from 3 s to 0.
    let burst = |t: u64| (3_000_000u64).saturating_sub((t - 140 * S) * 3 / 5);
    let mut max_dev = 0;
    stream.run(140, 146, burst, |_, local, capture| {
        c.observe(local, capture);
        max_dev = max_dev.max((c.offset_us().unwrap() - base).abs());
        assert!(!c.health().unwrap().falling_behind());
    });
    let mut feed2 = |c: &mut PlayoutClock, from, to| {
        stream.run(
            from,
            to,
            |_| 0,
            |_, local, capture| {
                c.observe(local, capture);
                max_dev = max_dev.max((c.offset_us().unwrap() - base).abs());
            },
        );
    };
    feed2(&mut c, 146, 200);
    eprintln!("outage + burst: max deviation {max_dev} µs");
    assert!(max_dev <= 1_000, "{max_dev}");
}

/// A path that stays slower than the threshold for longer than the
/// baseline is taken as the new path and followed at the slew rate.
#[test]
fn lasting_slower_path_is_followed_after_the_baseline() {
    let config = ReliabilityConfig {
        clock_baseline_us: 60 * S,
        ..ReliabilityConfig::default()
    };
    let mut c = PlayoutClock::new(&config);
    let mut stream = Stream::new(11, 0, 20_000);
    let slower = |t: u64| if t >= 30 * S { 100_000 } else { 0 };
    let mut at = Vec::new();
    stream.run(0, 300, slower, |t, local, capture| {
        c.observe(local, capture);
        if t % S == 0 {
            at.push(c.offset_us().unwrap());
        }
    });
    // Held while the old minima are in the baseline (until ~90 s) ...
    for (s, &o) in at.iter().enumerate().take(89).skip(2) {
        assert!((o - 5_000).abs() <= 500, "{s} s: {o}");
    }
    // ... then slewed at 0.5 ms/s, without jumps (after warm-up).
    for w in at[2..].windows(2) {
        assert!((w[1] - w[0]).abs() <= 501, "{w:?}");
    }
    let end = at.last().copied().unwrap();
    assert!((105_000 - 1_000..=105_000 + 1_000).contains(&end), "{end}");
    assert!(!c.queueing().unwrap().holding);
}

/// A path that gets slower by less than the threshold is followed as
/// before (window minimum, slewed).
#[test]
fn small_step_is_slewed_as_before() {
    let mut c = clock();
    let mut legacy = Legacy::new();
    let mut stream = Stream::new(12, 0, 0);
    let mut run = Run::default();
    let step = |t: u64| if t >= 20 * S { 20_000 } else { 0 };
    run_pair(&mut c, &mut legacy, &mut stream, 0, 90, step, &mut run);
    assert!(!run.diverged, "{run:?}");
    assert_eq!(c.offset_us(), Some(25_000));
}

/// A step of the phone clock (`capture_ts` jumps 300 ms back) looks like a
/// queue that never drains. Once the clock sync reports the step the
/// clock slews to the new offset at once, as before SWIRL-189.
#[test]
fn peer_clock_step_drops_the_baseline() {
    let mut c = clock();
    let mut stream = Stream::new(13, 0, 0);
    let stepped = |t: u64| if t >= 30 * S { 300_000 } else { 0 };
    stream.run(0, 45, stepped, |_, local, capture| {
        c.observe(local, capture)
    });
    // Held: taken for queueing.
    assert_eq!(c.offset_us(), Some(5_000));
    assert!(c.queueing().unwrap().holding);
    c.on_peer_clock_step();
    stream.run(45, 65, stepped, |_, local, capture| {
        c.observe(local, capture)
    });
    // 20 s at 500 µs/s.
    let o = c.offset_us().unwrap();
    assert!((14_000..=15_100).contains(&o), "{o}");
    assert!(!c.queueing().unwrap().holding);
}
