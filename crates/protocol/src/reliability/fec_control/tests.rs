use super::*;

const W: u64 = 10_000;

/// 1 s of packets every 1 ms from `t0`/`seq0`, losing one in `every`
/// (0: none). Returns the next `(t, seq)`.
fn feed(c: &mut FecControl, t0: u64, seq0: u32, every: u32, congested: bool) -> (u64, u32) {
    let (mut t, mut seq) = (t0, seq0);
    for i in 0..1000u32 {
        if every == 0 || i % every != 0 {
            c.on_data(t, 0, seq, u64::from(seq), congested);
        }
        t += 1_000;
        seq += 1;
    }
    (t, seq)
}

#[test]
fn round_rule() {
    // 2 s budget, 50 ms RTT: plenty of rounds.
    assert!(!few_rounds(2_000_000, 50_000, W));
    // 0.8 s budget, 300 ms RTT: not enough.
    assert!(few_rounds(800_000, 300_000, W));
    // Boundary at 2 s with a 10 ms window: (2 s - 6 W) / 5.5 = ~353 ms.
    assert!(!few_rounds(2_000_000, 345_000, W));
    assert!(few_rounds(2_000_000, 360_000, W));
}

#[test]
fn stays_off_with_enough_rounds() {
    let mut c = FecControl::default();
    let (t, _) = feed(&mut c, 0, 0, 20, false); // 5 % loss
    assert!(c.loss() > 0.04);
    assert_eq!(c.update(t, 2_000_000, 50_000, W), None);
    assert_eq!(c.pct(), 0);
}

#[test]
fn turns_on_with_parity_from_loss() {
    // 1 %: 1 s is not sure yet (bound 0.06 %), 5 s is (0.58 %).
    let mut c = FecControl::default();
    let (mut t, mut seq) = feed(&mut c, 0, 0, 100, false);
    assert_eq!(c.update(t, 800_000, 300_000, W), None);
    for _ in 0..4 {
        (t, seq) = feed(&mut c, t, seq, 100, false);
    }
    assert_eq!(c.update(t, 800_000, 300_000, W), Some(10));
    let mut c = FecControl::default();
    let (t, _) = feed(&mut c, 0, 0, 20, false); // 5 %
    assert_eq!(c.update(t, 800_000, 300_000, W), Some(30));
    // No loss: off.
    let mut c = FecControl::default();
    let (t, _) = feed(&mut c, 0, 0, 0, false);
    assert_eq!(c.update(t, 800_000, 300_000, W), None);
}

#[test]
fn reordered_originals_are_not_loss() {
    let mut c = FecControl::default();
    let mut t = 0;
    for s in (0..1000u32).step_by(2) {
        // s + 1 first, then s (sealed before it).
        c.on_data(t, 0, s + 1, u64::from(s) + 1, false);
        c.on_data(t + 10, 0, s, u64::from(s), false);
        t += 2_000;
    }
    assert_eq!(c.loss(), 0.0);
    assert_eq!(c.update(t, 800_000, 300_000, W), None);
}

#[test]
fn loss_inside_an_arrival_gap_does_not_count() {
    let mut c = FecControl::default();
    let (t, seq) = feed(&mut c, 0, 0, 0, false);
    // 500 ms without packets, 300 seqs lost in it.
    let (t, _) = feed(&mut c, t + 500_000, seq + 300, 0, false);
    assert_eq!(c.loss(), 0.0);
    assert_eq!(c.update(t, 800_000, 300_000, W), None);
}

#[test]
fn congested_loss_does_not_count() {
    let mut c = FecControl::default();
    let (t, _) = feed(&mut c, 0, 0, 20, true);
    assert_eq!(c.loss(), 0.0);
    assert_eq!(c.update(t, 800_000, 300_000, W), None);
}

#[test]
fn off_only_after_five_seconds_below() {
    let mut c = FecControl::default();
    let (t, seq) = feed(&mut c, 0, 0, 50, false); // 2 %
    assert_eq!(c.update(t + GAP_HOLD_US, 800_000, 300_000, W), Some(10));
    // Clean from here: the loss leaves the 5 s window, then 5 s hold.
    let (mut t, mut seq) = (t, seq);
    let mut off_at = None;
    for _ in 0..10 {
        (t, seq) = feed(&mut c, t, seq, 0, false);
        if let Some(p) = c.update(t, 800_000, 300_000, W) {
            assert_eq!(p, 0);
            off_at = Some(t);
            break;
        }
        assert_eq!(c.pct(), 10);
    }
    // 1 s of 2 % loss, diluted in the 5 s window, is below 0.5 % from the
    // check at 4 s; off 5 s later.
    assert_eq!(off_at, Some(9_000_000));
}

