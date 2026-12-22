use super::*;

#[test]
fn retransmits_go_first_share_the_bucket_and_control_bypasses_it() {
    let secret = [7u8; 32];
    let sid = 0x1122_3344_5566_7788;
    let mut up = uplink(ReliabilityConfig::default());
    let server = SessionKeys::derive(&secret, sid, Role::Server).sealer;
    let t0 = 1_000_000;
    up.queue_frame(0, FrameType::VideoKey, t0, vec![1; 8 * 1141], t0)
        .unwrap();
    let first = drain_paced(&mut up, t0);
    assert_eq!(first.len(), 8);
    let t1 = first.last().unwrap().0 + 10_000; // bucket full again
    // A big frame waits, then a NACK for seqs 1..=2 and a PROBE request.
    up.queue_frame(0, FrameType::VideoDelta, t1, vec![2; 10 * 1141], t1)
        .unwrap();
    let mut nack = server_datagram(
        &server,
        sid,
        Body::Nack(protocol::Nack {
            ranges: vec![protocol::SeqRange { start: 1, count: 2 }],
        }),
    );
    up.on_datagram(&mut nack, t1).unwrap();
    let mut probe = server_datagram(
        &server,
        sid,
        Body::Probe(protocol::Probe {
            probe_id: 9,
            is_reply: false,
            send_ts: 5,
            echo_ts: 0,
        }),
    );
    up.on_datagram(&mut probe, t1).unwrap();
    assert_eq!(up.next_timeout(), Some(0), "the probe reply is due now");
    let mut control = Vec::new();
    up.poll(t1, &mut control).unwrap();
    // The reply (and maybe an RTT probe of our own), never retransmits.
    assert!(!control.is_empty());
    assert!(control.iter().all(|o| o.packet_type == PacketType::Probe));
    // Retransmits first, then the new frame, all through the bucket:
    // 4 at t1, so only 2 of the new frame.
    let now = drain_now(&mut up, t1);
    let kinds: Vec<_> = now.iter().map(|o| (o.retransmit, o.seq.unwrap())).collect();
    assert_eq!(kinds, [(true, 1), (true, 2), (false, 8), (false, 9)]);
    // Control is never held back: a hello goes out with an empty bucket.
    assert!(!up.pacer.ready(t1));
    assert_eq!(up.hello(t1).unwrap().packet_type, PacketType::LinkHello);
    // Retransmits waiting only for a token: the wake-up is the token
    // time, not "now".
    let mut nack = server_datagram(
        &server,
        sid,
        Body::Nack(protocol::Nack {
            ranges: vec![protocol::SeqRange { start: 3, count: 1 }],
        }),
    );
    up.on_datagram(&mut nack, t1).unwrap();
    let due = up.next_timeout().unwrap();
    assert!(due > t1, "{due} <= {t1}");
    assert_eq!(Some(due), up.next_send_us());
    let o = up.poll_send(due).unwrap().unwrap();
    assert_eq!((o.retransmit, o.seq), (true, Some(3)));
}

#[test]
fn a_dropped_waiting_frame_leaves_no_seq_or_frame_seq_gap() {
    let secret = [7u8; 32];
    let sid = 0x1122_3344_5566_7788;
    // 800 ms budget: frames may wait 200 ms.
    let mut up = uplink(ReliabilityConfig::with_latency(800_000));
    up.queue_frame(0, FrameType::Audio, 0, vec![1; 100], 0)
        .unwrap();
    up.queue_frame(0, FrameType::Audio, 0, vec![2; 100], 0)
        .unwrap();
    up.queue_frame(0, FrameType::Audio, 150_000, vec![3; 100], 150_000)
        .unwrap();
    // At 200_001 µs the first two are stale, the third is not.
    let mut sent = drain_now(&mut up, 200_001);
    assert_eq!(sent.len(), 1);
    let dropped: Vec<_> = std::iter::from_fn(|| up.poll_dropped()).collect();
    assert_eq!(dropped.len(), 2);
    assert!(dropped.iter().all(|d| d.reason == DropReason::Stale
        && !d.needs_keyframe
        && d.frame_type == FrameType::Audio));
    let (h, p, _) = open(&secret, sid, &mut sent[0]);
    assert_eq!((h.seq, h.frame_seq, p), (0, 0, vec![3; 100]));
    assert_eq!(sent[0].frame_index, Some(0));
    assert_eq!(up.stats().frames_dropped_stale, 2);
    assert_eq!(up.stats().frames, 1);
}

