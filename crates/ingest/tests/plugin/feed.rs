use super::*;

/// Offline before the phone, live after its first frame, media decodable
/// from the first frame (configs + keyframe), the first frame at the
/// client within 100 ms of its release in the ingest, offline again within
/// one latency budget + 0.5 s of the phone's stop (its session end and the
/// drain, SWIRL-137; the idle timeout is far longer), the tail delivered.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn feed_goes_live_and_media_starts_at_once() {
    let mock = MockServer::start().await;
    let id = session_id(26);
    let key_phone = secret(26);
    mock_session(&mock, id, &key_phone, in_a_day()).await;
    let pid = plugin_id(2);
    let psecret = secret(62);
    let file = dev_sessions("plugin-live-sessions", pid, &psecret, &["out-1", "out-2"]);
    let ingest = TestIngest::start("plugin-live", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
        c.idle_timeout = Duration::from_secs(30);
    })
    .await;
    let mut client = Client::new(
        ingest.plugin_addr.unwrap(),
        pid,
        &psecret,
        Role::PluginClient,
    )
    .await;
    let state = client.apply(&set(1, &[(0, "out-1"), (1, "nope")])).await;
    assert_eq!(
        states(&state),
        [(0, SlotState::Offline), (1, SlotState::UnknownKey)]
    );

    let frames = fixture_frames();
    let n = frames.len() as u64;
    let mut config = phone_config(ingest.addr, id, key_phone, frames);
    config.speed = 4.0;
    let phone = tokio::spawn(fake_phone::run(config));
    let stats = ingest.stats.clone();
    assert!(
        client
            .pump_until(Instant::now() + Duration::from_secs(15), |_| {
                stats.snapshot().frames_released >= n
            })
            .await,
        "phone stream released"
    );
    let report = phone.await.unwrap().expect("fake phone runs");
    let stopped_at = Instant::now();
    // Live state pushed, then offline when the phone ends the session.
    let live_at = client
        .seen
        .feed_states
        .iter()
        .find(|(_, s)| s.slots[0].state == SlotState::Live)
        .map(|(t, _)| *t)
        .expect("FEED_STATE live");
    assert!(
        client
            .pump_until(
                stopped_at + Duration::from_micros(LATENCY_US) + Duration::from_millis(500),
                |seen| {
                    seen.feed_states.last().is_some_and(|(t, s)| {
                        *t > live_at && s.slots[0].state == SlotState::Offline
                    })
                }
            )
            .await,
        "FEED_STATE offline within the drain bound of the phone's stop"
    );
    let offline_after = client
        .seen
        .feed_states
        .last()
        .unwrap()
        .0
        .saturating_duration_since(stopped_at);
    eprintln!("phone stop -> FEED_STATE offline: {offline_after:?}");
    assert_eq!(ingest.stats.snapshot().sessions_stopped, 1);
    assert_eq!(
        states(client.latest_state().unwrap()),
        [(0, SlotState::Offline), (1, SlotState::UnknownKey)]
    );
    // SWIRL-101: slot 0 is mapped before its media, from its first frame;
    // nothing for the unknown key. Its feed ended: the next heartbeat
    // carries no CLOCK_MAP.
    client.assert_mapped_before_media(0);
    assert!(client.clock_entries(1).is_empty());
    let offline_at = client.seen.feed_states.last().unwrap().0;
    let replies = client.seen.probe_replies;
    client.next_heartbeat = Instant::now();
    assert!(
        client
            .pump_until(Instant::now() + Duration::from_secs(2), |seen| {
                seen.probe_replies > replies && seen.feed_states.last().unwrap().0 > offline_at
            })
            .await,
        "heartbeat answered"
    );
    // The client's own jitter buffer plays out the tail (SWIRL-137: the
    // feed now ends right after its last frame).
    client
        .pump(
            Duration::from_micros(protocol::reliability::PLUGIN_DEFAULT_LATENCY_US)
                + Duration::from_millis(200),
        )
        .await;
    assert!(
        client
            .seen
            .clock_maps
            .iter()
            .all(|(_, t, _)| *t < offline_at),
        "no CLOCK_MAP after the feed ended"
    );

    let cs = conn(&ingest, pid);
    let snap = cs.snapshot();
    let timing = cs.timing();
    let first_release = timing.first_release.expect("frames forwarded");
    let first_arrival = client.seen.data.first().expect("DATA arrived").0;
    let latency = first_arrival.saturating_duration_since(first_release);
    eprintln!(
        "phone {report:?}\nplugin conn {snap:?}\nfirst frame: released -> sent {:?}, released -> arrived {latency:?}, live state -> first DATA {:?}",
        timing.first_send.unwrap() - first_release,
        first_arrival.saturating_duration_since(live_at),
    );
    assert!(
        latency < Duration::from_millis(100),
        "first frame after {latency:?}"
    );
    // The live state goes out before the first media.
    assert!(live_at <= first_arrival);
    assert!(snap.max_forward_delay_us < 100_000, "{snap:?}");

    // Decodable from the start: configs, then the keyframe.
    let types = client.frame_types(0);
    assert!(
        types.len() > 100,
        "{} frames released by the client",
        types.len()
    );
    let key = types
        .iter()
        .position(|t| *t == FrameType::VideoKey)
        .unwrap();
    assert!(
        types[..key].contains(&FrameType::VideoConfig) && key <= 2,
        "start: {:?}",
        &types[..types.len().min(5)]
    );
    // Nothing for the unknown key, nothing lost on loopback.
    assert_eq!(
        client.data_for(1, Instant::now() - Duration::from_secs(3600)),
        0
    );
    assert_eq!(snap.media_dropped, 0);
    assert_eq!(
        types.len() as u64,
        snap.frames_out,
        "every forwarded frame released"
    );
    assert_eq!(snap.clock_maps_out, client.seen.clock_maps.len() as u64);
    ingest.stop().await;
}

