// SPDX-License-Identifier: MIT
use super::*;

const LAT: u64 = 1_000;

fn frame(feed_id: u8, frame_seq: u32, capture_ts: u64, frame_type: FrameType) -> Frame {
    Frame {
        pts_offset: 0,
        feed_id,
        frame_seq,
        capture_ts,
        frame_type,
        priority: 0,
        data: vec![frame_seq as u8],
    }
}

fn video(frame_seq: u32, capture_ts: u64) -> Frame {
    frame(0, frame_seq, capture_ts, FrameType::VideoDelta)
}

fn rel(c: u64) -> Option<u64> {
    Some(c + LAT)
}

fn put(p: &mut Playout, f: Frame, now: u64) {
    let r = f.capture_ts + LAT;
    p.insert(f, r, now);
}

fn drain(p: &mut Playout) -> Vec<ReceiverEvent> {
    std::iter::from_fn(|| p.pop_event()).collect()
}

fn released(events: &[ReceiverEvent]) -> Vec<u32> {
    events
        .iter()
        .filter_map(|e| match e {
            ReceiverEvent::Frame(f) => Some(f.frame_seq),
            _ => None,
        })
        .collect()
}

#[test]
fn releases_in_order_at_release_time() {
    let mut p = Playout::new(16, usize::MAX, 256);
    put(&mut p, video(1, 110), 0);
    put(&mut p, video(0, 100), 0);
    put(&mut p, video(2, 120), 0);
    assert_eq!(p.next_due(rel), Some(1_100));
    p.poll(1_099, rel);
    assert!(drain(&mut p).is_empty());
    p.poll(1_100, rel);
    assert_eq!(released(&drain(&mut p)), [0]);
    p.poll(1_120, rel);
    assert_eq!(released(&drain(&mut p)), [1, 2]);
    assert_eq!(p.next_due(rel), None);
    assert_eq!(p.stats().released, 3);
}

#[test]
fn later_release_gives_up_missing_frames() {
    let mut p = Playout::new(16, usize::MAX, 256);
    put(&mut p, video(0, 100), 0);
    put(&mut p, video(3, 130), 0);
    p.poll(1_130, rel);
    let ev = drain(&mut p);
    assert_eq!(
        ev,
        [
            ReceiverEvent::Frame(video(0, 100)),
            ReceiverEvent::Lost {
                feed_id: 0,
                first_frame_seq: 1,
                count: 2,
                frame_type: None
            },
            ReceiverEvent::KeyframeNeeded { feed_id: 0 },
            ReceiverEvent::Frame(video(3, 130)),
        ]
    );
    assert!(p.keyframe_needed(0));
    // Frame 1 completing now is stale, not released.
    put(&mut p, video(1, 110), 1_131);
    p.poll(2_000, rel);
    assert!(drain(&mut p).is_empty());
    assert_eq!(p.stats().stale, 1);
    assert_eq!(p.stats().lost, 2);
}

#[test]
fn late_frame_is_dropped() {
    let mut p = Playout::new(16, usize::MAX, 256);
    put(&mut p, video(0, 100), 0);
    p.poll(1_100, rel);
    // Frame 1 completes 1 µs after its release time.
    put(&mut p, video(1, 110), 1_111);
    put(&mut p, video(2, 120), 1_111);
    assert_eq!(p.next_due(rel), Some(0));
    p.poll(1_111, rel);
    let ev = drain(&mut p);
    assert_eq!(released(&ev), [0]);
    assert!(ev.contains(&ReceiverEvent::Late {
        feed_id: 0,
        frame_seq: 1,
        frame_type: FrameType::VideoDelta
    }));
    assert!(ev.contains(&ReceiverEvent::KeyframeNeeded { feed_id: 0 }));
    p.poll(1_120, rel);
    assert_eq!(released(&drain(&mut p)), [2]);
    // No Lost event: frame 1 was reported late, not lost.
    assert_eq!(p.stats().lost, 0);
    assert_eq!(p.stats().late, 1);
}

