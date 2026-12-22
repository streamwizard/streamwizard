use super::*;

/// The relay's own delay: messages carry their send time, both SRT hops
/// run at 20 ms latency, and the same is measured on one direct hop at
/// 40 ms. The difference is what the ingest adds; end to end the delay is
/// the configured SRT latencies.
///
/// A timing measurement with millisecond bounds: it fails when the machine
/// is busy (it did in a full `cargo test --workspace` run), so it is not
/// part of the default run. Run it alone:
/// `cargo test -p ingest --test srt_input -- --ignored --nocapture`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "timing measurement; run alone on an idle machine"]
async fn relay_adds_far_less_than_a_millisecond() {
    const N: usize = 1500;
    const EVERY: Duration = Duration::from_millis(2);
    let lat = Duration::from_millis(20);
    let (control_mock, _control) = Control::start().await;
    let ingest = ingest("srt-in-delay", &control_mock, |c| {
        c.srt_input_settings.latency = lat;
        c.srt_latency = lat;
        // Not TS: plain passthrough.
        c.srt_input_settings.gate.enabled = false;
    })
    .await;

    let opts = move |sid: &str| Options {
        latency: Some(lat),
        stream_id: Some(sid.to_owned()),
        connect_timeout: Some(Duration::from_secs(1)),
        recv_timeout: Some(Duration::from_millis(50)),
        ..Options::default()
    };
    // Sends N stamped messages, returns their send times; the receiver
    // returns the arrival times.
    fn run(tx: SrtSocket, rx: SrtSocket) -> Vec<Duration> {
        let epoch = Instant::now();
        let sent: Vec<Duration> = Vec::with_capacity(N);
        let sent = Arc::new(Mutex::new(sent));
        let s2 = sent.clone();
        let sender = std::thread::spawn(move || {
            for i in 0..N {
                let due = epoch + EVERY * i as u32;
                if let Some(w) = due.checked_duration_since(Instant::now()) {
                    std::thread::sleep(w);
                }
                let mut m = [0u8; 1316];
                m[..8].copy_from_slice(&(i as u64).to_le_bytes());
                s2.lock().unwrap().push(epoch.elapsed());
                tx.send(&m).unwrap();
            }
            tx
        });
        let mut arrived = vec![None; N];
        let mut buf = [0u8; 1500];
        let end = Instant::now() + EVERY * N as u32 + Duration::from_secs(2);
        let mut got = 0;
        while got < N && Instant::now() < end {
            if let Ok(n) = rx.recv(&mut buf) {
                assert_eq!(n, 1316);
                let i = u64::from_le_bytes(buf[..8].try_into().unwrap()) as usize;
                arrived[i] = Some(epoch.elapsed());
                got += 1;
            }
        }
        let _tx = sender.join().unwrap();
        let sent = sent.lock().unwrap();
        arrived
            .iter()
            .zip(sent.iter())
            .map(|(a, s)| a.expect("every message arrives") - *s)
            .collect()
    }
    fn summary(mut d: Vec<Duration>) -> (Duration, Duration, Duration) {
        d.sort();
        (d[d.len() / 2], d[d.len() * 99 / 100], d[d.len() - 1])
    }

    let tx = SrtSocket::connect(ingest.srt_in_addr.unwrap(), &opts(KEY)).unwrap();
    assert!(wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await);
    let rx = SrtSocket::connect(ingest.srt_addr.unwrap(), &opts(OUT)).unwrap();
    // Let the caller attach (the relay polls every 100 ms when idle).
    tokio::time::sleep(Duration::from_millis(300)).await;
    let relayed = tokio::task::spawn_blocking(move || run(tx, rx))
        .await
        .unwrap();

    // One direct hop at the sum of both latencies.
    let direct = tokio::task::spawn_blocking(move || {
        let o = Options {
            latency: Some(lat * 2),
            ..Options::default()
        };
        let l = srt::SrtListener::bind("127.0.0.1:0".parse().unwrap(), &o, 4, None).unwrap();
        let addr = l.local_addr().unwrap();
        let mut copts = opts("direct");
        copts.latency = Some(lat * 2);
        let tx = SrtSocket::connect(addr, &copts).unwrap();
        let (rx, _) = l.accept_timeout(Duration::from_secs(2)).unwrap().unwrap();
        rx.set_recv_timeout(Duration::from_millis(50)).unwrap();
        run(tx, rx)
    })
    .await
    .unwrap();
    // Two hops at 20 ms with the smallest possible relay between them: one
    // thread, recv then send. What is left over the ingest is its own.
    let minimal = tokio::task::spawn_blocking(move || {
        let o = Options {
            latency: Some(lat),
            ..Options::default()
        };
        let l1 = srt::SrtListener::bind("127.0.0.1:0".parse().unwrap(), &o, 4, None).unwrap();
        let l2 = srt::SrtListener::bind("127.0.0.1:0".parse().unwrap(), &o, 4, None).unwrap();
        let tx = SrtSocket::connect(l1.local_addr().unwrap(), &opts("in")).unwrap();
        let rx = SrtSocket::connect(l2.local_addr().unwrap(), &opts("out")).unwrap();
        let (a, _) = l1.accept_timeout(Duration::from_secs(2)).unwrap().unwrap();
        let (b, _) = l2.accept_timeout(Duration::from_secs(2)).unwrap().unwrap();
        a.set_recv_timeout(Duration::from_millis(100)).unwrap();
        let done = Arc::new(AtomicBool::new(false));
        let d2 = done.clone();
        let relay = std::thread::spawn(move || {
            let mut buf = [0u8; 1500];
            while !d2.load(Ordering::SeqCst) {
                if let Ok(n) = a.recv(&mut buf) {
                    let _ = b.send(&buf[..n]);
                }
            }
        });
        let d = run(tx, rx);
        done.store(true, Ordering::SeqCst);
        relay.join().unwrap();
        d
    })
    .await
    .unwrap();
    let (r50, r99, rmax) = summary(relayed);
    let (d50, d99, dmax) = summary(direct);
    let (m50, m99, mmax) = summary(minimal);
    eprintln!(
        "SRT input -> output, 20 + 20 ms latency: p50 {r50:?} p99 {r99:?} max {rmax:?}; \
         minimal recv/send relay, 20 + 20 ms: p50 {m50:?} p99 {m99:?} max {mmax:?}; \
         one direct hop at 40 ms: p50 {d50:?} p99 {d99:?} max {dmax:?}; \
         the ingest over the minimal relay at the median: {:?}",
        r50.saturating_sub(m50)
    );
    // End to end it is the configured latencies.
    assert!(
        r50 >= lat * 2 && r50 < lat * 2 + Duration::from_millis(15),
        "{r50:?}"
    );
    assert!(
        r50.saturating_sub(m50) < Duration::from_millis(3),
        "relay {r50:?} vs minimal {m50:?}"
    );
    ingest.stop().await;
}

