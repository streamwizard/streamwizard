// SPDX-License-Identifier: MIT
use super::*;

#[test]
fn first_packet_tracks_its_whole_frame() {
    let mut g = tracker();
    // First arrival is fragment 3 of a frame starting at seq 97.
    on(&mut g, 100, 3, 5_000, 0);
    assert_eq!(g.next_expected(), Some(97));
    assert_eq!(seqs(&g.poll(10_000, &rtt(), deadline)), [97, 98, 99]);
}

#[test]
fn startup_backfill_until_first_ack() {
    let mut g = tracker();
    on(&mut g, 10, 0, 0, 0);
    on(&mut g, 11, 0, 0, 0);
    // Reordered start: 7 arrives after 10 and 11; 8 and 9 are missing.
    assert_eq!(on(&mut g, 7, 0, 0, 1_000), SeqStatus::New);
    assert_eq!(g.next_expected(), Some(8));
    assert_eq!(g.missing_count(), 2);
    assert_eq!(on(&mut g, 9, 0, 0, 2_000), SeqStatus::Recovered);
    assert_eq!(seqs(&g.poll(11_000, &rtt(), deadline)), [8]);
    let ack = g.poll_ack(100_000, 100_000).unwrap();
    assert_eq!(ack.next_expected, 8);
    assert_eq!(ack.ranges, [SeqRange { start: 9, count: 3 }]);
    // After the first ACK, older packets are just old.
    assert_eq!(on(&mut g, 5, 0, 0, 100_001), SeqStatus::Old);
    assert_eq!(g.next_expected(), Some(8));
}

#[test]
fn first_seq_before_the_first_packet_nacks_the_lost_head() {
    let mut g = tracker();
    g.set_first_seq(90, 0);
    assert_eq!(g.next_expected(), None);
    // 90..=96 (an earlier frame and the head of this one) were lost.
    on(&mut g, 100, 3, 5_000, 1_000);
    assert_eq!(g.next_expected(), Some(90));
    assert_eq!(g.missing_count(), 10);
    assert_eq!(
        seqs(&g.poll(11_000, &rtt(), deadline)),
        (90..100).collect::<Vec<_>>()
    );
    // A packet before first_seq cannot exist: old, no backfill.
    assert_eq!(on(&mut g, 80, 0, 0, 12_000), SeqStatus::Old);
    assert_eq!(g.next_expected(), Some(90));
    for s in 90..100 {
        assert_eq!(on(&mut g, s, 0, 5_000, 60_000), SeqStatus::Recovered);
    }
    assert_eq!(g.next_expected(), Some(101));
    assert_eq!(g.missing_count(), 0);
}

#[test]
fn first_seq_equal_to_the_first_packet_changes_nothing() {
    let mut g = tracker();
    g.set_first_seq(7, 0);
    on(&mut g, 7, 0, 0, 0);
    assert_eq!(g.next_expected(), Some(8));
    assert_eq!(g.missing_count(), 0);
    // The start is known: reordering cannot extend it backwards.
    assert_eq!(on(&mut g, 5, 0, 0, 1_000), SeqStatus::Old);
}

#[test]
fn first_seq_after_the_first_packet_grows_the_window_back() {
    let mut g = tracker();
    on(&mut g, 50, 0, 7_000, 0);
    on(&mut g, 51, 0, 7_000, 0);
    assert_eq!(g.next_expected(), Some(52));
    // LINK_HELLO arrives late (reordered or resent), before the first
    // ACK.
    g.set_first_seq(45, 2_000);
    assert_eq!(g.next_expected(), Some(45));
    assert_eq!(g.missing_count(), 5);
    assert!(g.poll(11_999, &rtt(), deadline).is_empty());
    assert_eq!(
        seqs(&g.poll(12_000, &rtt(), deadline)),
        [45, 46, 47, 48, 49]
    );
    // The missing head is given up on the oldest packet's deadline.
    g.poll(7_000 + 1_000_000 - RTT / 2 + 1, &rtt(), deadline);
    assert_eq!(g.next_expected(), Some(52));
    assert_eq!(g.stats().given_up, 5);
    // Repeated LINK_HELLOs change nothing.
    g.set_first_seq(45, 2_000_000);
    g.set_first_seq(40, 2_000_000);
    assert_eq!(g.next_expected(), Some(52));
}

