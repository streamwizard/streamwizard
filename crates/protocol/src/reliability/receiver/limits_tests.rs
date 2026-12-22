// SPDX-License-Identifier: MIT
//! SWIRL-454: a peer cannot park frames far in the future or fill the
//! session with feeds.
use super::*;
use crate::frag::{FrameInfo, fragment_with_size};
use crate::media::FrameType;

fn frame(r: &mut Receiver, seq: &mut u32, feed_id: u8, frame_seq: u32, capture_ts: u64, now: u64) {
    sized(r, seq, feed_id, frame_seq, capture_ts, now, 500);
}

fn sized(
    r: &mut Receiver,
    seq: &mut u32,
    feed_id: u8,
    frame_seq: u32,
    capture_ts: u64,
    now: u64,
    len: usize,
) {
    let info = FrameInfo {
        pts_offset: 0,
        feed_id,
        frame_seq,
        capture_ts,
        frame_type: FrameType::VideoDelta,
        priority: 0,
    };
    for p in fragment_with_size(info, &vec![7u8; len], seq, 1_000).unwrap() {
        r.on_data(&p, u64::from(*seq), now);
    }
}

fn released(r: &mut Receiver) -> usize {
    std::iter::from_fn(|| r.poll_event())
        .filter(|e| matches!(e, ReceiverEvent::Frame(_)))
        .count()
}

/// An honest stream of 30 fps on a zero-delay path from `start` for
/// `secs`; `fs` is the next frame_seq.
fn honest(r: &mut Receiver, seq: &mut u32, fs: &mut u32, start: u64, secs: u64) -> usize {
    let mut out = 0;
    let mut t = start;
    while t < start + secs * 1_000_000 {
        frame(r, seq, 0, *fs, t, t);
        *fs += 1;
        r.poll(t);
        out += released(r);
        t += 33_333;
    }
    out
}

#[test]
fn far_future_frame_is_dropped_not_held() {
    let mut r = Receiver::new(ReliabilityConfig::with_latency(1_000_000)).unwrap();
    let (mut seq, mut fs) = (0, 0);
    honest(&mut r, &mut seq, &mut fs, 0, 3);
    let now = 3_000_000;
    let offset = r.clock().offset_us().unwrap();
    // 20 s ahead: release 21 s after arrival, the cap is 1 s + 5 s.
    frame(&mut r, &mut seq, 0, fs, now + 20_000_000, now);
    assert_eq!(r.stats().too_early_packets, 1);
    assert_eq!(r.stats().playout.overflow, 0);
    // Not held: the honest frames go by their release time.
    r.poll(now + 1_100_000);
    assert!(!r.holds_frames());
    // The packet is still observed: the clock moves at
    // most by the slew limit (500 µs/s over the last 33 ms).
    assert!((r.clock().offset_us().unwrap() - offset).abs() <= 1_000);
}

#[test]
fn honest_stream_at_ten_seconds_plays() {
    let mut r = Receiver::new(ReliabilityConfig::with_latency(10_000_000)).unwrap();
    let (mut seq, mut fs) = (0, 0);
    let mut out = honest(&mut r, &mut seq, &mut fs, 0, 15);
    r.poll(30_000_000);
    out += released(&mut r);
    assert_eq!(out, fs as usize);
    let s = r.stats();
    assert_eq!((s.too_early_packets, s.too_late_packets), (0, 0));
    assert_eq!((s.playout.overflow, s.playout.lost), (0, 0));
}

#[test]
fn cap_follows_the_current_budget() {
    let mut r =
        Receiver::with_latency_max(ReliabilityConfig::with_latency(1_000_000), 10_000_000).unwrap();
    let (mut seq, mut fs) = (0, 0);
    honest(&mut r, &mut seq, &mut fs, 0, 3);
    let now = 3_000_000;
    // 6 s ahead: past 1 s + 5 s.
    frame(&mut r, &mut seq, 0, fs, now + 6_000_000, now);
    assert_eq!(r.stats().too_early_packets, 1);
    r.set_latency_us(10_000_000, now);
    // At 10 s a frame released 14 s after arrival is within 10 s + 5 s.
    frame(&mut r, &mut seq, 0, fs + 1, now + 4_000_000, now);
    assert_eq!(r.stats().too_early_packets, 1);
    assert!(r.holds_frames());
}

#[test]
fn feeds_past_the_limit_are_dropped() {
    let mut r = Receiver::new(ReliabilityConfig::default()).unwrap();
    let mut seq = 0;
    for feed in 0..=255u8 {
        frame(&mut r, &mut seq, feed, 0, 0, 0);
    }
    assert_eq!(r.stats().playout.feed_limit, 256 - 4);
    r.poll(10_000_000);
    assert_eq!(released(&mut r), 4);
}

#[test]
fn phone_stream_at_max_bitrate_with_a_grow_plays() {
    // 8 Mbit/s at 30 fps (the phone's highest step): ~33 KB frames.
    let mut r =
        Receiver::with_latency_max(ReliabilityConfig::with_latency(1_000_000), 10_000_000).unwrap();
    let (mut seq, mut out, mut peak) = (0, 0, 0);
    let frames = 25 * 30;
    for fs in 0..frames {
        let t = u64::from(fs) * 33_333;
        if fs == 3 * 30 {
            r.set_latency_us(10_000_000, t);
        }
        sized(&mut r, &mut seq, 0, fs, t, t, 33_333);
        r.poll(t);
        out += released(&mut r);
        peak = peak.max(r.playout.held_bytes());
    }
    r.poll(40_000_000);
    out += released(&mut r);
    assert_eq!(out, frames as usize);
    let s = r.stats();
    assert_eq!((s.too_early_packets, s.too_late_packets), (0, 0));
    assert_eq!((s.playout.overflow, s.playout.lost), (0, 0));
    // About 10 s of 1 MB/s held, well inside the default budget.
    assert!((9_000_000..12_000_000).contains(&peak), "{peak}");
}

#[test]
fn queued_start_that_drains_still_plays() {
    // The first 3 s sit in a 3.5 s queue (the warm-up takes it into the
    // offset), which drains by 0.5 s per s of capture; afterwards frames
    // arrive 3.5 s earlier than the clock expects (within the 5 s slack).
    let mut r = Receiver::new(ReliabilityConfig::with_latency(1_000_000)).unwrap();
    let (mut seq, mut out) = (0, 0);
    let frames = 20 * 30;
    for fs in 0..frames {
        let c = u64::from(fs) * 33_333;
        let delay = 3_500_000u64.saturating_sub(c.saturating_sub(3_000_000) / 2);
        let t = c + delay;
        frame(&mut r, &mut seq, 0, fs, c, t);
        r.poll(t);
        out += released(&mut r);
    }
    r.poll(60_000_000);
    out += released(&mut r);
    let s = r.stats();
    assert_eq!(s.too_early_packets, 0);
    assert_eq!(out, frames as usize);
    assert_eq!((s.too_late_packets, s.playout.lost), (0, 0));
}
