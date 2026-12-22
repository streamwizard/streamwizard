// SPDX-License-Identifier: MIT
use super::*;
use crate::body::Body;

mod first_seq_and_timing;
mod missing_budget;

/// SRTT 50 ms, RTTVAR 25 ms (RTO 150 ms), no minimum RTT yet, so the
/// reorder window is the 10 ms floor.
const RTT: u64 = 50_000;
const RTO: u64 = 150_000;
const WINDOW: u64 = 10_000;
const RETRY: u64 = RTO + WINDOW;

fn rtt() -> RttEstimator {
    RttEstimator::new(RTT)
}

/// The default config (window caps), with the 1 s budget [`deadline`]
/// has (for the path delay of the newest packet).
fn tracker() -> GapTracker {
    let mut g = GapTracker::new(&ReliabilityConfig::default());
    g.set_latency_us(1_000_000);
    g
}

/// `on_packet` with the next transmit counter: arrival order is seal
/// order, so a packet after its NACK counts as a retransmit.
fn on(g: &mut GapTracker, seq: u32, frag_index: u16, capture: u64, now: u64) -> SeqStatus {
    let counter = g.max_counter + 1;
    g.on_packet(seq, frag_index, capture, counter, now)
}

/// Deadline = capture + 1 s.
fn deadline(c: u64) -> Option<u64> {
    Some(c + 1_000_000)
}

fn seqs(nacks: &[Nack]) -> Vec<u32> {
    nacks
        .iter()
        .flat_map(|n| n.ranges.iter())
        .flat_map(|r| (0..u32::from(r.count)).map(move |i| r.start.wrapping_add(i)))
        .collect()
}

#[test]
fn reorder_delay_before_first_nack() {
    let mut g = tracker();
    on(&mut g, 10, 0, 0, 0);
    on(&mut g, 13, 0, 0, 1_000); // 11, 12 missing
    assert_eq!(g.missing_count(), 2);
    assert_eq!(g.next_timeout(), Some(0)); // ACK due
    assert!(g.poll(10_999, &rtt(), deadline).is_empty());
    // 12 arrives late (reordered): no NACK for it.
    assert_eq!(on(&mut g, 12, 0, 0, 5_000), SeqStatus::Recovered);
    let n = g.poll(11_000, &rtt(), deadline);
    assert_eq!(seqs(&n), [11]);
    assert_eq!(g.stats().nack_packets, 1);
}

/// SWIRL-492: packets that come 700 ms after capture in a 1 s budget (a
/// standing queue on the way in): a resend would take as long, so a gap
/// among them is never NACKed, only given up; fresh packets are NACKed
/// again.
#[test]
fn no_nack_whose_repair_cannot_make_the_deadline() {
    let mut g = tracker();
    on(&mut g, 0, 0, 0, 700_000);
    on(&mut g, 2, 0, 0, 700_000);
    for t in (700_000..=1_000_000).step_by(10_000) {
        assert!(g.poll(t, &rtt(), deadline).is_empty(), "at {t}");
    }
    assert_eq!(g.stats().nack_packets, 0);
    assert_eq!(g.stats().given_up, 1);
    // The queue has drained: 10 ms of path again.
    on(&mut g, 3, 0, 1_000_000, 1_010_000);
    on(&mut g, 5, 0, 1_000_000, 1_010_000);
    assert_eq!(seqs(&g.poll(1_020_000, &rtt(), deadline)), [4]);
}

/// A gap judged hopeless behind a stall's backlog is looked at again once
/// fresh packets show the path is short, with no new gap to wake the
/// tracker: it is NACKed while its repair still fits.
#[test]
fn a_hopeless_gap_is_nacked_once_the_path_is_short_again() {
    let mut g = tracker();
    on(&mut g, 0, 0, 0, 700_000);
    on(&mut g, 2, 0, 0, 700_000);
    assert!(g.poll(700_000, &rtt(), deadline).is_empty());
    assert!(g.poll(710_000, &rtt(), deadline).is_empty(), "hopeless");
    // Fresh packets in order: 15 ms of path.
    on(&mut g, 3, 0, 700_000, 715_000);
    on(&mut g, 4, 0, 710_000, 725_000);
    // Seq 1's deadline is 1 s (after-bound seq 2): 730 + 15 ms fits.
    assert_eq!(seqs(&g.poll(730_000, &rtt(), deadline)), [1]);
    assert_eq!(g.stats().given_up, 0);
}

