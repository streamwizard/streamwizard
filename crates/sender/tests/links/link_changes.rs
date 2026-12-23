use super::*;

#[test]
fn killing_either_link_mid_stream_loses_no_frame() {
    let ingest = TestIngest::start();
    let setups = Arc::new(AtomicUsize::new(0));
    let hook: SocketSetup = {
        let setups = setups.clone();
        Arc::new(move |s: &UdpSocket| {
            assert!(s.local_addr().is_ok());
            setups.fetch_add(1, Ordering::Relaxed);
            Ok(())
        })
    };
    let mut c = SenderConfig::new(SID, Zeroizing::new(secret()), ingest.addr);
    c.reliability = ReliabilityConfig::with_latency(LATENCY_US);
    c.bind = Some("127.0.0.1:0".parse().unwrap());
    c.socket_setup = Some(hook.clone());
    let mut cell = LinkConfig::new(1, LinkKind::Cellular);
    cell.bind = Some("127.0.0.1:0".parse().unwrap());
    cell.socket_setup = Some(hook);
    c.links = vec![cell];
    let s = Sender::start(c, Box::new(NoCallbacks)).unwrap();
    assert_eq!(s.link_ids(), [0, 1]);
    assert_eq!(setups.load(Ordering::Relaxed), 2, "one setup per socket");
    assert!(wait_for(Duration::from_secs(2), || s.stats().state
        == State::Connected));
    assert!(
        wait_for(Duration::from_secs(2), || s
            .link_stats()
            .iter()
            .all(|l| l.alive && l.rtt_samples > 0)),
        "{:?}",
        s.link_stats()
    );

    let mut sent = Vec::new();
    let mut i = 0;
    stream(&s, Duration::from_millis(600), &mut i, &mut sent);
    let primary = s.link_stats().iter().find(|l| l.primary).unwrap().link_id;
    let other = 1 - primary;
    // Kill the video link, then bring it back and kill the other one.
    ingest.killed.store(i32::from(primary), Ordering::Relaxed);
    stream(&s, Duration::from_millis(900), &mut i, &mut sent);
    let ls = s.link_stats();
    let p = ls.iter().find(|l| l.link_id == primary).unwrap();
    let o = ls.iter().find(|l| l.link_id == other).unwrap();
    assert!(!p.alive && o.alive && o.primary, "{ls:?}");
    ingest.killed.store(i32::from(other), Ordering::Relaxed);
    stream(&s, Duration::from_millis(900), &mut i, &mut sent);
    ingest.killed.store(-1, Ordering::Relaxed);
    stream(&s, Duration::from_millis(300), &mut i, &mut sent);
    // A rebind of one link runs its setup again.
    s.rebind_link(other);
    stream(&s, Duration::from_millis(300), &mut i, &mut sent);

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
    let got = ingest.frames.lock().unwrap().clone();
    assert_eq!(got.len(), sent.len());
    assert!(got == sent, "frames differ");
    assert_eq!(setups.load(Ordering::Relaxed), 3);

    // Every datagram that arrived had its own counter (duplicates on two
    // links and retransmits included).
    let counters = ingest.counters.lock().unwrap().clone();
    let unique: BTreeSet<_> = counters.iter().collect();
    assert_eq!(unique.len(), counters.len(), "a tx_counter came twice");
    assert_eq!(*ingest.data_links.lock().unwrap(), BTreeSet::from([0, 1]));

    let ls = s.link_stats();
    let st = s.stop();
    let copies: u64 = ls.iter().map(|l| l.data_sent).sum();
    assert!(copies > st.data_sent, "audio went on both links: {ls:?}");
    assert!(st.retransmits > 0, "the killed link's video was repaired");
    assert!(
        ls.iter().all(|l| l.datagrams_sent > 0 && l.nacked > 0),
        "{ls:?}"
    );
    // Above 1000 by the keyframe copies (SWIRL-37: a keyframe also goes
    // on the best other link).
    let share: u32 = ls.iter().map(|l| l.video_share_permille).sum();
    assert!((990..=1300).contains(&share), "{share}");
    eprintln!("{st:?}\n{ls:#?}");
}

/// A rebind that fails once (the network was only just there) is tried again
/// without another call, and the link streams on its old socket until then.
#[test]
fn a_failed_rebind_is_tried_again() {
    let ingest = TestIngest::start();
    let failures = Arc::new(AtomicUsize::new(0));
    let mut c = SenderConfig::new(SID, Zeroizing::new(secret()), ingest.addr);
    c.reliability = ReliabilityConfig::with_latency(LATENCY_US);
    c.bind = Some("127.0.0.1:0".parse().unwrap());
    let left = failures.clone();
    c.socket_setup = Some(Arc::new(move |_: &UdpSocket| {
        let failed = left.try_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_sub(1));
        match failed {
            Ok(_) => Err(std::io::ErrorKind::NetworkUnreachable.into()),
            Err(_) => Ok(()),
        }
    }));
    let s = Sender::start(c, Box::new(NoCallbacks)).unwrap();
    assert!(wait_for(Duration::from_secs(2), || s.stats().state
        == State::Connected));
    failures.store(2, Ordering::Relaxed);
    s.rebind_link(0);
    assert!(wait_for(Duration::from_secs(2), || failures
        .load(Ordering::Relaxed)
        == 1));
    let mut sent = Vec::new();
    stream(&s, Duration::from_millis(200), &mut 0, &mut sent);
    assert_eq!(s.stats().rebinds, 0, "still on the old socket");
    assert!(wait_for(Duration::from_secs(5), || s.stats().rebinds == 1));
    // Done: no further try.
    std::thread::sleep(Duration::from_millis(1200));
    assert_eq!(s.stats().rebinds, 1);
    assert_eq!(s.stats().state, State::Connected);
    assert!(wait_for(Duration::from_secs(3), || {
        *ingest.frames.lock().unwrap() == sent
    }));
    s.stop();
}

