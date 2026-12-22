use super::*;

/// Going from one link to two starts the per-link probes at once, and the
/// new link gets no video before its first round trip.
#[test]
fn a_new_link_carries_video_only_after_its_first_round_trip() {
    use protocol::{Body as B, Role as R};
    let mut up = sender::Uplink::new(
        SID,
        &secret(),
        0,
        LinkKind::Wifi,
        ReliabilityConfig::default(),
    )
    .unwrap();
    up.set_pacing(sender::PacingConfig::off());
    let keys = SessionKeys::derive(&secret(), SID, R::Server);
    let (sealer, mut opener) = (keys.sealer, keys.opener);
    let seal = |body: B<'_>| {
        let mut out = vec![0u8; MAX_DATAGRAM];
        let n = sealer
            .seal(
                &Packet {
                    link_id: 0,
                    session_id: SID,
                    tx_counter: 0,
                    body,
                },
                &mut out,
            )
            .unwrap()
            .len;
        out.truncate(n);
        out
    };
    // One link: any authentic datagram keeps it alive.
    let mut ack = seal(B::Ack(protocol::Ack {
        next_expected: 0,
        ranges: Vec::new(),
    }));
    up.on_datagram(&mut ack, 1_000).unwrap();
    assert!(up.link_alive(0, 1_000));
    up.add_link(1, LinkKind::Cellular).unwrap();
    // Probes on both links at once.
    let mut out = Vec::new();
    up.poll(1_000, &mut out).unwrap();
    let mut probes = Vec::new();
    for o in &mut out {
        let p = opener.open(&mut o.bytes).unwrap();
        if let B::Probe(pr) = p.body
            && !pr.is_reply
            && pr.probe_id & 0x8000_0000 != 0
        {
            probes.push((p.link_id, pr));
        }
    }
    assert_eq!(probes.iter().map(|p| p.0).collect::<Vec<_>>(), [0, 1]);
    // With two links an ACK is no proof; link 1 is not alive yet: video
    // stays on link 0.
    up.on_datagram_on(
        Some(1),
        &mut seal(B::Ack(protocol::Ack {
            next_expected: 0,
            ranges: Vec::new(),
        })),
        2_000,
    )
    .unwrap();
    assert!(!up.link_alive(1, 2_000));
    up.queue_frame(0, FrameType::VideoKey, 2_000, vec![1; 100], 2_000)
        .unwrap();
    assert_eq!(up.poll_send(2_000).unwrap().unwrap().link_id, 0);
    // Answer both probes; link 1 is much faster: video moves there.
    for (link, pr) in probes {
        let rtt = if link == 1 { 1_000 } else { 50_000 };
        let reply = protocol::reliability::probe_reply(&pr, 5).unwrap();
        up.on_datagram_on(Some(link), &mut seal(B::Probe(reply)), 1_000 + rtt)
            .unwrap();
    }
    assert!(up.link_alive(1, 51_000));
    up.queue_frame(0, FrameType::VideoDelta, 51_000, vec![2; 100], 51_000)
        .unwrap();
    assert_eq!(up.poll_send(51_000).unwrap().unwrap().link_id, 1);
}

/// SWIRL-212: `Sender::set_link_shares` on a running sender reaches the
/// scheduler within a few packets, splits the video by the shares of the
/// two links, changes live, and an empty list is the automatic split again. No
/// frame is lost.
#[test]
fn link_shares_reach_the_scheduler_while_running() {
    let ingest = TestIngest::start();
    let mut c = SenderConfig::new(SID, Zeroizing::new(secret()), ingest.addr);
    c.reliability = ReliabilityConfig::with_latency(LATENCY_US);
    c.bind = Some("127.0.0.1:0".parse().unwrap());
    c.stats_interval = Duration::from_millis(20);
    let mut cell = LinkConfig::new(1, LinkKind::Cellular);
    cell.bind = Some("127.0.0.1:0".parse().unwrap());
    c.links = vec![cell];
    let s = Sender::start(c, Box::new(NoCallbacks)).unwrap();
    assert!(wait_for(Duration::from_secs(2), || s.stats().state
        == State::Connected));
    assert!(wait_for(Duration::from_secs(2), || s
        .link_stats()
        .iter()
        .all(|l| l.alive && l.rtt_samples > 0)));
    let mut sent = Vec::new();
    let mut i = 0;
    stream(&s, Duration::from_millis(300), &mut i, &mut sent);
    let video = |s: &Sender, id: u8| {
        s.link_stats()
            .iter()
            .find(|l| l.link_id == id)
            .map_or(0, |l| l.video_sent)
    };
    // The failover's video link gets 10 %, the other 90 %.
    let p = s.link_stats().iter().find(|l| l.primary).unwrap().link_id;
    let o = 1 - p;
    let before = video(&s, o);
    assert!(s.set_link_shares(&[(p, 10), (o, 90)]));
    let t0 = Instant::now();
    let mut took = None;
    while t0.elapsed() < Duration::from_secs(1) {
        stream(&s, Duration::from_millis(5), &mut i, &mut sent);
        if video(&s, o) > before {
            took = Some(t0.elapsed());
            break;
        }
    }
    let took = took.expect("the other link got video");
    eprintln!("shares took effect after {took:?}");
    assert!(took < Duration::from_millis(300), "{took:?}");
    // Over a window of about 1 s (the stats lag both ends alike).
    let window = |s: &Sender, i: &mut usize, sent: &mut Vec<Got>| {
        stream(s, Duration::from_millis(60), i, sent);
        let a = (video(s, p), video(s, o));
        stream(s, Duration::from_millis(1_000), i, sent);
        let b = (video(s, p), video(s, o));
        let (dp, d_o) = (b.0 - a.0, b.1 - a.1);
        (dp, d_o, d_o as f64 / (dp + d_o).max(1) as f64)
    };
    let (dp, d_o, share) = window(&s, &mut i, &mut sent);
    eprintln!("90/10: {d_o}/{dp} = {share:.3}");
    assert!(dp + d_o > 100, "{dp} {d_o}");
    assert!((share - 0.9).abs() <= 0.03, "{share}");
    // Live change to 50/50.
    assert!(s.set_link_shares(&[(p, 50), (o, 50)]));
    let (dp, d_o, share) = window(&s, &mut i, &mut sent);
    eprintln!("50/50: {d_o}/{dp} = {share:.3}");
    assert!((share - 0.5).abs() <= 0.03, "{share}");
    // Back to the automatic split (SWIRL-37): the video goes on.
    assert!(s.set_link_shares(&[]));
    let (dp, d_o, _) = window(&s, &mut i, &mut sent);
    eprintln!("auto: {d_o}/{dp}");
    assert!(dp + d_o > 100, "{dp} {d_o}");

    assert!(
        wait_for(Duration::from_secs(3), || ingest
            .frames
            .lock()
            .unwrap()
            .len()
            >= sent.len()),
        "{} of {} frames",
        ingest.frames.lock().unwrap().len(),
        sent.len()
    );
    assert!(*ingest.frames.lock().unwrap() == sent, "frames differ");
    let _ = s.stop();
    assert!(!s.set_link_shares(&[(0, 1)]), "stopped");
}

