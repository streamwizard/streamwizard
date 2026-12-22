use super::*;

// ---------------------------------------------------------------------------
// SWIRL-37: the automatic split (`sender::Auto`, the default with two links)

use sender::WhenAlone;

/// Share of the video originals sent on `link` in `[a, b)`, from the
/// phone's per-link counters (keyframe copies included).
fn video_split(r: &LinkRun, link: u8, a: u64, b: u64) -> f64 {
    let at = |t: u64| {
        r.samples
            .iter()
            .filter(|s| s.t_us >= t)
            .map(|s| {
                let of = |id| {
                    s.phone
                        .iter()
                        .find(|l| l.link_id == id)
                        .map_or(0, |l| l.video_sent)
                };
                (of(link), of(CELL) + of(WIFI))
            })
            .next()
    };
    match (at(a), at(b)) {
        (Some((la, ta)), Some((lb, tb))) if tb > ta => (lb - la) as f64 / (tb - ta) as f64,
        _ => 0.0,
    }
}

/// How long after `at` the share of `link` over a 200 ms window first
/// falls below `below` (ms, to the end of that window).
fn moved_off_ms(r: &LinkRun, link: u8, at: u64, below: f64) -> Option<u64> {
    (0..50u64)
        .map(|i| at + i * 100_000)
        .find(|&t| video_split(r, link, t, t + 200_000) < below)
        .map(|t| (t + 200_000 - at) / 1000)
}

/// What one run of the SWIRL-37 scenarios gave.
#[derive(Debug)]
struct Outcome {
    cuts: usize,
    min_target: u32,
    lost: u64,
    picture_gap_ms: u64,
    #[allow(dead_code)]
    release_lag_ms: u64,
}

fn outcome(name: &str, r: &LinkRun, from_us: u64) -> Outcome {
    report(name, r, from_us);
    let o = Outcome {
        cuts: r.cuts.iter().filter(|c| c.at_us >= from_us).count(),
        min_target: min_target(r, from_us),
        lost: r.metrics.lost_video + r.metrics.lost_audio + r.metrics.lost_config,
        picture_gap_ms: r.metrics.picture_gap_ms,
        release_lag_ms: r.metrics.video_release_lag_ms,
    };
    println!("  {o:?}");
    o
}

fn auto_setup(cell_up: PathSpec, wifi_up: PathSpec) -> LinkSetup {
    LinkSetup {
        cell_up,
        wifi_up,
        shares: Vec::new(),
        limits: Vec::new(),
        sample_us: 50_000,
    }
}

/// (a) Both links good (the realistic LTE of the 50/50 test): no cut, no
/// frame lost, the target at the ceiling.
#[test]
fn auto_both_links_good() {
    let r = sim::run_links(&scenario(RUN_US), &auto_setup(lte(), wifi()));
    let o = outcome("auto, both good", &r, 10_000_000);
    println!(
        "  lte video share 10..59 s: {:.3}",
        video_split(&r, CELL, 10_000_000, 59_000_000)
    );
    assert_eq!(o.cuts, 0, "{o:?}");
    assert_eq!(o.lost, 0, "{o:?}");
    assert_eq!(o.min_target, MAX_KBPS, "{o:?}");
}

/// LTE degrades at this time and recovers at [`RECOVER_AT`] in (b).
const DEGRADE_AT: u64 = 20_000_000;
const RECOVER_AT: u64 = 45_000_000;

/// LTE for (b): 35 ms one way (Wi-Fi the faster link), or with `main`
/// 3 ms (LTE the faster link, so it carries most of the video before it
/// degrades; Wi-Fi 25 ms then).
fn degrading_lte(rate: bool, delay: bool, loss: bool, main: bool) -> PathSpec {
    let base = if main { 3_000 } else { 35_000 };
    let mut p = PathSpec {
        delays: vec![(0, base)],
        jitter: vec![(0, if main { 2_000 } else { 10_000 })],
        max_sojourn_us: Some(500_000),
        ..PathSpec::default()
    };
    if rate {
        p.rates = vec![(0, 20e6), (DEGRADE_AT, 1.2e6), (RECOVER_AT, 20e6)];
    }
    if delay {
        p.delays = vec![(0, base), (DEGRADE_AT, 300_000), (RECOVER_AT, base)];
    }
    if loss {
        p.loss = vec![(0, 0.0), (DEGRADE_AT, 0.1), (RECOVER_AT, 0.0)];
    }
    p
}

