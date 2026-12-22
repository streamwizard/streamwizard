// SPDX-License-Identifier: MIT
//! Lossy-link simulations of the reliability layer (SWIRL-15).
//!
//! See `harness/mod.rs` for the model. The strict test:
//! with 5 % loss each way, ±20 ms jitter, 50 ms RTT and a 2 s
//! latency budget, 60 s of stream arrive complete, in order, once, each at
//! its release time. The other scenarios print a summary line (run with
//! `--nocapture`) and assert lower bounds. SWIRL-95 adds the duplicate
//! overhead (retransmits per lost packet on a 1 ms and a 50 ms link, and
//! on clean links) and the stream start (the first `DATA` packets lost).
//! SWIRL-96 adds the reordering bound: with independent per-packet jitter,
//! duplication plus reordering, and DATA split over two paths with 20 ms
//! and 80 ms one-way delay, at most 1.2 retransmits per lost `DATA` packet
//! and every frame delivered, over five seeds each.

mod harness;

use harness::{Jitter, LinkSpec, Outcome, Scenario, check_invariants, run};
use protocol::ReliabilityConfig;

/// Release must happen at the release time; 1 ms covers the receiver
/// clock slewing by a microsecond between scheduling and the wake-up.
const MAX_LATENESS_US: i64 = 1_000;

/// Every released frame waited the same time after capture: latency plus
/// the fastest one-way delay of the run (within `tolerance_us`).
fn check_constant_latency(o: &Outcome, latency_us: u64, tolerance_us: u64) {
    let target = (latency_us + o.min_data_owd_us) as i64;
    let mut sent = o.sent.iter();
    for r in &o.released {
        let s = sent.find(|s| s.frame_seq == r.frame_seq).unwrap();
        let waited = r.at_sim_us as i64 - s.capture_sim_us as i64;
        assert!(
            (waited - target).unsigned_abs() <= tolerance_us,
            "frame {} released {waited} us after capture, expected {target} ± {tolerance_us}",
            r.frame_seq
        );
    }
}

#[test]
fn strict_5pct_loss_20ms_jitter_2s_budget_60s() {
    let sc = Scenario::baseline("strict", 0x5EED_0001);
    let o = run(sc.clone());
    println!("{}", o.summary(sc.name));

    // 3600 video + 2813 audio frames.
    assert_eq!(o.sent.len(), 3600 + 2813);
    check_invariants(&o, MAX_LATENESS_US);
    assert_eq!(o.released.len(), o.sent.len(), "every frame released");
    assert!(o.lost_events.is_empty(), "{:?}", o.lost_events);
    assert!(o.late_events.is_empty(), "{:?}", o.late_events);
    assert_eq!(o.keyframe_events, 0);
    assert_eq!(o.receiver.playout.lost + o.receiver.playout.late, 0);
    // Constant latency: 2 s + the fastest one-way delay (5 ms), within
    // 1 ms.
    assert!(o.min_data_owd_us <= sc.up.min_delay_us() + 500);
    check_constant_latency(&o, sc.config.latency_us, 1_000);
    // The loss really happened and was repaired by retransmits.
    assert!(o.up_dropped > o.up_sent / 25, "about 5 % dropped");
    assert!(o.sender.retransmit.retransmitted >= o.up_dropped);
    // Both RTT estimates near 50 ms.
    assert!(
        (35_000..65_000).contains(&o.sender_srtt_us),
        "{}",
        o.sender_srtt_us
    );
    assert!(
        (35_000..65_000).contains(&o.receiver_srtt_us),
        "{}",
        o.receiver_srtt_us
    );
    // ±20 ms jitter on a 50 ms RTT (bound: half the RTT): both clock
    // estimates within a quarter of the jitter.
    check_clock_sync(&o, 5_000);
    // The jitter here keeps packets in order, so the receiver measures no
    // reordering: the window stays at its 10 ms floor and the first NACK
    // goes out as before the adaptive window (SWIRL-96). The only resend
    // of a packet that was not lost is the tail probe at the end.
    assert_eq!(o.final_reorder_window_us, 10_000);
    assert_eq!(o.receiver.gaps.reorder.samples, 0);
    assert_eq!(o.spurious_retransmits, o.sender.retransmit.tail_probes);
    // Recovery latency (original send to the first retransmit that
    // arrives). Before SWIRL-96: 96 ms mean, 419 ms max (98.8 ms mean over
    // five seeds); after: 98 / 443 ms (101.3 ms), the price of not
    // re-requesting retransmits that are only late (redundant
    // retransmits 109 -> 38). Far inside the 2 s budget either way.
    let (mean, max) = o.recovery_mean_max_us();
    assert!(
        mean <= 105_000 && max <= 600_000,
        "recovery mean {mean} us, max {max} us"
    );
}

