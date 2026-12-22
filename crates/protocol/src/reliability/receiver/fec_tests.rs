// SPDX-License-Identifier: MIT
//! Receiver with FEC (§4.5): rebuilds, FEC-aware NACKs.

use super::*;
use crate::fec::{FecBlock, fec_encode};
use crate::frag::{FrameInfo, fragment_with_size};
use crate::media::FrameType;
use crate::reliability::config::ReliabilityConfig;

fn receiver() -> Receiver {
    Receiver::new(ReliabilityConfig::with_latency(1_000_000)).unwrap()
}

/// One frame of `k` fragments starting at `*seq`, and its encoded bodies.
fn frame(frame_seq: u32, k: usize, seq: &mut u32) -> (Vec<u8>, Vec<Vec<u8>>) {
    let data: Vec<u8> = (0..k * 100)
        .map(|i| (i * 7 + frame_seq as usize) as u8)
        .collect();
    let info = FrameInfo {
        pts_offset: 0,
        feed_id: 0,
        frame_seq,
        capture_ts: u64::from(frame_seq) * 1000,
        frame_type: FrameType::VideoDelta,
        priority: 0,
    };
    let bodies = fragment_with_size(info, &data, seq, 100)
        .unwrap()
        .map(|p| {
            let mut b = vec![0u8; 1200];
            let n = Body::Data(p).encode(&mut b).unwrap();
            b.truncate(n);
            b
        })
        .collect();
    (data, bodies)
}

fn data(r: &mut Receiver, body: &[u8], tx: u64, now: u64) {
    match Body::decode(PacketType::Data, body).unwrap() {
        Body::Data(p) => r.on_data(&p, tx, now),
        _ => unreachable!(),
    }
}

fn block(first_seq: u32, bodies: &[Vec<u8>], m: u8) -> FecBlock {
    let refs: Vec<&[u8]> = bodies.iter().map(Vec::as_slice).collect();
    fec_encode(first_seq, &refs, m).unwrap()
}

fn nacked(r: &mut Receiver) -> Vec<u32> {
    std::iter::from_fn(|| r.poll_transmit())
        .filter_map(|b| match b {
            Body::Nack(n) => Some(n),
            _ => None,
        })
        .flat_map(|n| n.ranges)
        .flat_map(|g| (0..u32::from(g.count)).map(move |i| g.start + i))
        .collect()
}

/// Frame 0 (seqs 0..4) arrives whole with its repair, so FEC is active.
fn warm_up(r: &mut Receiver, seq: &mut u32) {
    let (_, bodies) = frame(0, 4, seq);
    for (i, b) in bodies.iter().enumerate() {
        data(r, b, i as u64, 1_000);
    }
    let blk = block(0, &bodies, 1);
    r.on_fec_repair(&blk.repairs().next().unwrap(), 4, 1_000);
    assert_eq!(r.stats().fec.rebuilt, 0);
}

#[test]
fn rebuilds_lost_data_without_nack() {
    let mut r = receiver();
    let mut seq = 0;
    warm_up(&mut r, &mut seq);
    let (frame_data, bodies) = frame(1, 6, &mut seq);
    assert_eq!(seq, 10);
    // Seqs 5 and 8 lost.
    for (i, b) in bodies.iter().enumerate() {
        if i != 1 && i != 4 {
            data(&mut r, b, 10 + i as u64, 10_000);
        }
    }
    let blk = block(4, &bodies, 2);
    for (tx, rep) in (20..).zip(blk.repairs()) {
        r.on_fec_repair(&rep, tx, 11_000);
    }
    let s = r.stats();
    assert_eq!(s.fec.rebuilt, 2);
    assert_eq!(s.fec.dropped_repairs, 0);
    assert_eq!(r.gaps.missing_count(), 0);
    // Never NACKed; the ACK covers them.
    for t in [20_000, 30_000, 100_000] {
        r.poll(t);
        assert!(nacked(&mut r).is_empty());
    }
    assert_eq!(r.gaps.next_expected(), Some(10));
    // No repair-time samples from rebuilt seqs.
    assert_eq!(r.repair_rtt().samples(), 0);
    r.poll(2_000_000);
    let frames: Vec<_> = std::iter::from_fn(|| r.poll_event())
        .filter_map(|e| match e {
            ReceiverEvent::Frame(f) => Some(f),
            _ => None,
        })
        .collect();
    assert_eq!(frames.len(), 2);
    assert_eq!(frames[1].data, frame_data);
    // A late original is a plain duplicate.
    data(&mut r, &bodies[1], 99, 2_000_000);
    assert_eq!(r.stats().fec.rebuilt, 2);
}