/// A late subscriber starts at configs + keyframe; a second slot on the
/// same key gets media too, and dropping it from the set stops its media.
/// Since SWIRL-144 the join asks the phone for no keyframe here: at 3x
/// speed the GOP is 333 ms, so the regular keyframe is released long
/// before a requested one could be (the 800 ms budget).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn late_subscribe_requests_keyframe_and_unsubscribe_stops_media() {
    let mock = MockServer::start().await;
    let id = session_id(27);
    let key_phone = secret(27);
    mock_session(&mock, id, &key_phone, in_a_day()).await;
    let pid = plugin_id(3);
    let psecret = secret(63);
    let file = dev_sessions("plugin-late-sessions", pid, &psecret, &["out-1"]);
    let ingest = TestIngest::start("plugin-late", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
    })
    .await;
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 3);
    let n = frames.len() as u64;
    let mut config = phone_config(ingest.addr, id, key_phone, frames);
    config.speed = 3.0;
    let phone = tokio::spawn(fake_phone::run(config));
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(10), || stats.snapshot().frames_released
            > n / 4)
        .await
    );

    let mut client = Client::new(
        ingest.plugin_addr.unwrap(),
        pid,
        &psecret,
        Role::PluginClient,
    )
    .await;
    let state = client.apply(&set(1, &[(0, "out-1")])).await;
    assert_eq!(states(&state), [(0, SlotState::Live)]);

    // A second slot on the same key.
    client.pump(Duration::from_millis(700)).await;
    let state = client.apply(&set(2, &[(0, "out-1"), (5, "out-1")])).await;
    assert_eq!(states(&state), [(0, SlotState::Live), (5, SlotState::Live)]);
    client.pump(Duration::from_millis(1200)).await;
    assert!(
        client.data_for(5, Instant::now() - Duration::from_secs(60)) > 0,
        "slot 5 gets media"
    );

    // Unsubscribe slot 5.
    let state = client.apply(&set(3, &[(0, "out-1")])).await;
    assert_eq!(states(&state), [(0, SlotState::Live)]);
    // Retransmits of slot 5's last packets may still come within the budget.
    client.pump(Duration::from_millis(500)).await;
    let mark = Instant::now();
    client.pump(Duration::from_millis(1000)).await;
    let slot0 = client.data_for(0, mark);
    let slot5 = client.data_for(5, mark);
    eprintln!("after unsubscribe: slot 0 {slot0} DATA, slot 5 {slot5}");
    assert!(slot0 > 0, "slot 0 keeps its media");
    assert_eq!(slot5, 0, "slot 5's media stopped");
    // SWIRL-101: each slot mapped before its own first media; slot 5's
    // mapping is not repeated once it left the set, slot 0's is (about
    // once per second while media flows).
    client.assert_mapped_before_media(0);
    client.assert_mapped_before_media(5);
    assert!(
        client.clock_entries(5).iter().all(|(_, t, _)| *t < mark),
        "slot 5 forgotten"
    );
    let repeats = client
        .clock_entries(0)
        .iter()
        .filter(|(_, t, _)| *t > mark)
        .count();
    assert!(
        (1..=3).contains(&repeats),
        "{repeats} slot 0 entries in the last second"
    );

    let report = phone.await.unwrap().expect("fake phone runs");
    eprintln!(
        "phone {report:?}\nplugin conn {:?}",
        conn(&ingest, pid).snapshot()
    );
    assert_eq!(
        report.keyframe_requests, 0,
        "the regular keyframes served both joins"
    );
    for slot in [0, 5] {
        let types = client.frame_types(slot);
        let key = types
            .iter()
            .position(|t| *t == FrameType::VideoKey)
            .unwrap();
        assert!(
            key <= 2 && types[..key].contains(&FrameType::VideoConfig),
            "slot {slot} starts with {:?}",
            &types[..types.len().min(5)]
        );
    }
    ingest.stop().await;
}

