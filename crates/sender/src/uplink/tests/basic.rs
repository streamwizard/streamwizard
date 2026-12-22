use super::*;
use protocol::fragment;

#[test]
fn uplink_to_receiver_and_back() {
    let secret = [7u8; 32];
    let sid = 0x1122_3344_5566_7788;
    let mut up = Uplink::new(
        sid,
        &secret,
        3,
        LinkKind::Wifi,
        ReliabilityConfig::default(),
    )
    .unwrap();
    let server = SessionKeys::derive(&secret, sid, Role::Server);
    let (sealer, mut opener) = (server.sealer, server.opener);
    let mut rx = Receiver::new(ReliabilityConfig::default()).unwrap();

    let mut out = vec![up.hello(0).unwrap()];
    let data = vec![9u8; 3000];
    up.queue_frame(0, FrameType::VideoKey, 0, data.clone(), 0)
        .unwrap();
    // Three fragments fit the bucket (4): all go at once.
    let frags = drain_now(&mut up, 0);
    assert_eq!(frags.len(), 3);
    assert_eq!(frags[0].frame_started, Some(3000));
    assert!(frags[1..].iter().all(|o| o.frame_started.is_none()));
    assert!(frags.iter().all(|o| o.frame_index == Some(0)));
    out.extend(frags);
    assert_eq!(out.len(), 4); // hello + 3 fragments
    for mut o in out {
        let p = opener.open(&mut o.bytes).unwrap();
        assert_eq!(p.link_id, 3);
        if let Body::Data(m) = p.body {
            rx.on_data(&m, p.tx_counter, 1_000);
        }
    }
    rx.poll(200_000);
    let mut replies = Vec::new();
    while let Some(b) = rx.poll_transmit() {
        let packet = Packet {
            link_id: 3,
            session_id: sid,
            tx_counter: 0,
            body: b,
        };
        let mut buf = vec![0u8; MAX_DATAGRAM];
        let n = sealer.seal(&packet, &mut buf).unwrap().len;
        buf.truncate(n);
        replies.push(buf);
    }
    assert!(!replies.is_empty());
    for mut r in replies {
        up.on_datagram(&mut r, 200_000).unwrap();
    }
    assert_eq!(up.unacked(), 0, "the ACK covered all three fragments");
    rx.poll(2_001_000);
    let frames: Vec<_> = std::iter::from_fn(|| rx.poll_event())
        .filter_map(|e| match e {
            ReceiverEvent::Frame(f) => Some(f),
            _ => None,
        })
        .collect();
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0].data, data);
}

#[test]
fn first_seq_hello_and_feedback() {
    let secret = [3u8; 32];
    let sid = 0x0102_0304_0506_0708;
    let mut up = Uplink::new(
        sid,
        &secret,
        0,
        LinkKind::Cellular,
        ReliabilityConfig::default(),
    )
    .unwrap();
    assert!(up.set_first_seq(u32::MAX - 1));
    assert_eq!(up.first_seq(), u32::MAX - 1);
    let server = SessionKeys::derive(&secret, sid, Role::Server);
    let (sealer, mut opener) = (server.sealer, server.opener);

    let mut out = vec![up.hello(5).unwrap()];
    up.queue_frame(0, FrameType::Audio, 0, vec![1; 2000], 5)
        .unwrap();
    assert!(up.set_first_seq(7), "a queued frame has no seqs yet");
    assert!(up.set_first_seq(u32::MAX - 1));
    out.extend(drain_now(&mut up, 5));
    assert!(!up.set_first_seq(7), "only before the first frame");
    let seqs: Vec<_> = out.iter().filter_map(|o| o.seq).collect();
    assert_eq!(seqs, [u32::MAX - 1, u32::MAX], "wrapping from first_seq");
    match opener.open(&mut out[0].bytes).unwrap().body {
        Body::LinkHello(h) => {
            assert_eq!(h.first_seq, u32::MAX - 1);
            assert_eq!(h.link_kind, LinkKind::Cellular);
            assert_eq!(h.client_version, CLIENT_VERSION);
        }
        other => panic!("{other:?}"),
    }

    let packet = Packet {
        link_id: 0,
        session_id: sid,
        tx_counter: 0,
        body: Body::Feedback(protocol::Feedback {
            target_bitrate_kbps: 4500,
            keyframe_request: true,
            links: Vec::new(),
            fec_parity_pct: None,
            latency_ms: None,
        }),
    };
    let mut buf = vec![0u8; MAX_DATAGRAM];
    let n = sealer.seal(&packet, &mut buf).unwrap().len;
    assert_eq!(
        up.on_datagram(&mut buf[..n], 10).unwrap(),
        Incoming::Feedback {
            keyframe_request: true,
            target_bitrate_kbps: 4500
        }
    );
    assert_eq!(up.stats().keyframe_requests, 1);
    assert_eq!(up.ingest_latency_ms(), None);

    // SWIRL-391: the ingest's delay is kept until a FEEDBACK brings another.
    for (tx_counter, latency_ms) in [(1, Some(2500)), (2, None)] {
        let packet = Packet {
            tx_counter,
            body: Body::Feedback(protocol::Feedback {
                target_bitrate_kbps: 4500,
                keyframe_request: false,
                links: Vec::new(),
                fec_parity_pct: None,
                latency_ms,
            }),
            ..packet.clone()
        };
        let n = sealer.seal(&packet, &mut buf).unwrap().len;
        up.on_datagram(&mut buf[..n], 20).unwrap();
        assert_eq!(up.ingest_latency_ms(), Some(2500));
    }
}