/// The ways LTE degrades in (b): name, rate, delay, loss.
const DEGRADES: [(&str, bool, bool, bool); 4] = [
    ("rate 1.2 Mbit/s", true, false, false),
    ("delay 300 ms", false, true, false),
    ("loss 10 %", false, false, true),
    ("all three", true, true, true),
];

/// Wi-Fi for (b): the faster link, or with `main` the slower (25 ms).
fn wifi_for(main: bool) -> PathSpec {
    if main {
        PathSpec {
            delays: vec![(0, 25_000)],
            jitter: vec![(0, 10_000)],
            ..PathSpec::default()
        }
    } else {
        wifi()
    }
}

/// (b) runs: LTE carries little of the video (Wi-Fi faster) or most of
/// it (`main`).
const ROLES: [(&str, bool); 2] = [("side", false), ("main", true)];

/// One (b) run: the outcome and the moves, printed.
fn degrade_run(label: &str, setup: &LinkSetup) -> (Outcome, Option<u64>, Option<u64>) {
    let r = sim::run_links(&scenario(RUN_US), setup);
    let o = outcome(label, &r, 10_000_000);
    let before = video_split(&r, CELL, 10_000_000, DEGRADE_AT);
    let during = video_split(&r, CELL, DEGRADE_AT + 1_000_000, RECOVER_AT);
    let after = video_split(&r, CELL, RECOVER_AT + 5_000_000, RUN_US - 1_000_000);
    let moved = moved_off_ms(&r, CELL, DEGRADE_AT, 0.05);
    let low_until = r
        .targets
        .iter()
        .filter(|(t, k)| *t >= DEGRADE_AT && *k < MAX_KBPS)
        .map(|(t, _)| (t - DEGRADE_AT) / 1000)
        .max();
    let low_from_change = min_target(&r, DEGRADE_AT);
    println!(
        "  lte video share before {before:.3}, during {during:.3}, after {after:.3}; \
         moved off (<5 %) {moved:?} ms after; lowest target from 20 s {low_from_change}; \
         last below the ceiling {low_until:?} ms after"
    );
    (o, moved, low_until)
}

/// (b): one link degrades (its rate to
/// 1.2 Mbit/s with a 500 ms drop-tail queue, its one-way delay to 300 ms,
/// 10 % loss; each alone and all three) while the other has room: no
/// frame lost or late, no freeze, the target stays at the ceiling or is
/// back within a few seconds; the video leaves the link within a few
/// hundred ms.
#[test]
fn auto_one_link_degrades_while_the_other_has_room() {
    let mut failed = Vec::new();
    for ((role, main), (name, rate, delay, loss)) in ROLES
        .iter()
        .flat_map(|r| DEGRADES.iter().map(move |d| (*r, *d)))
    {
        let name = format!("{role}, {name}");
        let setup = auto_setup(degrading_lte(rate, delay, loss, main), wifi_for(main));
        let (o, moved, low_until) = degrade_run(&format!("auto, lte {name}"), &setup);
        if o.lost > 0 {
            failed.push(format!("{name}: {} frames lost or late", o.lost));
        }
        if o.picture_gap_ms > 200 {
            failed.push(format!("{name}: freeze {} ms", o.picture_gap_ms));
        }
        if low_until.is_some_and(|ms| ms > 5_000) {
            failed.push(format!("{name}: below the ceiling {low_until:?} ms after"));
        }
        if moved.is_none_or(|ms| ms > 1_000) {
            failed.push(format!("{name}: the video moved off after {moved:?} ms"));
        }
    }
    assert!(failed.is_empty(), "{failed:?}");
}

/// (b) with the policies before SWIRL-37 (not checked): manual shares
/// 50/50 and the failover (shares 0/0 are exactly the failover).
#[test]
#[ignore = "comparison: cargo test --release -p ingest --test links_sim -- --ignored --nocapture"]
fn before_swirl37_one_link_degrades() {
    for (policy, cell, wifi_share) in [("shares 50/50", 50, 50), ("failover", 0, 0)] {
        for (role, main) in ROLES {
            for (name, rate, delay, loss) in DEGRADES {
                let mut setup = auto_setup(degrading_lte(rate, delay, loss, main), wifi_for(main));
                setup.shares = split(cell, wifi_share);
                degrade_run(&format!("{policy}, lte {role}, {name}"), &setup);
            }
        }
    }
}

