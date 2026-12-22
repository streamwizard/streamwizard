use super::*;

/// rest-api's node lookup for one session that answers 404 once `revoked`.
struct Revocable {
    id: SessionId,
    key: [u8; 32],
    revoked: Arc<AtomicBool>,
}

impl Respond for Revocable {
    fn respond(&self, _: &Request) -> ResponseTemplate {
        if self.revoked.load(Ordering::Relaxed) {
            ResponseTemplate::new(404)
                .set_body_json(serde_json::json!({"error": "Session not found"}))
        } else {
            ResponseTemplate::new(200).set_body_json(session_json(self.id, &self.key, in_a_day()))
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn loss_is_reported_and_revocation_ends_the_report() {
    let mock = MockServer::start().await;
    let control = ControlPlane::mount(&mock, Options::default()).await;
    let id = session_id(1391);
    let key = secret(91);
    let revoked = Arc::new(AtomicBool::new(false));
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .respond_with(Revocable {
            id,
            key,
            revoked: revoked.clone(),
        })
        .mount(&mock)
        .await;
    let ingest = TestIngest::start("bridge-revoked", &mock, |c| {
        c.recheck_interval = Duration::from_secs(1);
        c.trace_dir = None;
    })
    .await;

    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 2);
    let mut config = real_time(ingest.addr, id, key, frames);
    config.loss = 0.05;
    let phone = tokio::spawn(fake_phone::run(config));
    // Revoked after a few samples with loss in them.
    assert!(
        wait_for(Duration::from_secs(8), || control.count(FRAME) >= 4).await,
        "stats: {:?}",
        control.all()
    );
    revoked.store(true, Ordering::Relaxed);
    let at = Instant::now();
    assert!(
        wait_for(Duration::from_secs(4), || control.count(&end_path()) == 1).await,
        "end after revocation"
    );
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(2), || stats.snapshot().sessions_revoked
            == 1)
        .await
    );
    eprintln!("end {:?} after revocation", at.elapsed());
    // A revocation has no reason (SWIRL-485).
    let end = &control.calls(&end_path())[0];
    assert!(end.body.get("reason").is_none(), "{}", end.body);
    let posts = one_hz(&control);
    for p in &posts {
        eprintln!("{}", p.body["stats"]);
    }
    let sum = |k: &str| posts.iter().map(|p| num(&p.body, k)).sum::<f64>();
    let (loss, retrans, recv) = (
        sum("pkt_recv_loss"),
        sum("pkt_recv_retrans"),
        sum("pkt_recv"),
    );
    // 5 % of the phone's datagrams dropped: gaps seen and repaired.
    assert!(loss > 0.01 * recv, "loss {loss} of {recv}");
    assert!(
        retrans > 0.5 * loss,
        "retransmits {retrans} for {loss} gaps"
    );
    let last = &posts.last().unwrap().body;
    assert_eq!(num(last, "pkt_recv_loss_total"), loss);
    // The switcher's drop_pct (drop / (recv + loss)) stays small: the
    // budget repairs 5 % loss on loopback.
    let drop = sum("pkt_recv_drop");
    assert!(drop / (recv + loss) < 0.01, "drop {drop}");
    // Nothing after the end.
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert_eq!(control.count(FRAME), posts.len());
    phone.abort();
    ingest.stop().await;
    assert_eq!(control.count(OPEN), 1);
    assert_eq!(control.count(&end_path()), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn silent_phone_ends_the_report_and_its_return_starts_a_new_one() {
    let mock = MockServer::start().await;
    let control = ControlPlane::mount(&mock, Options::default()).await;
    let id = session_id(1392);
    let key = secret(92);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("bridge-gap", &mock, |c| {
        c.report.report_gap = Duration::from_millis(1500);
        c.trace_dir = None;
    })
    .await;

    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 2);
    let mut config = real_time(ingest.addr, id, key, frames);
    // 3 s without any datagram, from 2 s in: longer than the gap, shorter
    // than the session's 30 s idle timeout.
    config.outages = vec![(Duration::from_secs(2), Duration::from_secs(3))];
    let phone = tokio::spawn(fake_phone::run(config));
    // SWIRL-427: silent past the gap, its report ended, the session still
    // runs (a drain would cut it): sessions_running keeps it,
    // sessions_open does not.
    assert!(wait_for(Duration::from_secs(6), || control.count(&end_path()) == 1).await);
    let reports = ingest.control.as_ref().unwrap().snapshot().sessions_open;
    assert_eq!(
        (ingest.stats.snapshot().sessions_running, reports),
        (1, 0),
        "silent phone after the report gap"
    );
    let report = phone.await.unwrap().expect("fake phone runs");
    eprintln!("{report:?}");
    let s = ingest.stats.snapshot();
    assert_eq!(
        (s.sessions_started, s.sessions_idle),
        (1, 0),
        "one live session: {s:?}"
    );
    // One end at the gap, then a new start when packets returned, and
    // the second report ends with the phone's stop (SWIRL-137).
    assert_eq!(control.count(OPEN), 2);
    assert!(wait_for(Duration::from_secs(3), || control.count(&end_path()) == 2).await);
    let first_end = control.calls(&end_path())[0].clone();
    // SWIRL-485: silent past the gap is `idle`; the phone's stop `stopped`.
    assert_eq!(first_end.body["reason"], "idle", "{}", first_end.body);
    assert_eq!(control.calls(&end_path())[1].body["reason"], "stopped");
    let second_start = control.calls(OPEN)[1].clone();
    assert!(second_start.at > first_end.at);
    let s = ingest.stop().await;
    assert_eq!(s.sessions_stopped, 1);
    assert_eq!(
        s.sessions_running, 0,
        "the stopped session gave its count back"
    );
    assert_eq!(control.count(&end_path()), 2);
    let c = control.calls(FRAME);
    // Zero-rate samples during the gap, before its end.
    assert!(
        c.iter()
            .any(|p| p.at < first_end.at && num(&p.body, "pkt_recv") == 0.0),
        "a silent second was reported"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hung_control_plane_never_delays_frames() {
    let mock = MockServer::start().await;
    // The open answers late; ws-server never finishes a handshake.
    let control = ControlPlane::mount(
        &mock,
        Options {
            open_delay: Duration::from_secs(4),
            hang_ws: true,
            ..Options::default()
        },
    )
    .await;
    let id = session_id(1393);
    let key = secret(93);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("bridge-hung", &mock, |c| {
        c.trace_dir = None;
    })
    .await;
    on_time(&ingest, id, key).await;
    let c = ingest.control.as_ref().unwrap().snapshot();
    assert!(c.stats_dropped >= 1, "samples while the open hung: {c:?}");
    assert_eq!((c.ws_sent, c.ws_connects), (0, 0), "{c:?}");
    let t = Instant::now();
    ingest.stop().await;
    assert!(
        t.elapsed() < Duration::from_secs(3),
        "stop took {:?}",
        t.elapsed()
    );
    assert_eq!(control.count(&end_path()), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dead_control_plane_never_delays_frames() {
    let mock = MockServer::start().await;
    let id = session_id(1394);
    let key = secret(94);
    mock_session(&mock, id, &key, in_a_day()).await;
    // rest-api's ingest-node routes fail (the lookup still answers).
    ControlPlane::mount(
        &mock,
        Options {
            open_status: 503,
            ..Options::default()
        },
    )
    .await;
    let ingest = TestIngest::start("bridge-dead", &mock, |c| {
        c.trace_dir = None;
    })
    .await;
    on_time(&ingest, id, key).await;
    let c = ingest.control.as_ref().unwrap().snapshot();
    assert!(c.authorize_failed >= 2, "retried: {c:?}");
    assert!(c.stats_dropped >= 2, "{c:?}");
    assert_eq!((c.sessions_authorized, c.stats_sent), (0, 0), "{c:?}");
    let t = Instant::now();
    ingest.stop().await;
    assert!(
        t.elapsed() < Duration::from_secs(2),
        "stop took {:?}",
        t.elapsed()
    );
}

/// Streams the fixture in real time and checks that every frame was
/// released, none lost or late, and the last one within the budget of the
/// phone's last send.
async fn on_time(ingest: &TestIngest, id: SessionId, key: [u8; 32]) {
    let frames = fixture_frames();
    let n = frames.len() as u64;
    let report = fake_phone::run(real_time(ingest.addr, id, key, frames))
        .await
        .expect("fake phone runs");
    let done = Instant::now();
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(3), || stats.snapshot().frames_released
            >= n)
        .await,
        "all {n} frames released: {:?} / phone {report:?}",
        stats.snapshot()
    );
    let tail = done.elapsed();
    assert!(
        tail < Duration::from_micros(LATENCY_US) + Duration::from_millis(500),
        "last frame released {tail:?} after the phone finished"
    );
    let s = stats.snapshot();
    assert_eq!((s.frames_lost, s.frames_late), (0, 0), "{s:?}");
}

/// Plugin slot states, for the shutdown test.
struct States(Arc<Mutex<Vec<feed_client::SlotState>>>);

impl feed_client::Callbacks for States {
    fn on_feed_state(&mut self, _slot: u8, state: feed_client::SlotState) {
        self.0.lock().unwrap().push(state);
    }
}

/// An ingest shutdown while the phone streams (no end message): the
/// session ends `shutdown` (trace and counter, not `stopped`), its end
/// report is posted before the server returns, and the plugin's slot goes
/// Offline.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shutdown_while_streaming_ends_the_session_as_shutdown() {
    use base64::Engine as _;
    let mock = MockServer::start().await;
    let control = ControlPlane::mount(&mock, Options::default()).await;
    let id = session_id(1393);
    let key = secret(93);
    mock_session(&mock, id, &key, in_a_day()).await;
    let pid = SessionId::new(0x5726_0000_0000_1393).unwrap();
    let psecret = secret(94);
    let file = test_dir("bridge-shutdown-plugin").join("plugin-sessions.json");
    let json = serde_json::json!([{
        "session_id": pid.to_string(),
        "secret": base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(psecret),
        "output_keys": ["out-1"],
        "created_at": created_now(),
    }]);
    std::fs::write(&file, json.to_string()).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    let ingest = TestIngest::start("bridge-shutdown", &mock, |c| {
        c.plugin_dev_sessions = Some(file);
        c.record = false;
    })
    .await;
    let trace_dir = ingest.trace_dir.clone();
    let states = Arc::new(Mutex::new(Vec::new()));
    let mut pc = feed_client::ClientConfig::new(
        pid.get(),
        zeroize::Zeroizing::new(psecret),
        ingest.plugin_addr.unwrap(),
    );
    pc.bind = Some("127.0.0.1:0".parse().unwrap());
    let client = feed_client::Client::start(pc, Box::new(States(states.clone()))).unwrap();
    client
        .set_subscriptions(vec![feed_client::Subscription {
            slot: 0,
            key: protocol::OutputKey::new("out-1").unwrap(),
        }])
        .unwrap();

    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 10);
    let phone = tokio::spawn(fake_phone::run(real_time(ingest.addr, id, key, frames)));
    let st = states.clone();
    assert!(
        wait_for(Duration::from_secs(8), || st
            .lock()
            .unwrap()
            .last()
            .is_some_and(|s| *s == feed_client::SlotState::Live))
        .await,
        "plugin live"
    );
    assert!(wait_for(Duration::from_secs(5), || control.count(FRAME) >= 1).await);
    let s = ingest.stop().await;
    assert_eq!(
        control.count(&end_path()),
        1,
        "the end report went out before stop() returned"
    );
    // A shutdown has no reason (SWIRL-485).
    let end = &control.calls(&end_path())[0];
    assert!(end.body.get("reason").is_none(), "{}", end.body);
    assert_eq!((s.sessions_shutdown, s.sessions_stopped), (1, 0), "{s:?}");
    assert_eq!(trace_stats(&trace_dir)["reason"], "shutdown");
    // The client's thread gets the last FEED_STATE over UDP.
    let st = states.clone();
    assert!(
        wait_for(Duration::from_secs(1), || st.lock().unwrap().last()
            == Some(&feed_client::SlotState::Offline))
        .await,
        "the plugin saw the feed go offline: {:?}",
        states.lock().unwrap().last()
    );
    phone.abort();
    client.stop();
}
