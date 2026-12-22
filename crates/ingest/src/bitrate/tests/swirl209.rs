use super::*;

// ----- SWIRL-209 -----

/// Packets of 1200 B at the given `(arrival, excess delay)` pairs,
/// starting from a 6000 kbit/s target and running the controller at
/// every arrival; returns the controller, its cuts and its wire rate
/// after every update.
fn feed(tuning: Tuning, pkts: &[(u64, u64)]) -> (Controller, Vec<Cut>, Vec<(u64, f64)>) {
    let mut est = Estimator::with_tuning(&tuning);
    let mut ctl = Controller::new(tuning, Limits::default());
    ctl.set_wire_bps(wire_bps(6_000));
    let (mut cuts, mut wire) = (Vec::new(), Vec::new());
    for (i, &(arrival, excess)) in pkts.iter().enumerate() {
        est.on_data(&DataPacket {
            arrival_us: arrival,
            tx_counter: i as u64,
            seq: i as u32,
            capture_ts: arrival + 1_000_000 - 20_000 - excess,
            frame_seq: i as u32,
            frame_type: FrameType::VideoDelta,
            frag_index: 0,
            frag_count: 1,
            wire_len: 1200,
        });
        let before = ctl.cuts();
        ctl.update(arrival, &mut est);
        if ctl.cuts() != before {
            cuts.push(*ctl.last_cut().expect("a cut"));
        }
        wire.push((arrival, ctl.wire));
    }
    (ctl, cuts, wire)
}

/// Arrivals every `every_us` over `[from, to)` with `excess(t)`.
fn arrivals(from: u64, to: u64, every_us: u64, excess: impl Fn(u64) -> u64) -> Vec<(u64, u64)> {
    (from..to)
        .step_by(every_us as usize)
        .map(|t| (t, excess(t)))
        .collect()
}

#[test]
fn every_preset_resolves_and_the_default_is_production() {
    for name in PRESETS {
        assert!(preset(name).is_some(), "{name}");
    }
    assert_eq!(preset("default"), Some(Tuning::default()));
    assert_eq!(preset("s209-nope"), None);
    assert_eq!(preset(""), None);
    let all = preset("s209-all-ceil").unwrap();
    assert_eq!(all.anchor_floor, 0.7);
    assert_eq!(all.min_cut, 0.7);
    assert_eq!(all.cap_memory_us, 30_000_000);
    assert_eq!((all.hyst_band, all.hyst_hold_us), (0.15, 15_000_000));
    assert_eq!(all.cap_ceiling, 1.2);
    // The rest of a preset is the default tuning.
    assert_eq!(
        Tuning {
            anchor_floor: 0.0,
            ..preset("s209-anchor").unwrap()
        },
        Tuning::default()
    );
}

#[test]
fn a_recorded_tuning_without_the_swirl209_fields_reads_them_as_off() {
    let mut v = serde_json::to_value(Tuning::default()).unwrap();
    let o = v.as_object_mut().unwrap();
    for k in [
        "anchor_floor",
        "cap_memory_us",
        "cap_fast_frac",
        "cap_slow_ramp",
        "cap_ceiling",
        "hyst_band",
        "hyst_hold_us",
    ] {
        assert!(o.remove(k).is_some(), "{k}");
    }
    let t: Tuning = serde_json::from_value(v).unwrap();
    assert_eq!(t, Tuning::default());
    assert_eq!(
        (t.anchor_floor, t.cap_memory_us, t.hyst_band),
        (0.0, 0, 0.0)
    );
    let all = preset("s209-all-ceil").unwrap();
    let back: Tuning = serde_json::from_str(&serde_json::to_string(&all).unwrap()).unwrap();
    assert_eq!(back, all);
}

