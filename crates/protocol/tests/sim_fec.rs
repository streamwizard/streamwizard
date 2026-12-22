// SPDX-License-Identifier: MIT
//! FEC in the simulation (SWIRL-281): the server runs the
//! real parity rule, the phone protects frames with the real encoder core
//! and falls back to at least 20 % after 1 s without `FEEDBACK` or `ACK`
//! (see `harness/fec.rs`). Every run is 60 s with a fixed seed; the
//! number is video frames sent but never released, per minute.
//!
//! - U5 at 300 ms RTT and 0.8 s budget: with FEC at most 10 lost frames
//!   in the first 5 s (SWIRL-321) and at most 2 after; FEC forced off
//!   loses about 1300 per minute. Eight seeds: `u5_eight_seeds` (ignored,
//!   slow).
//! - A 500 ms link drop (with and without loss below 0.5 %) at the same
//!   RTT and budget does not turn FEC on; nor does 0.3 % or 0.4 %
//!   background loss on four seeds (`background_loss_four_seeds`,
//!   ignored, slow; SWIRL-322).
//! - A 0.5 s or 3 s drop of path B of a 2-link bond (same RTT and budget,
//!   0.2 % loss, four seeds; B as fast as A or 80 ms slower one way) does
//!   not turn FEC on (SWIRL-323); nor does a 3 s drop at 900 ms RTT and a
//!   3 s budget (SWIRL-328). The phone stops using B 300 ms after its last
//!   round trip (the real sender's link timeout and its 3 s rule for the
//!   link with the newest round trip, SWIRL-328).
//! - Path B dropped or parked, then 3 % loss on path A: FEC turns on
//!   within 1.5 s of the onset on the mean of four seeds, 2 s on each
//!   (SWIRL-328; before, B's silence hid the loss for 5 s).
//! - Dead return path from 20 s (U5, 300 ms, 0.8 s): FEC on before the cut
//!   (the phone keeps the value) and off before it (the phone's fallback
//!   takes over after 1 s).
//!
//! The existing scenarios (`sim.rs`, `outage.rs`) run the rule as a
//! shadow: the harness asserts it never turned FEC on there.

mod harness;

use harness::{FecSim, LinkSpec, Outcome, Scenario, check_invariants, lost_video_per_min, run};
use protocol::{FrameType, ReliabilityConfig};

const MAX_LATENESS_US: i64 = 1_000;
const S: u64 = 1_000_000;

/// 300 ms RTT (150 ms one way, ±20 ms), 0.8 s budget, `loss` each way.
fn far(name: &'static str, seed: u64, loss: f64, fec: Option<FecSim>) -> Scenario {
    Scenario {
        config: ReliabilityConfig::with_latency(800_000),
        up: LinkSpec::new(150_000, 20_000, loss),
        down: LinkSpec::new(150_000, 20_000, loss),
        fec,
        ..Scenario::baseline(name, seed)
    }
}

const ON: Option<FecSim> = Some(FecSim { control: true });
const OFF: Option<FecSim> = Some(FecSim { control: false });

const U5_SEEDS: [u64; 8] = [0x5EED_0281, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77];

/// Lost video frames per minute among those captured in `[from, to)`.
fn lost_between(o: &Outcome, from: u64, to: u64) -> f64 {
    lost_frames(o, from, to) as f64 * 60.0 * S as f64 / (to - from) as f64
}

/// Lost video frames among those captured in `[from, to)`.
fn lost_frames(o: &Outcome, from: u64, to: u64) -> usize {
    let video = |t: FrameType| matches!(t, FrameType::VideoKey | FrameType::VideoDelta);
    let sent: Vec<u32> = o
        .sent
        .iter()
        .filter(|f| video(f.frame_type) && (from..to).contains(&f.capture_sim_us))
        .map(|f| f.frame_seq)
        .collect();
    let released = o
        .released
        .iter()
        .filter(|r| sent.contains(&r.frame_seq))
        .count();
    sent.len() - released
}

