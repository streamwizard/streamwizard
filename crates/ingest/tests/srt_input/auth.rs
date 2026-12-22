use super::*;

/// The main path: authorize with ingest-media's body, relay to a puller on
/// the output key byte for byte, stats every second, end on close. With the
/// plugin listener on, so the session is a plugin feed too (SWIRL-165): the
/// passthrough stays byte for byte next to it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn srt_sender_reaches_obs_byte_for_byte_and_is_reported() {
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srt-in-basic", &control_mock, |c| {
        c.plugin_listen = Some("127.0.0.1:0".parse().unwrap());
    })
    .await;
    let input = ingest.srt_in_addr.expect("SRT input on");
    let ts = fixture_ts(1);

    let sock = Sender::connect(input, KEY).expect("authorized sender connects");
    assert!(
        wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await,
        "session started"
    );
    let auth = control.calls(OPEN);
    assert_eq!(auth.len(), 1);
    assert_eq!(
        auth[0].body,
        serde_json::json!({"protocol": "srt", "stream_key": KEY, "remote_ip": "127.0.0.1"}),
        "ingest-media's authorize body"
    );
    // OBS attaches before the stream starts, so it gets every byte.
    let puller = Puller::start(ingest.srt_addr.unwrap(), OUT, Duration::from_secs(3), true);
    assert!(puller.wait_connected(Duration::from_secs(3)).await);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let messages = Arc::new(ts.messages.clone());
    let sender = Sender::start(sock, messages.clone(), 1.0, true);
    let sock = sender.join().await.expect("socket kept");
    let n = messages.len() as u64;
    assert!(
        wait_for(Duration::from_secs(3), || puller.messages() >= n).await,
        "every message arrives: {} of {n}",
        puller.messages()
    );
    // The sender stops cleanly: the session ends at once.
    drop(sock);
    assert!(
        wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions_ended
            == 1)
        .await,
        "session ends when the sender closes"
    );
    assert!(wait_for(Duration::from_secs(3), || control.count(END) == 1).await);
    assert!(
        wait_for(Duration::from_secs(2), || puller.closed()).await,
        "the OBS caller is closed with the session"
    );
    let got = puller.finish().await;
    assert!(
        got.iter()
            .all(|(_, m)| m.len() <= 1316 && m.len() % 188 == 0)
    );
    let bytes = concat(&got);
    assert_eq!(bytes.len(), ts.bytes.len());
    assert!(bytes == ts.bytes, "the TS arrives unchanged and in order");
    let d = demux(&bytes).unwrap();
    assert_eq!(d.cc_errors, 0);
    // The plugin feed demuxed and released the same stream (nobody
    // subscribed): all but its start window's skip, nothing late.
    //
    // How much it skips is not fixed (SWIRL-267). The start window
    // (`srt_feed`) stays open until the largest arrival − PTS has not grown
    // by more than hold/2 (50 ms) for 1 s, at most the SRT latency + 3 s
    // (`START_CAP_SLACK`); the frames that are due when it closes are
    // skipped, the rest is released. On an idle machine it closes after
    // 1.0 s. With this binary's tests in parallel, one stall of some tens of
    // ms in the first second keeps it open longer. Measured (2026-11-27,
    // load average 3 to 6), window → skipped / released frames:
    // 1.00 s → 69 / 327, 1.76 s → 127 / 269, 1.98 s → 142 / 254, always
    // 396 together (the PES plus the configs): nothing is lost at the
    // session's end. The bound here used to be two thirds of the PES (257),
    // a window of at most about 1.8 s, and failed 2 runs in 12.
    //
    // What the code guarantees: every frame from the window's cap on is
    // released. 0.5 s more for a release thread that wakes late.
    let snap = ingest.snap();
    let frames = d.pes.len() as u64;
    let first = d
        .stream_pes(PID_VIDEO)
        .find(|p| p.random_access)
        .and_then(|p| p.pts)
        .expect("a keyframe with a PTS");
    let cap = IN_LATENCY + Duration::from_secs(3) + Duration::from_millis(500);
    let from = first + cap.as_millis() as u64 * 90;
    let after_cap = d
        .pes
        .iter()
        .filter(|p| p.pts.is_some_and(|t| t >= from))
        .count() as u64;
    assert!(
        after_cap >= frames / 5,
        "the fixture is longer than the window's cap: {after_cap} of {frames} PES after it"
    );
    assert!(
        snap.srt_in_plugin_frames >= after_cap && snap.srt_in_plugin_frames < frames * 2,
        "{} plugin frames for {frames} PES ({after_cap} after the start window's cap)",
        snap.srt_in_plugin_frames
    );
    assert_eq!(snap.srt_in_plugin_video_gaps, 0);
    // Late frames (arrived more than the 100 ms hold after the start
    // window's largest delay) are released anyway. None on an idle
    // machine; under load a stall of the sender or the relay thread makes
    // the frames of that time late (SWIRL-267: 22 of 269 at load average
    // 9, one stall of about 0.3 s). An offset that is too small makes most
    // frames late, so a quarter still tells the two apart.
    let (late, released) = (snap.srt_in_plugin_late_frames, snap.srt_in_plugin_frames);
    assert!(
        late * 4 <= released,
        "late frames {late} of {released} released (at most a quarter)"
    );

    // Stats: one per second, ingest-media's fields, plausible values.
    let stats = control.calls(FRAME);
    assert!(stats.len() >= 4, "{} stats posts in ~5 s", stats.len());
    let media_kbps = ts.bytes.len() as f64 * 8.0 / 1000.0 / 5.0;
    let mut kbps = Vec::new();
    for c in &stats {
        let b = &c.body;
        assert_eq!(b["protocol"], "srt");
        assert!(b.get("user_id").is_none(), "{b}");
        assert_eq!(b["session_id"], "0d3f8a2e-0000-4000-8000-000000000001");
        let s = b["stats"].as_object().unwrap();
        for f in [
            "kbps",
            "mbps_recv_rate",
            "mbps_bandwidth",
            "mbps_max_bw",
            "rtt_ms",
            "pkt_recv",
            "pkt_recv_loss",
            "pkt_recv_drop",
            "pkt_recv_retrans",
            "pkt_recv_belated",
            "pkt_recv_undecrypt",
            "pkt_reorder_distance",
            "ms_rcv_buf",
            "byte_rcv_buf",
            "pkt_flight_size",
            "pkt_recv_loss_total",
            "pkt_recv_drop_total",
            "pkt_recv_undecrypt_total",
            "byte_recv_total",
            "latency_ms",
        ] {
            assert!(s.get(f).is_some_and(|v| v.is_number()), "{f} in {b}");
        }
        assert_eq!(s["latency_ms"], 120, "negotiated receive latency");
        assert_eq!(s["pkt_recv_loss"], 0);
        kbps.push(s["kbps"].as_f64().unwrap());
    }
    // Spacing ~1 s.
    for w in stats.windows(2) {
        let gap = w[1].at - w[0].at;
        assert!(
            gap > Duration::from_millis(700) && gap < Duration::from_millis(1400),
            "{gap:?}"
        );
    }
    kbps.sort_by(f64::total_cmp);
    let median = kbps[kbps.len() / 2];
    assert!(
        (median - media_kbps).abs() < media_kbps * 0.35,
        "median kbps {median} vs the stream's {media_kbps:.0}"
    );
    let end = &control.calls(END)[0].body;
    assert_eq!(end["session_id"], "0d3f8a2e-0000-4000-8000-000000000001");
    let last = end["last_bitrate_kbps"].as_f64().unwrap();
    assert!(
        last > media_kbps * 0.5 && last < media_kbps * 1.3,
        "average {last} vs {media_kbps:.0}"
    );
    let snap = ingest.stop().await;
    assert_eq!(snap.srt_in_accepted, 1);
    assert_eq!(snap.srt_in_messages, n);
    assert_eq!(snap.srt_in_bytes, ts.bytes.len() as u64);
    assert_eq!(snap.srt_in_gate_starts, 1, "started at the first keyframe");
    eprintln!(
        "stats posts {}, kbps median {median} (stream {media_kbps:.0}), end {last}",
        stats.len()
    );
}