#[test]
fn parity_rounding() {
    assert_eq!(parity_pct(0.005), 10);
    assert_eq!(parity_pct(0.02), 10);
    assert_eq!(parity_pct(0.03), 20);
    assert_eq!(parity_pct(0.05), 30);
    assert_eq!(parity_pct(0.06), 35);
    assert_eq!(parity_pct(0.5), 40);
    assert_eq!(parity_pct(1.0), 40);
}

#[test]
fn a_huge_seq_jump_is_a_reset_not_loss() {
    let mut c = FecControl::default();
    let (t, seq) = feed(&mut c, 0, 0, 0, false);
    let jump = seq.wrapping_add(1 << 30);
    c.on_data(t, 0, jump, u64::from(seq) + 1, false);
    let (t, _) = feed(&mut c, t + 1_000, jump.wrapping_add(1), 0, false);
    assert_eq!(c.loss(), 0.0);
    assert_eq!(c.update(t, 800_000, 300_000, W), None);
}

/// Mixed versions (SWIRL-281 review): a session that never turned FEC on
/// sends FEEDBACK without the field, byte-identical to before; once on,
/// the field is in every FEEDBACK, 0 included.
#[test]
fn feedback_field_only_once_fec_was_on() {
    let mut c = FecControl::default();
    assert_eq!(c.feedback_field(), None);
    let (t, seq) = feed(&mut c, 0, 0, 0, false);
    c.update(t, 800_000, 300_000, W);
    assert_eq!(c.feedback_field(), None);
    let (t, seq) = feed(&mut c, t, seq, 50, false);
    // The last gaps count after their hold.
    assert_eq!(c.update(t + GAP_HOLD_US, 800_000, 300_000, W), Some(10));
    assert_eq!(c.feedback_field(), Some(10));
    let mut t = t;
    let mut seq = seq;
    while c.pct() > 0 {
        (t, seq) = feed(&mut c, t, seq, 0, false);
        c.update(t, 800_000, 300_000, W);
    }
    assert_eq!(c.feedback_field(), Some(0));
}

/// One loss right at the start never turns FEC on (SWIRL-281's 2 s /
/// 100-seq try did).
#[test]
fn one_early_loss_never_turns_on() {
    let mut c = FecControl::default();
    c.on_data(0, 0, 0, 0, false);
    c.on_data(1_000, 0, 2, 2, false);
    let mut t = 1_000;
    for seq in 3..3000u32 {
        t += 1_000;
        c.on_data(t, 0, seq, u64::from(seq), false);
        assert_eq!(c.update(t, 800_000, 300_000, W), None, "at {t}");
    }
}

/// Uniform loss `rate` at 1300 seqs/s for 60 s, updated every 10 ms; the
/// highest parity the rule chose.
fn background(rate: f64, seed: u64) -> u8 {
    let mut c = FecControl::default();
    let mut x = seed | 1;
    let mut max = 0;
    for seq in 0..78_000u32 {
        // xorshift64
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        let t = u64::from(seq) * 1_000_000 / 1300;
        if (x >> 11) as f64 / (1u64 << 53) as f64 >= rate {
            c.on_data(t, 0, seq, u64::from(seq), false);
        }
        if seq % 13 == 0 {
            c.update(t, 800_000, 300_000, W);
            max = max.max(c.pct());
        }
    }
    max
}

#[test]
fn background_loss_below_the_bar_never_turns_on() {
    for rate in [0.003, 0.004] {
        for seed in [1, 0x5EED_0322, 0xDEAD_BEEF, 42] {
            assert_eq!(background(rate, seed), 0, "{rate} seed {seed:#x}");
        }
    }
    // The generator does lose: 5 % turns it on.
    assert!(background(0.05, 1) > 0);
}

#[test]
fn turns_on_within_half_a_second_of_onset() {
    let mut c = FecControl::default();
    let mut t = 0;
    for seq in 0..10_000u32 {
        // 4 s clean, then 5 %.
        if t < 4_000_000 || seq % 20 != 0 {
            c.on_data(t, 0, seq, u64::from(seq), false);
        }
        if c.update(t, 800_000, 300_000, W).is_some() {
            break;
        }
        t += 1_000;
    }
    assert!(c.pct() > 0);
    assert!(t < 4_500_000, "on at {t}");
}

/// A 99 ms stall (below [`ARRIVAL_GAP_US`]) at 1300 seqs/s: one gap of
/// 128 seqs is one episode, not 127 independent losses (review of
/// SWIRL-321).
#[test]
fn one_burst_does_not_turn_on() {
    let mut c = FecControl::default();
    let (t, seq) = feed(&mut c, 0, 0, 0, false);
    // feed() returns 1 ms after its last packet: a 99 ms silence.
    c.on_data(t + 98_000, 0, seq + 128, u64::from(seq) + 128, false);
    let (t, _) = feed(&mut c, t + 100_000, seq + 129, 0, false);
    assert!(c.loss() > 0.04, "{}", c.loss());
    assert_eq!(c.update(t, 800_000, 300_000, W), None);
}