#[test]
fn links_are_added_and_removed_at_runtime() {
    let ingest = TestIngest::start();
    let mut c = SenderConfig::new(SID, Zeroizing::new(secret()), ingest.addr);
    c.reliability = ReliabilityConfig::with_latency(LATENCY_US);
    c.bind = Some("127.0.0.1:0".parse().unwrap());
    let s = Sender::start(c, Box::new(NoCallbacks)).unwrap();
    assert!(wait_for(Duration::from_secs(2), || s.stats().state
        == State::Connected));
    let mut sent = Vec::new();
    let mut i = 0;
    stream(&s, Duration::from_millis(200), &mut i, &mut sent);
    let mut l = LinkConfig::new(7, LinkKind::Ethernet);
    l.bind = Some("127.0.0.1:0".parse().unwrap());
    assert_eq!(s.add_link(l.clone()).unwrap(), 7);
    assert!(matches!(
        s.add_link(l),
        Err(sender::AddLinkError::Exists(7))
    ));
    assert!(wait_for(Duration::from_secs(2), || s
        .link_stats()
        .iter()
        .any(|l| l.link_id == 7 && l.alive)));
    stream(&s, Duration::from_millis(300), &mut i, &mut sent);
    // Remove the first link: everything moves to link 7.
    assert!(s.remove_link(0));
    assert!(!s.remove_link(7), "the last link stays");
    assert_eq!(s.link_ids(), [7]);
    stream(&s, Duration::from_millis(400), &mut i, &mut sent);
    assert!(wait_for(Duration::from_secs(3), || ingest
        .frames
        .lock()
        .unwrap()
        .len()
        >= sent.len()));
    assert!(*ingest.frames.lock().unwrap() == sent, "frames differ");
    let ls = s.link_stats();
    assert_eq!(ls.len(), 1);
    assert_eq!((ls[0].link_id, ls[0].kind), (7, LinkKind::Ethernet));
    assert!(ls[0].primary && ls[0].video_sent > 0);
}

/// SWIRL-202's ingest probes every link. Link A's uplink drops everything
/// while its downlink still delivers those probe requests: A must still die
/// (no round trip over it), the video must move to B within a few hundred
/// ms, and no frame is lost.
#[test]
fn a_link_with_a_dead_uplink_and_a_live_downlink_dies() {
    let ingest = TestIngest::start();
    ingest.probe_links.store(true, Ordering::Relaxed);
    let mut c = SenderConfig::new(SID, Zeroizing::new(secret()), ingest.addr);
    c.reliability = ReliabilityConfig::with_latency(LATENCY_US);
    c.bind = Some("127.0.0.1:0".parse().unwrap());
    let mut b = LinkConfig::new(1, LinkKind::Cellular);
    b.bind = Some("127.0.0.1:0".parse().unwrap());
    c.links = vec![b];
    let s = Sender::start(c, Box::new(NoCallbacks)).unwrap();
    assert!(wait_for(Duration::from_secs(2), || s.stats().state
        == State::Connected));
    assert!(wait_for(Duration::from_secs(2), || s.link_stats().len() == 2));
    assert!(wait_for(Duration::from_secs(2), || s
        .link_stats()
        .iter()
        .all(|l| l.alive && l.rtt_samples > 0)));
    let mut sent = Vec::new();
    let mut i = 0;
    stream(&s, Duration::from_millis(400), &mut i, &mut sent);
    let a = s.link_stats().iter().find(|l| l.primary).unwrap().link_id;
    let received_before = s
        .link_stats()
        .iter()
        .find(|l| l.link_id == a)
        .unwrap()
        .received;
    ingest.killed.store(i32::from(a), Ordering::Relaxed);
    let t0 = Instant::now();
    let mut moved = None;
    let end = t0 + Duration::from_millis(1500);
    while Instant::now() < end {
        stream(&s, Duration::from_millis(5), &mut i, &mut sent);
        let ls = s.link_stats();
        if moved.is_none() && ls.iter().any(|l| l.primary && l.link_id != a) {
            moved = Some(t0.elapsed());
        }
    }
    let ls = s.link_stats();
    let la = ls.iter().find(|l| l.link_id == a).unwrap();
    assert!(
        la.received > received_before + 10,
        "A's downlink kept delivering: {la:?}"
    );
    assert!(!la.alive, "{la:?}");
    let moved = moved.expect("the video moved off the dead uplink");
    eprintln!("video moved after {moved:?}");
    assert!(moved < Duration::from_millis(600), "{moved:?}");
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
}
