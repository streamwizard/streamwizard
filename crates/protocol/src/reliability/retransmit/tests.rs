use super::*;
use crate::body::SeqRange;
use crate::media::FrameType;

const LAT: u64 = 2_000_000;

fn pkt(seq: u32, capture_ts: u64, payload: &[u8]) -> MediaPacket<'_> {
    MediaPacket {
        header: MediaHeader {
            pts_offset: 0,
            seq,
            feed_id: 0,
            capture_ts,
            frame_type: FrameType::VideoDelta,
            priority: 0,
            frame_seq: seq,
            frag_index: 0,
            frag_count: 1,
        },
        payload,
    }
}

fn nack(ranges: &[(u32, u16)]) -> Nack {
    Nack {
        ranges: ranges
            .iter()
            .map(|&(start, count)| SeqRange { start, count })
            .collect(),
    }
}

fn filled(seqs: impl IntoIterator<Item = u32>) -> RetransmitBuffer {
    let mut b = RetransmitBuffer::new(LAT, usize::MAX);
    for s in seqs {
        b.insert(&pkt(s, 1_000_000, &[s as u8; 10]));
    }
    b
}

#[test]
fn get_returns_copy() {
    let b = filled(0..3);
    let p = b.get(1).unwrap();
    assert_eq!(p.header.seq, 1);
    assert_eq!(p.payload, &[1u8; 10]);
    assert!(b.get(3).is_none());
    assert_eq!(b.bytes(), 3 * (10 + ENTRY_OVERHEAD));
}

#[test]
fn cumulative_and_selective_ack() {
    let mut b = filled(0..10);
    b.on_ack(&Ack {
        next_expected: 3,
        ranges: vec![SeqRange { start: 5, count: 2 }],
    });
    let left: Vec<u32> = (0..10).filter(|&s| b.contains(s)).collect();
    assert_eq!(left, [3, 4, 7, 8, 9]);
    assert_eq!(b.stats().acked, 5);
    assert_eq!(b.bytes(), 5 * (10 + ENTRY_OVERHEAD));
}

#[test]
fn ack_across_wraparound() {
    let start = u32::MAX - 2;
    let mut b = filled((0..6).map(|i| start.wrapping_add(i)));
    b.on_ack(&Ack {
        next_expected: 1,
        ranges: vec![],
    });
    assert!(!b.contains(u32::MAX));
    assert!(!b.contains(0));
    assert!(b.contains(1));
    assert!(b.contains(2));
    assert_eq!(b.len(), 2);
}

#[test]
fn nack_resends_and_suppresses_within_rtt() {
    let mut b = filled(0..10);
    let srtt = 50_000;
    assert_eq!(
        b.on_nack(&nack(&[(2, 2), (7, 1)]), 1_100_000, srtt),
        [2, 3, 7]
    );
    for seq in [2, 3, 7] {
        b.mark_sent(seq, 1_100_000);
    }
    // Same NACK again within one SRTT: suppressed.
    assert!(b.on_nack(&nack(&[(2, 2)]), 1_120_000, srtt).is_empty());
    assert_eq!(b.stats().suppressed, 2);
    // After one SRTT: resent again.
    assert_eq!(b.on_nack(&nack(&[(2, 1)]), 1_150_000, srtt), [2]);
    // Overlapping ranges in one NACK resend once.
    assert_eq!(b.on_nack(&nack(&[(8, 1), (8, 1)]), 1_150_000, srtt), [8]);
    assert_eq!(b.stats().retransmitted, 5);
}