#[test]
fn a_started_frame_always_finishes() {
    let secret = [7u8; 32];
    let sid = 0x1122_3344_5566_7788;
    let mut up = uplink(ReliabilityConfig::with_latency(800_000));
    up.queue_frame(0, FrameType::VideoKey, 0, vec![1; 40 * 1141], 0)
        .unwrap();
    // Start it, then oversleep far past the age limit.
    assert_eq!(drain_now(&mut up, 0).len(), 4);
    let mut rest = drain_paced(&mut up, 10_000_000);
    assert_eq!(rest.len(), 36);
    assert!(std::iter::from_fn(|| up.poll_dropped()).next().is_none());
    let (h, _, _) = open(&secret, sid, &mut rest.last_mut().unwrap().1);
    assert_eq!((h.frag_index, h.frag_count), (39, 40));
}

#[test]
fn a_stale_video_frame_drops_video_up_to_the_next_keyframe() {
    let secret = [7u8; 32];
    let sid = 0x1122_3344_5566_7788;
    let mut up = uplink(ReliabilityConfig::with_latency(800_000));
    let q = |up: &mut Uplink, ft, b: u8, t| {
        up.queue_frame(0, ft, t, vec![b; 10], t).unwrap();
    };
    q(&mut up, FrameType::VideoDelta, 1, 0); // stale
    q(&mut up, FrameType::Audio, 2, 0); // stale, on its own
    q(&mut up, FrameType::VideoDelta, 3, 100_000); // not stale, but undecodable
    q(&mut up, FrameType::Audio, 4, 100_000);
    q(&mut up, FrameType::VideoConfig, 5, 100_000);
    q(&mut up, FrameType::VideoKey, 6, 100_000);
    q(&mut up, FrameType::VideoDelta, 7, 100_000);
    let mut sent = drain_paced(&mut up, 200_001);
    let dropped: Vec<_> = std::iter::from_fn(|| up.poll_dropped())
        .map(|d| (d.frame_type, d.needs_keyframe))
        .collect();
    assert_eq!(
        dropped,
        [
            (FrameType::VideoDelta, false),
            (FrameType::VideoDelta, false),
            (FrameType::Audio, false),
        ],
        "a keyframe waits: no keyframe request"
    );
    let got: Vec<_> = sent
        .iter_mut()
        .map(|(_, o)| {
            let (h, p, _) = open(&secret, sid, o);
            (h.frame_type, h.frame_seq, p[0])
        })
        .collect();
    assert_eq!(
        got,
        [
            (FrameType::Audio, 0, 4),
            (FrameType::VideoConfig, 1, 5),
            (FrameType::VideoKey, 2, 6),
            (FrameType::VideoDelta, 3, 7),
        ]
    );

    // No keyframe waiting: a keyframe is needed, and later deltas are
    // dropped until one is queued.
    let mut up = uplink(ReliabilityConfig::with_latency(800_000));
    q(&mut up, FrameType::VideoKey, 1, 0);
    q(&mut up, FrameType::VideoDelta, 2, 100_000);
    assert!(drain_now(&mut up, 200_001).is_empty());
    let d: Vec<_> = std::iter::from_fn(|| up.poll_dropped()).collect();
    assert_eq!(d.len(), 2);
    assert!(d[0].needs_keyframe && !d[1].needs_keyframe);
    q(&mut up, FrameType::VideoDelta, 3, 200_001);
    let d = up.poll_dropped().unwrap();
    assert_eq!(
        (d.reason, d.frame_type),
        (DropReason::Gated, FrameType::VideoDelta)
    );
    q(&mut up, FrameType::Audio, 4, 200_001);
    q(&mut up, FrameType::VideoKey, 5, 200_001);
    q(&mut up, FrameType::VideoDelta, 6, 200_001);
    assert!(up.poll_dropped().is_none());
    let mut sent = drain_now(&mut up, 200_001);
    let got: Vec<_> = sent
        .iter_mut()
        .map(|o| {
            let (h, p, _) = open(&secret, sid, o);
            (h.seq, h.frame_seq, p[0])
        })
        .collect();
    assert_eq!(got, [(0, 0, 4), (1, 1, 5), (2, 2, 6)]);
    assert_eq!(up.stats().frames_dropped_gated, 1);
}