/// After the idle timeout the connection is forgotten (no subscriptions,
/// version 0), its replay window is not: old packets stay rejected. The
/// next authentic packet brings it back and the plugin resends its set.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn idle_timeout_forgets_subscriptions_but_not_replays() {
    let mock = MockServer::start().await;
    let pid = plugin_id(4);
    let psecret = secret(64);
    let file = dev_sessions("plugin-forget-sessions", pid, &psecret, &["out-1"]);
    let ingest = TestIngest::start("plugin-forget", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
        c.plugin_idle_timeout = Duration::from_secs(1);
    })
    .await;
    let mut client = Client::new(
        ingest.plugin_addr.unwrap(),
        pid,
        &psecret,
        Role::PluginClient,
    )
    .await;
    client.apply(&set(1, &[(0, "out-1")])).await;
    let old = client.sent.clone();
    // Silent (answers still in flight are read) for longer than the idle
    // timeout.
    client.next_heartbeat = Instant::now() + Duration::from_secs(60);
    let cs = conn(&ingest, pid);
    let resets = cs.clone();
    assert!(
        client
            .pump_until(Instant::now() + Duration::from_secs(3), |_| {
                resets.snapshot().idle_resets == 1
            })
            .await
    );

    // Replays of the old packets: rejected, no answer, no reconnect.
    let replayed_before = cs.snapshot().replayed;
    for dg in &old {
        client.raw(dg).await;
    }
    let before = client.seen.datagrams_in;
    client.pump(Duration::from_millis(300)).await;
    assert_eq!(cs.snapshot().replayed - replayed_before, old.len() as u64);
    assert_eq!(client.seen.datagrams_in, before, "no answer to replays");

    // A new heartbeat: state with version 0 and no slots, then the plugin
    // resends its set.
    let states_before = client.seen.feed_states.len();
    client.probe().await;
    assert!(
        client
            .pump_until(Instant::now() + Duration::from_secs(2), |s| {
                s.feed_states.len() > states_before
            })
            .await
    );
    let st = client.latest_state().unwrap();
    assert_eq!((st.version, st.slots.len()), (0, 0));
    let st = client.apply(&set(1, &[(0, "out-1")])).await;
    assert_eq!(states(&st), [(0, SlotState::Offline)]);
    ingest.stop().await;
}