/// SWIRL-344: a seq NACKed again while it still waits to be sent is not
/// queued again, and its SRTT counts from the send, not the NACK.
#[test]
fn queued_seq_is_not_queued_again_and_timer_starts_at_send() {
    let mut b = filled(0..3);
    let srtt = 50_000;
    assert_eq!(b.on_nack(&nack(&[(1, 1)]), 1_100_000, srtt), [1]);
    // Not sent yet (slow pacer): NACKs long past one SRTT queue nothing.
    for t in [1_160_000, 1_220_000, 1_300_000] {
        assert!(b.on_nack(&nack(&[(1, 1)]), t, srtt).is_empty(), "{t}");
    }
    // The tail probe does not queue it twice either.
    assert_eq!(b.take_tail_probe(1_300_000, srtt), Some(2));
    assert_eq!(b.take_tail_probe(1_400_000, srtt), None);
    b.mark_sent(1, 1_300_000);
    // Within one SRTT of the send: suppressed; after it: queued again.
    assert!(b.on_nack(&nack(&[(1, 1)]), 1_349_999, srtt).is_empty());
    assert_eq!(b.on_nack(&nack(&[(1, 1)]), 1_350_000, srtt), [1]);
    assert_eq!(b.stats().retransmitted, 3);
    assert_eq!(b.stats().suppressed, 4);
}

#[test]
fn nack_for_unknown_seqs() {
    let mut b = filled(0..3);
    assert!(
        b.on_nack(&nack(&[(100, 1000)]), 1_100_000, 50_000)
            .is_empty()
    );
    assert_eq!(b.stats().not_found, 1000);
    // Huge range only touches held entries.
    assert_eq!(
        b.on_nack(&nack(&[(0, u16::MAX)]), 1_100_000, 50_000),
        [0, 1, 2]
    );
    let mut empty = RetransmitBuffer::new(LAT, 1);
    assert!(empty.on_nack(&nack(&[(0, 5)]), 0, 0).is_empty());
    assert_eq!(empty.stats().not_found, 5);
}

#[test]
fn expiry_uses_capture_latency_and_half_rtt() {
    let mut b = RetransmitBuffer::new(LAT, usize::MAX);
    b.insert(&pkt(0, 1_000_000, &[0]));
    b.insert(&pkt(1, 1_100_000, &[1]));
    let srtt = 100_000;
    // Deadline of seq 0: 1 s + 2 s - 50 ms.
    assert_eq!(b.next_expiry_us(srtt), Some(2_950_001));
    b.expire(2_950_000, srtt);
    assert_eq!(b.len(), 2);
    b.expire(2_950_001, srtt);
    assert_eq!(b.len(), 1);
    assert_eq!(b.stats().expired, 1);
    // A NACK for an expired seq removes it and resends nothing.
    assert!(b.on_nack(&nack(&[(1, 1)]), 3_060_000, srtt).is_empty());
    assert!(b.is_empty());
    assert_eq!(b.stats().expired, 2);
}

#[test]
fn check_live_removes_expired() {
    let mut b = filled(0..2);
    assert!(b.check_live(0, 2_000_000, 0));
    assert!(!b.check_live(0, 3_000_001, 0));
    assert!(!b.contains(0));
    assert!(!b.check_live(5, 0, 0));
}

#[test]
fn byte_cap_evicts_oldest() {
    let cap = 3 * (100 + ENTRY_OVERHEAD);
    let mut b = RetransmitBuffer::new(LAT, cap);
    for s in 0..5 {
        b.insert(&pkt(s, 0, &[0u8; 100]));
        assert!(b.bytes() <= cap);
    }
    assert_eq!(b.len(), 3);
    assert!(!b.contains(1));
    assert!(b.contains(2));
    assert_eq!(b.stats().evicted_full, 2);
}

#[test]
fn tail_probe_takes_newest_once_per_rtt() {
    let mut b = filled(0..3);
    assert_eq!(b.take_tail_probe(1_100_000, 50_000), Some(2));
    assert_eq!(b.take_tail_probe(1_120_000, 50_000), None);
    b.mark_sent(2, 1_100_000);
    assert_eq!(b.take_tail_probe(1_120_000, 50_000), None);
    assert_eq!(b.take_tail_probe(1_150_000, 50_000), Some(2));
    assert_eq!(b.stats().tail_probes, 2);
    b.mark_sent(2, 1_150_000);
    // Expired: no probe.
    assert_eq!(b.take_tail_probe(4_000_000, 50_000), None);
    assert_eq!(RetransmitBuffer::new(LAT, 1).take_tail_probe(0, 0), None);
}