/// A path that dies at 20 s and comes back at 40 s.
fn dies(mut p: PathSpec) -> PathSpec {
    p.rates = vec![(0, 20e6), (20_000_000, 0.0), (40_000_000, 20e6)];
    p.max_sojourn_us = Some(100_000);
    p
}

fn clean_lte() -> PathSpec {
    PathSpec {
        delays: vec![(0, 35_000)],
        jitter: vec![(0, 10_000)],
        ..PathSpec::default()
    }
}

/// (c) One link lost completely (either one, at 20 s, back at 40 s): no
/// frame lost, no freeze.
#[test]
fn auto_one_link_lost_completely() {
    let mut failed = Vec::new();
    for (name, on_lte) in [("lte dies", true), ("wi-fi dies", false)] {
        let (cell, wifi) = if on_lte {
            (dies(clean_lte()), wifi())
        } else {
            (clean_lte(), dies(wifi()))
        };
        let r = sim::run_links(&scenario(RUN_US), &auto_setup(cell, wifi));
        let o = outcome(&format!("auto, {name}"), &r, 10_000_000);
        let link = if on_lte { CELL } else { WIFI };
        println!(
            "  its video share 10..20 s {:.3}, 21..40 s {:.3}, 45..59 s {:.3}",
            video_split(&r, link, 10_000_000, 20_000_000),
            video_split(&r, link, 21_000_000, 40_000_000),
            video_split(&r, link, 45_000_000, 59_000_000)
        );
        if o.lost > 0 || o.picture_gap_ms > 500 {
            failed.push(format!("{name}: {o:?}"));
        }
    }
    assert!(failed.is_empty(), "{failed:?}");
}

/// The limited link's state in the sample at or after `t`.
fn limit_state(r: &LinkRun, link: u8, t: u64) -> Option<(u8, sender::LimitState)> {
    r.samples
        .iter()
        .find(|s| s.t_us >= t)
        .and_then(|s| s.phone.iter().find(|l| l.link_id == link))
        .map(|l| (l.limit_percent, l.limit_state))
}

/// (d) A limit of 10 % on LTE while LTE is the faster link: LTE carries
/// at most about 10 % of the video; the stream is unharmed.
#[test]
fn auto_limit_holds_the_share() {
    let fast_lte = PathSpec {
        delays: vec![(0, 2_000)],
        ..PathSpec::default()
    };
    let slow_wifi = PathSpec {
        delays: vec![(0, 20_000)],
        jitter: vec![(0, 10_000)],
        ..PathSpec::default()
    };
    let mut setup = auto_setup(fast_lte, slow_wifi);
    setup.limits = vec![(0, vec![(CELL, 10)], WhenAlone::UseFully)];
    let r = sim::run_links(&scenario(30_000_000), &setup);
    let o = outcome("auto, lte limit 10 %", &r, 10_000_000);
    let share = video_split(&r, CELL, 5_000_000, 29_000_000);
    let state = limit_state(&r, CELL, 20_000_000);
    println!("  lte video share {share:.3}; limit and state at 20 s {state:?}");
    assert!(share <= 0.11, "{share}");
    assert_eq!((o.cuts, o.lost), (0, 0), "{o:?}");
    assert_eq!(state.map(|s| s.0), Some(10));

    // Wi-Fi alone cannot carry the stream (4 Mbit/s, 500 ms drop-tail
    // queue): `KeepLimit` keeps LTE at 10 % and the ingest's control cuts
    // to what fits; `UseFully` lifts the limit once Wi-Fi has been
    // congested for a while.
    let mut failed = Vec::new();
    for when in [WhenAlone::KeepLimit, WhenAlone::UseFully] {
        let fast_lte = PathSpec {
            delays: vec![(0, 2_000)],
            ..PathSpec::default()
        };
        let small_wifi = PathSpec {
            rates: vec![(0, 4e6)],
            delays: vec![(0, 20_000)],
            jitter: vec![(0, 10_000)],
            max_sojourn_us: Some(500_000),
            ..PathSpec::default()
        };
        let mut setup = auto_setup(fast_lte, small_wifi);
        setup.limits = vec![(0, vec![(CELL, 10)], when)];
        let r = sim::run_links(&scenario(30_000_000), &setup);
        let o = outcome(
            &format!("auto, lte limit 10 %, wi-fi 4 Mbit/s, {when:?}"),
            &r,
            10_000_000,
        );
        let share = video_split(&r, CELL, 10_000_000, 29_000_000);
        let states: Vec<_> = [12_000_000, 20_000_000, 28_000_000]
            .iter()
            .map(|&t| limit_state(&r, CELL, t).map(|s| s.1))
            .collect();
        let mean = (100..290)
            .map(|i| u64::from(r.target_at(i * 100_000)))
            .sum::<u64>()
            / 190;
        println!("  lte video share {share:.3}, states {states:?}, mean target 10..29 s {mean}");
        if o.lost > 0 {
            failed.push(format!("{when:?}: {o:?}"));
        }
        if when == WhenAlone::KeepLimit && share > 0.11 {
            failed.push(format!("KeepLimit: share {share}"));
        }
    }
    assert!(failed.is_empty(), "{failed:?}");
}