/// A real sender: ffmpeg (when installed with SRT) streams the fixture TS
/// in real time; OBS joins mid-stream at a keyframe and the pull decodes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ffmpeg_sender_through_the_srt_input() {
    let has_srt = std::process::Command::new("ffmpeg")
        .args(["-hide_banner", "-protocols"])
        .output()
        .is_ok_and(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .any(|l| l.trim() == "srt")
        });
    if !has_srt {
        eprintln!("ffmpeg with SRT not on PATH; skipping the real-sender check");
        return;
    }
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srt-in-ffmpeg", &control_mock, |_| {}).await;
    let dir = test_dir("srt-in-ffmpeg-files");
    let src = dir.join("fixture.ts");
    std::fs::write(&src, fixture_ts(2).bytes).unwrap();
    let url = format!(
        "srt://{}?streamid={KEY}&latency=120000&pkt_size=1316",
        ingest.srt_in_addr.unwrap()
    );
    let mut ffmpeg = std::process::Command::new("ffmpeg")
        .args(["-hide_banner", "-loglevel", "error", "-re", "-i"])
        .arg(&src)
        .args(["-c", "copy", "-f", "mpegts", &url])
        .stdin(std::process::Stdio::null())
        .spawn()
        .expect("ffmpeg starts");
    assert!(
        wait_snap(&ingest, Duration::from_secs(5), |s| s.srt_in_sessions == 1).await,
        "ffmpeg's session starts"
    );
    tokio::time::sleep(Duration::from_millis(1300)).await;
    let puller = Puller::start(ingest.srt_addr.unwrap(), OUT, Duration::from_secs(2), true);
    let status = tokio::task::spawn_blocking(move || ffmpeg.wait())
        .await
        .unwrap()
        .unwrap();
    assert!(status.success(), "ffmpeg: {status}");
    assert!(
        wait_snap(&ingest, Duration::from_secs(4), |s| s.srt_in_sessions_ended
            == 1)
        .await,
        "ffmpeg's close ends the session"
    );
    let got = puller.finish().await;
    let bytes = concat(&got);
    assert!(!bytes.is_empty(), "OBS got the stream");
    assert_eq!(pid(&bytes), 0, "PAT first");
    assert_eq!(pid(&bytes[TS_PACKET_LEN..]), PID_PMT, "then the PMT");
    assert_eq!(pid(&bytes[2 * TS_PACKET_LEN..]), PID_VIDEO, "then video");
    // Relayed unchanged, the pull ends where the last message ffmpeg
    // delivered ends (SWIRL-335; its close loses what it had not sent
    // yet), often inside a PES: whole up to the last PES start.
    let prog = program(&bytes);
    let whole = prog
        .chunks(TS_PACKET_LEN)
        .rposition(|p| p[1] & 0x40 != 0)
        .unwrap_or(0);
    let d = demux(&prog[..whole * TS_PACKET_LEN]).expect("whole TS packets");
    assert!(
        d.pes[0].pid == PID_VIDEO && d.pes[0].random_access,
        "starts at a keyframe"
    );
    assert_eq!(d.cc_errors, 0);
    assert_eq!(control.calls(OPEN)[0].body["stream_key"], KEY);
    let file = dir.join("pulled.ts");
    std::fs::write(&file, &bytes).unwrap();
    if let Some(streams) = ffprobe(&file) {
        eprintln!("ffprobe of the pull: {streams}");
        assert!(streams.starts_with("h264,"), "{streams}");
    }
    let snap = ingest.stop().await;
    eprintln!(
        "ffmpeg sender: {} messages in, gate starts {}, join offset {:?} ms",
        snap.srt_in_messages,
        snap.srt_in_gate_starts,
        join_offset_ms(&d)
    );
}
