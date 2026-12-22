use super::*;

/// `frames` with every other keyframe (and the video config in front of
/// it) turned into a delta: a 2 s GOP from the fixture's 1 s one. For the
/// adaptive fake phone, which replaces the video data anyway.
fn gop_2s(frames: Vec<MediaFrame>) -> Vec<MediaFrame> {
    let picture = |t: FrameType| matches!(t, FrameType::VideoKey | FrameType::VideoDelta);
    let mut out: Vec<MediaFrame> = Vec::with_capacity(frames.len());
    let mut keys = 0;
    for mut f in frames {
        if f.frame_type == FrameType::VideoKey {
            keys += 1;
            if keys % 2 == 0 {
                f.frame_type = FrameType::VideoDelta;
                if let Some(i) = out
                    .iter()
                    .rposition(|g| g.frame_type == FrameType::VideoConfig)
                    && !out[i + 1..].iter().any(|g| picture(g.frame_type))
                {
                    out.remove(i);
                }
            }
        }
        out.push(f);
    }
    out
}

/// SWIRL-144: anyone holding an output key reconnects SRT callers in a
/// loop. A caller connects every 100 ms on one output key for the whole
/// stream (about 12 s of a phone with a 2 s GOP that answers every
/// keyframe request, the 800 ms budget). Each caller is a join on the key,
/// and only 3 in a burst, then one per 20 s, ask for a keyframe: the phone
/// gets at most 3 requests (before SWIRL-144 one per second, about 12; one
/// per GOP would still allow 7). The callers start at regular keyframes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn caller_churn_asks_for_few_keyframes() {
    let mock = MockServer::start().await;
    let id = session_id(144);
    let key = secret(144);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("srt-churn", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.srt_caller_lead = Duration::ZERO;
    })
    .await;
    let srt_addr = ingest.srt_addr.unwrap();
    let frames = gop_2s(fake_phone::repeat_av(&fixture_frames(), 30.0, 3));
    let keys = frames
        .iter()
        .filter(|f| f.frame_type == FrameType::VideoKey)
        .count();
    let secs = frames.last().unwrap().ts_us / 1_000_000;
    assert!(
        secs >= 8 && keys as u64 >= secs / 2,
        "{secs} s, {keys} keyframes"
    );
    let mut config = phone_config(ingest.addr, id, key, frames);
    config.speed = 1.0;
    config.adaptive = Some(fake_phone::AdaptiveVideo::default());
    let phone = tokio::spawn(fake_phone::run(config));

    let stop = Arc::new(AtomicBool::new(false));
    let s = stop.clone();
    let churn = std::thread::spawn(move || {
        let mut connects = 0u64;
        let mut next = Instant::now();
        while !s.load(Ordering::SeqCst) {
            match SrtSocket::connect(srt_addr, &caller_options(Some("out-1"))) {
                Ok(sock) => {
                    connects += 1;
                    std::thread::sleep(Duration::from_millis(50));
                    drop(sock);
                }
                Err(e) if e.kind() == ErrorKind::Rejected => {} // not live yet
                Err(e) => panic!("SRT caller could not connect: {e}"),
            }
            next += Duration::from_millis(100);
            std::thread::sleep(next.saturating_duration_since(Instant::now()));
        }
        connects
    });
    let report = phone.await.unwrap().expect("fake phone runs");
    stop.store(true, Ordering::SeqCst);
    let connects = tokio::task::spawn_blocking(move || churn.join().unwrap())
        .await
        .unwrap();
    let s = ingest.stop().await;
    eprintln!(
        "{connects} connects in {secs} s; phone keyframe requests {}\nserver: {s:?}",
        report.keyframe_requests
    );
    assert!(connects >= secs * 5, "the caller churned: {connects}");
    assert!(s.srt_callers >= secs * 5, "{s:?}");
    assert!(report.keyframe_requests >= 1, "the first join asks");
    // The join budget: 3, then one per 20 s.
    assert!(report.keyframe_requests <= 3 + secs / 20, "{report:?}");
    // Implied: at most one per keyframe interval.
    assert!(report.keyframe_requests <= secs / 2 + 1);
    // What the ingest sent, also after the phone stopped listening.
    assert!(s.keyframe_requests <= 3 + secs / 20, "{s:?}");
}