/// (e) A limit of 10 % on LTE and Wi-Fi dies at 20 s (back at 40 s):
/// `UseFully` carries everything on LTE and the target stays up;
/// `KeepLimit` caps the encoder to 10 % of the maximum (600 kbit/s) while
/// LTE is alone. Either way nothing is lost, and the limit holds again
/// once Wi-Fi is back.
#[test]
fn auto_limit_when_the_other_link_dies() {
    let mut failed = Vec::new();
    for when in [WhenAlone::UseFully, WhenAlone::KeepLimit] {
        let mut setup = auto_setup(clean_lte(), dies(wifi()));
        setup.limits = vec![(0, vec![(CELL, 10)], when)];
        let r = sim::run_links(&scenario(RUN_US), &setup);
        let o = outcome(
            &format!("auto, lte limit 10 %, wi-fi dies, {when:?}"),
            &r,
            10_000_000,
        );
        let before = video_split(&r, CELL, 10_000_000, 19_000_000);
        let alone = video_split(&r, CELL, 21_000_000, 40_000_000);
        let after = video_split(&r, CELL, 45_000_000, 59_000_000);
        let states: Vec<_> = [15_000_000, 30_000_000, 50_000_000]
            .iter()
            .map(|&t| limit_state(&r, CELL, t).map(|s| s.1))
            .collect();
        let mid = r.target_at(30_000_000);
        let phone = r
            .samples
            .iter()
            .find(|s| s.t_us >= 30_000_000)
            .map(|s| s.phone_kbps);
        let phone_after = r
            .samples
            .iter()
            .find(|s| s.t_us >= 50_000_000)
            .map(|s| s.phone_kbps);
        println!(
            "  lte share before {before:.3}, alone {alone:.3}, after {after:.3}; \
             ingest target at 30 s {mid}, phone {phone:?}, at 50 s {phone_after:?}; \
             states at 15/30/50 s {states:?}"
        );
        if before > 0.11 || after > 0.11 {
            failed.push(format!("{when:?}: limit not held: {before} {after}"));
        }
        if o.lost > 0 || o.picture_gap_ms > 500 {
            failed.push(format!("{when:?}: {o:?}"));
        }
        let want = match when {
            WhenAlone::UseFully => sender::LimitState::Over,
            WhenAlone::KeepLimit => sender::LimitState::Capped,
        };
        if states[1] != Some(want) {
            failed.push(format!("{when:?}: state while alone {:?}", states[1]));
        }
        if when == WhenAlone::UseFully && phone.is_none_or(|k| k < MAX_KBPS * 9 / 10) {
            failed.push(format!("UseFully: phone at {phone:?} while alone"));
        }
        if when == WhenAlone::KeepLimit && phone != Some(MAX_KBPS / 10) {
            failed.push(format!("KeepLimit: phone at {phone:?} while alone"));
        }
        if phone_after != Some(MAX_KBPS) {
            failed.push(format!(
                "{when:?}: phone at {phone_after:?} with Wi-Fi back"
            ));
        }
    }
    assert!(failed.is_empty(), "{failed:?}");
}