#[test]
fn anchor_floor_ignores_a_short_dip_but_not_a_stall() {
    // 4.8 Mbit/s until 2 s, then 0.96 Mbit/s with a 110 ms queue: the
    // area rule cuts at about 2.2 s, when the 200 ms rate is the dip
    // and the 500 ms rate still mostly the 4.8 Mbit/s before it.
    let mut dip = arrivals(0, 2_000_000, 2_000, |_| 0);
    dip.extend(arrivals(2_000_000, 2_400_000, 10_000, |_| 110_000));
    let (_, old, _) = feed(Tuning::default(), &dip);
    let floor = preset("s209-anchor").unwrap();
    let (_, new, _) = feed(floor, &dip);
    let (o, n) = (old[0], new[0]);
    assert_eq!(o.at_us, n.at_us);
    assert!(o.rate_short_bps < 0.5 * o.rate_long_bps, "{o:?}");
    assert_eq!(o.anchor_bps, o.rate_short_bps.max(200_000.0));
    assert!((n.anchor_bps - 0.7 * n.rate_long_bps).abs() < 1.0, "{n:?}");
    assert!(n.to_kbps > o.to_kbps, "{} vs {}", n.to_kbps, o.to_kbps);
    // The same dip after a 92 ms arrival gap (a path stall) with a
    // 200 ms step (90 ms of it discounted): the plain anchor.
    let mut stall = arrivals(0, 2_000_000, 2_000, |_| 0);
    stall.extend(arrivals(2_090_000, 2_400_000, 10_000, |_| 200_000));
    let (_, s, _) = feed(floor, &stall);
    let s = s[0];
    assert!(s.at_us < 2_090_000 + floor.stall_hold_us, "{s:?}");
    assert!(s.rate_short_bps < 0.5 * s.rate_long_bps, "{s:?}");
    assert_eq!(s.anchor_bps, s.rate_short_bps.max(200_000.0));
}

#[test]
fn min_cut_bounds_a_cut_and_a_recut_still_goes_deeper() {
    // 4.8 Mbit/s and from 2 s a queue that grows 0.5 s per s; from
    // 2.4 s the link gives only 2.4 Mbit/s and the queue keeps growing:
    // the first cut stops at 0.7 of its anchor, the recut inside the
    // hold anchors on the lower rate.
    let grow = |t: u64| t.saturating_sub(2_000_000) / 2;
    let mut pkts = arrivals(0, 2_400_000, 2_000, grow);
    pkts.extend(arrivals(2_400_000, 3_200_000, 4_000, grow));
    let t = preset("s209-depth").unwrap();
    let (_, cuts, _) = feed(t, &pkts);
    assert!(cuts.len() >= 2, "{cuts:?}");
    let (a, b) = (cuts[0], cuts[1]);
    assert!(a.rise && a.factor == 0.7, "{a:?}");
    assert!(b.recut && b.at_us < a.at_us + t.hold_us, "{b:?}");
    assert!(b.factor >= 0.7 && b.to_kbps < a.to_kbps, "{a:?} {b:?}");
    // The default goes deeper in one cut.
    let (_, old, _) = feed(Tuning::default(), &pkts);
    assert!(
        old[0].factor < 0.7 && old[0].to_kbps < a.to_kbps,
        "{:?}",
        old[0]
    );
}

/// A controller at `wire_start` with a remembered capacity of `cap`
/// from time 0, on a clear link (packets every 5 ms, no queue) for
/// `secs`; returns the wire rate after every update.
fn grow_after_cap(tuning: Tuning, cap: f64, wire_start: f64, secs: u64) -> Vec<(u64, f64)> {
    let mut est = Estimator::with_tuning(&tuning);
    let mut ctl = Controller::new(tuning, Limits::default());
    ctl.set_wire_bps(wire_start);
    ctl.cap = Some((0, cap));
    let mut out = Vec::new();
    for (i, t) in (5_000..secs * 1_000_000).step_by(5_000).enumerate() {
        est.on_data(&DataPacket {
            arrival_us: t,
            tx_counter: i as u64,
            seq: i as u32,
            capture_ts: t,
            frame_seq: i as u32,
            frame_type: FrameType::VideoDelta,
            frag_index: 0,
            frag_count: 1,
            wire_len: 1200,
        });
        ctl.update(t, &mut est);
        out.push((t, ctl.wire));
    }
    out
}

/// Growth per second between `a` and `b` µs.
fn ramp_between(w: &[(u64, f64)], a: u64, b: u64) -> f64 {
    let at = |t: u64| w.iter().find(|&&(s, _)| s >= t).expect("sample").1;
    (at(b) / at(a)).powf(1e6 / (b - a) as f64)
}

