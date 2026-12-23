use super::*;

/// One link's socket takes nothing for a while (its send buffer is full):
/// the stream goes on over the other link with nothing lost, nothing asked
/// for again and no frame dropped, and the link is used again afterwards.
#[test]
fn a_blocked_link_does_not_hold_up_the_other() {
    let ingest = TestIngest::start();
    let blocked = Arc::new(AtomicI32::new(-1));
    let mut c = SenderConfig::new(SID, Zeroizing::new(secret()), ingest.addr);
    c.reliability = ReliabilityConfig::with_latency(LATENCY_US);
    c.bind = Some("127.0.0.1:0".parse().unwrap());
    let full = blocked.clone();
    c.full = Some(Box::new(move |id| {
        i32::from(id) == full.load(Ordering::Relaxed)
    }));
    let mut cell = LinkConfig::new(1, LinkKind::Cellular);
    cell.bind = c.bind;
    c.links = vec![cell];
    let s = Sender::start(c, Box::new(NoCallbacks)).unwrap();
    // The video on link 0 only, as long as it takes any.
    assert!(s.set_link_shares(&[(0, 100)]));
    assert!(wait_for(Duration::from_secs(2), || s.stats().state
        == State::Connected
        && s.link_stats().iter().all(|l| l.alive && l.rtt_samples > 0)));
    let video = |id: u8| s.link_stats()[usize::from(id)].video_sent;

    let mut sent = Vec::new();
    let mut i = 0;
    stream(&s, Duration::from_millis(300), &mut i, &mut sent);
    let before = (s.stats(), video(1));
    blocked.store(0, Ordering::Relaxed);
    // Shorter than the link timeout (300 ms) and well beyond it.
    stream(&s, Duration::from_millis(1_000), &mut i, &mut sent);
    let during = (s.stats(), video(1));
    assert!(during.1 > before.1 + 30, "{before:?} {during:?}");
    blocked.store(-1, Ordering::Relaxed);
    assert!(wait_for(Duration::from_secs(2), || s.link_stats()[0].alive));
    let v0 = video(0);
    stream(&s, Duration::from_millis(300), &mut i, &mut sent);
    assert!(video(0) > v0, "used again");

    assert!(
        wait_for(Duration::from_secs(3), || {
            ingest.frames.lock().unwrap().len() >= sent.len()
        }),
        "{} of {} frames",
        ingest.frames.lock().unwrap().len(),
        sent.len()
    );
    assert!(*ingest.frames.lock().unwrap() == sent, "frames differ");
    let st = s.stop();
    assert_eq!(st.nacks, 0, "{st:?}");
    assert_eq!(
        (st.frames_dropped_pacer, st.frames_dropped_gated),
        (0, 0),
        "{st:?}"
    );
    assert!(st.send_errors > 0);
}
