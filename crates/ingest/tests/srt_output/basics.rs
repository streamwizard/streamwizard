use super::*;

/// The fixture through the muxer directly, no network: a TS ffprobe reads
/// with every frame.
#[test]
fn muxed_fixture_decodes() {
    let frames = fixture_frames();
    let mut m = TsMuxer::new(0);
    let mut ts = Vec::new();
    for (i, f) in frames.iter().enumerate() {
        let frame = protocol::Frame {
            pts_offset: 0,
            feed_id: 0,
            frame_seq: i as u32,
            capture_ts: 9_000_000_000 + f.ts_us,
            frame_type: f.frame_type,
            priority: 0,
            data: f.data.clone(),
        };
        if let Some(x) = m.push(&frame) {
            ts.extend_from_slice(x.bytes);
        }
    }
    let d = demux(&ts).unwrap();
    let t = check_ts(&d, &frames, 1.0, 0, 0);
    assert_in_sync(&t, 1.0);
    let file = test_dir("ts-direct").join("fixture.ts");
    std::fs::write(&file, &ts).unwrap();
    ffprobe_check(
        &file,
        fixture_video(&frames).len(),
        fixture_audio(&frames).len(),
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn phone_stream_reaches_srt_caller_in_sync() {
    let mock = MockServer::start().await;
    let id = session_id(20);
    let key = secret(20);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("srt-e2e", &mock, |c| c.trace_dir = None).await;
    let srt_addr = ingest.srt_addr.expect("SRT output on");

    let frames = fixture_frames();
    let n = frames.len() as u64;
    let mut config = phone_config(ingest.addr, id, key, frames.clone());
    config.loss = 0.05;
    config.seed = 20;
    let phone = tokio::spawn(fake_phone::run(config));
    // OBS keeps retrying until the session is live.
    let rec = Recorder::start(srt_addr, "out-1", Duration::from_secs(5));
    assert!(rec.wait_connected(Duration::from_secs(5)).await);
    let report = phone.await.unwrap().expect("fake phone runs");
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().frames_released
            >= n)
        .await,
        "all frames released"
    );
    // Everything handed to libsrt arrived at the caller.
    assert!(
        wait_for(Duration::from_secs(5), || {
            let s = stats.snapshot();
            s.srt_messages_out > 0 && rec.messages() == s.srt_messages_out
        })
        .await,
        "caller got every message: {} of {:?}",
        rec.messages(),
        stats.snapshot()
    );
    let recordings = ingest.out_dir.clone();
    let s = ingest.stop().await;
    let ts = rec.join().await;
    eprintln!("phone: {report:?}\nserver: {s:?}\nTS bytes: {}", ts.len());
    assert!(
        report.datagrams_dropped > 0 && report.retransmits > 0,
        "loss was repaired"
    );
    assert_eq!((s.frames_lost, s.frames_late), (0, 0));
    assert_eq!((s.srt_callers, s.srt_messages_dropped), (1, 0));
    assert!(
        report.keyframe_requests >= 1,
        "keyframe requested on connect"
    );

    let d = demux(&ts).expect("valid TS");
    let t = check_ts(&d, &frames, 10.0, 0, caller_audio_after_us());
    assert_in_sync(&t, 10.0);
    let file = test_dir("srt-e2e-ts").join("pulled.ts");
    std::fs::write(&file, &ts).unwrap();
    ffprobe_check(
        &file,
        fixture_video(&frames).len(),
        caller_audio(&frames, 10.0),
    );
    // The recording is still written next to the SRT output.
    assert!(has_entries(&recordings));
}

