use super::*;

// SWIRL-161: the camera taken away on the phone, measured without it.

/// Fixture frames (indexes into `frames`) of `kinds` whose timestamp lies in
/// `[from_us, to_us)`.
fn frames_in(
    frames: &[MediaFrame],
    kinds: &[FrameType],
    from_us: u64,
    to_us: u64,
) -> BTreeSet<usize> {
    frames
        .iter()
        .enumerate()
        .filter(|(_, f)| kinds.contains(&f.frame_type) && (from_us..to_us).contains(&f.ts_us))
        .map(|(i, _)| i)
        .collect()
}

/// End to end: the fake phone stops video for 1.5 s (1.2 s to 2.7 s of the
/// clip) while audio keeps flowing, then restarts video at the clip's next
/// keyframe (3.0 s) with a new CONFIG, and mutes audio from 0.5 s to 1.0 s.
/// The SRT caller gets every audio frame with continuous PTS (silent in the
/// mute window), no video frame from 1.2 s up to the restart, and the video
/// resumes with a keyframe carrying the parameter sets at its own capture
/// time: a true 1.8 s hole, not compressed. The SRT output's video outage
/// handling is `off` here (`SWL_SRT_VIDEO_OUTAGE=off`): with `close` the
/// 1.8 s hole would close this caller and with the default `fill` skip
/// frames would fill it, and this test is about the media timeline one
/// caller gets through the gap.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn video_gap_keeps_audio_and_restarts_video_at_a_keyframe() {
    let mock = MockServer::start().await;
    let id = session_id(161);
    let key = secret(161);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("srt-video-gap", &mock, |c| {
        c.trace_dir = None;
        c.srt_video_outage.mode = VideoOutageMode::Off;
    })
    .await;
    let srt_addr = ingest.srt_addr.expect("SRT output on");

    let frames = fixture_frames();
    let pictures = [FrameType::VideoKey, FrameType::VideoDelta];
    let gapped = frames_in(&frames, &pictures, 1_200_000, 3_000_000);
    let gapped_all = frames_in(
        &frames,
        &[
            FrameType::VideoKey,
            FrameType::VideoDelta,
            FrameType::VideoConfig,
        ],
        1_200_000,
        3_000_000,
    );
    // The AUDIO_CONFIG copy in front of the 2.0 s keyframe group goes too.
    let gapped_audio_configs = frames_in(&frames, &[FrameType::AudioConfig], 1_200_000, 3_000_000);
    let muted = frames_in(&frames, &[FrameType::Audio], 500_000, 1_000_000);
    assert!(!gapped.is_empty() && !muted.is_empty());

    // Real time, as for the audio loss tests: the silence filler works on
    // capture time.
    let mut config = phone_config(ingest.addr, id, key, frames.clone());
    config.speed = 1.0;
    config.video_gaps = vec![(Duration::from_millis(1200), Duration::from_millis(1500))];
    config.mutes = vec![(Duration::from_millis(500), Duration::from_millis(500))];
    let phone = tokio::spawn(fake_phone::run(config));
    let rec = Recorder::start(srt_addr, "out-1", Duration::from_secs(5));
    assert!(rec.wait_connected(Duration::from_secs(5)).await);
    let report = phone.await.unwrap().expect("fake phone runs");
    let stats = ingest.stats.clone();
    let released = (frames.len() - gapped_all.len() - gapped_audio_configs.len()) as u64;
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().frames_released
            >= released)
        .await,
        "all sent frames released: {:?}",
        stats.snapshot()
    );
    assert!(
        wait_for(Duration::from_secs(5), || {
            let s = stats.snapshot();
            s.srt_messages_out > 0 && rec.messages() == s.srt_messages_out
        })
        .await,
        "caller got every message"
    );
    let server = ingest.stop().await;
    let ts = rec.join().await;
    eprintln!("phone: {report:?}\nserver: {server:?}");
    assert_eq!(report.video_gap_frames, gapped.len() as u64);
    assert_eq!(report.video_restarts, 1);
    assert_eq!(report.audio_frames_muted, muted.len() as u64);
    assert_eq!(report.frames_sent, released);
    assert_eq!((server.frames_lost, server.frames_late), (0, 0));
    let ts_file = test_dir("srt-video-gap-ts").join("pulled.ts");
    std::fs::write(&ts_file, &ts).unwrap();
    let d = demux(&ts).expect("valid TS");
    assert_eq!(d.cc_errors, 0);

    // Audio: every frame, continuous PTS through the video gap, silence in
    // the mute window.
    let audio = ts_audio(&d);
    assert_audio_continuous(&audio);
    let got: Vec<Vec<u8>> = audio.iter().map(|(_, p)| p.clone()).collect();
    assert_eq!(got, caller_expected_audio(&frames, &muted));
    assert_eq!(server.audio_silence_frames, 0, "nothing was missing");

    // Video: everything but the gap, in order.
    let fv: Vec<(usize, &MediaFrame)> = frames
        .iter()
        .enumerate()
        .filter(|(_, f)| pictures.contains(&f.frame_type))
        .collect();
    let want: Vec<(usize, &MediaFrame)> = fv
        .iter()
        .copied()
        .filter(|(i, _)| !gapped.contains(i))
        .collect();
    let video: Vec<_> = d.stream_pes(PID_VIDEO).collect();
    assert_eq!(video.len(), want.len());
    let v0 = video[0].pts.unwrap();
    assert_eq!(
        want[0].1.ts_us, 0,
        "the caller starts at the first keyframe"
    );
    let mut resumed = false;
    for (p, (_, f)) in video.iter().zip(&want) {
        assert_eq!(&p.data[H264_AUD.len()..], f.data);
        let rel = p.pts.unwrap() - v0;
        assert!(
            rel.abs_diff(us_to_90k(f.ts_us)) <= 2,
            "video PTS at its capture time: {rel} vs {} us",
            f.ts_us
        );
        assert!(
            !(us_to_90k(1_200_000)..us_to_90k(3_000_000)).contains(&rel),
            "no video in the gap: {rel}"
        );
        if !resumed && f.ts_us >= 3_000_000 {
            resumed = true;
            assert!(p.random_access, "video restarts with a keyframe");
            let sets = ingest::media::parameter_sets(ingest::media::VideoCodec::H264, &p.data);
            assert!(!sets.is_empty(), "the restart carries SPS/PPS");
        }
    }
    assert!(resumed);
    ffprobe_check(&ts_file, want.len(), caller_audio(&frames, 1.0));
    ffmpeg_decodes_cleanly(&ts_file);
}

