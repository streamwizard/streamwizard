use super::*;

/// SWIRL-212: link shares set on a running uplink split the video from
/// the next packet on, change live, and an empty list is the failover
/// again; the per-link stats report what really went out.
#[test]
fn link_shares_split_the_video_and_change_live() {
    let secret = [7u8; 32];
    let sid = 0x1122_3344_5566_7788;
    let mut up = uplink(ReliabilityConfig::default());
    up.set_pacing(PacingConfig::off());
    up.add_link(9, LinkKind::Cellular).unwrap();
    let server = SessionKeys::derive(&secret, sid, Role::Server);
    let (sealer, mut opener) = (server.sealer, server.opener);
    let t0 = 1_000_000;
    let mut out = Vec::new();
    up.poll(t0, &mut out).unwrap();
    let probes: Vec<_> = out
        .iter_mut()
        .filter_map(|o| {
            let (link, _, _, _, pr) = peek(&mut opener, o);
            pr.filter(|p| p.probe_id & LINK_PROBE_BIT != 0)
                .map(|p| (link, p))
        })
        .collect();
    for (link, p) in probes {
        let rtt = if link == 9 { 20_000 } else { 80_000 };
        let reply = protocol::reliability::probe_reply(&p, 5).unwrap();
        let mut d = server_datagram(&sealer, sid, Body::Probe(reply));
        up.on_datagram_on(Some(link), &mut d, t0 + rtt).unwrap();
        // The frame trace's `rx` line gets the sample (SWIRL-279).
        let rx = up.last_rx().unwrap();
        assert_eq!((rx.packet_type, rx.rtt_us), (PacketType::Probe, Some(rtt)));
    }
    let now = t0 + 80_000;
    assert!(up.link_alive(3, now) && up.link_alive(9, now));
    // The failover: all video on the faster link 9.
    up.set_scheduler(Box::new(crate::links::Failover::default()));
    let send = |up: &mut Uplink, n: usize| {
        let mut by_link = BTreeMap::<u8, usize>::new();
        for i in 0..n {
            let ft = if i == 0 {
                FrameType::VideoKey
            } else {
                FrameType::VideoDelta
            };
            up.queue_frame(0, ft, now, vec![i as u8; 100], now).unwrap();
            for o in drain_now(up, now) {
                assert!(!o.duplicate, "video goes on one link");
                *by_link.entry(o.link_id).or_default() += 1;
            }
        }
        by_link
    };
    assert_eq!(send(&mut up, 10), BTreeMap::from([(9, 10)]));

    // 90 % on the slow link 3.
    up.set_link_shares(&[(3, 90), (9, 10)]);
    assert_eq!(send(&mut up, 100), BTreeMap::from([(3, 90), (9, 10)]));
    assert_eq!(up.primary_link(now), 3, "the largest share");
    // Live change: 50/50 from the next packet.
    up.set_link_shares(&[(3, 50), (9, 50)]);
    assert_eq!(send(&mut up, 100), BTreeMap::from([(3, 50), (9, 50)]));
    // Audio still on both links.
    up.queue_frame(0, FrameType::Audio, now, vec![2; 100], now)
        .unwrap();
    let audio = drain_now(&mut up, now);
    assert_eq!(audio.iter().map(|o| o.link_id).collect::<Vec<_>>(), [3, 9]);
    let mut ls = Vec::new();
    up.link_stats(now, &mut ls);
    let video: Vec<_> = ls.iter().map(|l| (l.link_id, l.video_sent)).collect();
    assert_eq!(video, [(3, 140), (9, 70)]);
    let share: Vec<_> = ls.iter().map(|l| l.video_share_permille).collect();
    assert_eq!(share, [666, 333]);
    // A link id without a share gets no video; empty = the automatic
    // split (SWIRL-37) again: one link per video packet (`send`
    // checks), with the limits set before.
    up.set_link_shares(&[(3, 100)]);
    assert_eq!(send(&mut up, 20), BTreeMap::from([(3, 20)]));
    up.set_link_limits(&[(3, 0)], crate::links::WhenAlone::UseFully);
    up.set_link_shares(&[]);
    assert_eq!(send(&mut up, 20), BTreeMap::from([(9, 20)]));
}