#[test]
fn late_first_seq_is_ignored_after_the_first_ack() {
    let mut g = tracker();
    on(&mut g, 50, 0, 0, 0);
    assert!(g.poll_ack(100_000, 100_000).is_some());
    g.set_first_seq(45, 100_001);
    assert_eq!(g.next_expected(), Some(51));
    assert_eq!(g.missing_count(), 0);
}

#[test]
fn first_seq_across_wraparound() {
    let mut g = tracker();
    g.set_first_seq(u32::MAX - 1, 0);
    on(&mut g, 2, 0, 0, 0);
    assert_eq!(g.next_expected(), Some(u32::MAX - 1));
    assert_eq!(
        seqs(&g.poll(10_000, &rtt(), deadline)),
        [u32::MAX - 1, u32::MAX, 0, 1]
    );
    // And learned after the first packet.
    let mut g = tracker();
    on(&mut g, 1, 0, 0, 0);
    g.set_first_seq(u32::MAX - 2, 0);
    assert_eq!(g.next_expected(), Some(u32::MAX - 2));
    assert_eq!(g.missing_count(), 4); // MAX - 2, MAX - 1, MAX, 0
}

#[test]
fn far_or_impossible_first_seq_is_ignored_without_allocating() {
    let max = ReliabilityConfig::default().max_tracked_seqs;
    // Known first: more than max_tracked_seqs before the first packet.
    let mut g = tracker();
    g.set_first_seq(1_000_000 - max, 0);
    on(&mut g, 1_000_000, 2, 0, 0);
    assert_eq!(g.next_expected(), Some(1_000_000 - 2), "frame start");
    assert!(g.slots.len() <= 3);
    // Just inside the bound: used.
    let mut g = tracker();
    g.set_first_seq(1_000_000 - (max - 1), 0);
    on(&mut g, 1_000_000, 0, 0, 0);
    assert_eq!(g.next_expected(), Some(1_000_000 - (max - 1)));
    assert_eq!(g.missing_count(), max as usize - 1);
    // Learned late, far away: ignored.
    let mut g = tracker();
    on(&mut g, 1_000_000, 0, 0, 0);
    g.set_first_seq(1_000_000 - max, 0);
    assert_eq!(g.next_expected(), Some(1_000_001));
    assert!(g.slots.is_empty());
    // 2^31 away (the opposite side of the seq space): ignored too.
    let mut g = tracker();
    on(&mut g, 5, 0, 0, 0);
    g.set_first_seq(5u32.wrapping_add(1 << 31), 0);
    assert_eq!(g.next_expected(), Some(6));
    // After the first packet's frame start (a broken sender): ignored.
    let mut g = tracker();
    g.set_first_seq(102, 0);
    on(&mut g, 100, 0, 0, 0);
    assert_eq!(g.next_expected(), Some(101));
    g.set_first_seq(103, 0);
    assert_eq!(g.next_expected(), Some(101));
    assert_eq!(g.missing_count(), 0);
}

#[test]
fn spurious_nack_is_detected_by_the_counter_and_grows_the_window() {
    let mut g = tracker();
    g.on_packet(0, 0, 0, 1, 0);
    g.on_packet(2, 0, 0, 3, 0); // seq 1 (counter 2) is late
    assert_eq!(seqs(&g.poll(WINDOW, &rtt(), deadline)), [1]);
    // The original arrives 40 ms after the gap: its counter is below
    // every counter seen when the NACK went out, so the NACK did not
    // cause it.
    assert_eq!(g.on_packet(1, 0, 0, 2, 40_000), SeqStatus::Recovered);
    let r = g.stats().reorder;
    assert_eq!((r.samples, r.spurious, r.max_sample_us), (1, 1, 40_000));
    assert_eq!(g.reorder_window_us(None), 50_000);
    assert_eq!(g.repair_rtt().samples(), 0, "not a repair");
}

