use super::*;

/// SWIRL-202: video on a 20 ms link, audio duplicated on it and on an
/// 80 ms link; then the video moves to the 80 ms link. No queue is
/// read from the slower link's delay, before or after the switch, and
/// duplicated audio counts once in the receive rate.
#[test]
fn two_links_of_different_delay_are_no_queue() {
    let mut est = Estimator::default();
    let offset: u64 = 7_000_000_000;
    let (mut seq, mut counter) = (0u32, 0u64);
    let mut frame_seq = 0u32;
    let mut push =
        |est: &mut Estimator, cap: u64, ft: FrameType, frags: u16, delays: &[(u8, u64)]| {
            for i in 0..frags {
                for (k, &(link, d)) in delays.iter().enumerate() {
                    counter += 1;
                    est.on_data_link(
                        &DataPacket {
                            arrival_us: cap + d + u64::from(i) * 300,
                            tx_counter: counter,
                            seq,
                            capture_ts: cap + offset,
                            frame_seq,
                            frame_type: ft,
                            frag_index: i,
                            frag_count: frags,
                            wire_len: 1200,
                        },
                        link,
                        k > 0,
                    );
                }
                seq += 1;
            }
            frame_seq += 1;
        };
    let mut max_q = 0;
    let mut video_link = (0u8, 20_000u64);
    for ms in (0..20_000u64).step_by(10) {
        let t = ms * 1000;
        if ms == 10_000 {
            video_link = (1, 80_000);
        }
        if ms % 30 == 0 {
            push(&mut est, t, FrameType::VideoDelta, 3, &[video_link]);
        }
        if ms % 20 == 0 {
            push(
                &mut est,
                t,
                FrameType::Audio,
                1,
                &[(0, 20_000), (1, 80_000)],
            );
        }
        let now = t + 85_000;
        if ms > 1_000 {
            max_q = max_q.max(est.queue_us(now).unwrap_or(0));
        }
    }
    assert!(max_q < 2_000, "queue {max_q} µs");
    // Video 3 × 1200 B per 30 ms (960 kbit/s) + audio 1200 B per 20 ms
    // (480 kbit/s), counted once: about 1440 kbit/s.
    let recv = est.recv_bps(20_085_000);
    assert!((1_300_000.0..1_600_000.0).contains(&recv), "{recv}");
    assert!(est.loss() < 0.001, "{}", est.loss());
}

/// SWIRL-345: video on two links, A clear and B with an 80 ms queue, the
/// newest video on A; then the video stops (gated) while the audio, copied
/// on both, keeps coming. Held audio is capped at the session's queue
/// (80 ms), not at A's, so B still reads its queue while it is a video
/// link.
#[test]
fn held_audio_on_two_links_keeps_the_larger_queue() {
    let mut est = Estimator::default();
    let mut pkts: Vec<(DataPacket, u8, bool)> = Vec::new();
    let mut seq = 0u32;
    let mut add = |links: &[u8], ft: FrameType, cap: u64| {
        for (k, &link) in links.iter().enumerate() {
            // B: 20 ms, plus an 80 ms queue from 2 s.
            let d = if link == 1 && cap >= 2_000_000 {
                100_000
            } else {
                20_000
            };
            let p = DataPacket {
                arrival_us: cap + d,
                tx_counter: u64::from(seq) * 4 + k as u64,
                seq,
                capture_ts: cap,
                frame_seq: seq,
                frame_type: ft,
                frag_index: 0,
                frag_count: 1,
                wire_len: 1200,
            };
            pkts.push((p, link, k > 0));
        }
        seq += 1;
    };
    for ms in (0..4_300u64).step_by(10) {
        // Video every 30 ms until 4 s, alternating, on A alone from 3.9 s
        // (B's last at 3.97 s, A's at 4.01 s); audio every 20 ms on both.
        if ms % 30 == 0 && ms < 4_000 {
            let link = u8::from(ms < 3_900 && (ms / 30) % 2 == 1);
            add(&[link], FrameType::VideoDelta, ms * 1000);
        }
        if ms % 20 == 0 {
            add(&[0, 1], FrameType::Audio, ms * 1000);
        }
    }
    pkts.sort_by_key(|(p, _, _)| p.arrival_us);
    // Audio from 4.11 s is held; B is a video link until 4.17 s.
    let now = 4_165_000;
    for (p, link, dup) in pkts.iter().filter(|(p, _, _)| p.arrival_us <= now) {
        est.on_data_link(p, *link, *dup);
    }
    let q = est.queue_us(now).expect("a queue");
    assert!(q >= 75_000, "queue {q} µs");
}

/// The video link builds a queue while the other link (audio only) is
/// clear: the session reads the video link's queue.
#[test]
fn the_video_links_queue_counts() {
    let mut est = Estimator::default();
    let mut counter = 0u64;
    for ms in (0..3_000u64).step_by(10) {
        let t = ms * 1000;
        // 1 s clear, then the video link's delay grows 100 ms per s.
        let extra = ms.saturating_sub(1_000) * 100;
        for (link, d, ft) in [
            (0u8, 20_000 + extra, FrameType::VideoDelta),
            (1u8, 80_000, FrameType::Audio),
        ] {
            counter += 1;
            est.on_data_link(
                &DataPacket {
                    arrival_us: t + d,
                    tx_counter: counter,
                    seq: counter as u32,
                    capture_ts: t,
                    frame_seq: counter as u32,
                    frame_type: ft,
                    frag_index: 0,
                    frag_count: 1,
                    wire_len: 1200,
                },
                link,
                false,
            );
        }
    }
    let q = est.queue_us(3_000_000 + 220_000).unwrap();
    assert!(q > 150_000, "{q}");
}

/// The offered-rate window stays bounded and follows the stream again
/// after a packet whose capture time is far from the others', and while
/// the capture time stands still.
#[test]
fn offered_window_is_bounded_for_any_capture_time() {
    let mut est = Estimator::default();
    let hour = 3_600_000_000u64;
    let (mut n, mut longest) = (0u32, 0);
    let mut push = |est: &mut Estimator, capture_ts: u64| {
        n += 1;
        // 1 ms apart: 1000 packets of 1200 B a second.
        let p = pkt(n, u64::from(n), hour + u64::from(n) * 1000);
        est.on_data(&DataPacket { capture_ts, ..p });
        longest = longest.max(est.offered.len());
        p.arrival_us
    };
    let mut now = hour;
    for _ in 0..1000 {
        now = push(&mut est, now + 1000);
    }
    let steady = est.offered_bps();
    assert!((9.0e6..10.0e6).contains(&steady), "{steady}");
    push(&mut est, now + hour);
    for _ in 0..20_000 {
        now = push(&mut est, now + 1000);
    }
    let after = est.offered_bps();
    assert!((9.0e6..10.0e6).contains(&after), "{after}");
    let still = now;
    for _ in 0..20_000 {
        push(&mut est, still);
    }
    assert!(longest <= MAX_OFFERED, "{longest} entries");
}