#[test]
fn nacks_only_what_the_repairs_cannot_cover() {
    let mut r = receiver();
    let mut seq = 0;
    warm_up(&mut r, &mut seq);
    let (_, bodies) = frame(1, 6, &mut seq);
    // Seqs 5..=8 lost (4 of 6); 2 repairs arrive.
    data(&mut r, &bodies[0], 10, 10_000);
    data(&mut r, &bodies[5], 15, 10_000);
    let blk = block(4, &bodies, 2);
    for (tx, rep) in (20..).zip(blk.repairs()) {
        r.on_fec_repair(&rep, tx, 10_000);
    }
    // A later packet settles the block.
    let (_, next) = frame(2, 1, &mut seq);
    data(&mut r, &next[0], 30, 12_000);
    r.poll(20_000);
    assert_eq!(nacked(&mut r), vec![5, 6]);
    // Both retransmits arrive: the code rebuilds 7 and 8.
    data(&mut r, &bodies[1], 40, 60_000);
    assert_eq!(r.stats().fec.rebuilt, 0);
    data(&mut r, &bodies[2], 41, 61_000);
    assert_eq!(r.stats().fec.rebuilt, 2);
    assert_eq!(r.gaps.missing_count(), 0);
}

#[test]
fn first_nack_waits_until_the_block_settled() {
    // Window passes after the block's last packet.
    let mut r = receiver();
    let mut seq = 0;
    warm_up(&mut r, &mut seq);
    let (_, bodies) = frame(1, 6, &mut seq);
    for i in [0, 4, 5] {
        data(&mut r, &bodies[i], 10 + i as u64, 10_000);
    }
    let blk = block(4, &bodies, 2);
    r.on_fec_repair(&blk.repairs().next().unwrap(), 20, 15_000);
    let window = r.reorder_window_us();
    assert_eq!(window, 10_000);
    r.poll(20_000);
    assert!(nacked(&mut r).is_empty(), "not settled yet");
    r.poll(15_000 + window);
    // 6 - 3 stored - 1 repair = 2.
    assert_eq!(nacked(&mut r), vec![5, 6]);

    // A packet sealed after the last repair settles it at once.
    let mut r = receiver();
    let mut seq = 0;
    warm_up(&mut r, &mut seq);
    let (_, bodies) = frame(1, 6, &mut seq);
    for i in [0, 4, 5] {
        data(&mut r, &bodies[i], 10 + i as u64, 10_000);
    }
    r.on_fec_repair(&blk.repairs().next().unwrap(), 20, 15_000);
    let (_, next) = frame(2, 1, &mut seq);
    data(&mut r, &next[0], 21, 16_000);
    r.poll(20_000);
    assert_eq!(nacked(&mut r), vec![5, 6]);
}

#[test]
fn without_repairs_nacks_as_before() {
    let mut r = receiver();
    let mut seq = 0;
    warm_up(&mut r, &mut seq);
    let (_, bodies) = frame(1, 6, &mut seq);
    for i in [0, 4, 5] {
        data(&mut r, &bodies[i], 10 + i as u64, 10_000);
    }
    r.poll(20_000);
    assert_eq!(nacked(&mut r), vec![5, 6, 7]);
}

#[test]
fn inconsistent_repairs_are_dropped() {
    let mut r = receiver();
    let mut seq = 0;
    warm_up(&mut r, &mut seq);
    let (_, bodies) = frame(1, 6, &mut seq);
    let blk = block(4, &bodies, 2);
    let mut reps: Vec<_> = blk.repairs().collect();
    r.on_fec_repair(&reps[0], 20, 10_000);
    // Other k, other m, other shard length, overlapping block, before data.
    reps[1].count = 5;
    r.on_fec_repair(&reps[1], 21, 10_000);
    reps[1].count = 6;
    reps[1].parity_count = 3;
    r.on_fec_repair(&reps[1], 22, 10_000);
    reps[1].parity_count = 2;
    let short = &reps[1].shard[..reps[1].shard.len() - 2];
    r.on_fec_repair(
        &FecRepair {
            shard: short,
            ..reps[1]
        },
        23,
        10_000,
    );
    r.on_fec_repair(
        &FecRepair {
            first_seq: 6,
            ..reps[1]
        },
        24,
        10_000,
    );
    assert_eq!(r.stats().fec.dropped_repairs, 4);
    let mut fresh = receiver();
    fresh.on_fec_repair(&reps[0], 1, 0);
    assert_eq!(fresh.stats().fec.dropped_repairs, 1);
}

