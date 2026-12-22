// SPDX-License-Identifier: MIT
use super::*;

fn info(frame_seq: u32) -> FrameInfo {
    FrameInfo {
        pts_offset: 0,
        feed_id: 0,
        frame_seq,
        capture_ts: 1_000_000 + u64::from(frame_seq),
        frame_type: FrameType::VideoDelta,
        priority: 1,
    }
}

fn frame_bytes(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i * 31 % 251) as u8).collect()
}

fn fragments(frame_seq: u32, data: &[u8], size: usize) -> Vec<MediaPacket<'_>> {
    let mut seq = 0;
    fragment_with_size(info(frame_seq), data, &mut seq, size)
        .unwrap()
        .collect()
}

fn complete(outcome: PushOutcome) -> Frame {
    match outcome {
        PushOutcome::Complete(f) => f,
        other => panic!("expected Complete, got {other:?}"),
    }
}

#[test]
fn fragment_sizes_and_seq() {
    let data = frame_bytes(2 * MAX_FRAGMENT_PAYLOAD + 5);
    let mut seq = u32::MAX - 1;
    let frags: Vec<_> = fragment(info(9), &data, &mut seq).unwrap().collect();
    assert_eq!(frags.len(), 3);
    assert_eq!(seq, 1); // wrapped
    let seqs: Vec<_> = frags.iter().map(|f| f.header.seq).collect();
    assert_eq!(seqs, [u32::MAX - 1, u32::MAX, 0]);
    for (i, f) in frags.iter().enumerate() {
        assert_eq!(usize::from(f.header.frag_index), i);
        assert_eq!(f.header.frag_count, 3);
        assert_eq!(f.header.frame_seq, 9);
        assert!(f.validate().is_ok());
    }
    assert_eq!(frags[0].payload.len(), MAX_FRAGMENT_PAYLOAD);
    assert_eq!(frags[2].payload.len(), 5);
    let joined: Vec<u8> = frags
        .iter()
        .flat_map(|f| f.payload.iter().copied())
        .collect();
    assert_eq!(joined, data);
}

#[test]
fn fragment_errors() {
    let mut seq = 7;
    assert_eq!(
        fragment(info(0), &[], &mut seq).unwrap_err(),
        FragmentError::EmptyFrame
    );
    let big = vec![0u8; MAX_FRAME_SIZE + 1];
    assert!(matches!(
        fragment(info(0), &big, &mut seq),
        Err(FragmentError::FrameTooLarge { .. })
    ));
    for size in [0, MAX_FRAGMENT_PAYLOAD + 1] {
        assert_eq!(
            fragment_with_size(info(0), &[1], &mut seq, size).unwrap_err(),
            FragmentError::InvalidFragmentSize(size)
        );
    }
    let max = vec![0u8; MAX_FRAME_SIZE];
    assert!(fragment(info(0), &max, &mut seq).is_ok());
    assert!(matches!(
        fragment_with_size(info(0), &max, &mut seq, 100),
        Err(FragmentError::TooManyFragments(_))
    ));
    // Failed calls don't advance seq.
    let before = seq;
    let _ = fragment(info(0), &[], &mut seq);
    assert_eq!(seq, before);
}

#[test]
fn reassembles_out_of_order_with_duplicates() {
    let data = frame_bytes(1000);
    let frags = fragments(3, &data, 100);
    let mut r = Reassembler::default();
    for i in (1..frags.len()).rev() {
        assert_eq!(
            r.push(&frags[i].header, frags[i].payload, 0),
            PushOutcome::Pending
        );
        assert_eq!(
            r.push(&frags[i].header, frags[i].payload, 0),
            PushOutcome::Duplicate
        );
    }
    let f = complete(r.push(&frags[0].header, frags[0].payload, 0));
    assert_eq!(f.data, data);
    assert_eq!(f.frame_seq, 3);
    assert_eq!(f.capture_ts, info(3).capture_ts);
    assert_eq!(r.frames_in_flight(), 0);
    assert_eq!(r.buffered_bytes(), 0);
    // Late duplicate after completion.
    assert_eq!(
        r.push(&frags[4].header, frags[4].payload, 0),
        PushOutcome::AlreadyFinished
    );
    let s = r.stats();
    assert_eq!((s.completed, s.duplicates, s.already_finished), (1, 9, 1));
}