/// Stream keys rest-api refuses, a missing stream key, and a control
/// plane that is down: the sender is rejected (fail closed), nothing is
/// routed, and a session already running is not affected.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn authorization_rejects_and_fails_closed() {
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srt-in-auth", &control_mock, |_| {}).await;
    let input = ingest.srt_in_addr.unwrap();
    let output = ingest.srt_addr.unwrap();

    // No stream key: rejected in the handshake (1400), no authorize.
    for sid in ["", "#!::m=publish"] {
        let e = Sender::connect(input, sid).unwrap_err();
        assert_eq!(e.reject_reason(), Some(1400), "{sid:?}: {e}");
    }
    assert_eq!(control.count(OPEN), 0);

    // A key rest-api refuses (403): connected, then closed.
    let bad = "live_unknown_streamkey_403_x";
    let sock = Sender::connect(input, bad).expect("handshake passes");
    assert!(
        wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_auth_refused
            == 1)
        .await
    );
    assert_eq!(control.calls(OPEN)[0].body["stream_key"], bad);
    let closed = tokio::task::spawn_blocking(move || {
        let t = Instant::now();
        let mut buf = [0u8; 1500];
        let _ = sock.set_recv_timeout(Duration::from_millis(100));
        while t.elapsed() < Duration::from_secs(8) {
            match sock.recv(&mut buf) {
                Err(e) if e.kind() == ErrorKind::Timeout => {}
                _ => return Some(t.elapsed()),
            }
        }
        None
    })
    .await
    .unwrap();
    assert!(closed.is_some(), "the refused sender is disconnected");
    let e = SrtSocket::connect(output, &puller_options(OUT)).unwrap_err();
    assert_eq!(e.reject_reason(), Some(1404), "nothing routed: {e}");

    // A session that runs, then the control plane goes down.
    let sock = Sender::connect(input, KEY).unwrap();
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    let puller = Puller::start(output, OUT, Duration::from_secs(3), true);
    assert!(puller.wait_connected(Duration::from_secs(3)).await);
    // Attached before the first message (the relay picks callers up
    // between messages).
    tokio::time::sleep(Duration::from_millis(300)).await;
    let ts = fixture_ts(1);
    let sender = Sender::start(sock, Arc::new(ts.messages.clone()), 1.0, true);
    tokio::time::sleep(Duration::from_millis(800)).await;
    control.set(Mode::Down);
    // A new sender now: fail closed.
    let second = Sender::connect(input, KEY2).expect("handshake passes");
    assert!(
        wait_snap(&ingest, Duration::from_secs(4), |s| s.srt_in_auth_failed
            == 1)
        .await,
        "authorize failed"
    );
    assert_eq!(ingest.snap().srt_in_sessions, 1, "no second session");
    let e = SrtSocket::connect(output, &puller_options(OUT2)).unwrap_err();
    assert_eq!(e.reject_reason(), Some(1404), "{e}");
    drop(second);
    // The running stream is untouched: every message reaches OBS.
    let sock = sender.join().await.unwrap();
    let n = ts.messages.len() as u64;
    assert!(
        wait_for(Duration::from_secs(3), || puller.messages() >= n).await,
        "{} of {n}",
        puller.messages()
    );
    let got = puller.finish().await;
    assert!(
        concat(&got) == ts.bytes,
        "stream unchanged during the outage"
    );
    drop(sock);
    let snap = ingest.stop().await;
    assert_eq!(snap.srt_in_rejected_streamid, 2);
    assert_eq!((snap.srt_in_auth_refused, snap.srt_in_auth_failed), (1, 1));
    assert_eq!(snap.srt_in_sessions, snap.srt_in_sessions_ended);
}