/// SWIRL-129 (c), with SWIRL-137: the app stops and starts again. The stop
/// ends session A (its end message): A's OBS caller gets the tail and is
/// closed, and its reconnect lands on the new session B with the same
/// output key and starts at a keyframe. (A session switch that must keep
/// the caller is `a_session_switch_hands_the_key_over`.)
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stop_ends_the_session_and_obs_reconnects_to_the_next() {
    let mock = MockServer::start().await;
    let (id_a, key_a) = (session_id(129), secret(129));
    let (id_b, key_b) = (session_id(130), secret(130));
    mock_session(&mock, id_a, &key_a, in_a_day()).await;
    mock_session(&mock, id_b, &key_b, in_a_day()).await;
    let ingest = TestIngest::start("srt-key-moves", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
    })
    .await;
    let srt_addr = ingest.srt_addr.unwrap();
    let stats = ingest.stats.clone();
    let frames = fixture_frames();
    let n = frames.len() as u64;

    // A streams the clip with OBS attached, then the app stops.
    let mut config = phone_config(ingest.addr, id_a, key_a, frames.clone());
    config.speed = 4.0;
    let phone_a = tokio::spawn(fake_phone::run(config));
    let first = Recorder::start(srt_addr, "out-1", Duration::from_secs(5));
    assert!(first.wait_connected(Duration::from_secs(5)).await);
    phone_a.await.unwrap().expect("phone A runs");
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().frames_released
            >= n)
        .await
    );
    assert!(
        wait_for(Duration::from_secs(2), || stats.snapshot().sessions_stopped
            == 1)
        .await,
        "the stop ended A"
    );
    assert!(
        first.closed_within(Duration::from_secs(2)).await,
        "A's caller is closed after the tail"
    );
    let old = first.join().await;
    assert!(!old.is_empty(), "OBS watched A");

    // The app starts again: session B with the same output key.
    let rejected_before = stats.snapshot().srt_rejected;
    let mut config = phone_config(ingest.addr, id_b, key_b, frames.clone());
    config.speed = 2.0;
    let phone_b = tokio::spawn(fake_phone::run(config));
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().sessions_started
            == 2)
        .await
    );

    // OBS reconnects (its own delay is 2 s; here at once) and gets B.
    let second = Recorder::start(srt_addr, "out-1", Duration::from_secs(5));
    assert!(second.wait_connected(Duration::from_secs(5)).await);
    let report = phone_b.await.unwrap().expect("phone B runs");
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().frames_released
            >= 2 * n)
        .await
    );
    tokio::time::sleep(Duration::from_millis(600)).await; // SRT latency
    let s = ingest.stop().await;
    let ts = second.join().await;
    eprintln!("phone B: {report:?}\nserver: {s:?}");
    assert_eq!(s.sessions_started, 2);
    assert_eq!(s.srt_callers, 2);
    assert_eq!(
        s.srt_rejected, rejected_before,
        "OBS was not turned away once A was live"
    );

    // A sends nothing any more, so all of this is B's, from a keyframe.
    let d = demux(&ts).expect("valid TS");
    assert_eq!(d.cc_errors, 0);
    let mut video = d.stream_pes(PID_VIDEO);
    let first_video = video.next().expect("B's video reached the new caller");
    assert!(first_video.random_access, "starts at a keyframe");
    let total = fixture_video(&frames).len();
    let got = 1 + video.count();
    let skipped = total - got;
    assert!(
        skipped.is_multiple_of(30),
        "the new caller starts at a GOP boundary: {got} of {total} frames"
    );
    let t = check_ts(&d, &frames, 2.0, skipped, caller_audio_after_us());
    assert_in_sync(&t, 2.0);
}

/// SWIRL-129 (d), through the session tasks: A routes two keys, B takes
/// only one of them. Only A's caller of that key is closed; new callers of
/// both keys are still accepted.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn newer_session_takes_only_its_keys_callers() {
    let mock = MockServer::start().await;
    let (id_a, key_a) = (session_id(131), secret(131));
    let (id_b, key_b) = (session_id(132), secret(132));
    let (k1, k2) = ("out-moves", "out-stays");
    mock_session_keys(&mock, id_a, &key_a, in_a_day(), &[k1, k2]).await;
    mock_session_keys(&mock, id_b, &key_b, in_a_day(), &[k1]).await;
    let ingest = TestIngest::start("srt-one-key-moves", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
    })
    .await;
    let srt_addr = ingest.srt_addr.unwrap();

    let mut phone_a = RawPhone::new(ingest.addr, id_a, key_a, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone_a.handshake(Duration::from_secs(2)).await);
    let on_k1 = Recorder::start(srt_addr, k1, Duration::from_secs(2));
    let on_k2 = Recorder::start(srt_addr, k2, Duration::from_secs(2));
    assert!(on_k1.wait_connected(Duration::from_secs(2)).await);
    assert!(on_k2.wait_connected(Duration::from_secs(2)).await);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!on_k1.closed() && !on_k2.closed());

    let mut phone_b = RawPhone::new(ingest.addr, id_b, key_b, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone_b.handshake(Duration::from_secs(2)).await);
    assert!(
        on_k1.closed_within(Duration::from_secs(2)).await,
        "the caller of the moved key is closed"
    );
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!on_k2.closed(), "the caller of A's other key stays");

    // Both keys still take callers (k1 on B, k2 on A).
    let connect = move |sid: &'static str| {
        tokio::task::spawn_blocking(move || {
            SrtSocket::connect(srt_addr, &caller_options(Some(sid)))
        })
    };
    // Kept open until accepted: libsrt drops a connection its caller closes
    // before the listener accepts it.
    let new_k1 = connect(k1).await.unwrap().expect("k1 still taken");
    let new_k2 = connect(k2).await.unwrap().expect("k2 still taken");
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(2), || stats.snapshot().srt_callers == 4).await,
        "{:?}",
        stats.snapshot()
    );
    on_k2.finish().await;
    let s = ingest.stop().await;
    drop((new_k1, new_k2));
    assert_eq!(s.srt_rejected, 0, "{s:?}");
}