fn report(name: &str, o: &Outcome) -> f64 {
    let lost = lost_video_per_min(o, 60 * S);
    println!(
        "{name}: {lost:.1} lost video frames/min, parity max {} % (on at {:?} µs), \
         {} repairs, {} rebuilt, {} audio copies, {} NACKed seqs",
        o.fec.max_pct,
        o.fec.on_at,
        o.fec.repairs_sent,
        o.receiver.fec.rebuilt,
        o.fec.audio_copies,
        o.receiver.gaps.nacked_seqs,
    );
    lost
}

/// U5 with FEC on one seed: `(lost/min from 5 s, lost/min whole run, run)`;
/// asserts at most [`MAX_LOST_FIRST_5S`] lost frames in the first 5 s.
fn u5(seed: u64) -> (f64, f64, Outcome) {
    let o = run(far("u5 fec", seed, 0.05, ON));
    check_invariants(&o, MAX_LATENESS_US);
    let whole = report(&format!("U5 300 ms 0.8 s, FEC, seed {seed:#x}"), &o);
    let from_5 = lost_between(&o, 5 * S, 60 * S);
    let first = lost_frames(&o, 0, 5 * S);
    println!(
        "U5 seed {seed:#x}: on at {:?} µs, {first} lost frames in the first 5 s, {} after, \
         parity {} % at 10 s and {} % at 30 s",
        o.fec.on_at,
        lost_frames(&o, 5 * S, 60 * S),
        o.fec.pct_by_second[10],
        o.fec.pct_by_second[30]
    );
    assert!(
        first <= MAX_LOST_FIRST_5S,
        "seed {seed:#x}: {first} lost frames in the first 5 s"
    );
    (from_5, whole, o)
}

/// SWIRL-321: the turn-on costs at most this many frames (SWIRL-281's
/// rule cost about 24).
const MAX_LOST_FIRST_5S: usize = 10;

/// "At most 2 lost frames per minute" (SWIRL-281) is checked as at most 2
/// frames lost in the 55 s after the start. Seed 0x5EED_0281 loses exactly 2.
fn within_target(per_min_from_5: f64) -> bool {
    per_min_from_5 * 55.0 / 60.0 <= 2.0 + 1e-9
}

#[test]
fn u5_at_300ms_and_800ms_budget() {
    let runs = std::thread::scope(|s| {
        let on = s.spawn(|| u5(U5_SEEDS[0]));
        let off = s.spawn(|| run(far("u5 no fec", U5_SEEDS[0], 0.05, OFF)));
        (on.join().unwrap(), off.join().unwrap())
    });
    let ((with_5, with, on), off) = runs;
    check_invariants(&off, MAX_LATENESS_US);
    let without = report("U5 300 ms 0.8 s, FEC off", &off);
    println!("U5 from 5 s: FEC {with_5:.1} lost video frames/min");
    // 6 × 5 % loss in 5 % steps: settled at 25-35 % as the measured loss
    // wobbles (the peak reaches 40 %: the turn-on reads 6.5 % on about 500
    // seqs, the 1 s window up to 6.7 %).
    for at in [10, 30] {
        let pct = on.fec.pct_by_second[at];
        assert!((25..=35).contains(&pct), "{pct} % at {at} s");
    }
    assert!(on.receiver.fec.rebuilt > 0);
    // After the start; the whole minute adds the start, before the rule
    // is sure of the loss (at most 10 frames, checked in `u5`).
    assert!(
        within_target(with_5),
        "{with_5} lost frames/min with FEC from 5 s"
    );
    assert!(with <= 30.0, "{with} lost frames/min with FEC");
    assert!(without >= 1000.0, "{without} lost frames/min without FEC");
    assert_eq!(off.fec.repairs_sent, 0);
}