/// SWIRL-37: `Sender::set_link_limits` on a running sender: a link at 0 %
/// gets no video; with `KeepLimit` and the unlimited link dead, the
/// bitrate is capped to the limited link's share of the maximum and comes
/// back when the link does. No frame is lost.
#[test]
fn link_limits_reach_the_scheduler_and_cap_the_bitrate() {
    use sender::{LimitState, WhenAlone};
    let ingest = TestIngest::start();
    let mut c = SenderConfig::new(SID, Zeroizing::new(secret()), ingest.addr);
    c.reliability = ReliabilityConfig::with_latency(LATENCY_US);
    c.bind = Some("127.0.0.1:0".parse().unwrap());
    c.stats_interval = Duration::from_millis(20);
    c.start_bitrate_kbps = 6_000;
    c.max_bitrate_kbps = 6_000;
    let mut cell = LinkConfig::new(1, LinkKind::Cellular);
    cell.bind = Some("127.0.0.1:0".parse().unwrap());
    c.links = vec![cell];
    let s = Sender::start(c, Box::new(NoCallbacks)).unwrap();
    assert!(wait_for(Duration::from_secs(2), || s.stats().state
        == State::Connected));
    assert!(wait_for(Duration::from_secs(2), || s
        .link_stats()
        .iter()
        .all(|l| l.alive && l.rtt_samples > 0)));
    let video = |s: &Sender, id: u8| {
        s.link_stats()
            .iter()
            .find(|l| l.link_id == id)
            .map_or(0, |l| l.video_sent)
    };
    let mut sent = Vec::new();
    let mut i = 0;
    // Link 1 at 0 %: no video there at all, keyframe copies included.
    assert!(s.set_link_limits(&[(1, 0)], WhenAlone::KeepLimit));
    stream(&s, Duration::from_millis(100), &mut i, &mut sent);
    let (v0, v1) = (video(&s, 0), video(&s, 1));
    stream(&s, Duration::from_millis(600), &mut i, &mut sent);
    assert_eq!(video(&s, 1), v1, "a 0 % link carries no video");
    assert!(video(&s, 0) > v0 + 50);
    let l1 = *s.link_stats().iter().find(|l| l.link_id == 1).unwrap();
    assert_eq!(l1.limit_percent, 0);
    // 10 % on link 1, kept hard; link 0 dies: capped to 600 kbit/s.
    assert!(s.set_link_limits(&[(1, 10)], WhenAlone::KeepLimit));
    ingest.killed.store(0, Ordering::Relaxed);
    let capped = wait_for(Duration::from_secs(2), || {
        stream(&s, Duration::from_millis(10), &mut i, &mut sent);
        s.stats().bitrate_kbps == 600
    });
    let st = s.stats();
    assert!(capped, "{st:?}");
    assert_eq!(st.bitrate_source, sender::BitrateSource::LinkLimit as u64);
    let l1 = *s.link_stats().iter().find(|l| l.link_id == 1).unwrap();
    assert_eq!(l1.limit_state, LimitState::Capped, "{l1:?}");
    // Link 0 is back: the bitrate before the cap (no ingest target here).
    ingest.killed.store(-1, Ordering::Relaxed);
    let back = wait_for(Duration::from_secs(3), || {
        stream(&s, Duration::from_millis(10), &mut i, &mut sent);
        s.stats().bitrate_kbps == 6_000
    });
    assert!(back, "{:?}", s.stats());
    stream(&s, Duration::from_millis(200), &mut i, &mut sent);
    assert!(
        wait_for(Duration::from_secs(3), || ingest
            .frames
            .lock()
            .unwrap()
            .len()
            >= sent.len()),
        "{} of {} frames",
        ingest.frames.lock().unwrap().len(),
        sent.len()
    );
    assert!(*ingest.frames.lock().unwrap() == sent, "frames differ");
    let _ = s.stop();
    assert!(!s.set_link_limits(&[], WhenAlone::UseFully), "stopped");
}