#[test]
fn exactly_at_release_time_is_in_time() {
    let mut p = Playout::new(16, usize::MAX, 256);
    put(&mut p, video(0, 100), 1_100);
    p.poll(1_100, rel);
    assert_eq!(released(&drain(&mut p)), [0]);
}

#[test]
fn incomplete_frame_lost_at_deadline() {
    let mut p = Playout::new(16, usize::MAX, 256);
    put(&mut p, frame(0, 0, 100, FrameType::Audio), 0);
    p.lost_incomplete(0, 1, FrameType::Audio);
    put(&mut p, frame(0, 2, 120, FrameType::Audio), 0);
    p.poll(1_120, rel);
    let ev = drain(&mut p);
    assert_eq!(released(&ev), [0, 2]);
    assert!(ev.contains(&ReceiverEvent::Lost {
        feed_id: 0,
        first_frame_seq: 1,
        count: 1,
        frame_type: Some(FrameType::Audio)
    }));
    // Audio-only feed: no keyframe needed.
    assert!(!p.keyframe_needed(0));
    assert_eq!(p.stats().lost, 1);
    // Reporting it again does nothing.
    p.lost_incomplete(0, 1, FrameType::Audio);
    assert!(drain(&mut p).is_empty());
}

#[test]
fn mixed_feed_audio_loss_vs_video_loss() {
    let mut p = Playout::new(16, usize::MAX, 256);
    put(&mut p, video(0, 100), 0);
    p.lost_incomplete(0, 1, FrameType::Audio);
    put(&mut p, video(2, 120), 0);
    p.poll(1_120, rel);
    assert!(!p.keyframe_needed(0));
    p.lost_incomplete(0, 3, FrameType::VideoDelta);
    assert!(p.keyframe_needed(0));
    // Raised once.
    p.lost_incomplete(0, 4, FrameType::VideoDelta);
    let ev = drain(&mut p);
    let n = ev
        .iter()
        .filter(|e| matches!(e, ReceiverEvent::KeyframeNeeded { .. }))
        .count();
    assert_eq!(n, 1);
    // A released keyframe clears it.
    put(&mut p, frame(0, 5, 150, FrameType::VideoKey), 0);
    p.poll(1_150, rel);
    assert!(!p.keyframe_needed(0));
    // So does the caller.
    p.lost_incomplete(0, 6, FrameType::VideoDelta);
    assert!(p.keyframe_needed(0));
    p.clear_keyframe_needed(0);
    assert!(!p.keyframe_needed(0));
}

#[test]
fn never_released_twice() {
    let mut p = Playout::new(16, usize::MAX, 256);
    put(&mut p, video(0, 100), 0);
    put(&mut p, video(0, 100), 0);
    assert_eq!(p.stats().duplicates, 1);
    p.poll(1_100, rel);
    put(&mut p, video(0, 100), 1_100);
    p.poll(1_100, rel);
    assert_eq!(released(&drain(&mut p)), [0]);
    assert_eq!(p.stats().stale, 1);
}

#[test]
fn startup_reordering_moves_cursor_back() {
    let mut p = Playout::new(16, usize::MAX, 256);
    put(&mut p, video(5, 150), 0);
    put(&mut p, video(4, 140), 1);
    p.poll(2_000, rel);
    assert_eq!(released(&drain(&mut p)), [4, 5]);
    assert_eq!(p.stats().lost, 0);
}

#[test]
fn feeds_are_independent() {
    let mut p = Playout::new(16, usize::MAX, 256);
    put(&mut p, frame(1, 0, 200, FrameType::Audio), 0);
    put(&mut p, video(0, 100), 0);
    put(&mut p, video(2, 120), 0);
    p.poll(1_150, rel);
    let ev = drain(&mut p);
    assert_eq!(released(&ev), [0, 2]);
    assert!(p.keyframe_needed(0));
    assert!(!p.keyframe_needed(1));
    p.poll(1_200, rel);
    let ev = drain(&mut p);
    assert!(matches!(&ev[..], [ReceiverEvent::Frame(f)] if f.feed_id == 1));
}

