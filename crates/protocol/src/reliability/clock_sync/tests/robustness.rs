// SPDX-License-Identifier: MIT
use super::*;

#[test]
fn recovers_from_a_clock_step() {
    for step in [50_000i64, -50_000, 5_000_000_000] {
        let mut link = Link::constant(4_000, 4_000);
        link.delay = Box::new(|_, rng| (4_000 + rng.below(2_000), 4_000 + rng.below(2_000)));
        link.drift_ppm = 50;
        link.step = Some((60_000_000, step));
        let mut sync = ClockSync::new();
        let before = run(&mut link, &mut sync, 0, 60);
        assert!(max_abs_error(&before[8..]) <= 1_000);
        let after = run(&mut link, &mut sync, 60, 60);
        // Fixed within STEP_CONFIRM_SAMPLES probes (2 s) of the step.
        let bad: Vec<_> = after
            .iter()
            .filter(|p| p.error_us.unsigned_abs() > 1_000)
            .collect();
        assert!(!bad.is_empty());
        let last_bad = bad.last().unwrap().t;
        assert!(
            last_bad < 60_000_000 + STEP_CONFIRM_SAMPLES as u64 * INTERVAL_US + 20_000,
            "step {step}: still off at {} s",
            last_bad as f64 / 1e6
        );
        assert_eq!(sync.stats().resets, 1, "step {step}");
        let fixed: Vec<_> = after.iter().copied().filter(|p| p.t > last_bad).collect();
        assert!(max_abs_error(&fixed) <= 1_000, "step {step}");
        // Drift kept through the reset.
        let e = sync.estimate(link.local(120_000_000)).unwrap();
        assert!((e.drift_ppm - 50.0).abs() < 20.0, "{}", e.drift_ppm);
    }
}

#[test]
fn single_wild_sample_is_ignored() {
    let mut link = Link::constant(3_000, 3_000);
    let mut sync = ClockSync::new();
    run(&mut link, &mut sync, 0, 10);
    let mut s = link.probe(10_000_000).unwrap();
    s.peer_us = s.peer_us.wrapping_add(1_000_000);
    sync.on_sample(&s);
    let points = run(&mut link, &mut sync, 10, 10);
    assert!(max_abs_error(&points) <= 1);
    assert_eq!(sync.stats().inconsistent, 1);
    assert_eq!(sync.stats().resets, 0);
}

#[test]
fn higher_min_rtt_is_held_until_the_rtt_floor_ages_out() {
    // Wi-Fi (5 ms each way) to LTE (40 ms up, 30 ms down) at 60 s. To
    // the probes this is the same as a standing queue (SWIRL-195), so
    // the Wi-Fi line is held, extrapolated with its drift, until the
    // Wi-Fi minimum leaves the RTT floor (10 min); then the LTE
    // samples are trusted, with their 5 ms asymmetry error.
    let mut link = Link::constant(0, 0);
    link.delay = Box::new(|t, rng| {
        if t < 60_000_000 {
            (5_000 + rng.below(1_000), 5_000 + rng.below(1_000))
        } else {
            (40_000 + rng.below(10_000), 30_000 + rng.below(10_000))
        }
    });
    link.drift_ppm = 100;
    let mut sync = ClockSync::new();
    run(&mut link, &mut sync, 0, 60);
    let after = run(&mut link, &mut sync, 60, 780);
    let err = max_abs_error(&after);
    eprintln!("Wi-Fi to LTE: max error {err} µs");
    assert!(err <= 10_000, "{err}");
    assert_within_uncertainty(&after);
    let switched = after
        .iter()
        .find(|p| p.min_rtt_us > 20_000)
        .expect("LTE samples trusted")
        .t;
    // Meanwhile the uncertainty grows with the hold (the held slope's
    // error, HOLD_DRIFT_PPM).
    let before = after.iter().rev().find(|p| p.t < switched).unwrap();
    eprintln!(
        "uncertainty at the end of the hold {:.1} ms",
        before.uncertainty_us as f64 / 1e3
    );
    assert!(before.uncertainty_us >= 100_000, "{before:?}");
    eprintln!("LTE trusted at {:.1} s", switched as f64 / 1e6);
    assert!(
        switched >= 60_000_000 + MIN_RTT_WINDOW_US - MIN_RTT_BUCKET_US,
        "trusted at {} s",
        switched as f64 / 1e6
    );
    assert!(
        switched <= 60_000_000 + MIN_RTT_WINDOW_US + MIN_RTT_BUCKET_US + INTERVAL_US,
        "trusted at {} s",
        switched as f64 / 1e6
    );
    // The held Wi-Fi line, 10 min extrapolated: the drift error of the
    // fit before the change times 600 s.
    let held: Vec<Point> = after.iter().copied().filter(|p| p.t < switched).collect();
    eprintln!("held: max error {} µs", max_abs_error(&held));
    assert!(max_abs_error(&held) <= 3_000, "{}", max_abs_error(&held));
    assert_eq!(sync.stats().resets, 0);
    let e = sync.estimate(link.local(840_000_000)).unwrap();
    assert!(e.min_rtt_us >= 70_000, "{e:?}");
    assert!((e.drift_ppm - 100.0).abs() < 20.0, "{e:?}");
}