/// A larger latency budget (the backlog after an outage) makes a hopeless
/// gap fit: the next poll NACKs it, not the old give-up time.
#[test]
fn a_hopeless_gap_is_nacked_once_the_budget_grows() {
    let mut g = tracker();
    on(&mut g, 0, 0, 0, 700_000);
    on(&mut g, 2, 0, 0, 700_000);
    assert!(g.poll(710_000, &rtt(), deadline).is_empty(), "hopeless");
    g.set_latency_us(3_000_000);
    let later = |c: u64| Some(c + 3_000_000);
    assert_eq!(seqs(&g.poll(720_000, &rtt(), later)), [1]);
}

/// Two links carrying alternate seqs, 10 ms and 400 ms of path (1 s
/// budget). The newest seq always comes over the fast link (a slow one is
/// overtaken by the fast one after it and only fills a gap), so the path
/// the rule uses is the fast one, and a loss there is NACKed at once.
#[test]
fn a_slow_second_link_does_not_make_a_fast_loss_hopeless() {
    let mut g = tracker();
    let mut arrivals: Vec<(u64, u32, u64)> = (0..60u32)
        .filter(|&k| k != 20)
        .map(|k| {
            let c = u64::from(k) * 10_000;
            let path = if k % 2 == 0 { 10_000 } else { 400_000 };
            (c + path, k, c)
        })
        .collect();
    arrivals.sort();
    let mut first_nack = None;
    let mut next = arrivals.iter().peekable();
    for t in (0..=900_000).step_by(5_000) {
        while let Some(&&(at, k, c)) = next.peek()
            && at <= t
        {
            on(&mut g, k, 0, c, at);
            next.next();
        }
        if first_nack.is_none() && seqs(&g.poll(t, &rtt(), deadline)).contains(&20) {
            first_nack = Some(t);
        }
    }
    // Seen at 230 ms (seq 22), NACKed after the reorder window.
    let at = first_nack.expect("seq 20 is NACKed");
    assert!(at <= 500_000, "first NACK at {at}");
}

#[test]
fn gone_gives_up_only_missing_seqs() {
    let mut g = tracker();
    on(&mut g, 10, 0, 0, 0);
    on(&mut g, 15, 0, 0, 1_000); // 11..=14 missing
    on(&mut g, 13, 0, 0, 2_000);
    let r = |start, count| SeqRange { start, count };
    // Before the window, received (13), overlapping, past the newest seq.
    g.on_gone(&Nack {
        ranges: vec![r(5, 6), r(11, 3), r(12, 3), r(20, 5)],
    });
    assert_eq!(g.missing_count(), 0);
    assert_eq!(g.stats().gone, 3);
    assert_eq!(g.stats().given_up, 3);
    assert_eq!(g.next_expected(), Some(16));
    assert!(g.poll(1_000_000, &rtt(), deadline).is_empty());
    // A seq first seen missing later is not affected by the old notice.
    on(&mut g, 18, 0, 0, 1_000_000);
    assert_eq!(g.missing_count(), 2);
}

#[test]
fn gone_across_the_seq_wrap() {
    let mut g = tracker();
    on(&mut g, u32::MAX - 1, 0, 0, 0);
    on(&mut g, 2, 0, 0, 1_000); // MAX, 0, 1 missing
    assert_eq!(g.missing_count(), 3);
    g.on_gone(&Nack {
        ranges: vec![SeqRange {
            start: u32::MAX,
            count: 3,
        }],
    });
    assert_eq!(g.missing_count(), 0);
    assert_eq!(g.stats().gone, 3);
    assert_eq!(g.next_expected(), Some(3));
}

#[test]
fn retry_and_give_up() {
    let mut g = tracker();
    on(&mut g, 0, 0, 100, 0);
    on(&mut g, 2, 0, 200, 0);
    assert_eq!(seqs(&g.poll(10_000, &rtt(), deadline)), [1]);
    // Retry after RTO + reorder window.
    assert!(g.poll(10_000 + RETRY - 1, &rtt(), deadline).is_empty());
    assert_eq!(seqs(&g.poll(10_000 + RETRY, &rtt(), deadline)), [1]);
    // Deadline of seq 1 is 200 + 1 s (bound from seq 2, the packet
    // after it); give up once now + RTT/2 is past it.
    assert_eq!(g.next_expected(), Some(1));
    let give_up = 1_000_200 - RTT / 2;
    g.poll(give_up, &rtt(), deadline);
    assert_eq!(g.missing_count(), 1);
    assert!(g.poll(give_up + 1, &rtt(), deadline).is_empty());
    assert_eq!(g.missing_count(), 0);
    assert_eq!(g.stats().given_up, 1);
    assert_eq!(g.next_expected(), Some(3));
    // It arrives after all.
    assert_eq!(on(&mut g, 1, 0, 100, give_up + 2), SeqStatus::Old);
}