/// Phone keys never open on the plugin port and plugin keys never on the
/// phone port, even with the same session id and secret.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn phone_and_plugin_keys_do_not_mix() {
    let mock = MockServer::start().await;
    let id = session_id(28);
    let shared = secret(28);
    mock_session(&mock, id, &shared, in_a_day()).await;
    // The plugin session uses the phone session's id and secret.
    let file = dev_sessions("plugin-mix-sessions", id, &shared, &["out-1"]);
    let ingest = TestIngest::start("plugin-mix", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
    })
    .await;

    // Phone role on the plugin port.
    let mut wrong = Client::new(ingest.plugin_addr.unwrap(), id, &shared, Role::Phone).await;
    for _ in 0..3 {
        wrong.probe().await;
    }
    wrong.pump(Duration::from_millis(300)).await;
    let cs = conn(&ingest, id);
    assert!(
        wait_for(Duration::from_secs(2), || cs.snapshot().auth_failed >= 3).await,
        "{:?}",
        cs.snapshot()
    );
    assert_eq!(cs.snapshot().opened, 0);
    assert_eq!(wrong.seen.datagrams_in, 0, "no answer");

    // Plugin role on the phone port: the session is looked up, then every
    // packet fails the tag.
    let mut wrong = Client::new(ingest.addr, id, &shared, Role::PluginClient).await;
    let stats = ingest.stats.clone();
    let end = Instant::now() + Duration::from_secs(5);
    while stats.snapshot().auth_failed < 3 && Instant::now() < end {
        wrong.probe().await;
        wrong.pump(Duration::from_millis(100)).await;
    }
    let s = ingest.snap();
    assert!(s.sessions_started == 1 && s.auth_failed >= 3, "{s:?}");
    assert_eq!(s.opened, 0);
    assert_eq!(wrong.seen.datagrams_in, 0);

    // The right role on the plugin port works.
    let mut right = Client::new(ingest.plugin_addr.unwrap(), id, &shared, Role::PluginClient).await;
    let state = right.apply(&set(1, &[(0, "out-1")])).await;
    assert_eq!(state.version, 1);
    assert!(cs.snapshot().opened >= 1);
    ingest.stop().await;
}

/// `KEYFRAME_REQUEST`s for slots that are not live or not subscribed are
/// counted and change nothing; malformed ones count as decode errors and
/// get no answer.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn keyframe_requests_for_offline_slots_and_malformed_ones() {
    let mock = MockServer::start().await;
    let pid = plugin_id(5);
    let psecret = secret(65);
    let file = dev_sessions("plugin-kfr-sessions", pid, &psecret, &["out-1"]);
    let ingest = TestIngest::start("plugin-kfr", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
    })
    .await;
    let mut client = Client::new(
        ingest.plugin_addr.unwrap(),
        pid,
        &psecret,
        Role::PluginClient,
    )
    .await;
    let st = client.apply(&set(1, &[(0, "out-1"), (1, "bogus")])).await;
    assert_eq!(
        states(&st),
        [(0, SlotState::Offline), (1, SlotState::UnknownKey)]
    );
    // Let the first heartbeat's answers in, then no more heartbeats.
    client.next_heartbeat = Instant::now() + Duration::from_secs(60);
    client.pump(Duration::from_millis(300)).await;
    let cs = conn(&ingest, pid);
    let before = cs.snapshot();
    let answers = client.seen.datagrams_in;
    // Valid: offline, unknown key, not subscribed.
    for payload in [&[1u8, 0][..], &[3, 0, 1, 7]] {
        client
            .send(Body::Control(Control {
                command: CMD_KEYFRAME_REQUEST,
                payload,
            }))
            .await;
    }
    // Malformed: no slots, not ascending, trailing byte, truncated.
    for payload in [&[0u8][..], &[2, 3, 3], &[1, 0, 9], &[2, 0], &[]] {
        client
            .send(Body::Control(Control {
                command: CMD_KEYFRAME_REQUEST,
                payload,
            }))
            .await;
    }
    let c = cs.clone();
    assert!(
        wait_for(Duration::from_secs(2), || c.snapshot().decode_errors
            - before.decode_errors
            == 5)
        .await,
        "{:?}",
        cs.snapshot()
    );
    client.pump(Duration::from_millis(200)).await;
    let s = cs.snapshot();
    assert_eq!(s.keyframe_requests_in - before.keyframe_requests_in, 2);
    assert_eq!(s.keyframe_requests_forwarded, 0);
    assert_eq!(s.ignored, before.ignored);
    assert_eq!(client.seen.datagrams_in, answers, "no answer");
    ingest.stop().await;
}