#[test]
fn a_nack_for_a_gone_chain_start_asks_for_a_keyframe() {
    let sid = 0x1122_3344_5566_7788;
    let server = SessionKeys::derive(&[7u8; 32], sid, Role::Server).sealer;
    let mut up = uplink(ReliabilityConfig::with_latency(800_000));
    up.set_pacing(PacingConfig::off());
    up.queue_frame(0, FrameType::VideoKey, 0, vec![1; 10], 0)
        .unwrap();
    up.queue_frame(0, FrameType::VideoDelta, 0, vec![2; 10], 0)
        .unwrap();
    assert_eq!(drain_now(&mut up, 0).len(), 2);
    up.queue_frame(0, FrameType::VideoDelta, 600_000, vec![3; 10], 600_000)
        .unwrap();
    assert_eq!(drain_now(&mut up, 600_000).len(), 1);
    // Seqs 0 and 1 expire; the NACK asks for them and the held seq 2.
    let now = 900_000;
    up.poll(now, &mut Vec::new()).unwrap();
    let nack = |up: &mut Uplink| {
        let mut d = server_datagram(
            &server,
            sid,
            Body::Nack(protocol::Nack {
                ranges: vec![protocol::SeqRange { start: 0, count: 3 }],
            }),
        );
        up.on_datagram(&mut d, now).unwrap();
    };
    nack(&mut up);
    assert!(up.take_keyframe_wanted());
    assert!(drain_now(&mut up, now).is_empty(), "seq 2 is undecodable");
    // The ingest is told all three will not come (SWIRL-284).
    assert_eq!(up.next_timeout(), Some(0));
    let mut control = Vec::new();
    up.poll(now, &mut control).unwrap();
    let mut opener = SessionKeys::derive(&[7u8; 32], sid, Role::Server).opener;
    let gone: Vec<_> = control
        .iter_mut()
        .filter_map(|o| match opener.open(&mut o.bytes).unwrap().body {
            Body::Control(c) if c.command == CMD_GONE => {
                protocol::Nack::from_gone_payload(c.payload)
            }
            _ => None,
        })
        .collect();
    assert_eq!(
        gone,
        [protocol::Nack {
            ranges: vec![protocol::SeqRange { start: 0, count: 3 }],
        }]
    );
    // Once per break.
    nack(&mut up);
    assert!(!up.take_keyframe_wanted());
}