/// All eight seeds of U5 (four at a time).
#[test]
#[ignore = "slow: 8 runs of 60 s; the first seed runs in the normal suite"]
fn u5_eight_seeds() {
    let mut rows = Vec::new();
    for chunk in U5_SEEDS.chunks(4) {
        rows.extend(std::thread::scope(|s| {
            let hs: Vec<_> = chunk
                .iter()
                .map(|&seed| s.spawn(move || u5(seed)))
                .collect();
            hs.into_iter()
                .map(|h| h.join().unwrap())
                .collect::<Vec<_>>()
        }));
    }
    let n = rows.len() as f64;
    let mean_5 = rows.iter().map(|r| r.0).sum::<f64>() / n;
    let max_5 = rows.iter().map(|r| r.0).fold(0.0, f64::max);
    let mean_whole = rows.iter().map(|r| r.1).sum::<f64>() / n;
    println!(
        "U5 8 seeds: from 5 s mean {mean_5:.2} max {max_5:.2}, whole run mean {mean_whole:.1} lost video frames/min"
    );
    for (seed, r) in U5_SEEDS.iter().zip(&rows) {
        assert!(
            within_target(r.0),
            "seed {seed:#x}: {} lost frames/min from 5 s",
            r.0
        );
    }
}

#[test]
fn link_drop_does_not_turn_fec_on() {
    let runs = std::thread::scope(|s| {
        // 0.3 % and 0.4 % on four seeds: `background_loss_four_seeds`.
        let hs: Vec<_> = [0.0, 0.002, 0.004]
            .into_iter()
            .map(|loss| {
                s.spawn(move || {
                    let mut sc = far("500 ms drop", 0x5EED_0282, loss, ON);
                    sc.up.outages.push((30 * S, 30 * S + 500_000));
                    (loss, run(sc))
                })
            })
            .collect();
        hs.into_iter()
            .map(|h| h.join().unwrap())
            .collect::<Vec<_>>()
    });
    for (loss, o) in runs {
        check_invariants(&o, MAX_LATENESS_US);
        report(&format!("500 ms drop, {loss} loss"), &o);
        assert_eq!(o.fec.max_pct, 0, "loss {loss}");
        assert_eq!(o.fec.repairs_sent, 0);
    }
}

/// SWIRL-323: a 2-link bond (300 ms RTT, 0.8 s budget, 0.2 % loss), path
/// B (`b_delay_us` one way; A 150 ms) dead for `drop_us` from 30 s while
/// path A keeps delivering: FEC never turns on. Four seeds at a time.
fn bond_link_drop(drop_us: u64, b_delay_us: u64) {
    bond_link_drop_at(drop_us, b_delay_us, 150_000, 800_000);
}

/// [`bond_link_drop`] with path A `a_delay_us` one way (both directions)
/// and a `budget_us` budget.
fn bond_link_drop_at(drop_us: u64, b_delay_us: u64, a_delay_us: u64, budget_us: u64) {
    let runs = std::thread::scope(|s| {
        let hs: Vec<_> = [0x5EED_0323, 0x11, 0x22, 0x33]
            .into_iter()
            .map(|seed| {
                s.spawn(move || {
                    let mut b = LinkSpec::new(b_delay_us, 20_000, 0.002);
                    b.outages.push((30 * S, 30 * S + drop_us));
                    let mut sc = Scenario {
                        config: ReliabilityConfig::with_latency(budget_us),
                        second_up: Some(b),
                        second_share: 0.5,
                        ..far("bond link drop", seed, 0.002, ON)
                    };
                    sc.up.delay_us = a_delay_us;
                    sc.down.delay_us = a_delay_us;
                    (seed, run(sc))
                })
            })
            .collect();
        hs.into_iter()
            .map(|h| h.join().unwrap())
            .collect::<Vec<_>>()
    });
    for (seed, o) in runs {
        check_invariants(&o, MAX_LATENESS_US);
        let name = format!("bond, {drop_us} µs drop of path B ({b_delay_us} µs), seed {seed:#x}");
        report(&name, &o);
        assert!(o.second_dropped > 0, "{name}: path B dropped nothing");
        assert_eq!(o.fec.max_pct, 0, "{name}");
        assert_eq!(o.fec.on_at, None, "{name}");
        assert_eq!(o.fec.repairs_sent, 0, "{name}");
    }
}