/// Two links, both heard from: video on the faster one, audio and
/// retransmits on both, every copy with its own counter (§4.3), NACKs
/// counted against the link the original went on.
#[test]
fn two_links_failover_duplicates_and_nack_attribution() {
    let secret = [7u8; 32];
    let sid = 0x1122_3344_5566_7788;
    let mut up = uplink(ReliabilityConfig::default());
    up.set_pacing(PacingConfig::off());
    up.add_link(9, LinkKind::Cellular).unwrap();
    assert_eq!(up.add_link(9, LinkKind::Wifi), Err(LinkError::Exists(9)));
    assert_eq!(up.link_ids(), [3, 9]);
    // The SWIRL-201 policy (the default is SWIRL-37's `Auto`).
    up.set_scheduler(Box::new(crate::links::Failover::default()));
    let server = SessionKeys::derive(&secret, sid, Role::Server);
    let (sealer, mut opener) = (server.sealer, server.opener);

    // Each link sends its own probe (two links); answer link 9's at
    // 20 ms and link 3's at 80 ms, each on its own socket.
    let t0 = 1_000_000;
    let mut out = Vec::new();
    up.poll(t0, &mut out).unwrap();
    let mut probes: Vec<_> = out
        .iter_mut()
        .filter_map(|o| {
            let (link, _, _, _, pr) = peek(&mut opener, o);
            pr.filter(|p| p.probe_id & LINK_PROBE_BIT != 0)
                .map(|p| (link, p))
        })
        .collect();
    probes.sort_by_key(|(l, _)| *l);
    assert_eq!(probes.iter().map(|(l, _)| *l).collect::<Vec<_>>(), [3, 9]);
    for (link, p) in probes {
        let rtt = if link == 9 { 20_000 } else { 80_000 };
        let reply = protocol::reliability::probe_reply(&p, 5).unwrap();
        let mut d = server_datagram(&sealer, sid, Body::Probe(reply));
        up.on_datagram_on(Some(link), &mut d, t0 + rtt).unwrap();
    }
    let now = t0 + 80_000;
    assert!(up.link_alive(3, now) && up.link_alive(9, now));
    assert_eq!(up.primary_link(now), 9);

    up.queue_frame(0, FrameType::VideoKey, now, vec![1; 2 * 1141], now)
        .unwrap();
    up.queue_frame(0, FrameType::Audio, now, vec![2; 100], now)
        .unwrap();
    let mut sent = drain_now(&mut up, now);
    let got: Vec<_> = sent
        .iter_mut()
        .map(|o| {
            let (link, counter, _, seq, _) = peek(&mut opener, o);
            assert_eq!(link, o.link_id);
            (link, seq.unwrap(), o.duplicate, counter)
        })
        .collect();
    assert_eq!(
        got.iter().map(|g| (g.0, g.1, g.2)).collect::<Vec<_>>(),
        [(9, 0, false), (9, 1, false), (3, 2, false), (9, 2, true)]
    );
    let counters: BTreeSet<_> = got.iter().map(|g| g.3).collect();
    assert_eq!(counters.len(), got.len(), "no counter twice");
    assert_eq!((up.stats().data_sent, up.stats().duplicates), (3, 1));

    // A NACK for seqs 0..=2: originals of link 9 (0, 1) and of both
    // (2); the retransmits go on both links.
    let mut nack = server_datagram(
        &sealer,
        sid,
        Body::Nack(protocol::Nack {
            ranges: vec![protocol::SeqRange { start: 0, count: 3 }],
        }),
    );
    up.on_datagram_on(Some(3), &mut nack, now + 1).unwrap();
    let mut re = drain_now(&mut up, now + 1);
    assert_eq!(re.len(), 6);
    assert!(re.iter().all(|o| o.retransmit));
    for o in &mut re {
        let (_, c, _, _, _) = peek(&mut opener, o);
        assert!(!counters.contains(&c), "retransmits get new counters");
    }
    let mut ls = Vec::new();
    up.link_stats(now + 1, &mut ls);
    let l3 = ls.iter().find(|l| l.link_id == 3).unwrap();
    let l9 = ls.iter().find(|l| l.link_id == 9).unwrap();
    assert_eq!((l3.data_sent, l3.nacked, l3.video_sent), (1, 1, 0));
    assert_eq!((l9.data_sent, l9.nacked, l9.video_sent), (3, 3, 2));
    assert_eq!((l3.retransmits, l9.retransmits), (3, 3));
    assert!(l9.primary && !l3.primary);
    assert_eq!(l9.video_share_permille, 1000);
    assert_eq!((l3.srtt_us, l9.srtt_us), (80_000, 20_000));
    // The same NACK again counts nothing more.
    let mut nack = server_datagram(
        &sealer,
        sid,
        Body::Nack(protocol::Nack {
            ranges: vec![protocol::SeqRange { start: 0, count: 3 }],
        }),
    );
    up.on_datagram_on(Some(3), &mut nack, now + 2).unwrap();
    up.link_stats(now + 2, &mut ls);
    assert_eq!(ls.iter().map(|l| l.nacked).sum::<u64>(), 4);

    // Link 9 goes quiet: after the link timeout it is dead while 3 is
    // still heard, and the video moves to 3 at once.
    let later = now + DEFAULT_LINK_TIMEOUT_US + 10_000;
    let mut ack = server_datagram(
        &sealer,
        sid,
        Body::Ack(protocol::Ack {
            next_expected: 3,
            ranges: Vec::new(),
        }),
    );
    up.on_datagram_on(Some(3), &mut ack, later).unwrap();
    assert!(!up.link_alive(9, later) && up.link_alive(3, later));
    up.queue_frame(0, FrameType::VideoDelta, later, vec![3; 50], later)
        .unwrap();
    let o = drain_now(&mut up, later);
    assert_eq!(o.iter().map(|o| o.link_id).collect::<Vec<_>>(), [3]);

    // A probe request is answered on the link it came in on.
    let mut req = server_datagram(
        &sealer,
        sid,
        Body::Probe(Probe {
            probe_id: 1,
            is_reply: false,
            send_ts: 9,
            echo_ts: 0,
        }),
    );
    up.on_datagram_on(Some(9), &mut req, later).unwrap();
    let mut out = Vec::new();
    up.poll(later, &mut out).unwrap();
    let reply = out
        .iter_mut()
        .find_map(|o| {
            let (link, _, _, _, pr) = peek(&mut opener, o);
            pr.filter(|p| p.is_reply).map(|_| link)
        })
        .unwrap();
    assert_eq!(reply, 9);
    // The last link cannot be removed.
    assert!(up.remove_link(3));
    assert!(!up.remove_link(9));
    assert_eq!(up.link_ids(), [9]);
}