#[test]
fn the_give_up_bound_is_the_packet_after_the_gap() {
    let gaps = |estimate| {
        let mut g = tracker();
        g.set_deadline_estimate(estimate);
        on(&mut g, 0, 0, 1_000, 0);
        on(&mut g, 5, 0, 9_000, 0); // 1..=4 missing, between 1_000 and 9_000
        on(&mut g, 7, 0, 12_000, 0); // 6 missing, between 9_000 and 12_000
        g
    };
    let mut g = gaps(GapDeadline::AfterGap);
    g.poll(9_000 + 1_000_000 - RTT / 2, &rtt(), deadline);
    assert_eq!(g.missing_count(), 5);
    g.poll(9_000 + 1_000_000 - RTT / 2 + 1, &rtt(), deadline);
    assert_eq!(g.missing_count(), 1);
    assert_eq!(g.next_expected(), Some(6));
    g.poll(12_000 + 1_000_000 - RTT / 2 + 1, &rtt(), deadline);
    assert_eq!(g.missing_count(), 0);
    // Before SWIRL-136: the packet before the gap, 8 ms earlier.
    let mut g = gaps(GapDeadline::BeforeGap);
    g.poll(1_000 + 1_000_000 - RTT / 2 + 1, &rtt(), deadline);
    assert_eq!(g.missing_count(), 1);
    assert_eq!(g.next_expected(), Some(6));
}

#[test]
fn oldest_missing_bounds_follow_the_give_up_bound() {
    let mut g = tracker();
    assert_eq!(g.oldest_missing_bounds(), None);
    on(&mut g, 0, 0, 1_000, 0);
    on(&mut g, 5, 0, 9_000, 0); // 1..=4 missing
    on(&mut g, 7, 0, 12_000, 0); // 6 missing
    assert_eq!(g.oldest_missing_bounds(), Some((1_000, 9_000)));
    // Resends oldest first: 1 and 3 arrive, 2 is the oldest missing and
    // 3 is its tighter late bound.
    on(&mut g, 1, 0, 2_000, 0);
    on(&mut g, 3, 0, 4_000, 0);
    assert_eq!(g.oldest_missing_bounds(), Some((1_000, 4_000)));
    on(&mut g, 2, 0, 3_000, 0);
    on(&mut g, 4, 0, 5_000, 0);
    assert_eq!(g.oldest_missing_bounds(), Some((9_000, 12_000)));
    g.set_deadline_estimate(GapDeadline::BeforeGap);
    assert_eq!(g.oldest_missing_bounds(), Some((9_000, 9_000)));
}

/// A 3 s outage at a 1 s budget (`deadline`): the packets before and
/// after it were captured 3 s apart.
fn after_outage(estimate: GapDeadline) -> GapTracker {
    let mut g = tracker();
    g.set_deadline_estimate(estimate);
    on(&mut g, 0, 0, 0, 0);
    // 1..=299 were sent during the outage, captured 10 ms apart.
    on(&mut g, 300, 0, 3_000_000, 3_000_000);
    g
}

#[test]
fn the_tail_of_a_long_outage_is_nacked_not_given_up() {
    // The early bound says everything is past its deadline: all of it
    // is given up at once and nothing is asked for.
    let mut g = after_outage(GapDeadline::BeforeGap);
    assert!(g.poll(3_000_000, &rtt(), deadline).is_empty());
    assert_eq!(g.stats().given_up, 299);
    assert_eq!(g.next_expected(), Some(301));
    // The bound after the gap keeps the tail: one NACK for all of it,
    // at once (the early bound's last call has passed, so no reorder
    // wait).
    let mut g = after_outage(GapDeadline::AfterGap);
    let n = g.poll(3_000_000, &rtt(), deadline);
    assert_eq!(n.len(), 1);
    assert_eq!(
        n[0].ranges,
        [SeqRange {
            start: 1,
            count: 299
        }]
    );
    assert_eq!(g.stats().given_up, 0);
    assert_eq!(g.next_expected(), Some(1));
}