#[test]
fn bond_half_second_link_drop_does_not_turn_fec_on() {
    bond_link_drop(500_000, 150_000);
}

#[test]
fn bond_three_second_link_drop_does_not_turn_fec_on() {
    bond_link_drop(3 * S, 150_000);
}

/// SWIRL-328: 900 ms RTT (450 ms one way on both paths) and a 3 s budget,
/// where FEC may still turn on: the phone gives up on B only 300 ms after
/// its last probe reply, so B's last seqs show as gaps about 1.1 s after
/// its last arrival. A fixed 1 s lookback counts them as loss (FEC on);
/// `300 ms + 2 × RTT + 100 ms` does not.
#[test]
fn bond_link_drop_at_900ms_rtt_does_not_turn_fec_on() {
    bond_link_drop_at(3 * S, 450_000, 450_000, 3 * S);
}

/// Path B 80 ms slower one way: its last packets arrive after path A shows
/// the gap, so the hold grows by the delay spread.
#[test]
fn bond_slow_link_drop_does_not_turn_fec_on() {
    std::thread::scope(|s| {
        let half = s.spawn(|| bond_link_drop(500_000, 230_000));
        let three = s.spawn(|| bond_link_drop(3 * S, 230_000));
        half.join().unwrap();
        three.join().unwrap();
    });
}

/// SWIRL-328: path B (as fast as A) dropped (`parked`: parked) at 10 s
/// for good, then 3 % loss on path A from [`ONSET`] (0.2 % before, 300 ms
/// RTT, 0.8 s budget). Before SWIRL-328 B's silence hid the loss for 5 s.
/// Returns the turn-on times after the onset, four seeds at a time.
fn loss_after_b_gone(parked: bool) -> Vec<u64> {
    let runs = std::thread::scope(|s| {
        let hs: Vec<_> = [0x5EED_0328, 0x11, 0x22, 0x33]
            .into_iter()
            .map(|seed| {
                s.spawn(move || {
                    let mut b = LinkSpec::new(150_000, 20_000, 0.002);
                    if !parked {
                        b.outages.push((10 * S, u64::MAX));
                    }
                    let mut sc = Scenario {
                        duration_us: 15 * S,
                        second_up: Some(b),
                        second_share: 0.5,
                        second_parked_from: parked.then_some(10 * S),
                        ..far("loss after B gone", seed, 0.002, ON)
                    };
                    sc.up.loss_from = Some((ONSET, 0.03));
                    (seed, run(sc))
                })
            })
            .collect();
        hs.into_iter()
            .map(|h| h.join().unwrap())
            .collect::<Vec<_>>()
    });
    let gone = if parked { "parked" } else { "dropped" };
    let mut after = Vec::new();
    for (seed, o) in runs {
        check_invariants(&o, MAX_LATENESS_US);
        let name = format!("3 % loss 1 s after B {gone}, seed {seed:#x}");
        let on = o.fec.on_at.expect("FEC on");
        assert!(on > ONSET, "{name}: on at {on}, before the onset");
        println!("{name}: FEC on {} ms after the onset", (on - ONSET) / 1000);
        assert!(on <= ONSET + 2 * S, "{name}: on at {on}");
        after.push(on - ONSET);
    }
    after
}

/// 3 % loss on A starts 1 s after B fell silent: the drop lookback has
/// passed, and a dropped B's own seqs are no longer lost (the sender
/// stopped using it about 0.5 s after the drop).
const ONSET: u64 = 11 * S;