#[test]
fn first_sends_carry_their_frame_mark_and_drops_their_capture_ts() {
    let mut up = uplink(ReliabilityConfig::with_latency(800_000));
    up.set_pacing(PacingConfig::off());
    up.queue_frame(0, FrameType::Audio, 100, vec![1; 50], 7)
        .unwrap();
    up.queue_frame(0, FrameType::VideoKey, 200, vec![2; 3 * 1141], 9)
        .unwrap();
    let out = drain_now(&mut up, 10);
    let marks: Vec<_> = out.iter().map(|o| o.frame.unwrap()).collect();
    assert_eq!(marks.len(), 4);
    assert_eq!(
        (marks[0].frame_type, marks[0].capture_ts, marks[0].frame_seq),
        (FrameType::Audio, 100, 0)
    );
    assert!(marks[0].first && marks[0].last);
    assert_eq!((marks[0].queued_us, marks[0].len), (7, 50));
    assert_eq!(
        marks[1..]
            .iter()
            .map(|m| (m.first, m.last, m.frame_seq, m.first_seq, m.frag_count))
            .collect::<Vec<_>>(),
        [
            (true, false, 1, 1, 3),
            (false, false, 1, 1, 3),
            (false, true, 1, 1, 3)
        ]
    );
    assert!(
        marks[1..]
            .iter()
            .all(|m| m.capture_ts == 200 && m.queued_us == 9)
    );
    // Clearing hands each waiting frame over with its capture time.
    up.queue_frame(0, FrameType::Audio, 300, vec![3; 10], 10)
        .unwrap();
    let mut seen = Vec::new();
    assert_eq!(
        up.clear_waiting_with(|d| seen.push((d.frame_type, d.capture_ts, d.len))),
        (1, 10)
    );
    assert_eq!(seen, [(FrameType::Audio, 300, 10)]);
}

/// SWIRL-285 wiring: a retransmit the ingest NACKs again, on the link it
/// answers on, halves the pacer's top speed if it went in a burst larger
/// than the bucket (SWIRL-319: a lone one does not); a set rate turns that
/// off.
#[test]
fn a_retransmit_nacked_again_backs_the_pacer_off() {
    let secret = [7u8; 32];
    let sid = 0x1122_3344_5566_7788;
    let server = SessionKeys::derive(&secret, sid, Role::Server).sealer;
    let nack = |start, count| {
        server_datagram(
            &server,
            sid,
            Body::Nack(protocol::Nack {
                ranges: vec![protocol::SeqRange { start, count }],
            }),
        )
    };
    // (rate, burst size, seqs NACKed again: start, count). (0, 6, (6, 1)):
    // only the tail of the burst is lost (a full modem queue).
    for (rate, count, (again, again_count)) in [
        (0, 1, (1, 1)),
        (0, 6, (1, 6)),
        (0, 6, (6, 1)),
        (9_000, 6, (1, 6)),
    ] {
        let mut up = uplink(ReliabilityConfig::default());
        up.set_pacing_rate(rate);
        let t0 = 1_000_000;
        up.queue_frame(0, FrameType::VideoKey, t0, vec![1; 8 * 1141], t0)
            .unwrap();
        let t1 = drain_paced(&mut up, t0).last().unwrap().0 + 10_000;
        up.on_datagram(&mut nack(1, count), t1).unwrap();
        let rtx = drain_paced(&mut up, t1);
        assert_eq!(rtx.len(), usize::from(count));
        assert!(rtx.iter().all(|(_, o)| o.retransmit));
        assert_eq!(up.pacer.backoff_pps(), None);
        // The same seqs NACKed again long after: the retransmits were lost.
        up.on_datagram(&mut nack(again, again_count), t1 + 500_000)
            .unwrap();
        let want = (rate == 0 && count > 4).then_some(2_000);
        assert_eq!(up.pacer.backoff_pps(), want, "rate {rate} count {count}");
    }
}

