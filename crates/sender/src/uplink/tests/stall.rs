use super::*;

#[test]
fn default_stall_config_is_off() {
    assert!(!StallConfig::default().any());
    assert!(
        StallConfig {
            audio_first: true,
            ..StallConfig::default()
        }
        .any()
    );
    let mut up = uplink(ReliabilityConfig::default());
    assert_eq!(*up.stall_config(), StallConfig::default());
    assert!(!up.stalled());
    assert!(!up.take_keyframe_wanted());
    // Reports are ignored while C is off.
    up.on_ingest_report(3, true, 0);
    up.queue_frame(0, FrameType::VideoKey, 0, vec![1; 100], 0)
        .unwrap();
    assert!(!up.stalled());
    assert_eq!(types(&drain_now(&mut up, 0)), [FrameType::VideoKey]);
}

#[test]
fn ack_stall_drops_video_keeps_audio_and_asks_for_a_keyframe() {
    let mut up = unpaced(StallConfig {
        ack_stall_us: Some(200_000),
        ..StallConfig::default()
    });
    let mut ing = TestIngest::new();
    let mut out = vec![up.hello(0).unwrap()];
    up.queue_frame(0, FrameType::VideoKey, 0, vec![1; 3000], 0)
        .unwrap();
    out.extend(drain_now(&mut up, 0));
    ing.take(out, 1_000);
    ing.answer(&mut up, 200_000);
    assert_eq!(up.unacked(), 0);
    // From 210 ms on nothing arrives (the uplink stalls).
    up.queue_frame(0, FrameType::VideoDelta, 210_000, vec![2; 3000], 210_000)
        .unwrap();
    let lost = drain_now(&mut up, 210_000);
    assert_eq!(types(&lost), [FrameType::VideoDelta]);
    up.queue_frame(0, FrameType::VideoDelta, 400_000, vec![2; 3000], 400_000)
        .unwrap();
    assert!(!up.stalled(), "190 ms without ACK progress");
    let lost2 = drain_now(&mut up, 400_000);
    assert_eq!(types(&lost2), [FrameType::VideoDelta]);
    // 200 ms after the first un-ACKed send: stalled. Video is dropped
    // (also a keyframe); config and audio still go.
    up.queue_frame(0, FrameType::VideoDelta, 410_000, vec![2; 3000], 410_000)
        .unwrap();
    assert!(up.stalled());
    assert_eq!(up.stats().stalls, 1);
    up.queue_frame(0, FrameType::VideoConfig, 420_000, vec![4; 20], 420_000)
        .unwrap();
    up.queue_frame(0, FrameType::VideoKey, 420_000, vec![5; 3000], 420_000)
        .unwrap();
    up.queue_frame(0, FrameType::Audio, 420_000, vec![6; 300], 420_000)
        .unwrap();
    let sent = drain_now(&mut up, 420_000);
    assert_eq!(types(&sent), [FrameType::VideoConfig, FrameType::Audio]);
    assert_eq!(
        dropped(&mut up),
        [
            (FrameType::VideoDelta, DropReason::Stalled, false),
            (FrameType::VideoKey, DropReason::Stalled, false),
        ]
    );
    assert_eq!(up.stats().frames_dropped_stalled, 2);
    assert!(!up.take_keyframe_wanted(), "not while stalled");
    // A NACK for the lost video: skipped while stalled.
    let first = lost[0].seq.unwrap();
    let mut nack = ing.seal(Body::Nack(Nack {
        ranges: vec![protocol::SeqRange {
            start: first,
            count: 1,
        }],
    }));
    up.on_datagram(&mut nack, 430_000).unwrap();
    assert!(drain_now(&mut up, 430_000).is_empty());
    assert_eq!(up.stats().stall_retransmits_skipped, 1);
    // Delivery comes back: the next ACK progress ends the state.
    ing.take(lost, 500_000);
    ing.take(lost2, 500_000);
    ing.take(sent, 500_000);
    ing.answer(&mut up, 600_000);
    assert!(!up.stalled());
    assert!(up.take_keyframe_wanted());
    assert!(!up.take_keyframe_wanted(), "once");
    // Deltas stay gated until a keyframe.
    up.queue_frame(0, FrameType::VideoDelta, 610_000, vec![2; 100], 610_000)
        .unwrap();
    up.queue_frame(0, FrameType::VideoKey, 620_000, vec![5; 100], 620_000)
        .unwrap();
    assert_eq!(
        dropped(&mut up),
        [(FrameType::VideoDelta, DropReason::Gated, false)]
    );
    assert_eq!(types(&drain_now(&mut up, 620_000)), [FrameType::VideoKey]);
}

