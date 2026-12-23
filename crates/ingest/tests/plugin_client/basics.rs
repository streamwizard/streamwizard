use super::*;

/// Idle: three sources, no stream, 15 s.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn idle_plugin_client_sends_only_heartbeats() {
    let mock = MockServer::start().await;
    let pid = plugin_id(1);
    let psecret = secret(71);
    let file = dev_sessions("client-idle-sessions", pid, &psecret, &["out-1"]);
    let ingest = TestIngest::start("client-idle", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
    })
    .await;
    let (client, log) = start_client(&ingest, pid, psecret);
    client
        .set_subscriptions(subs(&[(0, "out-1"), (1, "bogus-a"), (2, "bogus-b")]))
        .unwrap();
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(3), || l.lock().unwrap().states.len()
            == 3)
        .await
    );
    {
        let l = log.lock().unwrap();
        assert_eq!(l.state(0), Some(SlotState::Offline));
        assert_eq!(l.state(1), Some(SlotState::UnknownKey));
        assert_eq!(l.state(2), Some(SlotState::UnknownKey));
        assert_eq!(l.connection, [Connection::Connected]);
    }

    // The first heartbeat went out at start; measure from 1 s to 16 s:
    // heartbeats at 5, 10 and 15 s.
    tokio::time::sleep(Duration::from_millis(1000)).await;
    let conn = ingest.plugin.as_ref().unwrap().conn_stats(pid).unwrap();
    let (s0, c0) = (conn.snapshot(), client.stats().downlink);
    tokio::time::sleep(Duration::from_secs(15)).await;
    let (s1, c1) = (conn.snapshot(), client.stats().downlink);
    eprintln!("ingest {s1:?}\nclient {c1:?}");
    assert_eq!(c1.datagrams_out - c0.datagrams_out, 3, "3 heartbeats");
    assert_eq!(c1.heartbeats - c0.heartbeats, 3);
    assert_eq!(
        c1.datagrams_in - c0.datagrams_in,
        6,
        "reply + FEED_STATE each"
    );
    assert_eq!(s1.datagrams_in - s0.datagrams_in, 3);
    assert_eq!(s1.datagrams_out - s0.datagrams_out, 6);
    assert_eq!(s1.probes_out, 0);
    assert_eq!(c1.subscribe_parts_sent, 1, "echoed at once, never resent");
    assert_eq!((c1.acks_sent, c1.nacks_sent, c1.probes_sent), (0, 0, 0));
    assert_eq!(log.lock().unwrap().states.len(), 3, "no state change");
    let end = client.stop();
    eprintln!("final {end:?}");
    ingest.stop().await;
}

/// Offline → live → offline, media decodable from the first frame, a
/// second slot on the same key, unsubscribe stops its media.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn plugin_client_follows_a_phone_stream() {
    let mock = MockServer::start().await;
    let id = session_id(41);
    let key_phone = secret(41);
    mock_session(&mock, id, &key_phone, in_a_day()).await;
    let pid = plugin_id(2);
    let psecret = secret(72);
    let file = dev_sessions("client-live-sessions", pid, &psecret, &["out-1"]);
    let ingest = TestIngest::start("client-live", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
        c.idle_timeout = Duration::from_secs(2);
    })
    .await;
    let (client, log) = start_client(&ingest, pid, psecret);
    client
        .set_subscriptions(subs(&[(0, "out-1"), (5, "out-1"), (9, "nope")]))
        .unwrap();
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(3), || l.lock().unwrap().states.len()
            == 3)
        .await
    );
    assert_eq!(log.lock().unwrap().state(0), Some(SlotState::Offline));

    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 2);
    let n = frames.len() as u64;
    let mut config = phone_config(ingest.addr, id, key_phone, frames);
    config.speed = 2.0;
    let phone = tokio::spawn(fake_phone::run(config));
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(10), || l.lock().unwrap().state(0)
            == Some(SlotState::Live))
        .await
    );
    assert_eq!(log.lock().unwrap().state(5), Some(SlotState::Live));
    assert_eq!(log.lock().unwrap().state(9), Some(SlotState::UnknownKey));
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(10), || stats.snapshot().frames_released
            > n / 2)
        .await
    );

    // Drop slot 5 halfway.
    client
        .set_subscriptions(subs(&[(0, "out-1"), (9, "nope")]))
        .unwrap();
    tokio::time::sleep(Duration::from_millis(800)).await; // echo + jitter buffer
    let mark = Instant::now();
    let report = phone.await.unwrap().expect("fake phone runs");
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(6), || l.lock().unwrap().state(0)
            == Some(SlotState::Offline))
        .await,
        "offline when the session ends"
    );
    // The client's jitter buffer plays out the tail that came just before
    // the Offline (SWIRL-137: the feed ends right after its last frame).
    tokio::time::sleep(
        Duration::from_micros(protocol::reliability::PLUGIN_DEFAULT_LATENCY_US)
            + Duration::from_millis(200),
    )
    .await;
    let cs = client.stop();
    let conn = ingest
        .plugin
        .as_ref()
        .unwrap()
        .conn_stats(pid)
        .unwrap()
        .snapshot();
    eprintln!("phone {report:?}\nclient {cs:?}\ningest conn {conn:?}");
    {
        let l = log.lock().unwrap();
        for slot in [0, 5] {
            let t = l.types(slot);
            let key = t.iter().position(|x| *x == FrameType::VideoKey).unwrap();
            assert!(
                key <= 2 && t[..key].contains(&FrameType::VideoConfig),
                "slot {slot} starts with {:?}",
                &t[..t.len().min(4)]
            );
        }
        assert!(l.frames_after(0, mark) > 50, "slot 0 keeps its media");
        assert_eq!(l.frames_after(5, mark), 0, "slot 5's media stopped");
        assert!(l.types(9).is_empty());
        assert_eq!(cs.downlink.frames_lost, 0);
        // What the client still held of slot 5 when it left is dropped: at
        // most a jitter buffer of media, at twice the speed.
        let left = cs.downlink.frames_old_feed;
        assert!((1..=120).contains(&left), "{left} frames of slot 5 dropped");
        assert_eq!(
            cs.downlink.frames + left,
            conn.frames_out,
            "every other forwarded frame delivered"
        );
        // FEED_STATE answers heartbeats and state changes only, not the
        // receiver's RTT probes while media flows (about 4 per second).
        assert!(
            cs.downlink.feed_states <= cs.downlink.heartbeats + 10,
            "{} feed states for {} heartbeats",
            cs.downlink.feed_states,
            cs.downlink.heartbeats
        );
    }
    ingest.stop().await;
}