/// The running totals equal a recount after gaps, bursts, late originals
/// (capped and not) and both windows sliding.
#[test]
fn running_totals_match_a_recount() {
    let mut c = FecControl::default();
    let (mut t, mut seq) = (0u64, 0u32);
    let mut x = 7u64;
    for i in 0..20_000u32 {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        let skip = match x % 100 {
            0..=2 => 1,
            3 => 20,
            _ => 0,
        };
        seq += 1 + skip;
        t += 1_000;
        c.on_data(t, 0, seq, u64::from(seq), false);
        if skip > 0 && x.is_multiple_of(3) {
            // Some of the gap arrives late: first and last missing seq.
            c.on_data(t + 10, 0, seq - skip, u64::from(seq - skip), false);
            c.on_data(t + 20, 0, seq - 1, u64::from(seq - 1), false);
        }
        if i.is_multiple_of(7) {
            c.update(t, 800_000, 300_000, W);
            assert_eq!(c.recount(t), (c.long, c.short), "at {t}");
        }
    }
    assert!(c.long.lost > c.long.capped && c.long.capped > 0);
}

/// The sender stops using a dropped link this long after the drop: its
/// 300 ms link timeout after the last round trip, at 300 ms RTT.
const GIVE_UP_US: u64 = 600_000;

/// The link that delivers a seq the sender meant for `link` at `t`: link 1
/// delivers nothing in the `drops` (`[from, to)`), and the sender moves its
/// seqs to link 0 [`GIVE_UP_US`] into a drop (`None`: lost).
fn route(link: u8, t: u64, drops: &[(u64, u64)]) -> Option<u8> {
    match drops.iter().find(|d| (d.0..d.1).contains(&t)) {
        Some(d) if link == 1 => (t >= d.0 + GIVE_UP_US).then_some(0),
        _ => Some(link),
    }
}

/// 2 links, one seq per ms alternating between them, link 1 dropped in
/// the `drops` (see [`route`]). Updates every 10 ms; returns the highest
/// pct and the end time.
fn bond(c: &mut FecControl, drops: &[(u64, u64)], end: u64) -> (u8, u64) {
    let mut max = 0;
    let mut t = 0;
    let mut seq = 0u32;
    while t < end {
        if let Some(link) = route((seq % 2) as u8, t, drops) {
            c.on_data(t, link, seq, u64::from(seq), false);
        }
        if t.is_multiple_of(10_000) {
            c.update(t, 800_000, 300_000, W);
            max = max.max(c.pct());
        }
        t += 1_000;
        seq += 1;
    }
    (max, t)
}

#[test]
fn link_drop_on_a_bond_is_not_loss() {
    for drop_us in [500_000, 3_000_000] {
        let mut c = FecControl::default();
        let (max, t) = bond(&mut c, &[(1_000_000, 1_000_000 + drop_us)], 6_000_000);
        assert_eq!(max, 0, "{drop_us} µs drop");
        c.update(t, 800_000, 300_000, W);
        assert_eq!(c.loss(), 0.0, "{drop_us} µs drop");
    }
}

#[test]
fn a_second_drop_300ms_after_the_first_is_not_loss() {
    let mut c = FecControl::default();
    let drops = [(1_000_000, 1_500_000), (1_800_000, 2_300_000)];
    let (max, t) = bond(&mut c, &drops, 4_000_000);
    assert_eq!(max, 0);
    c.update(t, 800_000, 300_000, W);
    assert_eq!(c.loss(), 0.0);
}

#[test]
fn real_loss_on_a_bond_counts_after_the_hold() {
    let mut c = FecControl::default();
    let (_, t0) = bond(&mut c, &[], 1_000_000);
    let seq = (t0 / 1_000) as u32;
    // `seq` lost; both links keep delivering.
    c.on_data(t0, 1, seq + 1, u64::from(seq) + 1, false);
    let (mut t, mut s) = (t0 + 1_000, seq + 2);
    while t <= t0 + GAP_HOLD_US {
        assert_eq!(c.loss(), 0.0, "held at {t}");
        c.on_data(t, (s % 2) as u8, s, u64::from(s), false);
        t += 1_000;
        s += 1;
    }
    assert!(c.loss() > 0.0);
}

#[test]
fn late_original_in_the_hold_cancels_its_seq() {
    let mut c = FecControl::default();
    c.on_data(0, 0, 0, 0, false);
    c.on_data(1_000, 1, 3, 3, false); // 1 and 2 missing
    c.on_data(50_000, 0, 1, 1, false); // 1 was only late
    for (t, seq) in (51_000..400_000).step_by(1_000).zip(4u32..) {
        c.on_data(t, (seq % 2) as u8, seq, u64::from(seq), false);
    }
    // One lost of the gap's 3, not two (nor a -1 for the late one).
    assert_eq!((c.long.lost, c.long.capped), (1, 1));
}