#[test]
fn single_fragment_frame_is_emitted_once() {
    let data = frame_bytes(50);
    let frags = fragments(1, &data, MAX_FRAGMENT_PAYLOAD);
    let mut r = Reassembler::default();
    assert_eq!(
        complete(r.push(&frags[0].header, frags[0].payload, 0)).data,
        data
    );
    assert_eq!(
        r.push(&frags[0].header, frags[0].payload, 0),
        PushOutcome::AlreadyFinished
    );
}

#[test]
fn inconsistent_frag_count_drops_frame() {
    let data = frame_bytes(300);
    let frags = fragments(5, &data, 100);
    let mut r = Reassembler::default();
    r.push(&frags[0].header, frags[0].payload, 0);
    let mut bad = frags[1].header;
    bad.frag_count = 4;
    assert_eq!(
        r.push(&bad, frags[1].payload, 0),
        PushOutcome::Dropped(DropReason::InconsistentFragCount)
    );
    assert_eq!(r.frames_in_flight(), 0);
    assert_eq!(r.buffered_bytes(), 0);
    assert_eq!(
        r.push(&frags[2].header, frags[2].payload, 0),
        PushOutcome::AlreadyFinished
    );
    // Single-fragment claim for a frame in progress is inconsistent too.
    let frags = fragments(6, &data, 100);
    r.push(&frags[0].header, frags[0].payload, 0);
    let mut single = frags[1].header;
    single.frag_count = 1;
    single.frag_index = 0;
    assert_eq!(
        r.push(&single, frags[1].payload, 0),
        PushOutcome::Dropped(DropReason::InconsistentFragCount)
    );
}

#[test]
fn inconsistent_header_drops_frame() {
    let data = frame_bytes(300);
    let frags = fragments(5, &data, 100);
    let mut r = Reassembler::default();
    r.push(&frags[0].header, frags[0].payload, 0);
    let mut bad = frags[1].header;
    bad.frame_type = FrameType::VideoKey;
    assert_eq!(
        r.push(&bad, frags[1].payload, 0),
        PushOutcome::Dropped(DropReason::InconsistentHeader)
    );
}

/// SWIRL-174: a `pts_offset` rides in every fragment, takes 4 bytes of
/// each and must agree across them; the frame keeps it.
#[test]
fn pts_offset_fragments_and_reassembles() {
    let mut i = info(7);
    i.pts_offset = 66_666;
    assert_eq!(i.max_payload(), MAX_FRAGMENT_PAYLOAD - PTS_OFFSET_LEN);
    let data = frame_bytes(2 * i.max_payload() + 1);
    let mut seq = 0;
    let frags: Vec<_> = fragment(i, &data, &mut seq).unwrap().collect();
    assert_eq!(frags.len(), 3);
    assert_eq!(
        frags[0].payload.len(),
        MAX_FRAGMENT_PAYLOAD - PTS_OFFSET_LEN
    );
    assert!(frags.iter().all(|f| f.header.pts_offset == 66_666));
    assert!(frags.iter().all(|f| f.validate().is_ok()));
    // The v1 size does not fit next to the offset.
    assert_eq!(
        fragment_with_size(i, &data, &mut seq, MAX_FRAGMENT_PAYLOAD).err(),
        Some(FragmentError::InvalidFragmentSize(MAX_FRAGMENT_PAYLOAD))
    );
    let mut r = Reassembler::default();
    r.push(&frags[0].header, frags[0].payload, 0);
    r.push(&frags[2].header, frags[2].payload, 0);
    let f = complete(r.push(&frags[1].header, frags[1].payload, 0));
    assert_eq!(
        (f.pts_offset, f.capture_ts, f.data),
        (66_666, i.capture_ts, data.clone())
    );
    // A fragment with another offset drops the frame.
    let mut i8 = i;
    i8.frame_seq = 8;
    let frags: Vec<_> = fragment(i8, &data, &mut seq).unwrap().collect();
    r.push(&frags[0].header, frags[0].payload, 0);
    let mut bad = frags[1].header;
    bad.pts_offset = 0;
    assert_eq!(
        r.push(&bad, frags[1].payload, 0),
        PushOutcome::Dropped(DropReason::InconsistentHeader)
    );
}