fn has_entries(dir: &Path) -> bool {
    std::fs::read_dir(dir).is_ok_and(|mut d| d.next().is_some())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unknown_output_key_is_rejected() {
    let mock = MockServer::start().await;
    let id = session_id(21);
    let key = secret(21);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("srt-reject", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
    })
    .await;
    let srt_addr = ingest.srt_addr.unwrap();
    let connect = move |sid: Option<&'static str>| {
        tokio::task::spawn_blocking(move || SrtSocket::connect(srt_addr, &caller_options(sid)))
    };

    // No live session yet: even the right key is rejected.
    let e = connect(Some("out-1")).await.unwrap().unwrap_err();
    assert_eq!(e.kind(), ErrorKind::Rejected, "{e}");
    assert_eq!(e.reject_reason(), Some(1404));

    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone.handshake(Duration::from_secs(2)).await);
    let e = connect(Some("wrong-key")).await.unwrap().unwrap_err();
    assert_eq!(e.reject_reason(), Some(1404), "unknown key: {e}");
    let e = connect(Some("#!::r=wrong-key,m=request"))
        .await
        .unwrap()
        .unwrap_err();
    assert_eq!(e.reject_reason(), Some(1404));
    let e = connect(None).await.unwrap().unwrap_err();
    assert_eq!(e.reject_reason(), Some(1400), "no streamid: {e}");
    // The access-control form of the right key is accepted.
    let ok = connect(Some("#!::r=out-1,m=request")).await.unwrap();
    assert!(ok.is_ok(), "{ok:?}");
    let stats = ingest.stats.clone();
    assert!(wait_for(Duration::from_secs(2), || stats.snapshot().srt_callers == 1).await);
    drop(ok);
    let recordings = ingest.out_dir.clone();
    let s = ingest.stop().await;
    assert_eq!(s.srt_rejected, 4, "{s:?}");
    assert_eq!(s.srt_callers, 1);
    assert!(!has_entries(&recordings), "SWL_RECORD off writes nothing");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reconnecting_caller_starts_at_a_keyframe() {
    let mock = MockServer::start().await;
    let id = session_id(22);
    let key = secret(22);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("srt-rejoin", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        // The fixture runs at 4x and is over quickly: no caller lead
        // (SWIRL-185; `srt_out.rs` tests it), the keyframe start is the point.
        c.srt_caller_lead = Duration::ZERO;
    })
    .await;
    let srt_addr = ingest.srt_addr.unwrap();
    let frames = fixture_frames();
    let n = frames.len() as u64;
    let speed = 4.0;
    let mut config = phone_config(ingest.addr, id, key, frames.clone());
    config.speed = speed;
    let phone = tokio::spawn(fake_phone::run(config));

    // The first caller watches the start, then OBS goes away mid-stream.
    let first = Recorder::start(srt_addr, "out-1", Duration::from_secs(5));
    assert!(first.wait_connected(Duration::from_secs(5)).await);
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(10), || stats.snapshot().frames_released
            > n / 3)
        .await
    );
    let before = first.finish().await;
    assert!(!before.is_empty());
    let requests_before = ingest.snap().keyframe_requests;

    // OBS reconnects while the phone keeps streaming.
    let second = Recorder::start(srt_addr, "out-1", Duration::from_secs(5));
    assert!(second.wait_connected(Duration::from_secs(5)).await);
    let report = phone.await.unwrap().expect("fake phone runs");
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().frames_released
            >= n)
        .await
    );
    tokio::time::sleep(Duration::from_millis(600)).await; // SRT latency
    let s = ingest.stop().await;
    let ts = second.join().await;
    eprintln!("phone: {report:?}\nserver: {s:?}");
    assert_eq!(
        s.sessions_started, 1,
        "OBS reconnects don't touch the session"
    );
    assert_eq!(s.srt_callers, 2);
    assert!(
        s.keyframe_requests > requests_before,
        "the reconnect asked for a keyframe"
    );

    let d = demux(&ts).expect("valid TS");
    let video = d.stream_pes(PID_VIDEO).count();
    let total = fixture_video(&frames).len();
    let skipped = total - video;
    assert!(
        skipped > 0 && skipped.is_multiple_of(30),
        "the new caller starts at a GOP boundary: {video} of {total} frames"
    );
    let t = check_ts(&d, &frames, speed, skipped, caller_audio_after_us());
    assert_in_sync(&t, speed);
    // The first recording was a clean prefix too.
    let d1 = demux(&before[..before.len() / 188 * 188]).expect("valid TS");
    assert_eq!(d1.cc_errors, 0);
    assert!(d1.stream_pes(PID_VIDEO).next().unwrap().random_access);
}