/// One seq per ms on link `link_of(t)`, 3 % loss from 1 s; with `copies`
/// every seq also arrives as a copy on the other link. How long after the
/// onset FEC turned on (updates every 10 ms).
fn onset_to_on(link_of: impl Fn(u64) -> u8, copies: bool) -> Option<u64> {
    let mut c = FecControl::default();
    for t in (0..4_000_000u64).step_by(1_000) {
        let seq = (t / 1_000) as u32;
        let link = link_of(t);
        if t < 1_000_000 || !seq.is_multiple_of(33) {
            c.on_data(t, link, seq, u64::from(seq), false);
            if copies {
                c.on_link_arrival(t, 1 - link);
            }
        }
        if t.is_multiple_of(10_000) && c.update(t, 800_000, 300_000, W).is_some() {
            return Some(t - 1_000_000);
        }
    }
    None
}

#[test]
fn a_sparse_link_does_not_hide_loss() {
    let single = onset_to_on(|_| 0, false).expect("single link turns on");
    // Link 1 carries one packet per 200 ms.
    let sparse = onset_to_on(|t| u8::from(t.is_multiple_of(200_000)), false);
    assert!(
        sparse.is_some_and(|s| s <= single + 20_000),
        "{sparse:?} vs {single}"
    );
}

#[test]
fn a_copies_only_link_does_not_hide_loss() {
    let single = onset_to_on(|_| 0, false).expect("single link turns on");
    // Link 1 wins the race (the original) in 250 ms runs every 400 ms (a
    // steady run, then a pause); the rest of the time it carries only the
    // copies.
    let bursty = onset_to_on(|t| u8::from(t % 400_000 < 250_000), true);
    assert!(
        bursty.is_some_and(|s| s <= single + 20_000),
        "{bursty:?} vs {single}"
    );
}

#[test]
fn a_bursty_link_does_not_hide_loss() {
    let single = onset_to_on(|_| 0, false).expect("single link turns on");
    // Link 1: 5 packets every 200 ms, and 20 packets every 1 s.
    for (burst, every) in [(5_000, 200_000), (20_000, 1_000_000)] {
        let on = onset_to_on(|t| u8::from(t % every < burst), false);
        assert!(
            on.is_some_and(|s| s <= single + 20_000),
            "{burst}/{every}: {on:?} vs {single}"
        );
    }
}

/// SWIRL-328: link 1 is parked at the onset (from 1 s every seq goes on
/// link 0): its silence hides the loss for at most [`DROP_LOOKBACK_US`],
/// not the 5 s loss window.
#[test]
fn a_parked_link_hides_loss_at_most_the_lookback() {
    let single = onset_to_on(|_| 0, false).expect("single link turns on");
    let parked = onset_to_on(|t| u8::from(t < 1_000_000 && t % 2_000 == 0), false);
    assert!(
        parked.is_some_and(|p| p <= single + DROP_LOOKBACK_US + 20_000),
        "{parked:?} vs {single}"
    );
}

#[test]
fn a_dropped_gap_keeps_its_delivered_seqs() {
    let mut c = FecControl::default();
    let (_, t) = bond(&mut c, &[(1_000_000, 1_500_000)], 2_000_000);
    c.update(t + GAP_HOLD_US, 800_000, 300_000, W);
    // 2 s of seqs, one per ms, 250 lost in the drop: those are not lost,
    // the 1750 delivered still count as expected.
    assert_eq!(c.long.lost, 0);
    assert!(c.long.expected >= 1_740, "{}", c.long.expected);
}

/// Each 30 fps frame (8 packets over 8 ms) goes to one link, in turn, so
/// each link sees a frame every ~67 ms: a link drop is still not loss.
#[test]
fn frame_per_link_drop_is_not_loss() {
    for drop_us in [500_000, 3_000_000] {
        let mut c = FecControl::default();
        let (from, to) = (1_000_000, 1_000_000 + drop_us);
        let mut seq = 0u32;
        let mut max = 0;
        for frame in 0..(6_000_000 / 33_333) {
            let start = frame * 33_333;
            let link = (frame % 2) as u8;
            for i in 0..8 {
                let t = start + i * 1_000;
                if let Some(link) = route(link, t, &[(from, to)]) {
                    c.on_data(t, link, seq, u64::from(seq), false);
                }
                seq += 1;
            }
            c.update(start + 8_000, 800_000, 300_000, W);
            max = max.max(c.pct());
        }
        assert_eq!(max, 0, "{drop_us} µs drop");
        assert_eq!(c.loss(), 0.0, "{drop_us} µs drop");
    }
}