#[test]
fn invalid_fragment_is_dropped_alone() {
    let data = frame_bytes(300);
    let frags = fragments(5, &data, 100);
    let mut r = Reassembler::default();
    let mut bad = frags[0].header;
    bad.frag_index = 3;
    assert_eq!(
        r.push(&bad, frags[0].payload, 0),
        PushOutcome::Dropped(DropReason::InvalidFragment)
    );
    assert_eq!(
        r.push(&frags[0].header, &[], 0),
        PushOutcome::Dropped(DropReason::InvalidFragment)
    );
    // The frame itself is still accepted.
    r.push(&frags[0].header, frags[0].payload, 0);
    r.push(&frags[1].header, frags[1].payload, 0);
    assert_eq!(
        complete(r.push(&frags[2].header, frags[2].payload, 0)).data,
        data
    );
}

#[test]
fn frame_size_limit() {
    let mut r = Reassembler::new(ReassemblerConfig {
        max_frame_size: 250,
        ..Default::default()
    });
    let data = frame_bytes(300);
    let frags = fragments(1, &data, 100);
    assert_eq!(
        r.push(&frags[0].header, frags[0].payload, 0),
        PushOutcome::Pending
    );
    assert_eq!(
        r.push(&frags[1].header, frags[1].payload, 0),
        PushOutcome::Pending
    );
    assert_eq!(
        r.push(&frags[2].header, frags[2].payload, 0),
        PushOutcome::Dropped(DropReason::FrameTooLarge)
    );
    assert_eq!(r.buffered_bytes(), 0);
    let mut big = frags[0].header;
    big.frame_seq = 2;
    big.frag_count = 1;
    assert_eq!(
        r.push(&big, &data, 0),
        PushOutcome::Dropped(DropReason::FrameTooLarge)
    );
    let mut many = frags[0].header;
    many.frame_seq = 3;
    many.frag_count = MAX_FRAG_COUNT;
    let mut r = Reassembler::new(ReassemblerConfig {
        max_frag_count: 10,
        ..Default::default()
    });
    assert_eq!(
        r.push(&many, frags[0].payload, 0),
        PushOutcome::Dropped(DropReason::InvalidFragment)
    );
}

#[test]
fn evicts_oldest_beyond_frames_in_flight() {
    let mut r = Reassembler::new(ReassemblerConfig {
        max_frames_in_flight: 2,
        ..Default::default()
    });
    let data = frame_bytes(200);
    let all: Vec<_> = (0..3).map(|n| fragments(n, &data, 100)).collect();
    for frags in &all {
        assert_eq!(
            r.push(&frags[0].header, frags[0].payload, 0),
            PushOutcome::Pending
        );
        assert!(r.frames_in_flight() <= 2);
    }
    assert_eq!(r.stats().evicted, 1);
    // Frame 0 was the oldest.
    assert_eq!(
        r.push(&all[0][1].header, all[0][1].payload, 0),
        PushOutcome::AlreadyFinished
    );
    assert_eq!(
        complete(r.push(&all[1][1].header, all[1][1].payload, 0)).data,
        data
    );
    assert_eq!(
        complete(r.push(&all[2][1].header, all[2][1].payload, 0)).data,
        data
    );
    assert_eq!(r.buffered_bytes(), 0);
}