#[test]
fn the_first_retransmit_gives_up_what_the_sender_no_longer_holds() {
    let mut g = after_outage(GapDeadline::AfterGap);
    g.poll(3_000_000, &rtt(), deadline);
    // The sender held what was captured from 2.03 s on (seqs 203..):
    // the retransmits arrive 50 ms later, oldest first.
    let t = 3_050_000;
    on(&mut g, 203, 0, 2_030_000, t);
    // 1..=202 were captured before 2.03 s, so their deadline has passed
    // too (2.03 s + 1 s - RTT/2 < now): given up without another NACK.
    assert!(g.next_timeout().unwrap() <= t);
    g.poll(t, &rtt(), deadline);
    assert_eq!(g.stats().given_up, 202);
    assert_eq!(g.next_expected(), Some(204));
    assert_eq!(g.missing_count(), 96);
    // The rest arrives, except 250: it keeps its own bound (seq 251,
    // 2.51 s), and is NACKed again.
    for s in 204..300u32 {
        if s != 250 {
            on(&mut g, s, 0, u64::from(s) * 10_000, t + 1_000);
        }
    }
    assert_eq!(g.missing_count(), 1);
    assert_eq!(seqs(&g.poll(3_000_000 + RETRY, &rtt(), deadline)), [250]);
    g.poll(2_510_000 + 1_000_000 - RTT / 2, &rtt(), deadline);
    assert_eq!(g.missing_count(), 1);
    g.poll(2_510_000 + 1_000_000 - RTT / 2 + 1, &rtt(), deadline);
    assert_eq!(g.missing_count(), 0);
    assert_eq!(g.next_expected(), Some(301));
    assert_eq!(g.stats().given_up, 203);
}

#[test]
fn bounds_are_dropped_with_the_window() {
    let mut g = tracker();
    for k in 0..50u32 {
        on(&mut g, k * 3, 0, u64::from(k), 0);
    }
    assert_eq!(g.above.len(), 49);
    for k in 0..50u32 {
        for s in [k * 3 + 1, k * 3 + 2] {
            on(&mut g, s, 0, u64::from(k), 0);
        }
    }
    assert_eq!(g.missing_count(), 0);
    assert!(g.above.is_empty(), "{:?}", g.above);
}

#[test]
fn duplicates_and_old() {
    let mut g = tracker();
    assert_eq!(on(&mut g, 5, 0, 0, 0), SeqStatus::New);
    assert!(g.poll_ack(100_000, 100_000).is_some()); // ends startup
    assert_eq!(on(&mut g, 5, 0, 0, 0), SeqStatus::Old);
    assert_eq!(on(&mut g, 7, 0, 0, 0), SeqStatus::New);
    assert_eq!(on(&mut g, 7, 0, 0, 0), SeqStatus::Duplicate);
    assert_eq!(on(&mut g, 4, 0, 0, 0), SeqStatus::Old);
    let s = g.stats();
    assert_eq!((s.received, s.duplicates, s.old), (2, 1, 2));
}

#[test]
fn wraparound() {
    let mut g = tracker();
    on(&mut g, u32::MAX - 1, 0, 0, 0);
    on(&mut g, 1, 0, 0, 0); // u32::MAX and 0 missing
    assert_eq!(g.next_expected(), Some(u32::MAX));
    assert_eq!(seqs(&g.poll(10_000, &rtt(), deadline)), [u32::MAX, 0]);
    let n = g.poll(10_000 + RETRY, &rtt(), deadline);
    assert_eq!(
        n[0].ranges,
        [SeqRange {
            start: u32::MAX,
            count: 2
        }]
    );
    on(&mut g, u32::MAX, 0, 0, 200_000);
    on(&mut g, 0, 0, 0, 200_000);
    assert_eq!(g.next_expected(), Some(2));
    assert_eq!(g.missing_count(), 0);
}

#[test]
fn nack_packing_splits_across_packets() {
    // Every other seq missing: 150 ranges of one.
    let mut g = tracker();
    for i in 0..=150u32 {
        on(&mut g, i * 2, 0, 0, 0);
    }
    let n = g.poll(10_000, &rtt(), deadline);
    assert_eq!(n.len(), 3);
    assert_eq!(n[0].ranges.len(), MAX_NACK_RANGES);
    assert_eq!(n[1].ranges.len(), MAX_NACK_RANGES);
    assert_eq!(n[2].ranges.len(), 150 - 2 * MAX_NACK_RANGES);
    assert_eq!(seqs(&n), (0..150).map(|i| i * 2 + 1).collect::<Vec<_>>());
    for nack in n {
        let body = Body::Nack(nack);
        assert_eq!(body.validate(), Ok(()));
    }
}

#[test]
fn pack_long_run() {
    let run: Vec<u64> = (0..70_000).collect();
    let n = pack_nacks(&run);
    assert_eq!(
        n[0].ranges,
        [
            SeqRange {
                start: 0,
                count: u16::MAX
            },
            SeqRange {
                start: 65_535,
                count: 4_465
            }
        ]
    );
}