#[test]
fn outage_300ms_recovers_with_2s_budget() {
    let mut sc = Scenario::baseline("outage-300ms", 0x5EED_0002);
    sc.duration_us = 30_000_000;
    let outage = (15_000_000, 15_300_000);
    sc.up.outages.push(outage);
    sc.down.outages.push(outage);
    let o = run(sc.clone());
    println!("{}", o.summary(sc.name));
    check_invariants(&o, MAX_LATENESS_US);
    // 300 ms of packets plus their NACKs are lost; with 2 s of budget
    // retransmits fill the hole.
    assert_eq!(o.released.len(), o.sent.len());
    check_constant_latency(&o, sc.config.latency_us, 1_000);
}

#[test]
fn budget_800ms_at_5pct_loss() {
    let mut sc = Scenario::baseline("budget-0.8s", 0x5EED_0003);
    sc.duration_us = 30_000_000;
    sc.config = ReliabilityConfig::with_latency(800_000);
    let o = run(sc.clone());
    println!("{}", o.summary(sc.name));
    check_invariants(&o, MAX_LATENESS_US);
    // 0.8 s still leaves room for ~9 NACK rounds (repair RTO about 80 ms,
    // closer together near the deadline), so a packet is lost for good only
    // if every round fails (about 0.1^9). Allow a frame or two anyway.
    assert!(o.delivered() >= 0.999, "{}", o.delivered());
    // Measured: every frame, before and after the adaptive reorder window
    // (SWIRL-96); the window stays at its floor on this in-order path.
    assert_eq!(o.released.len(), o.sent.len());
    assert_eq!(o.final_reorder_window_us, 10_000);
}

#[test]
fn loss_20pct_at_2s() {
    let mut sc = Scenario::baseline("loss-20%", 0x5EED_0004);
    sc.duration_us = 30_000_000;
    sc.up.loss = 0.20;
    sc.down.loss = 0.20;
    let o = run(sc.clone());
    println!("{}", o.summary(sc.name));
    check_invariants(&o, MAX_LATENESS_US);
    // A round (NACK + retransmit) fails with 1 - 0.8² = 36 %; ~20 rounds
    // fit in 2 s. Keyframes have ~60 fragments, so allow a small margin.
    assert!(o.delivered() >= 0.995, "{}", o.delivered());
}

/// Retransmits per lost `DATA` packet under heavy reordering (SWIRL-96).
/// Before the adaptive reorder window: about 6.9 with independent jitter,
/// 2.0 with duplication and reordering, 6.8 on two paths.
const MAX_RETRANSMITS_PER_LOSS_REORDERED: f64 = 1.2;

/// Seeds per reordering scenario; the first is the scenario's own.
const REORDER_SEEDS: u64 = 5;

