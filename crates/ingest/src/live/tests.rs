use super::*;

/// The re-check's output keys are secrets (SWIRL-143).
#[test]
fn recheck_info_debug_shows_no_keys() {
    let info = RecheckInfo {
        expires_at: OffsetDateTime::UNIX_EPOCH,
        expires_at_clamped: false,
        output_keys: vec!["out-1".into(), "out-2".into()].into(),
        feeds: Vec::new(),
        outage: Default::default(),
    };
    let s = format!("{info:?}");
    assert!(!s.contains("out-"), "Debug shows no output key");
    assert!(s.contains("[2 redacted]"));
}

#[test]
fn expiry_change_is_quiet_for_the_24_h_clamp() {
    let t = OffsetDateTime::UNIX_EPOCH + Duration::from_secs(1_800_000_000);
    let info = |at: OffsetDateTime, clamped: bool| RecheckInfo {
        expires_at: at,
        expires_at_clamped: clamped,
        output_keys: Vec::new().into(),
        feeds: Vec::new(),
        outage: Default::default(),
    };
    let later = t + Duration::from_secs(60);
    assert_eq!(expiry_change(t, &info(t, false)), ExpiryChange::Same);
    assert_eq!(expiry_change(t, &info(t, true)), ExpiryChange::Same);
    // A renewal: logged at info.
    assert_eq!(
        expiry_change(t, &info(later, false)),
        ExpiryChange::Moved {
            later: true,
            quiet: false
        }
    );
    // The clamp moved on by one re-check interval: still later (the
    // session is valid), but logged at debug.
    assert_eq!(
        expiry_change(t, &info(later, true)),
        ExpiryChange::Moved {
            later: true,
            quiet: true
        }
    );
    assert_eq!(
        expiry_change(later, &info(t, false)),
        ExpiryChange::Moved {
            later: false,
            quiet: false
        }
    );
}

fn health(offset_error_us: i64) -> Option<ClockHealth> {
    Some(ClockHealth {
        offset_error_us,
        drift_ppm: Some(-5_600),
        slew_limited: true,
        slew_limited_us: 0,
        max_slew_ppm: 500,
    })
}

/// SWIRL-334: a clock beyond the clock sync's range is `out_of_range`, not
/// `-`; a fitted playout drift still shows as a number.
#[test]
fn clock_drift_shows_out_of_range() {
    let sync = |drift_out_of_range| {
        Some(ClockEstimate {
            offset_us: 0,
            drift_ppm: 1_000.0,
            uncertainty_us: 100,
            min_rtt_us: 200,
            trusted_samples: 8,
            drift_out_of_range,
        })
    };
    let unfitted = health(-150_000).map(|h| ClockHealth {
        drift_ppm: None,
        ..h
    });
    assert_eq!(clock_drift_ppm(unfitted, sync(true)), "out_of_range");
    assert_eq!(clock_drift_ppm(unfitted, sync(false)), "-");
    assert_eq!(clock_drift_ppm(unfitted, None), "-");
    assert_eq!(clock_drift_ppm(None, None), "-");
    assert_eq!(clock_drift_ppm(health(0), sync(true)), "-5600");
}

#[test]
fn clock_warning_is_rate_limited_and_reports_recovery() {
    let mut w = ClockWatch::default();
    let t0 = Instant::now();
    let at = |s: u64| t0 + Duration::from_secs(s);
    assert_eq!(w.check(at(0), None), None);
    assert_eq!(w.check(at(0), health(-90_000)), None);
    assert_eq!(w.check(at(1), health(-101_000)), Some(ClockAlert::Behind));
    // Once per minute while it stays behind.
    for s in 2..61 {
        assert_eq!(w.check(at(s), health(-150_000)), None, "{s}");
    }
    assert_eq!(w.check(at(61), health(-400_000)), Some(ClockAlert::Behind));
    // Hysteresis: recovered only below half the threshold, once.
    assert_eq!(w.check(at(62), health(-80_000)), None);
    assert_eq!(
        w.check(at(63), health(-40_000)),
        Some(ClockAlert::Recovered)
    );
    assert_eq!(w.check(at(64), health(-10_000)), None);
    // Behind again within the minute: still rate limited.
    assert_eq!(w.check(at(70), health(120_000)), None);
    assert_eq!(w.check(at(121), health(120_000)), Some(ClockAlert::Behind));
}

#[test]
fn latency_watch_median_and_max_per_interval() {
    let mut w = LatencyWatch::default();
    assert_eq!(w.take(), None);
    for us in [800_700, 800_500, 801_900, 800_600, -5] {
        w.record(us);
    }
    assert_eq!(w.take(), Some((800_600, 801_900)));
    assert_eq!(w.take(), None);
    for _ in 0..LatencyWatch::MAX + 10 {
        w.record(1);
    }
    assert_eq!(w.samples.len(), LatencyWatch::MAX);
}

#[test]
fn clock_fields_without_estimate() {
    assert_eq!(clock_error_ms(None), "-");
    assert_eq!(clock_error_ms(health(-123_456)), "-123.5");
    assert_eq!(or_dash::<i64>(None), "-");
    assert_eq!(or_dash(Some(-5_600)), "-5600");
}