#[test]
fn capacity_memory_grows_slowly_above_its_bound_until_it_expires() {
    // A fast chosen ramp (no dispersion here, so the probe ramp) to
    // show the bound: 1.4 per s.
    let t = Tuning {
        probe_ramp: 1.4,
        cap_memory_us: 5_000_000,
        ..preset("s209-cap").unwrap()
    };
    let cap = 5_000_000.0;
    let bound = 0.8 * cap;
    let w = grow_after_cap(t, cap, 1_500_000.0, 8);
    // Fast below the bound, never past it by more than the slow ramp
    // in one step.
    assert!(ramp_between(&w, 500_000, 1_500_000) > 1.35);
    for p in w.windows(2) {
        let (t0, w0) = p[0];
        let (t1, w1) = p[1];
        if t1 < 5_000_000 && w1 > bound {
            let dt = (t1 - t0) as f64 / 1e6;
            assert!(w1 <= bound.max(w0 * 1.05f64.powf(dt)) * (1.0 + 1e-12));
        }
    }
    let reached = w.iter().find(|&&(_, x)| x >= bound).expect("bound").0;
    assert!(reached < 3_500_000, "{reached}");
    let slow = ramp_between(&w, 3_600_000, 4_900_000);
    assert!((slow - 1.05).abs() < 0.005, "{slow}");
    // Expired: the fast ramp again (up to the ceiling).
    let fast = ramp_between(&w, 5_100_000, 5_600_000);
    assert!(fast > 1.35, "{fast}");
    // Without the memory: the probe ramp throughout.
    let off = Tuning {
        probe_ramp: 1.4,
        ..Tuning::default()
    };
    let w = grow_after_cap(off, cap, 1_500_000.0, 4);
    assert!(ramp_between(&w, 3_000_000, 3_500_000) > 1.35);
}

#[test]
fn capacity_ceiling_stops_growth_at_the_standing_queue_rate() {
    let t = Tuning {
        probe_ramp: 1.4,
        cap_fast_frac: 2.0,
        ..preset("s209-all-ceil").unwrap()
    };
    let mut est = Estimator::with_tuning(&t);
    let mut ctl = Controller::new(t, Limits::default());
    ctl.set_wire_bps(1_500_000.0);
    ctl.cap = Some((0, 5_000_000.0));
    ctl.standing.push_back((0, 2_000_000.0));
    for (i, s) in (5_000..3_000_000u64).step_by(5_000).enumerate() {
        est.on_data(&DataPacket {
            arrival_us: s,
            tx_counter: i as u64,
            seq: i as u32,
            capture_ts: s,
            frame_seq: i as u32,
            frame_type: FrameType::VideoDelta,
            frag_index: 0,
            frag_count: 1,
            wire_len: 1200,
        });
        ctl.update(s, &mut est);
        assert!(ctl.wire <= 2_400_000.0 + 1e-6, "{}", ctl.wire);
    }
    assert!((ctl.wire - 2_400_000.0).abs() < 1.0, "{}", ctl.wire);
    // Older than 10 s: no ceiling.
    ctl.evict_standing(10_200_000);
    assert!(ctl.standing.is_empty());
}

#[test]
fn hysteresis_holds_growth_under_two_cuts_at_the_same_rate() {
    // 4.8 Mbit/s throughout; a 110 ms queue at 2-2.5 s and at 6-6.5 s:
    // two cuts at the same receive rate.
    let q = |t: u64| {
        if (2_000_000..2_500_000).contains(&t) || (6_000_000..6_500_000).contains(&t) {
            110_000
        } else {
            0
        }
    };
    let pkts = arrivals(0, 26_000_000, 2_000, q);
    let t = preset("s209-hyst").unwrap();
    let (ctl, cuts, wire) = feed(t, &pkts);
    assert_eq!(cuts.len(), 2, "{cuts:?}");
    let second = cuts[1].at_us;
    let level = (1.0 - t.hyst_band) * cuts[0].rate_long_bps.min(cuts[1].rate_long_bps);
    assert!((ctl.hyst_level - level).abs() < 1.0);
    assert_eq!(ctl.hyst_until, second + t.hyst_hold_us);
    let inside: Vec<f64> = wire
        .iter()
        .filter(|&&(s, _)| s > second && s < second + t.hyst_hold_us)
        .map(|&(_, x)| x)
        .collect();
    assert!(inside.iter().all(|&x| x <= level + 1e-6));
    // It gets to the level and sits there.
    assert!((inside[inside.len() - 1] - level).abs() < 1.0);
    // After the hold it grows on.
    assert!(wire.last().unwrap().1 > 1.05 * level, "{:?}", wire.last());
    // Without hysteresis it would have gone past the level inside.
    let (_, _, free) = feed(preset("s209-cap").unwrap(), &pkts);
    assert!(
        free.iter()
            .any(|&(s, x)| s > second && s < second + t.hyst_hold_us && x > level * 1.05)
    );
}