/// Runs `make(seed)` for [`REORDER_SEEDS`] seeds in parallel, checks the
/// common bounds on each (released once, in order, on time; every frame
/// delivered; at most [`MAX_RETRANSMITS_PER_LOSS_REORDERED`]) and
/// returns the outcomes, first seed first.
fn check_reordering(base_seed: u64, make: fn(u64) -> Scenario) -> Vec<(Scenario, Outcome)> {
    let runs: Vec<(Scenario, Outcome)> = std::thread::scope(|s| {
        let handles: Vec<_> = (0..REORDER_SEEDS)
            .map(|k| {
                let sc = make(base_seed + k * 0x100);
                s.spawn(move || {
                    let o = run(sc.clone());
                    (sc, o)
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });
    for (sc, o) in &runs {
        println!("{}", o.summary(&format!("{} seed {:#x}", sc.name, sc.seed)));
        check_invariants(o, MAX_LATENESS_US);
        assert_eq!(o.released.len(), o.sent.len(), "seed {:#x}", sc.seed);
        assert!(o.lost_events.is_empty() && o.late_events.is_empty());
        assert_eq!(o.keyframe_events, 0);
        assert!(o.data_lost() > 0, "the loss really happened");
        assert!(
            o.retransmit_ratio() <= MAX_RETRANSMITS_PER_LOSS_REORDERED,
            "seed {:#x}: {} retransmits for {} lost DATA packets ({:.2} per loss; \
             {} spurious, {} redundant)",
            sc.seed,
            o.sender.retransmit.retransmitted,
            o.data_lost(),
            o.retransmit_ratio(),
            o.spurious_retransmits,
            o.redundant_retransmits
        );
    }
    let ratios: Vec<f64> = runs.iter().map(|(_, o)| o.retransmit_ratio()).collect();
    let windows: Vec<u64> = runs
        .iter()
        .map(|(_, o)| o.final_reorder_window_us)
        .collect();
    println!(
        "[{}] {} seeds: retransmits per loss {:.2}..{:.2}, final reorder window {}..{} us",
        runs[0].0.name,
        runs.len(),
        ratios.iter().copied().fold(f64::MAX, f64::min),
        ratios.iter().copied().fold(0.0, f64::max),
        windows.iter().min().unwrap(),
        windows.iter().max().unwrap(),
    );
    runs
}

fn dup_reorder(seed: u64) -> Scenario {
    let mut sc = Scenario::baseline("dup+reorder", seed);
    sc.duration_us = 20_000_000;
    for link in [&mut sc.up, &mut sc.down] {
        link.duplicate = 0.10;
        link.reorder = 0.10;
        link.reorder_extra_us = 80_000;
    }
    // Also send 10 % of the media twice with fresh counters (as on two
    // links); those copies pass the replay window and reach the receiver.
    sc.duplicate_sends = 0.10;
    sc
}

#[test]
fn duplication_and_reordering_never_release_twice() {
    for (_, o) in check_reordering(0x5EED_0005, dup_reorder) {
        // Released once, in order, unchanged (the core property; checked
        // in check_reordering).
        assert!(o.replays_rejected > 0, "network duplicates were rejected");
        assert!(
            o.receiver.gaps.duplicates > 0,
            "duplicate sends reached the receiver"
        );
        assert!(o.delivered() >= 0.999, "{}", o.delivered());
        // 10 % of packets are held back 80 ms: the window learns it.
        assert!(o.receiver.gaps.reorder.max_sample_us >= 70_000);
        assert!(o.final_reorder_window_us >= 90_000);
    }
}

fn independent_jitter(seed: u64) -> Scenario {
    let mut sc = Scenario::baseline("independent-jitter", seed);
    sc.duration_us = 20_000_000;
    sc.up.jitter = Jitter::Independent;
    sc.down.jitter = Jitter::Independent;
    sc
}

#[test]
fn independent_jitter_reorders_heavily() {
    // Every packet gets its own 5..45 ms delay, so packets sent together
    // arrive in random order, up to 40 ms apart. With the fixed 10 ms
    // reorder delay most of those gaps were NACKed and retransmitted
    // although nothing was lost (6.9 retransmits per loss); the adaptive
    // window learns the 40 ms.
    for (_, o) in check_reordering(0x5EED_0009, independent_jitter) {
        let w = o.final_reorder_window_us;
        assert!((40_000..=60_000).contains(&w), "window {w} us");
    }
}

fn two_path(seed: u64) -> Scenario {
    let mut sc = Scenario::two_path("two-path", seed);
    sc.duration_us = 20_000_000;
    sc
}

#[test]
fn two_paths_20ms_and_80ms_need_no_spurious_retransmits() {
    // Bonding: the phone alternates DATA between a 20 ms and an 80 ms path
    // (±5 ms each), 5 % loss each way. Every packet on the slow path
    // arrives about 60 ms after the gap it leaves on the fast one.
    for (sc, o) in check_reordering(0x5EED_0016, two_path) {
        assert!(o.second_sent > o.up_sent / 3, "half the DATA on path B");
        assert!(o.second_dropped > 0);
        let w = o.final_reorder_window_us;
        assert!((70_000..=110_000).contains(&w), "window {w} us");
        // Release waits latency + the fast path.
        assert!(o.min_data_owd_us <= sc.up.min_delay_us() + 500);
    }
}

#[test]
fn phone_clock_drift_is_followed() {
    let mut sc = Scenario::baseline("drift+100ppm", 0x5EED_0006);
    sc.duration_us = 40_000_000;
    sc.phone_drift_ppm = 100;
    let o = run(sc.clone());
    println!("{}", o.summary(sc.name));
    check_invariants(&o, MAX_LATENESS_US);
    assert_eq!(o.released.len(), o.sent.len());
    // The phone clock gains 4 ms over 40 s. The playout clock follows the
    // drift, so the time from capture to release stays within a few ms of
    // latency + fastest path (it may lag the drift by about one window,
    // 1 ms).
    check_constant_latency(&o, sc.config.latency_us, 3_000);
    // The drift does not add to the jitter error (see strict).
    check_clock_sync(&o, 5_000);
}

/// Both ends' estimate of the other's clock (SWIRL-101) is within its
/// uncertainty and within `max_error_us` of the truth at the end of the
/// run (the sim links are symmetric on average, so only jitter is left).
fn check_clock_sync(o: &Outcome, max_error_us: u64) {
    for (side, sync) in [("server", o.server_sync), ("phone", o.phone_sync)] {
        let (error, uncertainty) = sync.unwrap_or_else(|| panic!("{side}: not synced"));
        println!("{side} clock sync: error {error} µs, uncertainty {uncertainty} µs");
        assert!(
            error.unsigned_abs() <= uncertainty,
            "{side}: {error} > {uncertainty}"
        );
        assert!(error.unsigned_abs() <= max_error_us, "{side}: {error} µs");
    }
}

#[test]
fn same_seed_same_result() {
    let mut a = Scenario::baseline("determinism", 0x5EED_0007);
    a.duration_us = 8_000_000;
    a.up.duplicate = 0.05;
    a.up.reorder = 0.05;
    a.up.reorder_extra_us = 50_000;
    let first = run(a.clone());
    let second = run(a.clone());
    assert_eq!(first, second);
    let mut b = a.clone();
    b.seed ^= 1;
    let other = run(b);
    assert_ne!(first.sender, other.sender, "the seed matters");
}

/// Retransmits per `DATA` packet lost (dropped by the link, retransmits
/// included) must stay below this. Every loss needs one retransmit; the
/// rest is a NACK repeat firing while the retransmit is still in flight
/// (jitter beyond the retry interval) and a tail probe at the end of the
/// stream.
/// Measured: 1.00 on the 1 ms link and 1.04 on the 50 ms link (1.02 since
/// the retry follows the measured repair RTO, SWIRL-96). With the old
/// one-RTO tail probe the 1 ms link gave 7.7 (25 887 tail probes in 60 s;
/// 24 819 on a clean 1 ms link).
const MAX_RETRANSMITS_PER_LOSS: f64 = 1.5;

fn check_overhead(sc: Scenario) {
    let o = run(sc.clone());
    println!("{}", o.summary(sc.name));
    check_invariants(&o, MAX_LATENESS_US);
    assert_eq!(o.released.len(), o.sent.len(), "every frame released");
    assert!(o.lost_events.is_empty() && o.late_events.is_empty());
    assert!(o.up_data_dropped > o.up_sent / 25, "about 5 % dropped");
    let r = &o.sender.retransmit;
    assert!(r.retransmitted >= o.up_data_dropped, "every loss repaired");
    assert!(
        o.retransmit_ratio() <= MAX_RETRANSMITS_PER_LOSS,
        "{} retransmits for {} lost DATA packets ({:.2} per loss)",
        r.retransmitted,
        o.up_data_dropped,
        o.retransmit_ratio()
    );
    assert!(r.tail_probes <= 2, "tail probes only when the stream stops");
}

#[test]
fn duplicate_overhead_5pct_loss_1ms_rtt() {
    // Localhost-like: 0.5 ms each way, ±0.2 ms jitter. RTO ~1.5 ms, far
    // below the 100 ms ACK interval.
    let mut sc = Scenario::baseline("overhead-1ms", 0x5EED_0010);
    sc.up = LinkSpec::new(500, 200, 0.05);
    sc.down = LinkSpec::new(500, 200, 0.05);
    check_overhead(sc);
}

#[test]
fn duplicate_overhead_5pct_loss_50ms_rtt() {
    // The baseline link: 25 ms each way, ±20 ms jitter.
    check_overhead(Scenario::baseline("overhead-50ms", 0x5EED_0011));
}

#[test]
fn clean_links_60s_almost_no_retransmits() {
    for (name, one_way, jitter) in [("clean-1ms", 500, 200), ("clean-50ms", 25_000, 5_000)] {
        let mut sc = Scenario::baseline(name, 0x5EED_0012);
        sc.up = LinkSpec::new(one_way, jitter, 0.0);
        sc.down = LinkSpec::new(one_way, jitter, 0.0);
        let o = run(sc.clone());
        println!("{}", o.summary(sc.name));
        check_invariants(&o, MAX_LATENESS_US);
        assert_eq!(o.released.len(), o.sent.len());
        assert_eq!(o.receiver.gaps.nack_packets, 0);
        // At most a tail probe or two at the very end: 60 s of 60 fps
        // video and audio are about 47 000 packets.
        assert!(
            o.sender.retransmit.retransmitted <= 2,
            "{}",
            o.sender.retransmit.retransmitted
        );
    }
}

/// Packets of the first video frame (the keyframe) and its release.
fn first_keyframe(o: &Outcome) -> (u32, bool) {
    let key = o
        .sent
        .iter()
        .find(|f| f.frame_type == protocol::FrameType::VideoKey)
        .unwrap();
    let released = o.released.iter().any(|r| r.frame_seq == key.frame_seq);
    let frags = key.len.div_ceil(protocol::MAX_FRAGMENT_PAYLOAD) as u32;
    (frags, released)
}

#[test]
fn lost_first_data_packets_still_deliver_the_first_keyframe() {
    // The first 80 DATA packets never reach the link: the whole first
    // keyframe (50..76 fragments), the first audio frame and the start of
    // the next video frame. The receiver learns first_seq from LINK_HELLO
    // and NACKs them.
    let mut sc = Scenario::baseline("drop-first-80", 0x5EED_0013);
    sc.duration_us = 10_000_000;
    sc.drop_first_data = 80;
    let o = run(sc.clone());
    println!("{}", o.summary(sc.name));
    check_invariants(&o, MAX_LATENESS_US);
    let (frags, released) = first_keyframe(&o);
    assert!(frags < 80, "the drop covers the whole keyframe ({frags})");
    assert!(released, "first keyframe delivered");
    assert_eq!(o.released.len(), o.sent.len(), "every frame released");
    assert_eq!(o.keyframe_events, 0);
    assert_eq!(o.forced_data_drops, 80);
}

#[test]
fn late_hello_still_recovers_the_lost_start() {
    // The first LINK_HELLO is lost too, so the receiver learns first_seq
    // from the resend 50 ms later, after the first DATA (before its first
    // ACK).
    let mut sc = Scenario::baseline("late-hello", 0x5EED_0014);
    sc.duration_us = 10_000_000;
    sc.up = LinkSpec::new(25_000, 5_000, 0.0);
    sc.down = LinkSpec::new(25_000, 5_000, 0.0);
    sc.drop_first_hellos = 1;
    sc.drop_first_data = 80;
    let o = run(sc.clone());
    println!("{}", o.summary(sc.name));
    check_invariants(&o, MAX_LATENESS_US);
    assert!(o.hellos_received >= 1);
    assert!(first_keyframe(&o).1, "first keyframe delivered");
    assert_eq!(o.released.len(), o.sent.len());
}

#[test]
fn without_hello_a_lost_start_is_gone() {
    // The fallback (no LINK_HELLO): tracking starts at the first packet
    // that arrives, so the dropped first keyframe is lost; the rest of the
    // stream still arrives.
    let mut sc = Scenario::baseline("no-hello", 0x5EED_0015);
    sc.duration_us = 10_000_000;
    sc.up = LinkSpec::new(25_000, 5_000, 0.0);
    sc.down = LinkSpec::new(25_000, 5_000, 0.0);
    sc.hello = false;
    sc.drop_first_data = 80;
    let o = run(sc.clone());
    println!("{}", o.summary(sc.name));
    check_invariants(&o, MAX_LATENESS_US);
    assert!(!first_keyframe(&o).1, "first keyframe lost");
    assert!(o.delivered() > 0.99, "{}", o.delivered());
}

#[test]
fn clean_link_needs_no_retransmits() {
    let mut sc = Scenario::baseline("clean", 0x5EED_0008);
    sc.duration_us = 5_000_000;
    sc.up = LinkSpec::new(25_000, 0, 0.0);
    sc.down = LinkSpec::new(25_000, 0, 0.0);
    let o = run(sc.clone());
    println!("{}", o.summary(sc.name));
    check_invariants(&o, 0);
    assert_eq!(o.released.len(), o.sent.len());
    assert_eq!(o.receiver.gaps.nack_packets, 0);
    // The only resend is the tail-loss probe after the stream stops (the
    // last packets are not ACKed yet when media ends).
    assert_eq!(
        o.sender.retransmit.retransmitted,
        o.sender.retransmit.tail_probes
    );
    assert!(o.sender.retransmit.tail_probes <= 1);
    // ACKs keep the retransmit buffer small.
    assert!(o.sender.retransmit.acked > 0);
    assert_eq!(o.min_data_owd_us, 25_000);
    check_constant_latency(&o, sc.config.latency_us, 0);
}

/// Frames by capture time in one phase of a squeeze run.
#[derive(Debug, Default)]
struct Phase {
    sent: usize,
    released: usize,
    late: usize,
    lost: usize,
    /// Capture → release of the released frames, µs.
    median_us: u64,
    max_us: u64,
}

/// `o`'s frames captured in `[from_us, to_us)`.
fn phase(o: &Outcome, from_us: u64, to_us: u64) -> Phase {
    use std::collections::{HashMap, HashSet};
    let late: HashSet<u32> = o.late_events.iter().copied().collect();
    let released: HashMap<u32, u64> = o
        .released
        .iter()
        .map(|r| (r.frame_seq, r.at_sim_us))
        .collect();
    let mut p = Phase::default();
    let mut waited = Vec::new();
    for s in o
        .sent
        .iter()
        .filter(|s| (from_us..to_us).contains(&s.capture_sim_us))
    {
        p.sent += 1;
        match released.get(&s.frame_seq) {
            Some(&at) => {
                p.released += 1;
                waited.push(at - s.capture_sim_us);
            }
            None if late.contains(&s.frame_seq) => p.late += 1,
            None => p.lost += 1,
        }
    }
    waited.sort_unstable();
    p.median_us = waited.get(waited.len() / 2).copied().unwrap_or(0);
    p.max_us = waited.last().copied().unwrap_or(0);
    p
}

/// SWIRL-189: the uplink queues `extra_us` for 120 s (sent in 60–180 s)
/// on a 2 s budget, then clears. Prints the frames per phase (run with
/// `--nocapture`); `p.median_us` is the capture → release time.
fn squeeze_run(extra_us: u64, loss: f64, seed: u64) -> (Outcome, [Phase; 5]) {
    const S: u64 = 1_000_000;
    let mut sc = Scenario::baseline("squeeze", seed);
    sc.duration_us = 300 * S;
    sc.video_bps = 1_000_000;
    sc.video_fps = 30;
    sc.gop_frames = 60;
    sc.up = LinkSpec::new(25_000, 20_000, loss);
    sc.down = LinkSpec::new(25_000, 20_000, loss);
    sc.up.delay_spikes.push((60 * S, 180 * S, extra_us));
    let o = run(sc);
    check_invariants(&o, MAX_LATENESS_US);
    let phases = [
        phase(&o, 10 * S, 60 * S),
        phase(&o, 60 * S, 180 * S),
        phase(&o, 180 * S, 200 * S),
        phase(&o, 200 * S, 280 * S),
        phase(&o, 280 * S, 300 * S),
    ];
    for (name, p) in [
        "before",
        "during",
        "0-20 s after",
        "20-100 s after",
        "100-120 s after",
    ]
    .iter()
    .zip(&phases)
    {
        println!(
            "queue {} ms, loss {loss}: {name:>15}: {p:?}",
            extra_us / 1_000
        );
    }
    println!(
        "queue {} ms, loss {loss}: final offset {} µs (fastest path {} µs)",
        extra_us / 1_000,
        o.final_offset_sim_us,
        o.min_data_owd_us
    );
    (o, phases)
}

/// SWIRL-189: a queue on the uplink is not followed as clock drift. With a
/// queue below the budget (1.5 s of 2 s) every frame is released, and the
/// latency after the queue is the latency before it, at once. With a queue
/// above the budget (2.5 s) the frames sent during it are late either way;
/// right after it the clock is where it was.
#[test]
fn uplink_queue_does_not_move_the_playout_offset() {
    let runs = std::thread::scope(|s| {
        let below = s.spawn(|| squeeze_run(1_500_000, 0.0, 0x5EED_0189));
        let above = s.spawn(|| squeeze_run(2_500_000, 0.0, 0x5EED_0189));
        let lossy = s.spawn(|| squeeze_run(1_500_000, 0.01, 0x5EED_0189));
        [below, above, lossy].map(|h| h.join().unwrap())
    });
    let [(below_o, below), (_, above), (_, lossy)] = runs;

    // Below the budget, no loss: everything is released; the frames sent
    // during the queue wait the same time as the others (the queue eats
    // into the budget, the release time does not move).
    assert_eq!(below_o.released.len(), below_o.sent.len());
    let before = below[0].median_us;
    for p in &below {
        assert!(p.median_us.abs_diff(before) <= 1_000, "{p:?} vs {before}");
        assert!(p.max_us.abs_diff(before) <= 2_000, "{p:?} vs {before}");
    }
    assert!(
        below_o
            .final_offset_sim_us
            .abs_diff(below_o.min_data_owd_us as i64)
            <= 1_000
    );

    // Above the budget: frames sent during the queue are late; before and
    // from 20 s after it everything is released at the latency of before.
    assert_eq!(above[0].released, above[0].sent);
    assert!(above[1].released * 100 < above[1].sent, "{:?}", above[1]);
    for p in &above[3..] {
        assert_eq!(p.released, p.sent, "{p:?}");
        assert!(p.median_us.abs_diff(above[0].median_us) <= 1_000, "{p:?}");
    }

    // 1 % loss: a repair needs a second trip through the queue (3 s), so
    // frames with a lost packet are lost during the queue; after it,
    // retransmits repair everything again.
    assert!(lossy[1].lost > 0, "{:?}", lossy[1]);
    for p in &lossy[3..] {
        assert_eq!(p.released, p.sent, "{p:?}");
        assert!(p.median_us.abs_diff(lossy[0].median_us) <= 1_000, "{p:?}");
    }
}