#[test]
fn evicts_by_age() {
    let mut r = Reassembler::new(ReassemblerConfig {
        max_frame_age_us: 1000,
        ..Default::default()
    });
    let data = frame_bytes(200);
    let a = fragments(1, &data, 100);
    let b = fragments(2, &data, 100);
    r.push(&a[0].header, a[0].payload, 0);
    r.push(&b[0].header, b[0].payload, 600);
    r.evict_expired(1000);
    assert_eq!(r.frames_in_flight(), 2);
    r.evict_expired(1001);
    assert_eq!(r.frames_in_flight(), 1);
    assert_eq!(
        r.push(&a[1].header, a[1].payload, 1001),
        PushOutcome::AlreadyFinished
    );
    assert_eq!(
        complete(r.push(&b[1].header, b[1].payload, 1500)).data,
        data
    );
    // Clock going backwards does not evict or panic.
    r.push(&a[0].header, a[0].payload, 0);
    assert_eq!(r.stats().evicted, 1);
}

#[test]
fn evicts_by_capture_deadline() {
    let mut r = Reassembler::default();
    let data = frame_bytes(200);
    let a = fragments(1, &data, 100); // capture 1_000_001
    let b = fragments(2, &data, 100); // capture 1_000_002
    r.push(&a[0].header, a[0].payload, 0);
    r.push(&b[0].header, b[0].payload, 0);
    assert_eq!(r.oldest_incomplete_capture_ts(), Some(1_000_001));
    assert!(r.evict_captured_before(1_000_001).is_empty());
    let ev = r.evict_captured_before(1_000_002);
    assert_eq!(
        ev,
        [EvictedFrame {
            feed_id: 0,
            frame_seq: 1,
            frame_type: FrameType::VideoDelta,
            capture_ts: 1_000_001
        }]
    );
    assert_eq!(r.frames_in_flight(), 1);
    assert_eq!(r.stats().evicted, 1);
    assert_eq!(
        r.push(&a[1].header, a[1].payload, 0),
        PushOutcome::AlreadyFinished
    );
    assert_eq!(r.evict_captured_before(u64::MAX).len(), 1);
    assert_eq!(r.buffered_bytes(), 0);
    assert_eq!(r.oldest_incomplete_capture_ts(), None);
}

#[test]
fn buffered_bytes_limit() {
    let limit = 1000;
    let mut r = Reassembler::new(ReassemblerConfig {
        max_buffered_bytes: limit,
        ..Default::default()
    });
    let data = frame_bytes(400);
    for n in 0..10 {
        let frags = fragments(n, &data, 100);
        for f in &frags[..3] {
            r.push(&f.header, f.payload, 0);
            assert!(r.buffered_bytes() <= limit);
        }
    }
    assert!(r.stats().evicted > 0);
    // A frame that can never fit is dropped, not stored.
    let huge = frame_bytes(MAX_FRAGMENT_PAYLOAD * 2);
    let frags = fragments(99, &huge, MAX_FRAGMENT_PAYLOAD);
    assert_eq!(
        r.push(&frags[0].header, frags[0].payload, 0),
        PushOutcome::Dropped(DropReason::BufferFull)
    );
    assert!(r.buffered_bytes() <= limit);
}

#[test]
fn finished_history_is_bounded() {
    let mut r = Reassembler::new(ReassemblerConfig {
        finished_history: 4,
        ..Default::default()
    });
    let data = frame_bytes(10);
    for n in 0..100 {
        let frags = fragments(n, &data, 100);
        complete(r.push(&frags[0].header, frags[0].payload, 0));
    }
    assert_eq!(r.finished.len(), 4);
    assert_eq!(r.finished_order.len(), 4);
}

#[test]
fn feeds_are_separate() {
    let data = frame_bytes(200);
    let mut seq = 0;
    let a: Vec<_> = fragment_with_size(info(1), &data, &mut seq, 100)
        .unwrap()
        .collect();
    let b: Vec<_> = fragment_with_size(
        FrameInfo {
            feed_id: 1,
            ..info(1)
        },
        &data,
        &mut seq,
        100,
    )
    .unwrap()
    .collect();
    let mut r = Reassembler::default();
    r.push(&a[0].header, a[0].payload, 0);
    r.push(&b[0].header, b[0].payload, 0);
    assert_eq!(r.frames_in_flight(), 2);
    assert_eq!(complete(r.push(&b[1].header, b[1].payload, 0)).feed_id, 1);
    assert_eq!(complete(r.push(&a[1].header, a[1].payload, 0)).feed_id, 0);
}