#[test]
fn retransmit_is_a_repair_sample_and_a_late_original_still_counts() {
    let mut g = tracker();
    g.on_packet(0, 0, 0, 1, 0);
    g.on_packet(2, 0, 0, 3, 0);
    assert_eq!(seqs(&g.poll(WINDOW, &rtt(), deadline)), [1]);
    // The retransmit (sealed after the NACK) arrives 60 ms later.
    assert_eq!(g.on_packet(1, 0, 0, 9, 70_000), SeqStatus::Recovered);
    assert_eq!(g.stats().reorder.samples, 0);
    assert_eq!(g.repair_rtt().samples(), 1);
    assert_eq!(g.repair_rtt().srtt_us(), 60_000);
    assert_eq!(g.reorder_window_us(None), WINDOW);
    // Then the original turns up (already received: old): the NACK was
    // spurious after all.
    assert_eq!(g.on_packet(1, 0, 0, 2, 95_000), SeqStatus::Old);
    let r = g.stats().reorder;
    assert_eq!((r.samples, r.spurious, r.max_sample_us), (1, 1, 95_000));
    assert_eq!(g.reorder_window_us(None), 118_750);
    // A second copy of the retransmit changes nothing.
    assert_eq!(g.on_packet(1, 0, 0, 10, 96_000), SeqStatus::Old);
    assert_eq!(g.stats().reorder.samples, 1);
}

#[test]
fn the_counter_tells_which_nack_a_retransmit_answers() {
    // Answers the retry: the sample is from the retry, not the first
    // NACK (Karn's rule would drop it).
    let mut g = tracker();
    g.on_packet(0, 0, 0, 1, 0);
    g.on_packet(2, 0, 0, 3, 0);
    g.poll(WINDOW, &rtt(), deadline); // first NACK, mark 3
    g.on_packet(3, 0, 0, 7, 100_000);
    assert_eq!(seqs(&g.poll(WINDOW + RETRY, &rtt(), deadline)), [1]); // mark 7
    g.on_packet(1, 0, 0, 9, WINDOW + RETRY + 45_000);
    assert_eq!(g.repair_rtt().srtt_us(), 45_000);
    // Sealed between the two NACKs: answers the first one.
    let mut g = tracker();
    g.on_packet(0, 0, 0, 1, 0);
    g.on_packet(2, 0, 0, 3, 0);
    g.poll(WINDOW, &rtt(), deadline);
    g.on_packet(3, 0, 0, 7, 100_000);
    g.poll(WINDOW + RETRY, &rtt(), deadline);
    g.on_packet(1, 0, 0, 5, 200_000);
    assert_eq!(g.repair_rtt().srtt_us(), 200_000 - WINDOW);
    // Three NACKs and sealed before the last: ambiguous, no sample.
    let mut g = tracker();
    g.on_packet(0, 0, 0, 1, 0);
    g.on_packet(2, 0, 0, 3, 0);
    g.poll(WINDOW, &rtt(), deadline);
    g.on_packet(3, 0, 0, 5, 100_000);
    g.poll(WINDOW + RETRY, &rtt(), deadline);
    g.on_packet(4, 0, 0, 7, 200_000);
    g.poll(WINDOW + 2 * RETRY, &rtt(), deadline);
    g.on_packet(1, 0, 0, 6, 400_000);
    assert_eq!(g.repair_rtt().samples(), 0);
    assert_eq!(g.stats().reorder.samples, 0, "not an original either");
}

#[test]
fn an_original_before_the_nack_is_a_sample_and_postpones_other_nacks() {
    let mut g = tracker();
    // Sealed in seq order (counter = seq + 1), so 1 is a reordered original.
    g.on_packet(0, 0, 0, 1, 0);
    g.on_packet(2, 0, 0, 3, 0);
    g.on_packet(4, 0, 0, 5, 0); // 1 and 3 missing, seen at 0
    // Seq 1 arrives after 9 ms, inside the window: no NACK was sent,
    // but the window grows to cover it with margin (11.25 ms).
    assert_eq!(g.on_packet(1, 0, 0, 2, 9_000), SeqStatus::Recovered);
    let r = g.stats().reorder;
    assert_eq!((r.samples, r.spurious), (1, 0));
    assert_eq!(g.reorder_window_us(None), 11_250);
    // The pending NACK for seq 3 waits for the new window.
    assert!(g.poll(WINDOW, &rtt(), deadline).is_empty());
    assert!(g.poll(11_249, &rtt(), deadline).is_empty());
    assert_eq!(seqs(&g.poll(11_250, &rtt(), deadline)), [3]);
}