/// SWIRL-465: a slot that leaves and joins a live feed again gets every
/// frame sent to it. The ingest restarted the slot's `frame_seq` at 0
/// while the client's jitter buffer kept its cursor, so every frame was
/// dropped as stale until the new count passed the old one (minutes on a
/// long-running feed).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_slot_that_joins_again_gets_every_frame() {
    let mock = MockServer::start().await;
    let id = session_id(42);
    let key_phone = secret(42);
    mock_session(&mock, id, &key_phone, in_a_day()).await;
    let pid = plugin_id(3);
    let psecret = secret(73);
    let file = dev_sessions("client-rejoin-sessions", pid, &psecret, &["out-1"]);
    let ingest = TestIngest::start("client-rejoin", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
    })
    .await;
    let (client, log) = start_client(&ingest, pid, psecret);
    client.set_subscriptions(subs(&[(0, "out-1")])).unwrap();

    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 20);
    let phone = tokio::spawn(fake_phone::run(phone_config(
        ingest.addr,
        id,
        key_phone,
        frames,
    )));
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(20), || l.lock().unwrap().types(0).len()
            > 300)
        .await,
        "slot 0 gets media"
    );

    client.set_subscriptions(Vec::new()).unwrap();
    tokio::time::sleep(Duration::from_millis(800)).await; // echo + jitter buffer
    let gone = Instant::now();
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(log.lock().unwrap().frames_after(0, gone), 0, "slot 0 left");

    client.set_subscriptions(subs(&[(0, "out-1")])).unwrap();
    let back = Instant::now();
    let l = log.clone();
    let video_again = wait_for(Duration::from_secs(5), || {
        let l = l.lock().unwrap();
        l.frames
            .iter()
            .filter(|f| f.1 == 0 && f.0 > back && f.2.is_video())
            .count()
            > 30
    })
    .await;
    // Every frame sent so far is out of the client's jitter buffer after
    // its latency (the ingest keeps sending; those come later).
    let sent = ingest
        .plugin
        .as_ref()
        .unwrap()
        .conn_stats(pid)
        .unwrap()
        .snapshot()
        .frames_out;
    tokio::time::sleep(
        Duration::from_micros(protocol::reliability::PLUGIN_DEFAULT_LATENCY_US)
            + Duration::from_millis(500),
    )
    .await;
    let cs = client.stop();
    phone.abort();
    assert!(
        video_again,
        "slot 0 has video again (client {:?})",
        cs.downlink
    );
    assert_eq!(cs.downlink.frames_lost, 0);
    assert!(
        cs.downlink.frames >= sent,
        "{} frames delivered of {sent} sent: dropped as stale",
        cs.downlink.frames
    );
    ingest.stop().await;
}