#[test]
fn ack_carries_next_expected_and_sack() {
    let mut g = tracker();
    assert_eq!(g.poll_ack(0, 100_000), None);
    for s in [0u32, 1, 3, 4, 7] {
        on(&mut g, s, 0, 0, 0);
    }
    // The first ACK waits one interval after the first packet.
    assert_eq!(g.poll_ack(99_999, 100_000), None);
    let ack = g.poll_ack(100_000, 100_000).unwrap();
    assert_eq!(ack.next_expected, 2);
    assert_eq!(
        ack.ranges,
        [
            SeqRange { start: 3, count: 2 },
            SeqRange { start: 7, count: 1 }
        ]
    );
    assert_eq!(Body::Ack(ack).validate(), Ok(()));
    // Nothing changed: no ACK. Changed but too early: no ACK.
    assert_eq!(g.poll_ack(200_000, 100_000), None);
    on(&mut g, 2, 0, 0, 200_000);
    let ack = g.poll_ack(200_000, 100_000).unwrap();
    assert_eq!(ack.next_expected, 5);
    on(&mut g, 5, 0, 0, 250_000);
    assert_eq!(g.poll_ack(250_000, 100_000), None);
    assert_eq!(g.next_timeout(), Some(300_000.min(g.next_wake_us)));
    assert_eq!(g.poll_ack(300_000, 100_000).unwrap().next_expected, 6);
}

#[test]
fn ack_range_limit() {
    let mut g = tracker();
    for i in 0..100u32 {
        on(&mut g, i * 2, 0, 0, 0);
    }
    let ack = g.poll_ack(1, 1).unwrap();
    assert_eq!(ack.next_expected, 1);
    assert_eq!(ack.ranges.len(), MAX_ACK_RANGES);
    assert_eq!(Body::Ack(ack).validate(), Ok(()));
}

#[test]
fn huge_jump_resets_without_allocating() {
    let mut g = tracker();
    on(&mut g, 0, 0, 0, 0);
    on(&mut g, 2, 0, 0, 0);
    on(&mut g, 1_000_000_000, 0, 0, 0);
    assert_eq!(g.stats().resets, 1);
    assert_eq!(g.stats().given_up, 1);
    assert_eq!(g.missing_count(), 0);
    assert!(g.slots.len() <= 1);
    assert_eq!(g.next_expected(), Some(1_000_000_001));
    // Within the window: tracked normally.
    on(&mut g, 1_000_000_010, 0, 0, 0);
    assert_eq!(g.missing_count(), 9);
}

#[test]
fn far_behind_is_old() {
    let mut g = tracker();
    on(&mut g, 0, 0, 0, 0);
    g.poll_ack(100_000, 100_000);
    assert_eq!(on(&mut g, u32::MAX - 5, 0, 0, 0), SeqStatus::Old);
    // Exactly 2^31 from next_expected (1) counts as behind (serial
    // arithmetic).
    assert_eq!(on(&mut g, (1 << 31) + 1, 0, 0, 0), SeqStatus::Old);
}

/// SWIRL-281: a copy sent after the gap was seen (the 30 ms FEC audio
/// copy, a tail-loss probe) that fills it is no reordered original: no
/// reorder sample, so it does not widen the window.
#[test]
fn a_later_copy_filling_a_gap_is_no_reorder_sample() {
    let mut g = tracker();
    g.on_packet(0, 0, 0, 1, 0);
    g.on_packet(2, 0, 0, 3, 1_000);
    g.on_packet(1, 0, 0, 9, 31_000);
    assert_eq!(g.stats().reorder.samples, 0);
    // A reordered original (sealed before the packet that showed the gap)
    // is a sample.
    g.on_packet(4, 0, 0, 11, 40_000);
    g.on_packet(3, 0, 0, 10, 45_000);
    assert_eq!(g.stats().reorder.samples, 1);
}

/// SWIRL-281 re-review: at the session start, an older packet that grows
/// the window back does not mark the seqs it uncovers as copies-only:
/// a reordered original that fills them is still a reorder sample.
#[test]
fn a_backfilled_gap_still_gives_reorder_samples() {
    let mut g = tracker();
    g.on_packet(10, 0, 0, 11, 0);
    // Seq 8 (sealed before 10) grows the window back; 9 is missing.
    g.on_packet(8, 0, 0, 9, 1_000);
    g.on_packet(9, 0, 0, 10, 2_000);
    assert_eq!(g.stats().reorder.samples, 1);
}