#[test]
fn frame_seq_wraps() {
    let mut p = Playout::new(16, usize::MAX, 256);
    for (i, fs) in [u32::MAX - 1, u32::MAX, 0, 1].into_iter().enumerate() {
        put(&mut p, video(fs, 100 + i as u64), 0);
    }
    p.poll(2_000, rel);
    assert_eq!(released(&drain(&mut p)), [u32::MAX - 1, u32::MAX, 0, 1]);
}

#[test]
fn held_frames_are_bounded() {
    let mut p = Playout::new(2, usize::MAX, 256);
    for fs in 0..4 {
        put(&mut p, video(fs, 100 + u64::from(fs)), 0);
    }
    assert_eq!(p.held(), 2);
    assert_eq!(p.stats().overflow, 2);
    put(&mut p, video(4, 104), 0);
    p.poll(2_000, rel);
    let ev = drain(&mut p);
    assert_eq!(released(&ev), [0, 1]);
    assert_eq!(p.stats().lost, 0);
    // Frame 4 was dropped too (held full); 2..=4 are lost once the
    // cursor passes them.
    put(&mut p, video(5, 105), 0);
    p.poll(2_000, rel);
    assert_eq!(released(&drain(&mut p)), [5]);
    assert_eq!(p.stats().lost, 3);
}

fn sized(feed_id: u8, frame_seq: u32, capture_ts: u64, len: usize) -> Frame {
    Frame {
        data: vec![0; len],
        ..frame(feed_id, frame_seq, capture_ts, FrameType::VideoDelta)
    }
}

#[test]
fn held_bytes_are_bounded_over_all_feeds() {
    // SWIRL-454: frames far in the future from every feed id.
    let mut p = Playout::new(4096, 10_000, 2);
    for feed in 0..=255u8 {
        for fs in 0..20 {
            put(&mut p, sized(feed, fs, 1_000_000 + u64::from(fs), 1_000), 0);
            assert!(p.held_bytes() <= 10_000);
            assert!(p.feeds() <= 2);
        }
    }
    assert_eq!(p.held_bytes(), 10_000);
    assert_eq!(p.held(), 10);
    assert_eq!(p.feeds(), 2);
    // 40 frames for the two feeds, 10 held.
    assert_eq!(p.stats().overflow, 30);
    assert_eq!(p.stats().feed_limit, 254 * 20);
    let ev = drain(&mut p);
    assert!(ev.contains(&ReceiverEvent::KeyframeNeeded { feed_id: 0 }));
    assert!(p.keyframe_needed(1));
    // A feed past the limit gets no state from a lost report either.
    p.lost_incomplete(7, 0, FrameType::VideoDelta);
    assert_eq!(p.feeds(), 2);
    assert_eq!(p.stats().feed_limit, 254 * 20 + 1);
}

#[test]
fn held_bytes_follow_release_and_drop() {
    let mut p = Playout::new(16, 3_000, 4);
    for fs in 0..3 {
        put(&mut p, sized(0, fs, 100 + u64::from(fs) * 100, 1_000), 0);
    }
    assert_eq!(p.held_bytes(), 3_000);
    put(&mut p, sized(0, 3, 400, 1_000), 0);
    assert_eq!(p.stats().overflow, 1);
    p.poll(1_100, rel);
    assert_eq!(released(&drain(&mut p)), [0]);
    assert_eq!(p.held_bytes(), 2_000);
    // Room again.
    put(&mut p, sized(0, 3, 400, 1_000), 0);
    assert_eq!(p.held_bytes(), 3_000);
    assert_eq!(p.drop_due(1_350, rel), 2);
    assert_eq!(p.held_bytes(), 1_000);
    p.poll(1_400, rel);
    assert_eq!(released(&drain(&mut p)), [3]);
    assert_eq!(p.held_bytes(), 0);
}