/// SWIRL-337: under the repair back-off a retransmit also needs its own
/// token, but media filling the shared bucket never shuts it out: it goes
/// at the next shared token once its own is there, inside its deadline
/// and long before the media backlog is out.
#[test]
fn a_backed_off_retransmit_still_goes_behind_a_media_backlog() {
    let secret = [7u8; 32];
    let sid = 0x1122_3344_5566_7788;
    let server = SessionKeys::derive(&secret, sid, Role::Server).sealer;
    let nack = || {
        server_datagram(
            &server,
            sid,
            Body::Nack(protocol::Nack {
                ranges: vec![protocol::SeqRange { start: 1, count: 6 }],
            }),
        )
    };
    let mut up = uplink(ReliabilityConfig::default());
    let t0 = 1_000_000;
    up.queue_frame(0, FrameType::VideoKey, t0, vec![1; 8 * 1141], t0)
        .unwrap();
    let t1 = drain_paced(&mut up, t0).last().unwrap().0 + 10_000;
    up.on_datagram(&mut nack(), t1).unwrap();
    drain_paced(&mut up, t1);
    // The burst NACKed again: backed off, and the 6 queued once more,
    // together with a 100-datagram frame.
    let t2 = t1 + 500_000;
    up.on_datagram(&mut nack(), t2).unwrap();
    assert_eq!(up.pacer.backoff_pps(), Some(2_000));
    up.queue_frame(0, FrameType::VideoKey, t2, vec![2; 100 * 1141], t2)
        .unwrap();
    let out = drain_paced(&mut up, t2);
    let rtx: Vec<u64> = out
        .iter()
        .filter(|(_, o)| o.retransmit)
        .map(|(t, _)| *t)
        .collect();
    let media_end = out.iter().map(|(t, _)| *t).max().unwrap();
    assert_eq!(rtx.len(), 6);
    // Their own bucket's depth at once, then one per 0.5 ms (2000 pps).
    let last = *rtx.last().unwrap();
    assert!(
        last <= t2 + 1_500,
        "last retransmit {} ms in",
        (last - t2) / 1000
    );
    assert!(media_end >= t2 + 20_000, "media drains meanwhile");
    assert!(last < t0 + ReliabilityConfig::default().latency_us);
}

/// SWIRL-337: every copy of six audio frames is lost (the network keeps
/// eating them), so the ingest NACKs them again and again, and their
/// retransmits count as lost and back the pacer off (SWIRL-285). That may
/// slow the repair, never new media: no frame waits until it is stale.
/// Fake clock in 1 ms steps, no network delay, 800 ms latency (a frame that
/// waits 200 ms is dropped). Phone and ingest run 11 ms in every 50 (a CPU
/// quota): frames made during a stall are handed over when it ends.
#[test]
fn hopeless_retransmits_never_starve_new_media() {
    let config = ReliabilityConfig::with_latency(800_000);
    let mut up = uplink(config);
    let mut ing = TestIngest::with_config(config);
    let t0 = 1_000_000;
    ing.take(vec![up.hello(t0).unwrap()], t0);
    let (mut audio, mut lost, mut control) = (0, BTreeSet::new(), Vec::new());
    let (mut next_video, mut next_audio) = (0, 0);
    for ms in (0..1_500u64).filter(|ms| ms % 50 < 11) {
        let t = t0 + ms * 1_000;
        while next_video <= ms {
            let video = if next_video == 0 {
                FrameType::VideoKey
            } else {
                FrameType::VideoDelta
            };
            let capture = t0 + next_video * 1_000;
            up.queue_frame(0, video, capture, vec![1; 2 * 1141], t)
                .unwrap();
            next_video += 33;
        }
        while next_audio <= ms {
            let capture = t0 + next_audio * 1_000;
            up.queue_frame(0, FrameType::Audio, capture, vec![2; 200], t)
                .unwrap();
            next_audio += 21;
        }
        up.poll(t, &mut control).unwrap();
        let mut out = std::mem::take(&mut control);
        out.extend(drain_now(&mut up, t));
        for mut o in out {
            if o.frame
                .is_some_and(|m| m.first && m.frame_type == FrameType::Audio)
            {
                audio += 1;
                if (10..16).contains(&audio) {
                    lost.insert(o.seq.unwrap());
                }
            }
            if o.seq.is_some_and(|s| lost.contains(&s)) {
                continue;
            }
            let p = ing.opener.open(&mut o.bytes).unwrap();
            match p.body {
                Body::Data(m) => ing.rx.on_data(&m, p.tx_counter, t),
                Body::Probe(pr) => ing.rx.on_probe(&pr, t),
                _ => {}
            }
        }
        ing.answer(&mut up, t);
    }
    let st = up.stats();
    assert!(st.retransmits > 50, "retransmits kept going: {st:?}");
    assert!(up.pacer.backoff_pps().is_some(), "and backed the pacer off");
    assert_eq!(
        (st.frames_dropped_stale, st.frames_dropped_gated),
        (0, 0),
        "{st:?}"
    );
}