#[test]
fn client_version_is_the_crate_version() {
    let v = CLIENT_VERSION;
    assert_eq!(
        format!("{}.{}.{}", v.major, v.minor, v.patch),
        env!("CARGO_PKG_VERSION")
    );
}

/// The fragments handed out one by one are exactly what `fragment`
/// cuts, sealed in seq order with rising counters, and pacing leaves
/// `capture_ts` alone.
#[test]
fn fragments_match_fragment_and_seal_in_seq_order() {
    let secret = [7u8; 32];
    let sid = 0x1122_3344_5566_7788;
    let mut up = uplink(ReliabilityConfig::default());
    assert!(up.set_first_seq(u32::MAX - 3));
    let data: Vec<u8> = (0..20_000u32).map(|i| (i * 7) as u8).collect();
    up.queue_frame(0, FrameType::VideoKey, 123_456, data.clone(), 1_000)
        .unwrap();
    let sent = drain_paced(&mut up, 1_000);
    let mut next = u32::MAX - 3;
    let want: Vec<_> = fragment(
        FrameInfo {
            pts_offset: 0,
            feed_id: 0,
            frame_seq: 0,
            capture_ts: 123_456,
            frame_type: FrameType::VideoKey,
            priority: 2,
        },
        &data,
        &mut next,
    )
    .unwrap()
    .map(|p| (p.header, p.payload.to_vec()))
    .collect();
    assert_eq!(sent.len(), want.len());
    let mut last_counter = None;
    for ((_, mut o), (header, payload)) in sent.into_iter().zip(want) {
        let (h, p, counter) = open(&secret, sid, &mut o);
        assert_eq!((h, p), (header, payload));
        assert!(last_counter.is_none_or(|c| counter > c));
        last_counter = Some(counter);
    }
}

#[test]
fn data_is_paced_at_eight_per_ms_at_most() {
    let mut up = uplink(ReliabilityConfig::default());
    // A 6 Mbit/s keyframe: ~150 datagrams.
    up.queue_frame(0, FrameType::VideoKey, 0, vec![1; 150 * 1141], 0)
        .unwrap();
    up.queue_frame(0, FrameType::VideoDelta, 0, vec![2; 20_000], 0)
        .unwrap();
    let sent = drain_paced(&mut up, 0);
    assert_eq!(sent.len(), 150 + 18);
    let times: Vec<u64> = sent.iter().map(|(t, _)| *t).collect();
    let mut j = 0;
    for i in 0..times.len() {
        while times[j] + 1000 < times[i] {
            j += 1;
        }
        assert!(i - j < 8, "{} in 1 ms at {}", i - j + 1, times[i]);
    }
    // 4 at once, then 4 per ms, 2 per wake (SWIRL-373: the bucket keeps
    // 500 µs of room), so 82 wakes of 2, the last at 164 × 250 µs.
    assert_eq!(times.iter().filter(|&&t| t == 0).count(), 4);
    assert_eq!(*times.last().unwrap(), 164 * 250);
    assert!(times.chunk_by(|a, b| a == b).all(|w| w.len() <= 4));
    assert_eq!(times.chunk_by(|a, b| a == b).count(), 1 + 164 / 2);
    // Frames in order, never interleaved.
    let idx: Vec<_> = sent.iter().map(|(_, o)| o.frame_index.unwrap()).collect();
    assert!(idx.windows(2).all(|w| w[0] <= w[1]));
    // Pacing off: everything at once.
    let mut up = uplink(ReliabilityConfig::default());
    up.set_pacing(PacingConfig::off());
    up.queue_frame(0, FrameType::VideoKey, 0, vec![1; 150 * 1141], 0)
        .unwrap();
    assert_eq!(drain_now(&mut up, 0).len(), 150);
    assert_eq!(up.next_send_us(), None);
}