#[test]
fn duplicate_insert_is_ignored() {
    let mut b = filled(0..2);
    b.insert(&pkt(1, 5, &[9; 3]));
    assert_eq!(b.get(1).unwrap().payload, &[1u8; 10]);
    assert_eq!(b.stats().sent, 2);
}

// ----- broken chains (SWIRL-182) -----

/// Frames captured before 0.25 s are past their deadline.
const NOW: u64 = 2_250_000;
const NONE: [u32; 0] = [];

/// One packet per frame: seq = frame_seq = `i`, captured at `i` × 100 ms.
fn media(i: u32, frame_type: FrameType) -> MediaPacket<'static> {
    let mut p = pkt(i, u64::from(i) * 100_000, &[0; 10]);
    p.header.frame_type = frame_type;
    p
}

/// Frames `0..n`, keyframes at `keys`, audio at `audio`, the rest delta.
fn chain(n: u32, keys: &[u32], audio: &[u32]) -> RetransmitBuffer {
    let mut b = RetransmitBuffer::new(LAT, usize::MAX);
    for i in 0..n {
        let ft = if keys.contains(&i) {
            FrameType::VideoKey
        } else if audio.contains(&i) {
            FrameType::Audio
        } else {
            FrameType::VideoDelta
        };
        b.insert(&media(i, ft));
    }
    b
}

/// Frames 0..=2 expire (tombstones); the rest stay held.
fn expire_head(b: &mut RetransmitBuffer) {
    b.expire(NOW, 0);
    assert!((0..3).all(|s| !b.contains(s)));
    assert!(b.contains(3));
}

#[test]
fn broken_chain_is_skipped_until_the_next_keyframe() {
    let mut b = chain(13, &[0, 10], &[]);
    expire_head(&mut b);
    assert_eq!(b.on_nack(&nack(&[(2, 11)]), NOW, 0), [10, 11, 12]);
    assert_eq!(b.stats().skipped_undecodable, 7);
    // The break is remembered: a NACK without the gone head skips too.
    assert_eq!(b.on_nack(&nack(&[(3, 2)]), NOW + 1, 0), NONE);
    assert_eq!(b.stats().skipped_undecodable, 9);
    // A keyframe was already sent after the break: none is asked for.
    assert_eq!(b.take_keyframe_needed(), None);
}

#[test]
fn acked_keyframe_still_restores_the_chain() {
    let mut b = chain(10, &[0, 5], &[]);
    b.on_ack(&Ack {
        next_expected: 0,
        ranges: vec![SeqRange { start: 5, count: 1 }],
    });
    expire_head(&mut b);
    assert_eq!(b.on_nack(&nack(&[(1, 9)]), NOW, 0), [6, 7, 8, 9]);
    assert_eq!(b.stats().skipped_undecodable, 2);
}

#[test]
fn audio_is_never_skipped() {
    let mut b = chain(8, &[0], &[3, 5]);
    expire_head(&mut b);
    assert_eq!(b.on_nack(&nack(&[(2, 6)]), NOW, 0), [3, 5]);
    assert_eq!(b.stats().skipped_undecodable, 3);
}

#[test]
fn gone_reports_tombstones_and_broken_chain_only() {
    let mut b = chain(13, &[0, 10], &[]);
    expire_head(&mut b);
    assert_eq!(b.take_gone(), None);
    // 2 is a tombstone, 3..=9 the broken chain; 10..=12 are resent.
    assert_eq!(b.on_nack(&nack(&[(2, 11)]), NOW, 0), [10, 11, 12]);
    assert_eq!(b.take_gone(), Some(nack(&[(2, 8)])));
    assert_eq!(b.take_gone(), None);
    // 10..=12 held back by the once-per-SRTT rule are still coming.
    assert_eq!(b.on_nack(&nack(&[(2, 11)]), NOW + 1, 1_000), NONE);
    assert_eq!(b.take_gone(), Some(nack(&[(2, 8)])));
    // Audio between them is resent, so not gone.
    let mut b = chain(8, &[0], &[3, 5]);
    expire_head(&mut b);
    b.on_nack(&nack(&[(2, 6)]), NOW, 0);
    assert_eq!(b.take_gone(), Some(nack(&[(2, 1), (4, 1), (6, 2)])));
}