/// Runs ffprobe on `url` as OBS's Media Source opens it (ffmpeg), killed
/// after 20 s: its output and how long it ran.
async fn ffprobe(url: String) -> (std::process::Output, Duration) {
    tokio::task::spawn_blocking(move || {
        let start = Instant::now();
        let mut child = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                // The clip is 5 s and the connection stays open after it:
                // probe 2 s, not the default 5.
                "-analyzeduration",
                "2000000",
                "-show_entries",
                "stream=codec_name,width,height,sample_rate,channels,start_time",
                "-of",
                "compact=p=0",
                &url,
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("ffprobe starts");
        let end = start + Duration::from_secs(20);
        loop {
            if child.try_wait().unwrap().is_some() {
                break;
            }
            if Instant::now() > end {
                let _ = child.kill();
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        (child.wait_with_output().unwrap(), start.elapsed())
    })
    .await
    .unwrap()
}

/// The real ffprobe as SRT caller, like OBS's Media Source (ffmpeg), with
/// the URL exactly as the StreamWizard panel builds it (SWIRL-89:
/// `obsPullUrl` in web-streamwizard `src/lib/obs/obs-irl.ts`,
/// `?streamid=<output key>&latency=300`; ffmpeg reads `latency` in µs, and
/// the output's 300 ms wins: `srt_out` test
/// `obs_asking_for_no_latency_gets_the_output_latency`). Pulled before the
/// stream it is refused in the handshake at once; once the phone streams, the same URL
/// (OBS's next reconnect) sees an H.264 and an AAC stream. Real-time phone
/// (5 s clip).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ffprobe_pulls_over_srt() {
    let has_srt = Command::new("ffprobe")
        .args(["-v", "quiet", "-protocols"])
        .output()
        .is_ok_and(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .any(|l| l.trim() == "srt")
        });
    if !has_srt {
        eprintln!("ffprobe with SRT support not on PATH; skipping");
        return;
    }
    let mock = MockServer::start().await;
    let id = session_id(23);
    let key = secret(23);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("srt-ffprobe", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
    })
    .await;
    let srt_addr = ingest.srt_addr.unwrap();
    let url = format!(
        "srt://127.0.0.1:{}?streamid=out-1&latency=300",
        srt_addr.port()
    );

    // The Media Source exists before the streamer goes live.
    let (early, took) = ffprobe(url.clone()).await;
    eprintln!(
        "pull before the stream: {took:?}, {}",
        String::from_utf8_lossy(&early.stderr).trim()
    );
    assert!(!early.status.success(), "no live session yet: refused");
    assert!(
        took < Duration::from_secs(3),
        "refused in the handshake: {took:?}"
    );
    let s = ingest.stats.snapshot();
    assert_eq!((s.srt_rejected, s.srt_callers), (1, 0), "{s:?}");

    let mut config = phone_config(ingest.addr, id, key, fixture_frames());
    config.speed = 1.0;
    let phone = tokio::spawn(fake_phone::run(config));
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().sessions_started
            == 1)
        .await
    );

    let (probe, _) = ffprobe(url).await;
    let report = phone.await.unwrap().expect("fake phone runs");
    let s = ingest.stop().await;
    let out = String::from_utf8_lossy(&probe.stdout);
    eprintln!(
        "ffprobe over SRT:\n{out}{}\nphone: {report:?}\nserver: {s:?}",
        String::from_utf8_lossy(&probe.stderr)
    );
    assert!(probe.status.success(), "ffprobe exit");
    let mut lines: Vec<&str> = Vec::new();
    for l in out.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if !lines.contains(&l) {
            lines.push(l);
        }
    }
    assert_eq!(lines.len(), 2, "{out}");
    assert!(
        lines[0].starts_with("codec_name=h264|width=320|height=240"),
        "{out}"
    );
    assert!(
        lines[1].starts_with("codec_name=aac|sample_rate=48000|channels=2"),
        "{out}"
    );
    assert!(s.srt_callers >= 1);
}