/// `SWL_SRT_VIDEO_OUTAGE=close` (the default) end to end, with a 500 ms
/// threshold: the fake phone (real time) stops video from 1.2 s for 1.5 s
/// and restarts it at the 3.0 s keyframe (CONFIG + keyframe) while audio
/// goes on. The caller connected before the gap is closed by the ingest
/// during it, after audio up to the threshold and no later. A second caller
/// that connects right after, as OBS does after its reconnect delay, starts
/// at the restart keyframe with PAT, PMT and the parameter sets in front:
/// nothing from before or inside the outage reaches it, and what it gets
/// decodes cleanly. The session counts one outage.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn close_mode_closes_the_caller_in_a_long_video_gap() {
    let threshold_us = 500_000;
    let (gap_start_us, restart_us) = (1_200_000, 3_000_000);
    let mock = MockServer::start().await;
    let id = session_id(162);
    let key = secret(162);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("srt-video-close", &mock, |c| {
        c.srt_video_outage = VideoOutageConfig {
            mode: VideoOutageMode::Close,
            threshold: Duration::from_micros(threshold_us),
        };
    })
    .await;
    let srt_addr = ingest.srt_addr.expect("SRT output on");
    let trace_dir = ingest.trace_dir.clone();

    let frames = fixture_frames();
    let pictures = [FrameType::VideoKey, FrameType::VideoDelta];
    let gapped = frames_in(&frames, &pictures, gap_start_us, restart_us);
    assert!(!gapped.is_empty());

    // Real time: the outage is detected on capture time, and the second
    // caller has to come in while the gap is still on.
    let mut config = phone_config(ingest.addr, id, key, frames.clone());
    config.speed = 1.0;
    config.video_gaps = vec![(
        Duration::from_micros(gap_start_us),
        Duration::from_millis(1500),
    )];
    let phone = tokio::spawn(fake_phone::run(config));
    let first = Recorder::start(srt_addr, "out-1", Duration::from_secs(5));
    assert!(first.wait_connected(Duration::from_secs(5)).await);
    let t0 = Instant::now();
    assert!(
        first.closed_within(Duration::from_secs(6)).await,
        "the ingest closes the caller in the outage"
    );
    eprintln!("first caller closed {:?} after it connected", t0.elapsed());
    let second = Recorder::start(srt_addr, "out-1", Duration::from_secs(5));
    assert!(second.wait_connected(Duration::from_secs(5)).await);
    let report = phone.await.unwrap().expect("fake phone runs");
    // Everything is muxed once the last frame is released; then the
    // second caller's queue drains.
    let mut last = (0, Instant::now());
    let settled = wait_for(Duration::from_secs(5), || {
        let n = second.messages();
        if n != last.0 {
            last = (n, Instant::now());
        }
        report.frames_sent > 0
            && ingest.snap().frames_released >= report.frames_sent
            && last.1.elapsed() > Duration::from_millis(300)
    })
    .await;
    assert!(settled, "second caller settled: {:?}", ingest.snap());
    let server = ingest.stop().await;
    let ts1 = first.join().await;
    let ts2 = second.join().await;
    eprintln!("phone: {report:?}\nserver: {server:?}");
    assert_eq!(report.video_gap_frames, gapped.len() as u64);
    assert_eq!(report.video_restarts, 1);
    assert_eq!((server.frames_lost, server.frames_late), (0, 0));

    // (a) The first caller: from its entry keyframe up to the threshold.
    let d1 = demux(&ts1).expect("valid TS");
    let v1 = d1
        .stream_pes(PID_VIDEO)
        .next()
        .expect("video before the gap");
    let entry = frames
        .iter()
        .find(|f| f.frame_type == FrameType::VideoKey && v1.data[H264_AUD.len()..] == f.data[..])
        .expect("the first caller starts at a fixture keyframe");
    // Both callers see the one muxer's PTS: capture time + this base.
    let base = v1.pts.unwrap() - us_to_90k(entry.ts_us);
    let rel = |pts: u64| pts - base;
    let last_audio = rel(ts_audio(&d1).last().expect("audio").0);
    eprintln!(
        "first caller: last audio at {} ms",
        last_audio * 1000 / 90_000
    );
    assert!(
        last_audio <= us_to_90k(gap_start_us + threshold_us + 25_000),
        "audio past the threshold: {last_audio}"
    );
    // Audio went on into the gap until the close. What the caller had not
    // played out yet (the SRT latency, 300 ms by default) goes with the
    // connection, so it ends about that much before the threshold.
    let srt_latency_us = 300_000;
    assert!(
        last_audio + us_to_90k(srt_latency_us + 400_000) >= us_to_90k(gap_start_us + threshold_us),
        "audio flowed into the gap until the close: {last_audio}"
    );
    assert!(
        d1.stream_pes(PID_VIDEO)
            .all(|p| rel(p.pts.unwrap()) < us_to_90k(gap_start_us)),
        "no video after the gap start"
    );

    // (b) The second caller starts at the restart keyframe, behind PAT/PMT.
    let ts_file = test_dir("srt-video-close-ts").join("pulled.ts");
    std::fs::write(&ts_file, &ts2).unwrap();
    let d2 = demux(&ts2).expect("valid TS");
    let pid_at = |i: usize| (u16::from(ts2[i * 188 + 1] & 0x1f) << 8) | u16::from(ts2[i * 188 + 2]);
    assert_eq!(
        [pid_at(0), pid_at(1)],
        [0x0000, 0x1000],
        "PAT and PMT first"
    );
    let key = &d2.pes[0];
    assert_eq!(key.pid, PID_VIDEO, "video first");
    assert!(key.random_access, "starts at a keyframe");
    let sets = ingest::media::parameter_sets(ingest::media::VideoCodec::H264, &key.data);
    assert!(!sets.is_empty(), "SPS/PPS in front");
    let start = rel(key.pts.unwrap());
    eprintln!("second caller starts at {} ms", start * 1000 / 90_000);
    assert!(start + 2 >= us_to_90k(restart_us), "starts at {start}");
    for p in &d2.pes {
        assert!(
            rel(p.pts.unwrap()) + 2 >= us_to_90k(restart_us),
            "PES of PID {:#x} from before the restart: {}",
            p.pid,
            rel(p.pts.unwrap())
        );
    }
    // Every video frame from its entry on, in order.
    let want: Vec<&MediaFrame> = frames
        .iter()
        .filter(|f| pictures.contains(&f.frame_type) && us_to_90k(f.ts_us) + 2 >= start)
        .collect();
    let video: Vec<_> = d2.stream_pes(PID_VIDEO).collect();
    assert_eq!(video.len(), want.len());
    for (p, f) in video.iter().zip(&want) {
        assert_eq!(&p.data[H264_AUD.len()..], f.data);
    }
    assert!(!ts_audio(&d2).is_empty(), "audio goes on after the restart");

    // (c) It decodes cleanly.
    assert_eq!(d2.cc_errors, 0);
    ffprobe_check(&ts_file, video.len(), ts_audio(&d2).len());
    ffmpeg_decodes_cleanly(&ts_file);

    // (d) One outage, in the session-end stats.
    let ts_stats = &trace_stats(&trace_dir)["ts"];
    assert_eq!(ts_stats["video_outages"], 1, "{ts_stats}");
    assert_eq!(ts_stats["callers"], 1, "{ts_stats}");
}