#[test]
fn gone_seq_without_tombstone_does_not_skip() {
    let mut b = chain(8, &[0], &[]);
    // ACKed (the receiver has them) and never sent: no tombstone.
    b.on_ack(&Ack {
        next_expected: 3,
        ranges: vec![],
    });
    assert_eq!(
        b.on_nack(&nack(&[(0, 8), (100, 5)]), NOW, 0),
        [3, 4, 5, 6, 7]
    );
    assert_eq!(b.stats().skipped_undecodable, 0);
    // An audio tombstone does not break the video chain.
    let mut b = chain(8, &[0], &[2]);
    expire_head(&mut b);
    assert_eq!(b.on_nack(&nack(&[(2, 3)]), NOW, 0), [3, 4]);
}

#[test]
fn broken_keyframe_breaks_its_chain() {
    let mut b = chain(6, &[2], &[]);
    expire_head(&mut b);
    assert_eq!(b.on_nack(&nack(&[(2, 4)]), NOW, 0), NONE);
}

#[test]
fn a_break_asks_for_one_keyframe_until_one_is_sent() {
    let mut b = chain(8, &[0], &[]);
    expire_head(&mut b);
    b.on_nack(&nack(&[(2, 6)]), NOW, 0);
    assert_eq!(b.take_keyframe_needed(), Some(0));
    b.on_nack(&nack(&[(1, 2)]), NOW, 0);
    assert_eq!(b.take_keyframe_needed(), None);
    // A keyframe is sent: a break before it asks for nothing, one in its
    // chain asks again.
    b.insert(&media(8, FrameType::VideoKey));
    b.insert(&media(9, FrameType::VideoDelta));
    b.on_nack(&nack(&[(1, 2)]), NOW, 0);
    assert_eq!(b.take_keyframe_needed(), None);
    b.expire(2_850_000, 0);
    assert!(!b.contains(8) && b.contains(9));
    assert_eq!(b.on_nack(&nack(&[(8, 2)]), 2_850_000, 0), NONE);
    assert_eq!(b.take_keyframe_needed(), Some(0));
    assert_eq!(b.take_keyframe_needed(), None);
}

#[test]
fn tombstones_are_pruned_after_budget_and_margin() {
    let mut b = chain(13, &[0, 10], &[]);
    expire_head(&mut b);
    assert_eq!(b.chains.tombstones(), 3);
    // Frames 3..=11 expire; 0 and 1 are 2 s + 1 s old.
    b.expire(3_200_000, 0);
    assert_eq!(b.chains.tombstones(), 10);
    b.expire(4_050_000, 0);
    assert!(b.is_empty());
    assert_eq!(
        b.chains.tombstones(),
        2,
        "frames 11 and 12 (1.1, 1.2 s) left"
    );
}

#[test]
fn a_break_outlives_the_margin_while_its_chain_is_held() {
    // One keyframe at 0, deltas to 2.4 s: the chain is longer than the
    // budget plus margin after its break at frame 2 (0.2 s).
    let mut b = chain(25, &[0], &[]);
    expire_head(&mut b);
    assert_eq!(b.on_nack(&nack(&[(2, 23)]), NOW, 0), NONE);
    b.expire(3_250_000, 0);
    assert!(!b.contains(12) && b.contains(13));
    assert_eq!(b.on_nack(&nack(&[(13, 12)]), 3_250_000, 0), NONE);
}
