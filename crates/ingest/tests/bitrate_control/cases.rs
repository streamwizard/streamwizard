use super::*;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn feedback_carries_targets_under_the_session_ceiling() {
    let mock = MockServer::start().await;
    let (id, key) = (session_id(3801), secret(81));
    mock_session_with(
        &mock,
        id,
        &key,
        serde_json::json!({ "latency_ms": 800, "max_bitrate_kbps": 3000 }),
    )
    .await;
    let ingest = TestIngest::start("bitrate-targets", &mock, |c| {
        c.record = false;
        c.srt_output = None;
        c.plugin_listen = None;
    })
    .await;
    let mut config = phone_config(ingest.addr, id, key, fixture_frames());
    config.speed = 1.0;
    config.adaptive = Some(AdaptiveVideo::default());
    let report = fake_phone::run(config).await.expect("fake phone runs");
    let trace_dir = ingest.trace_dir.clone();
    ingest.stop().await;

    eprintln!(
        "targets {:?}, applied {:?}",
        report.bitrate_targets, report.bitrate_applied
    );
    // Target 0 for the first second of the session, so the first one the
    // phone reports comes after it.
    let first = report.bitrate_targets.first().expect("targets arrived");
    assert!(first.0 >= Duration::from_millis(900), "{first:?}");
    // Then the start rate (the phone sends it), growing on a clean link.
    assert!(first.1 >= 2500, "{first:?}");
    assert!(
        report
            .bitrate_targets
            .iter()
            .all(|&(_, k)| (500..=3000).contains(&k)),
        "under the session's ceiling: {:?}",
        report.bitrate_targets
    );
    // The encoder followed (after its lag).
    assert_eq!(report.bitrate_applied[0], (Duration::ZERO, 2500));
    assert!(report.bitrate_applied.len() >= 2);

    let lines = trace_lines(&trace_dir);
    let feedback_out = lines
        .iter()
        .filter(|l| l["type"] == "FEEDBACK" && l["dir"] == "out" && l["verdict"] == "ok")
        .count();
    let stats = lines
        .iter()
        .filter_map(|l| l.get("stats"))
        .next_back()
        .expect("stats line");
    let b = &stats["bitrate"];
    eprintln!("{b}");
    assert_eq!(b["enabled"], true);
    assert_eq!(b["max_kbps"], 3000);
    assert_eq!(b["max_source"], "session");
    assert_eq!(b["feedback_sent"], feedback_out as u64);
    // About 10 per second over the 5 s clip.
    assert!(feedback_out >= 40, "{feedback_out} FEEDBACK");
    assert!(b["target_kbps"].as_u64().unwrap() <= 3000);
    for field in ["queue_ms", "recv_kbps", "cuts", "min_target_kbps"] {
        assert!(b.get(field).is_some(), "{field} in {b}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bitrate_control_off_sends_no_target() {
    let mock = MockServer::start().await;
    let (id, key) = (session_id(3802), secret(82));
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("bitrate-off", &mock, |c| {
        c.record = false;
        c.srt_output = None;
        c.plugin_listen = None;
        c.bitrate.enabled = false;
    })
    .await;
    let mut config = phone_config(ingest.addr, id, key, fixture_frames());
    config.speed = 2.0;
    config.adaptive = Some(AdaptiveVideo::default());
    let report = fake_phone::run(config).await.expect("fake phone runs");
    let trace_dir = ingest.trace_dir.clone();
    ingest.stop().await;
    assert!(report.bitrate_targets.is_empty(), "{report:?}");
    let stats = trace_stats(&trace_dir);
    let b = &stats["bitrate"];
    assert_eq!(b["enabled"], false);
    assert_eq!(b["target_kbps"], 0);
    // Only keyframe requests (none on a clean loopback run).
    assert_eq!(b["feedback_sent"], stats["keyframe_requests"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bad_max_bitrate_falls_back_to_the_env_ceiling() {
    for (n, bad) in [
        (3803, serde_json::json!("8000")),
        (3804, serde_json::json!(100)),
        (3805, serde_json::json!(60_000)),
    ] {
        let mock = MockServer::start().await;
        let (id, key) = (session_id(n), secret(n as u8));
        mock_session_with(
            &mock,
            id,
            &key,
            serde_json::json!({ "max_bitrate_kbps": bad }),
        )
        .await;
        let ingest = TestIngest::start(&format!("bitrate-bad-max-{n}"), &mock, |c| {
            c.record = false;
            c.srt_output = None;
            c.plugin_listen = None;
            c.bitrate.max_kbps = 4000;
        })
        .await;
        let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
            .await
            .unwrap();
        assert!(
            phone.handshake(Duration::from_secs(5)).await,
            "session runs"
        );
        let trace_dir = ingest.trace_dir.clone();
        ingest.stop().await;
        let b = &trace_stats(&trace_dir)["bitrate"];
        assert_eq!(b["max_kbps"], 4000, "{bad}");
        assert_eq!(b["max_source"], "env_fallback", "{bad}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn throttle_serves_at_its_rate_and_drops_the_tail() {
    let sink = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let throttle = Throttle::start(
        sink.local_addr().unwrap(),
        ThrottleConfig {
            rate_bps: 1_000_000,
            queue: Duration::from_millis(100),
            delay: Duration::from_millis(5),
            ..ThrottleConfig::default()
        },
    )
    .await;
    let phone = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    // 40 × 1250 B at once: 10 ms each at 1 Mbit/s; the 100 ms queue holds
    // 10, the rest is dropped.
    let t0 = Instant::now();
    for _ in 0..40 {
        phone.send_to(&[7u8; 1250], throttle.addr).await.unwrap();
    }
    let mut buf = [0u8; 2048];
    let mut arrivals = Vec::new();
    while let Ok(Ok((n, from))) =
        tokio::time::timeout(Duration::from_millis(300), sink.recv_from(&mut buf)).await
    {
        assert_eq!(n, 1250);
        arrivals.push(t0.elapsed());
        // The return path reaches the phone.
        sink.send_to(b"ack", from).await.unwrap();
    }
    eprintln!("{arrivals:?}");
    assert!((9..=11).contains(&arrivals.len()), "{}", arrivals.len());
    let span = *arrivals.last().unwrap() - arrivals[0];
    assert!(
        span >= Duration::from_millis(70) && span <= Duration::from_millis(130),
        "{span:?}"
    );
    let mut got = 0;
    while let Ok(Ok(_)) =
        tokio::time::timeout(Duration::from_millis(100), phone.recv_from(&mut buf)).await
    {
        got += 1;
    }
    assert_eq!(got, arrivals.len(), "every answer forwarded");
    // Unlimited: everything passes.
    throttle.set_rate(0);
    for _ in 0..40 {
        phone.send_to(&[7u8; 1250], throttle.addr).await.unwrap();
    }
    let mut n = 0;
    while let Ok(Ok(_)) =
        tokio::time::timeout(Duration::from_millis(200), sink.recv_from(&mut buf)).await
    {
        n += 1;
    }
    assert_eq!(n, 40);
}

/// What one acceptance run measured.
#[derive(Debug)]
struct Acceptance {
    reached_before: Option<Duration>,
    drop_after: Option<Duration>,
    longest_freeze: Duration,
    video_gaps: usize,
    restored_after: Option<Duration>,
    min_target: u32,
}

/// The acceptance run: 15 s on a 20 Mbit/s link, 20 s at 3 Mbit/s, 30 s
/// at 20 Mbit/s again; 500 ms drop-tail queue, 15 ms each way, 2 s
/// latency budget, the adaptive fake phone at 30 fps with a 1 s GOP.
///
/// With this timing a keyframe of the 6 Mbit/s stream reaches the
/// throttle about 0.17 s after the rate drops and fills the queue to its
/// limit, so the run tests the hard case: how soon the cut must come for
/// the retransmits to repair every queue drop in time (§4.7, "Hard drops:
/// the rise rule"). With the queue-area rule alone it froze in most runs.
async fn acceptance_run(n: u64) -> (Acceptance, FakePhoneReport) {
    const FREE_BPS: u64 = 20_000_000;
    const THROTTLE_BPS: u64 = 3_000_000;
    let (throttle_after, lift_after, clip_loops) = (
        Duration::from_secs(15),
        Duration::from_secs(35),
        13, // 65 s of media
    );
    let mock = MockServer::start().await;
    let (id, key) = (session_id(3810 + n), secret(90 + n as u8));
    mock_session_with(&mock, id, &key, serde_json::json!({ "latency_ms": 2000 })).await;
    let video = VideoLog::default();
    let hook = video.hook();
    let ingest = TestIngest::start(&format!("bitrate-acceptance-{n}"), &mock, |c| {
        c.record = false;
        c.srt_output = None;
        c.plugin_listen = None;
        c.video_hook = Some(hook);
    })
    .await;
    let throttle = Throttle::start(
        ingest.addr,
        ThrottleConfig {
            rate_bps: FREE_BPS,
            queue: Duration::from_millis(500),
            delay: Duration::from_millis(15),
            seed: n,
            ..ThrottleConfig::default()
        },
    )
    .await;
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, clip_loops);
    let mut config = phone_config(throttle.addr, id, key, frames);
    config.speed = 1.0;
    config.reliability = ReliabilityConfig::with_latency(2_000_000);
    config.adaptive = Some(AdaptiveVideo::default());
    let phone = tokio::spawn(fake_phone::run(config));
    let t0 = Instant::now();
    tokio::time::sleep_until((t0 + throttle_after).into()).await;
    throttle.set_rate(THROTTLE_BPS);
    let throttled_at = Instant::now();
    tokio::time::sleep_until((t0 + lift_after).into()).await;
    throttle.set_rate(FREE_BPS);
    let lifted_at = Instant::now();
    let report = phone.await.unwrap().expect("fake phone runs");
    ingest.stop().await;

    let start = report.stream_started.expect("stream started");
    let at = |d: Duration| start + d;
    let targets: Vec<(Instant, u32)> = report
        .bitrate_targets
        .iter()
        .map(|&(d, k)| (at(d), k))
        .collect();
    let (video_gaps, longest_freeze, longest_end) = video.freezes();
    let a = Acceptance {
        reached_before: targets
            .iter()
            .find(|&&(t, k)| t < throttled_at && k >= RESTORED_KBPS)
            .map(|&(t, _)| t - start),
        drop_after: targets
            .iter()
            .find(|&&(t, k)| t >= throttled_at && fits(k, THROTTLE_BPS))
            .map(|&(t, _)| t - throttled_at),
        longest_freeze,
        video_gaps,
        restored_after: targets
            .iter()
            .find(|&&(t, k)| t >= lifted_at && k >= RESTORED_KBPS)
            .map(|&(t, _)| t - lifted_at),
        min_target: targets.iter().map(|&(_, k)| k).min().unwrap_or(0),
    };
    let s = &throttle.stats;
    let ld = |v: &std::sync::atomic::AtomicU64| v.load(std::sync::atomic::Ordering::Relaxed);
    eprintln!(
        "run {n}: {a:?}; longest freeze ended {:?} after the stream start; throttle: {} in, {} \
         queue drops, peak queue {} ms; phone: {} retransmits, {} keyframes forced, {} \
         targets",
        longest_end.map(|e| e - start),
        ld(&s.up_in),
        ld(&s.up_queue_drops),
        ld(&s.up_peak_queue_us) / 1000,
        report.retransmits,
        report.forced_keyframes,
        report.bitrate_targets.len(),
    );
    (a, report)
}

/// The ticket's acceptance test with real sockets. About 70 s:
/// `cargo test --release -p ingest --test bitrate_control -- --ignored --nocapture`
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "about 70 s in real time; run with --release -- --ignored --nocapture"]
async fn throttled_to_3_mbit_s_no_freeze_and_back_to_6_mbit_s() {
    let n = std::env::var("SWIRL38_RUN")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(1);
    let (a, _) = acceptance_run(n).await;
    eprintln!(
        "video gaps {}, lowest target {} kbit/s",
        a.video_gaps, a.min_target
    );
    assert!(
        a.reached_before.is_some(),
        "at 90 % of 6 Mbit/s before the throttle"
    );
    assert!(
        a.drop_after
            .is_some_and(|d| d <= Duration::from_millis(2_500)),
        "target fits 3 Mbit/s within about 2 s of the throttle: {:?}",
        a.drop_after
    );
    assert!(
        a.longest_freeze <= Duration::from_secs(1),
        "no freeze over 1 s: {:?}",
        a.longest_freeze
    );
    assert!(
        a.restored_after
            .is_some_and(|d| d <= Duration::from_secs(30)),
        "back to 90 % of 6 Mbit/s within 30 s: {:?}",
        a.restored_after
    );
}