#[test]
fn garbage_shards_never_panic_or_hand_on_bad_data() {
    let mut r = receiver();
    let mut seq = 0;
    warm_up(&mut r, &mut seq);
    let (_, bodies) = frame(1, 4, &mut seq);
    data(&mut r, &bodies[0], 10, 10_000);
    let shard = vec![0xEEu8; 120];
    for index in 0..3 {
        r.on_fec_repair(
            &FecRepair {
                first_seq: 4,
                count: 4,
                index,
                parity_count: 3,
                shard: &shard,
            },
            20 + u64::from(index),
            10_000,
        );
    }
    let s = r.stats().fec;
    assert_eq!(s.rebuilt, 0);
    assert!(s.bad_rebuilt + s.failed_blocks > 0, "{s:?}");
}

#[test]
fn memory_is_bounded_by_time() {
    let mut r = receiver();
    let mut seq = 0;
    warm_up(&mut r, &mut seq);
    assert!(r.fec.has_pending() || r.stats().fec.repairs == 1);
    r.poll(5_000_000);
    assert!(!r.fec.has_pending());
    assert!(r.fec.hold(2, 0).is_none());
}

#[test]
fn set_fec_active_keeps_the_first_block() {
    for on in [false, true] {
        let mut r = receiver();
        r.set_fec_active(on);
        let mut seq = 0;
        let (_, bodies) = frame(0, 4, &mut seq);
        for (i, b) in bodies.iter().enumerate().skip(1) {
            data(&mut r, b, i as u64, 1_000);
        }
        let blk = block(0, &bodies, 1);
        r.on_fec_repair(&blk.repairs().next().unwrap(), 9, 1_000);
        assert_eq!(r.stats().fec.rebuilt, u64::from(on));
    }
}

#[test]
fn evicted_bodies_free_their_nacks() {
    let mut r = receiver();
    r.set_fec_active(true);
    let mut seq = 0;
    let (_, bodies) = frame(0, 6, &mut seq);
    for (i, b) in bodies.iter().enumerate().take(4) {
        data(&mut r, b, i as u64, 0);
    }
    let blk = block(0, &bodies, 1);
    r.on_fec_repair(&blk.repairs().next().unwrap(), 9, 500_000);
    let ext = r.gaps.ext(4).unwrap();
    // 6 - 4 stored - 1 repair.
    assert_eq!(r.fec.hold(ext, 0).map(|h| h.allow), Some(1));
    // The bodies age out (1 s budget), the block does not yet: the code
    // can no longer use them, so the NACKs must cover them again.
    r.fec.expire(1_100_000);
    assert_eq!(r.fec.hold(ext, 0).map(|h| h.allow), Some(5));
}

/// SWIRL-453: cost of one NACK scan visit in the worst case reachable from
/// the wire: 64 open blocks of 64 with every other seq missing (each visit
/// counts the block's stored bodies), ~28k more missing seqs after them,
/// the real playout-clock deadline. Run in release:
/// `cargo test --release -p protocol --lib scan_visit_cost -- --ignored --nocapture`.
#[test]
#[ignore = "measurement"]
fn scan_visit_cost() {
    let mut r = Receiver::new(ReliabilityConfig::with_latency(10_000_000)).unwrap();
    r.set_fec_active(true);
    let single = |r: &mut Receiver, seq: u32, now: u64| {
        let info = FrameInfo {
            pts_offset: 0,
            feed_id: 0,
            frame_seq: seq,
            capture_ts: now,
            frame_type: FrameType::VideoDelta,
            priority: 0,
        };
        let mut s = seq;
        let p = fragment_with_size(info, &[1u8; 100], &mut s, 100)
            .unwrap()
            .next()
            .unwrap();
        let mut b = vec![0u8; 1200];
        let n = Body::Data(p).encode(&mut b).unwrap();
        data(r, &b[..n], u64::from(seq), now);
    };
    let mut now = 1_000_000;
    for seq in (0..4096u32).step_by(2) {
        single(&mut r, seq, now);
        now += 10;
    }
    single(&mut r, 32_000, now);
    let shard = [0u8; 100];
    for b in 0..64u32 {
        let rep = FecRepair {
            first_seq: b * 64,
            count: 64,
            index: 0,
            parity_count: 1,
            shard: &shard,
        };
        r.on_fec_repair(&rep, 40_000 + u64::from(b), now);
    }
    let open = |seq| r.fec.hold(r.gaps.ext(seq).unwrap(), 0).is_some();
    assert!(open(1) && open(63 * 64 + 1), "64 open blocks");
    let missing = r.gaps.missing_count() as u64;
    assert!(missing > 29_000, "{missing}");
    let rounds = 20u64;
    let t = std::time::Instant::now();
    for _ in 0..rounds {
        now += 50_000;
        r.gaps.wake(now);
        r.poll(now);
        while r.poll_transmit().is_some() {}
    }
    let ns = t.elapsed().as_nanos() as u64 / (rounds * missing);
    eprintln!("{missing} missing, {rounds} scans: {ns} ns per visit");
    assert_eq!(r.gaps.missing_count() as u64, missing, "nothing given up");
}