#[test]
fn lost_replies_and_an_outage() {
    let mut link = jittery();
    link.delay = Box::new(|_, rng| (8_000 + rng.below(4_000), 8_000 + rng.below(4_000)));
    link.drift_ppm = -200;
    link.loss = 0.5;
    link.outage = Some((100_000_000, 160_000_000));
    let mut sync = ClockSync::new();
    let points = run(&mut link, &mut sync, 0, 240);
    assert_within_uncertainty(&points);
    let err = max_abs_error(&points[MIN_SAMPLES..]);
    eprintln!("loss + outage: max error {err} µs");
    assert!(err <= 2_000, "{err}");
    assert_eq!(sync.stats().resets, 0);
    // Asked in the middle of the outage: the extrapolated line.
    let mid = 130_000_000;
    let mut sync2 = ClockSync::new();
    link.rng = Rng(42);
    run(&mut link, &mut sync2, 0, 120);
    let e = sync2.estimate(link.local(mid)).unwrap();
    assert!(e.offset_us.abs_diff(link.true_offset(mid)) <= 2_000);
}

#[test]
fn huge_epochs_in_both_directions() {
    let cases: [(u64, u64); 5] = [
        // Peer far ahead.
        (1_000, 1 << 62),
        // Peer far behind.
        (1 << 62, 1_000),
        // Peer clock wraps past u64::MAX during the run.
        (5, u64::MAX - 10_000_000),
        // Local clock near the end of its range.
        (u64::MAX - 100_000_000, 77),
        // More than i64::MAX apart: the i64 offset wraps, conversions
        // stay exact.
        (0, (1 << 63) + 12_345),
    ];
    for (local_epoch, peer_epoch) in cases {
        let mut link = Link::constant(2_000, 3_000);
        link.local_epoch = local_epoch;
        link.peer_epoch = peer_epoch;
        link.drift_ppm = 300;
        let mut sync = ClockSync::new();
        let points = run(&mut link, &mut sync, 0, 40);
        // 500 µs asymmetry error; the slope settles in the first seconds.
        let settled: Vec<_> = points
            .iter()
            .copied()
            .filter(|p| p.t > 20_000_000)
            .collect();
        assert!(
            max_abs_error(&settled) <= 600,
            "{local_epoch} {peer_epoch}: {}",
            max_abs_error(&settled)
        );
        let t = 35_000_000;
        let peer = sync.to_peer(link.local(t)).unwrap();
        assert!(peer.wrapping_sub(link.peer(t)) as i64 <= 600, "{peer}");
        let local = sync.to_local(link.peer(t)).unwrap();
        assert!(
            (local.wrapping_sub(link.local(t)) as i64).unsigned_abs() <= 600,
            "{local_epoch} {peer_epoch}: {local}"
        );
    }
    // The sign: peer ahead is positive, behind negative.
    for (local_epoch, peer_epoch, positive) in [(1_000, 1u64 << 62, true), (1 << 62, 1_000, false)]
    {
        let mut link = Link::constant(1_000, 1_000);
        link.local_epoch = local_epoch;
        link.peer_epoch = peer_epoch;
        let mut sync = ClockSync::new();
        run(&mut link, &mut sync, 0, 5);
        let o = sync.offset_us(link.local(5_000_000)).unwrap();
        assert_eq!(o > 0, positive);
        assert!(o.unsigned_abs().abs_diff((1u64 << 62) - 1_000) <= 1);
    }
}

#[test]
fn extreme_values_do_not_panic() {
    let mut sync = ClockSync::new();
    for s in [
        ProbeSample {
            sent_us: 0,
            peer_us: u64::MAX,
            received_us: u64::MAX,
        },
        ProbeSample {
            sent_us: u64::MAX,
            peer_us: 0,
            received_us: u64::MAX,
        },
        ProbeSample {
            sent_us: 5,
            peer_us: 1 << 63,
            received_us: 4,
        },
        ProbeSample {
            sent_us: 0,
            peer_us: 0,
            received_us: 0,
        },
        ProbeSample {
            sent_us: 1,
            peer_us: u64::MAX / 2,
            received_us: 2,
        },
        ProbeSample {
            sent_us: u64::MAX - 1,
            peer_us: 3,
            received_us: u64::MAX,
        },
    ] {
        sync.on_sample(&s);
        for t in [0, 1, u64::MAX / 2, u64::MAX] {
            let _ = sync.estimate(t);
            let _ = sync.to_local(t);
            let _ = sync.to_peer(t);
        }
    }
    for _ in 0..20 {
        sync.on_sample(&ProbeSample {
            sent_us: u64::MAX,
            peer_us: 0,
            received_us: u64::MAX,
        });
    }
    assert!(sync.is_synced());
}