#[test]
fn the_window_never_delays_the_first_nack_past_the_last_call() {
    let mut g = tracker();
    // A 300 ms reorder sample: the window goes to its 250 ms cap.
    g.on_packet(0, 0, 0, 1, 0);
    g.on_packet(2, 0, 0, 3, 0);
    g.on_packet(1, 0, 0, 2, 300_000);
    assert_eq!(g.reorder_window_us(None), 250_000);
    // A gap seen at 700 ms after packets captured at 0 (deadline 1 s):
    // the last call is 1 s - RTO - 5 ms = 845 ms, before 700 + 250. The
    // packets after it are fresh (captured at 690 ms: 10 ms of path, so
    // a repair still fits, SWIRL-492).
    on(&mut g, 10, 0, 690_000, 700_000);
    on(&mut g, 12, 0, 690_000, 700_000);
    assert!(g.poll(700_000, &rtt(), deadline).is_empty());
    assert_eq!(g.next_wake_us, 845_000);
    assert!(g.poll(844_999, &rtt(), deadline).is_empty());
    assert_eq!(
        seqs(&g.poll(845_000, &rtt(), deadline)),
        (3..=9).collect::<Vec<_>>()
    );
    // A gap seen after the last call is NACKed at once.
    on(&mut g, 20, 0, 0, 900_000);
    on(&mut g, 22, 0, 890_000, 900_000);
    let n = seqs(&g.poll(900_000, &rtt(), deadline));
    assert!(n.contains(&21), "{n:?}");
    // 11 lies between fresh packets: its last call is far, the window
    // decides (seen at 700 ms).
    assert_eq!(seqs(&g.poll(950_000, &rtt(), deadline)), [11]);
}

#[test]
fn without_a_deadline_the_first_nack_waits_the_whole_window() {
    let mut g = tracker();
    g.on_packet(0, 0, 0, 1, 0);
    g.on_packet(2, 0, 0, 3, 0);
    g.on_packet(1, 0, 0, 2, 300_000);
    on(&mut g, 10, 0, 0, 700_000);
    on(&mut g, 12, 0, 0, 700_000);
    assert!(g.poll(949_999, &rtt(), |_| None).is_empty());
    assert_eq!(seqs(&g.poll(950_000, &rtt(), |_| None)).len(), 8);
}

#[test]
fn retries_follow_the_repair_rto_and_spread_out_near_the_deadline() {
    let mut g = tracker();
    // One repair: NACK at 10 ms, retransmit 40 ms later. Repair SRTT
    // 40 ms, RTTVAR 20 ms: repair RTO 120 ms.
    g.on_packet(0, 0, 0, 1, 0);
    g.on_packet(2, 0, 0, 3, 0);
    g.poll(WINDOW, &rtt(), deadline);
    g.on_packet(1, 0, 0, 4, 50_000);
    assert_eq!(g.repair_rtt().rto_us(), 120_000);
    // Seq 4 never arrives. Its deadline is 1.1 s, the last call
    // 1.1 s - 120 ms - 5 ms = 975 ms, give-up 1.1 s - SRTT/2.
    g.on_packet(3, 0, 100_000, 5, 100_000);
    g.on_packet(5, 0, 100_000, 6, 100_000);
    let mut times = Vec::new();
    while g.missing_count() > 0 {
        let t = g.next_wake_us;
        if !g.poll(t, &rtt(), deadline).is_empty() {
            times.push(t);
        }
    }
    let gaps: Vec<u64> = times.windows(2).map(|w| w[1] - w[0]).collect();
    // First NACK after the window; then the repair RTO while three of
    // them fit before the last call; then a third of the time left;
    // after the last call one repair SRTT, until the give-up.
    assert_eq!(times[0], 110_000);
    assert_eq!(gaps[..5], [120_000; 5]);
    assert!(gaps[5] < 120_000 && gaps[5] > 40_000, "{gaps:?}");
    assert!(gaps.iter().all(|&d| d >= 40_000), "{gaps:?}");
    assert_eq!(*gaps.last().unwrap(), 40_000);
    assert!(*times.last().unwrap() <= 1_100_000 - RTT / 2);
    assert_eq!(g.stats().given_up, 1);
    // Every repair RTO alone: 9 NACKs (110, 230, ..., 1070 ms).
    assert_eq!(times.len(), 13, "{times:?}");
}

#[test]
fn no_deadline_means_no_give_up() {
    let mut g = tracker();
    on(&mut g, 0, 0, 0, 0);
    on(&mut g, 2, 0, 0, 0);
    g.poll(u64::MAX / 2, &rtt(), |_| None);
    assert_eq!(g.missing_count(), 1);
}