#[test]
fn ack_stall_needs_unacked_data_and_one_alive_link() {
    let mut up = unpaced(StallConfig {
        ack_stall_us: Some(200_000),
        ..StallConfig::default()
    });
    // Nothing un-ACKed: no stall however long.
    up.queue_frame(0, FrameType::Audio, 5_000_000, vec![1; 100], 5_000_000)
        .unwrap();
    assert!(!up.stalled());
    drain_now(&mut up, 5_000_000);
    up.queue_frame(0, FrameType::VideoKey, 5_300_000, vec![1; 100], 5_300_000)
        .unwrap();
    assert!(up.stalled(), "un-ACKed for 300 ms");
    // A second alive link: the failover moves the video instead.
    up.add_link(9, LinkKind::Cellular).unwrap();
    let mut ing = TestIngest::new();
    let mut out = Vec::new();
    up.poll(5_310_000, &mut out).unwrap();
    let probe = out
        .iter_mut()
        .filter(|o| o.link_id == 9)
        .find_map(|o| match ing.opener.open(&mut o.bytes).unwrap().body {
            Body::Probe(p) if !p.is_reply => Some(p),
            _ => None,
        })
        .unwrap();
    let reply = protocol::reliability::probe_reply(&probe, 5_311_000).unwrap();
    let mut d = ing.seal(Body::Probe(reply));
    up.on_datagram_on(Some(9), &mut d, 5_320_000).unwrap();
    assert!(up.link_alive(9, 5_320_000));
    up.queue_frame(0, FrameType::VideoKey, 5_330_000, vec![1; 100], 5_330_000)
        .unwrap();
    assert!(!up.stalled());
    assert_eq!(types(&drain_now(&mut up, 5_330_000)), [FrameType::VideoKey]);
}

#[test]
fn ingest_reports_start_and_end_the_stall_state() {
    let mut up = unpaced(StallConfig {
        ingest_reports: true,
        ..StallConfig::default()
    });
    up.queue_frame(0, FrameType::VideoKey, 0, vec![1; 100], 0)
        .unwrap();
    drain_now(&mut up, 0);
    up.on_ingest_report(77, true, 10_000);
    assert!(!up.stalled(), "unknown link");
    up.on_ingest_report(3, true, 10_000);
    assert!(up.stalled());
    up.queue_frame(0, FrameType::VideoDelta, 20_000, vec![1; 100], 20_000)
        .unwrap();
    assert_eq!(
        dropped(&mut up),
        [(FrameType::VideoDelta, DropReason::Stalled, false)]
    );
    up.on_ingest_report(3, false, 30_000);
    assert!(!up.stalled());
    assert!(up.take_keyframe_wanted());
}

#[test]
fn audio_age_limit_and_audio_first() {
    // D: audio waits up to 1 s, video 500 ms (latency 2 s).
    let mut up = unpaced(StallConfig {
        audio_max_wait_us: Some(1_000_000),
        ..StallConfig::default()
    });
    up.queue_frame(0, FrameType::VideoKey, 0, vec![1; 100], 0)
        .unwrap();
    up.queue_frame(0, FrameType::Audio, 0, vec![2; 100], 0)
        .unwrap();
    up.queue_frame(0, FrameType::VideoDelta, 0, vec![3; 100], 0)
        .unwrap();
    up.queue_frame(0, FrameType::Audio, 0, vec![4; 100], 400_000)
        .unwrap();
    // At 600 ms the video is stale (the delta with the key), the audio
    // is not.
    let sent = drain_now(&mut up, 600_000);
    assert_eq!(types(&sent), [FrameType::Audio, FrameType::Audio]);
    assert_eq!(
        dropped(&mut up),
        [
            (FrameType::VideoKey, DropReason::Stale, true),
            (FrameType::VideoDelta, DropReason::Stale, false),
        ]
    );
    // Audio past its own limit goes too.
    up.queue_frame(0, FrameType::Audio, 0, vec![4; 100], 600_000)
        .unwrap();
    assert!(drain_now(&mut up, 1_600_001).is_empty());
    assert_eq!(
        dropped(&mut up),
        [(FrameType::Audio, DropReason::Stale, false)]
    );

    // Audio first: the audio frame queued behind the keyframe starts
    // first.
    let mut up = unpaced(StallConfig {
        audio_first: true,
        ..StallConfig::default()
    });
    up.queue_frame(0, FrameType::VideoKey, 0, vec![1; 3000], 0)
        .unwrap();
    up.queue_frame(0, FrameType::Audio, 0, vec![2; 100], 0)
        .unwrap();
    assert_eq!(
        types(&drain_now(&mut up, 0)),
        [FrameType::Audio, FrameType::VideoKey]
    );
}