/// One link: no link probes, the session's probes and every packet on
/// it, no duplicates (the behaviour before SWIRL-201).
#[test]
fn one_link_sends_no_link_probes_and_no_duplicates() {
    let mut up = uplink(ReliabilityConfig::default());
    let mut out = Vec::new();
    up.poll(0, &mut out).unwrap();
    assert_eq!(out.len(), 1, "the session's first probe");
    assert!(out.iter().all(|o| o.link_id == 3 && !o.duplicate));
    up.queue_frame(0, FrameType::Audio, 0, vec![1; 100], 0)
        .unwrap();
    let o = drain_now(&mut up, 0);
    assert_eq!(o.len(), 1);
    assert!(o[0].last_copy && !o[0].duplicate);
    assert_eq!(up.stats().duplicates, 0);
}

#[test]
fn gauges_and_clear() {
    let mut up = uplink(ReliabilityConfig::default());
    up.queue_frame(0, FrameType::VideoKey, 0, vec![1; 10 * 1141], 0)
        .unwrap();
    up.queue_frame(0, FrameType::Audio, 0, vec![1; 300], 0)
        .unwrap();
    assert_eq!(up.waiting_packets(), 11);
    assert_eq!(up.queue_age_us(7_000), 7_000);
    assert_eq!(drain_now(&mut up, 7_000).len(), 4);
    // The keyframe is in flight; the audio frame waits.
    assert_eq!((up.waiting_frames(), up.waiting_packets()), (1, 7));
    assert_eq!(up.pacing_speed_kbps(), 11 * 1000 / 8 * 1200 * 8 / 1000);
    assert_eq!(up.clear_waiting(), (1, 300));
    assert_eq!((up.waiting_frames(), up.waiting_packets()), (0, 6));
    assert_eq!(up.queue_age_us(9_000), 0);
    assert!(matches!(
        up.queue_frame(0, FrameType::Audio, 0, Vec::new(), 0),
        Err(FragmentError::EmptyFrame)
    ));
    assert!(matches!(
        up.queue_frame(0, FrameType::Audio, 0, vec![0; MAX_FRAME_SIZE + 1], 0),
        Err(FragmentError::FrameTooLarge { .. })
    ));
}