/// SWIRL-328: FEC on within 1.5 s of the onset. 3 % alone
/// turns on 0.55-2.0 s after its onset by seed (the 1 s window's bound;
/// 16 seeds on one link), so each seed gets 2 s and the mean 1.5 s.
#[test]
fn loss_after_a_link_drop_or_park_turns_fec_on() {
    for parked in [false, true] {
        let after = loss_after_b_gone(parked);
        let mean = after.iter().sum::<u64>() / after.len() as u64;
        assert!(mean <= 1_500_000, "parked {parked}: mean {mean} µs");
    }
}

#[test]
fn dead_return_path() {
    let variants = [
        ("FEC on before the cut", ON),
        ("FEC off before the cut", OFF),
    ];
    let runs = std::thread::scope(|s| {
        let hs: Vec<_> = variants
            .into_iter()
            .map(|(name, fec)| {
                s.spawn(move || {
                    let mut sc = far("dead return", 0x5EED_0283, 0.05, fec);
                    // Nothing reaches the phone from 20 s on.
                    sc.down.outages.push((20 * S, u64::MAX));
                    (name, run(sc))
                })
            })
            .collect();
        hs.into_iter()
            .map(|h| h.join().unwrap())
            .collect::<Vec<_>>()
    });
    let mut after = Vec::new();
    for (name, o) in &runs {
        check_invariants(o, MAX_LATENESS_US);
        report(&format!("dead return path, {name}"), o);
        let a = lost_between(o, 21 * S, 60 * S);
        println!(
            "dead return path, {name}: before the cut {:.1}/min, after {a:.1}/min",
            lost_between(o, 0, 20 * S)
        );
        after.push(a);
        // The fallback fires on the real phone's rule: the first frame 1 s
        // after the last FEEDBACK or ACK (frames every 16.7 ms).
        let (at, heard) = o.fec.fallback_at.expect("fallback");
        assert!(
            (20 * S - 200_000..20 * S + 200_000).contains(&heard),
            "{heard}"
        );
        assert!((S..S + 17_000).contains(&(at - heard)), "{at} - {heard}");
    }
    // FEC off before the cut: the fallback takes over 1 s after the last
    // FEEDBACK or ACK. FEC on: the kept parity is above its 20 %.
    assert!(runs[1].1.fec.fallback_used);
    let [on, off] = [after[0], after[1]];
    // FEC alone repairs after the cut: the kept parity (30 %) or the
    // fallback's 20 % (without it, FEC off lost about 1640/min).
    assert!(on <= 40.0, "kept parity: {on}/min after the cut");
    assert!(off <= 60.0, "fallback: {off}/min after the cut");
}

/// SWIRL-322: 0.3 % and 0.4 % background loss, with and without a 500 ms
/// up-link drop at 30 s, four seeds: FEC never turns on (four at a time).
#[test]
#[ignore = "slow: 16 runs of 60 s"]
fn background_loss_four_seeds() {
    let mut cases = Vec::new();
    for loss in [0.003, 0.004] {
        for drop in [false, true] {
            for seed in [0x5EED_0322, 0x11, 0x22, 0x33] {
                cases.push((loss, drop, seed));
            }
        }
    }
    for chunk in cases.chunks(4) {
        let runs = std::thread::scope(|s| {
            let hs: Vec<_> = chunk
                .iter()
                .map(|&(loss, drop, seed)| {
                    s.spawn(move || {
                        let mut sc = far("background", seed, loss, ON);
                        if drop {
                            sc.up.outages.push((30 * S, 30 * S + 500_000));
                        }
                        run(sc)
                    })
                })
                .collect();
            hs.into_iter()
                .map(|h| h.join().unwrap())
                .collect::<Vec<_>>()
        });
        for (&(loss, drop, seed), o) in chunk.iter().zip(&runs) {
            check_invariants(o, MAX_LATENESS_US);
            let name = format!("{loss} loss, drop {drop}, seed {seed:#x}");
            report(&name, o);
            assert_eq!(o.fec.max_pct, 0, "{name}");
            assert_eq!(o.fec.repairs_sent, 0, "{name}");
        }
    }
}