#[test]
fn inflight_cap_holds_new_originals_until_acked() {
    // 1000 kbit/s × 100 ms = 12 500 B.
    let cap = StallConfig {
        inflight_cap_ms: Some(100),
        inflight_floor_bytes: 1_000,
        ..StallConfig::default()
    };
    let mut up = unpaced(cap);
    up.set_media_rate_kbps(1_000);
    let mut ing = TestIngest::new();
    let mut out = vec![up.hello(0).unwrap()];
    for _ in 0..3 {
        up.queue_frame(0, FrameType::VideoDelta, 0, vec![1; 10_000], 0)
            .unwrap();
    }
    up.queue_frame(0, FrameType::Audio, 0, vec![2; 300], 0)
        .unwrap();
    // Two frames start (0 and 10 000 B in flight before them); then
    // 20 000 B are over the cap.
    let sent = drain_now(&mut up, 0);
    assert_eq!(types(&sent), [FrameType::VideoDelta, FrameType::VideoDelta]);
    assert_eq!(up.next_send_us(), None, "held: no pacer wake-up");
    out.extend(sent);
    ing.take(out, 1_000);
    ing.answer(&mut up, 200_000);
    assert_eq!(
        types(&drain_now(&mut up, 200_000)),
        [FrameType::VideoDelta, FrameType::Audio]
    );

    // Audio exempt: the audio goes ahead of the held video.
    let mut up = unpaced(StallConfig {
        inflight_audio_exempt: true,
        ..cap
    });
    up.set_media_rate_kbps(1_000);
    for _ in 0..3 {
        up.queue_frame(0, FrameType::VideoDelta, 0, vec![1; 10_000], 0)
            .unwrap();
    }
    up.queue_frame(0, FrameType::Audio, 0, vec![2; 300], 0)
        .unwrap();
    assert_eq!(
        types(&drain_now(&mut up, 0)),
        [
            FrameType::VideoDelta,
            FrameType::VideoDelta,
            FrameType::Audio
        ]
    );
    assert_eq!(up.next_send_us(), None);
    assert_eq!(up.waiting_frames(), 1);
    // The floor applies without a rate; in-flight originals expire
    // with the latency budget (the waiting frame goes stale first).
    up.set_media_rate_kbps(0);
    assert_eq!(up.inflight_cap_bytes(), Some(1_000));
    assert!(drain_now(&mut up, 100_000).is_empty());
    up.queue_frame(0, FrameType::VideoKey, 2_000_001, vec![1; 100], 2_000_001)
        .unwrap();
    let sent = drain_now(&mut up, 2_000_001);
    assert_eq!(types(&sent), [FrameType::VideoKey]);
}

#[test]
fn inflight_cap_lets_audio_through_only_in_the_stall_state() {
    let mut up = unpaced(StallConfig {
        ack_stall_us: Some(200_000),
        inflight_cap_ms: Some(100),
        inflight_floor_bytes: 1_000,
        inflight_audio_exempt_in_stall: true,
        ..StallConfig::default()
    });
    up.set_media_rate_kbps(1_000);
    for _ in 0..2 {
        up.queue_frame(0, FrameType::VideoDelta, 0, vec![1; 10_000], 0)
            .unwrap();
    }
    up.queue_frame(0, FrameType::Audio, 0, vec![2; 300], 0)
        .unwrap();
    // Over the cap and not stalled: the audio waits behind it.
    assert_eq!(
        types(&drain_now(&mut up, 0)),
        [FrameType::VideoDelta, FrameType::VideoDelta]
    );
    assert_eq!(up.next_send_us(), None);
    // No ACK for 250 ms: stalled, and the audio goes over the cap.
    up.queue_frame(0, FrameType::Audio, 250_000, vec![2; 300], 250_000)
        .unwrap();
    assert!(up.stalled());
    assert_eq!(
        types(&drain_now(&mut up, 250_000)),
        [FrameType::Audio, FrameType::Audio]
    );
}