/// A sender that keeps presenting refused keys from one address is
/// rejected in the handshake (1402) once its budget is gone, without
/// another authorize; behind `srtla_rec` (everyone on one address) there
/// is no such budget.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn refused_keys_are_rate_limited_per_address_on_plain_srt_only() {
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srt-in-ratelimit", &control_mock, |c| {
        c.srt_input_settings.refused_limit.burst = 3;
        c.srt_input_settings.refused_limit.per_second = 0.1;
    })
    .await;
    let bad = "live_unknown_streamkey_403_y";
    let mut codes = Vec::new();
    for _ in 0..5 {
        // Read before the connect: the ingest can count the refusal before
        // this thread runs again after it (SWIRL-267, seen under load).
        let before = ingest.snap().srt_in_auth_refused;
        match Sender::connect(ingest.srt_in_addr.unwrap(), bad) {
            Ok(sock) => {
                assert!(
                    wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_auth_refused
                        > before)
                    .await
                );
                drop(sock);
                codes.push(0);
            }
            Err(e) => codes.push(e.reject_reason().unwrap_or(-1)),
        }
    }
    assert_eq!(codes, [0, 0, 0, 1402, 1402], "three refusals, then limited");
    assert_eq!(control.count(OPEN), 3);
    // SRTLA: not limited.
    for i in 0..4 {
        let sock = Sender::connect(ingest.srtla_in_addr.unwrap(), bad).expect("not limited");
        assert!(wait_for(Duration::from_secs(3), || control.count(OPEN) == 4 + i).await);
        drop(sock);
    }
    let snap = ingest.stop().await;
    assert_eq!(snap.srt_in_rejected_rate_limited, 2);
}

/// What `srtla_rec` forwards is plain SRT from its own address: protocol
/// `srtla` in every call, `remote_ip` = that address, relayed the same way.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn srtla_listener_reports_protocol_srtla() {
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srt-in-srtla", &control_mock, |c| {
        c.srt_input_settings.srtla_loss_max_ttl = 40;
    })
    .await;
    let sock = Sender::connect(
        ingest.srtla_in_addr.unwrap(),
        &format!("#!::r={KEY},m=publish"),
    )
    .unwrap();
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    let auth = &control.calls(OPEN)[0].body;
    assert_eq!(
        *auth,
        serde_json::json!({"protocol": "srtla", "stream_key": KEY, "remote_ip": "127.0.0.1"}),
        "the access-control streamid form; srtla_rec's address"
    );
    let puller = Puller::start(ingest.srt_addr.unwrap(), OUT, Duration::from_secs(3), true);
    assert!(puller.wait_connected(Duration::from_secs(3)).await);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let ts = fixture_ts(1);
    let n = (ts.messages.len() / 2) as u64;
    let sender = Sender::start(
        sock,
        Arc::new(ts.messages[..n as usize].to_vec()),
        4.0,
        true,
    );
    let sock = sender.join().await.unwrap();
    assert!(wait_for(Duration::from_secs(3), || puller.messages() >= n).await);
    assert!(wait_for(Duration::from_secs(3), || control.count(FRAME) >= 1).await);
    assert_eq!(control.calls(FRAME)[0].body["protocol"], "srtla");
    drop(sock);
    assert!(wait_for(Duration::from_secs(3), || control.count(END) == 1).await);
    puller.finish().await;
    ingest.stop().await;
}
