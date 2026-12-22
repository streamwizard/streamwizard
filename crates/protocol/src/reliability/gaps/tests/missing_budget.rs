// SPDX-License-Identifier: MIT
//! SWIRL-453: new missing seqs draw from a budget, so a peer cannot make
//! every packet O(`max_tracked_seqs`) work.
use super::*;

/// Jumps of 32767 and 32768 in turn: each one fits the window (or resets
/// it), so without the budget every packet would materialise ~32k seqs.
#[test]
fn alternating_near_window_jumps_stay_within_the_budget() {
    let mut g = tracker();
    let cap = g.max_tracked;
    let (mut seq, mut now) = (0u32, 0u64);
    on(&mut g, seq, 0, 0, now);
    for i in 0..1000u32 {
        seq = seq.wrapping_add(if i % 2 == 0 { 32_767 } else { 32_768 });
        now += 1_000; // 1000 packets in 1 s
        on(&mut g, seq, 0, 0, now);
        assert!(g.missing_count() as u64 <= cap);
    }
    let s = g.stats();
    let allowed = cap + MISSING_BUDGET_PER_S * now / 1_000_000;
    assert!(s.missing <= allowed, "{} > {allowed}", s.missing);
    assert!(s.resets >= 990, "resets: {}", s.resets);
    assert!(g.slots.len() as u64 <= cap);
}

/// A real gap within the budget is tracked and NACKed as before.
#[test]
fn a_gap_within_the_budget_is_nacked() {
    let mut g = tracker();
    on(&mut g, 0, 0, 0, 0);
    on(&mut g, 5_001, 0, 0, 1_000); // 1..=5000 missing
    assert_eq!(g.stats().resets, 0);
    assert_eq!(g.missing_count(), 5_000);
    let n = seqs(&g.poll(11_000, &rtt(), deadline));
    assert_eq!(n, (1..=5_000).collect::<Vec<u32>>());
}

/// A gap inside the window but over what is left of the budget resets;
/// the budget refills with time.
#[test]
fn the_budget_refills() {
    let mut g = tracker();
    on(&mut g, 0, 0, 0, 0);
    on(&mut g, 30_001, 0, 0, 1_000); // 1..=30000 missing
    assert_eq!(g.stats().resets, 0);
    // The sender gives them up: the window is empty again, ~2.8k tokens.
    g.on_gone(&Nack {
        ranges: vec![SeqRange {
            start: 1,
            count: 30_000,
        }],
    });
    assert_eq!(g.next_expected(), Some(30_002));
    // A 5000-seq gap fits the window but not the budget.
    on(&mut g, 35_002, 0, 0, 2_000);
    assert_eq!(g.stats().resets, 1);
    assert_eq!(g.missing_count(), 0);
    // 4 s later the bucket is full again.
    on(&mut g, 65_003, 0, 0, 4_002_000);
    assert_eq!(g.stats().resets, 1);
    assert_eq!(g.missing_count(), 30_000);
}

/// Review of SWIRL-453: ~32k long-lived missing seqs (no deadline yet)
/// and a packet that fills one of them each time; every fill wakes the
/// NACK scan. The scans must not visit all of them per packet.
#[test]
fn nack_scans_are_bounded_per_packet() {
    let mut g = tracker();
    let n = 32_000u32;
    on(&mut g, 0, 0, 0, 0);
    on(&mut g, n + 1, 0, 0, 0);
    assert_eq!(g.missing_count(), n as usize);
    g.poll(0, &rtt(), |_| None);
    let start = std::time::Instant::now();
    let before = g.scanned;
    let (packets, step_us) = (1_000u64, 100u64); // 1000 packets in 100 ms
    for i in 1..=packets {
        let now = i * step_us;
        on(&mut g, 2 * i as u32, 0, 0, now); // after a missing seq: a wake
        g.poll(now, &rtt(), |_| None);
    }
    let scanned = g.scanned - before;
    eprintln!(
        "{packets} packets: {scanned} missing seqs scanned in {:?}",
        start.elapsed()
    );
    let elapsed_us = packets * step_us;
    let bound =
        u64::from(n) + packets * SCAN_FREE_VISITS + elapsed_us * 1_000 / SCAN_NS_PER_MISSING;
    assert!(scanned <= bound, "{scanned} > {bound}");
}
