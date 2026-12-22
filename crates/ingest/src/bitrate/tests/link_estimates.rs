use super::*;

// ----- SWIRL-36: per-link estimates -----

/// Two links for [`Estimator::link_estimate`]: a frame every 20 ms
/// (one packet), video on link 0 for `video_on_0` of every 4 frames and
/// on link 1 otherwise, audio every 20 ms copied on both. Link 0: 10 ms,
/// steady; link 1: 30 ms, frames alternately 0 and 8 ms later, plus
/// `extra1(t)`. `drop0(i)`: video packet `i` on link 0 is lost.
fn estimate_run(
    est: &mut Estimator,
    from_ms: u64,
    to_ms: u64,
    video_on_0: u64,
    extra1: fn(u64) -> u64,
    drop0: fn(u64) -> bool,
    seq: &mut u32,
) {
    let mut pkts = Vec::new();
    for i in from_ms / 20..to_ms / 20 {
        let t = i * 20_000;
        let s = *seq;
        *seq += 2;
        let jit1 = if i % 2 == 0 { 0 } else { 8_000 };
        let p = |seq: u32, ft: FrameType, at: u64, counter: u64| DataPacket {
            arrival_us: at,
            tx_counter: counter,
            seq,
            capture_ts: t,
            frame_seq: seq,
            frame_type: ft,
            frag_index: 0,
            frag_count: 1,
            wire_len: 1200,
        };
        let c = u64::from(s) * 3;
        if i % 4 < video_on_0 {
            if !drop0(i) {
                pkts.push((p(s, FrameType::VideoDelta, t + 10_000, c), 0u8));
            }
        } else {
            pkts.push((
                p(s, FrameType::VideoDelta, t + 30_000 + jit1 + extra1(t), c),
                1,
            ));
        }
        pkts.push((p(s + 1, FrameType::Audio, t + 10_000, c + 1), 0));
        pkts.push((
            p(
                s + 1,
                FrameType::Audio,
                t + 30_000 + jit1 + extra1(t),
                c + 2,
            ),
            1,
        ));
    }
    pkts.sort_by_key(|(p, _)| p.arrival_us);
    let mut seen = std::collections::HashSet::new();
    for (p, link) in pkts {
        let dup = !seen.insert(p.seq);
        est.on_data_link(&p, link, dup);
    }
}

fn none(_: u64) -> u64 {
    0
}
fn queue_after_2s(t: u64) -> u64 {
    if t >= 2_000_000 { 20_000 } else { 0 }
}
fn keep(_: u64) -> bool {
    false
}
fn every_tenth(i: u64) -> bool {
    i.is_multiple_of(10)
}

#[test]
fn link_estimates_queue_jitter_video_share_and_loss() {
    let mut est = Estimator::default();
    let mut seq = 0;
    // Video split 3:1; from 2 s on link 1 has a 20 ms queue.
    estimate_run(&mut est, 0, 3_000, 3, queue_after_2s, keep, &mut seq);
    let now = 3_040_000;
    let a = est.link_estimate(0, now).unwrap();
    let b = est.link_estimate(1, now).unwrap();
    assert_eq!(a.queue_us, Some(0));
    let qb = b.queue_us.unwrap();
    assert!((19_000..=21_000).contains(&qb), "link 1 queue {qb}");
    // Link 0 is steady; on link 1 every 20 ms step changes the delay
    // by 8 ms and a video frame next to an audio one by 0 (1 in 5
    // frame changes): RFC 3550 jitter tends to the mean |D| of 6.4 ms.
    assert!(a.jitter_us < 500, "{a:?}");
    assert!((6_000..=6_800).contains(&b.jitter_us), "{b:?}");
    assert_eq!((a.video_share_permille, b.video_share_permille), (750, 250));
    // The video is split: no per-link loss.
    assert_eq!((a.loss_permyriad, b.loss_permyriad), (None, None));
    assert!(est.link_estimate(9, now).is_none());

    // All video on link 0, which loses every tenth video packet: the
    // loss is its own; link 1 (audio copies only) has none to show.
    let mut est = Estimator::default();
    let mut seq = 0;
    estimate_run(&mut est, 0, 3_000, 4, none, every_tenth, &mut seq);
    let a = est.link_estimate(0, 3_040_000).unwrap();
    let b = est.link_estimate(1, 3_040_000).unwrap();
    assert_eq!((a.video_share_permille, b.video_share_permille), (1000, 0));
    // 5 of 50 video packets a second, of 100 first sends on link 0
    // (4 or 5 in the last second, by where its edge falls).
    let la = a.loss_permyriad.unwrap();
    assert!((400..=550).contains(&la), "link 0 loss {la}");
    assert_eq!(b.loss_permyriad, None);
    assert!(est.loss() > 0.04, "{}", est.loss());

    // One link: the session's loss.
    let mut est = Estimator::default();
    est.on_data(&pkt(0, 0, 1_000));
    est.on_data(&pkt(2, 2, 2_000));
    let e = est.link_estimate(0, 3_000).unwrap();
    assert_eq!(e.loss_permyriad, Some((est.loss() * 10_000.0) as u16));
    assert_eq!(e.video_share_permille, 1000);
}
