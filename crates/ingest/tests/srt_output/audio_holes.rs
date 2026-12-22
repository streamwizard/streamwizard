use super::*;

/// Audio frames missing from the muxer's input (never released) come out
/// as silent frames with continuous PTS; ffmpeg decodes the TS cleanly.
#[test]
fn muxed_fixture_with_audio_holes_stays_continuous() {
    let frames = fixture_frames();
    // 1 missing (audio 30), 5 missing (90..95), 2 missing (150, 151) and
    // every 37th.
    let lost = audio_indexes(&frames, |n| {
        n == 30 || (90..95).contains(&n) || n == 150 || n == 151 || n % 37 == 36
    });
    let mut m = TsMuxer::new(0);
    let mut ts = Vec::new();
    for (i, f) in frames.iter().enumerate() {
        if lost.contains(&i) {
            continue;
        }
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
    assert_eq!(d.cc_errors, 0);
    let audio = ts_audio(&d);
    assert_audio_continuous(&audio);
    let payloads: Vec<Vec<u8>> = audio.into_iter().map(|(_, p)| p).collect();
    assert_eq!(payloads, expected_audio(&frames, &lost));
    assert_eq!(m.stats().audio_silence_frames, lost.len() as u64);
    let file = test_dir("ts-audio-holes").join("holes.ts");
    std::fs::write(&file, &ts).unwrap();
    ffprobe_check(
        &file,
        fixture_video(&frames).len(),
        fixture_audio(&frames).len(),
    );
    ffmpeg_decodes_cleanly(&file);
}

/// The video frames of a TS, without the AUD the muxer puts first (and
/// the end-of-sequence NAL unit before it after skip frames, SWIRL-185).
fn ts_video(d: &Demuxed) -> Vec<Vec<u8>> {
    d.stream_pes(PID_VIDEO)
        .map(|p| {
            let data = p
                .data
                .strip_prefix(&[0, 0, 0, 1, 0x0a][..])
                .unwrap_or(&p.data);
            assert!(data.starts_with(H264_AUD), "AUD first");
            data[H264_AUD.len()..].to_vec()
        })
        .collect()
}

/// Frame indexes (into `frames`) of video frames by their position among
/// the video frames.
fn video_indexes(frames: &[MediaFrame], picks: impl Fn(usize) -> bool) -> BTreeSet<usize> {
    frames
        .iter()
        .enumerate()
        .filter(|(_, f)| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta))
        .enumerate()
        .filter(|(n, _)| picks(*n))
        .map(|(_, (i, _))| i)
        .collect()
}

/// One run of the fake phone (3 s of the fixture, real time) that never
/// delivers `withheld`, pulled by one SRT caller.
struct LossRun {
    frames: Vec<MediaFrame>,
    report: fake_phone::FakePhoneReport,
    server: ingest::StatsSnapshot,
    ts: Demuxed,
    ts_file: std::path::PathBuf,
    rec_dir: std::path::PathBuf,
}

async fn loss_run(
    name: &str,
    n: u64,
    withhold: impl FnOnce(&[MediaFrame]) -> BTreeSet<usize>,
) -> LossRun {
    let mock = MockServer::start().await;
    let id = session_id(n);
    let key = secret(n as u8);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start(name, &mock, |c| c.trace_dir = None).await;
    let srt_addr = ingest.srt_addr.expect("SRT output on");

    // Real time: the gap detection works on capture time, which a faster
    // phone would compress below one AAC frame.
    let frames: Vec<MediaFrame> = fixture_frames()
        .into_iter()
        .filter(|f| f.ts_us < 3_000_000)
        .collect();
    let withheld = withhold(&frames);
    let mut config = phone_config(ingest.addr, id, key, frames.clone());
    config.speed = 1.0;
    config.withhold_frames = withheld.clone();
    let phone = tokio::spawn(fake_phone::run(config));
    let rec = Recorder::start(srt_addr, "out-1", Duration::from_secs(5));
    assert!(rec.wait_connected(Duration::from_secs(5)).await);
    let report = phone.await.unwrap().expect("fake phone runs");
    let stats = ingest.stats.clone();
    let released = (frames.len() - withheld.len()) as u64;
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().frames_released
            >= released)
        .await,
        "all delivered frames released"
    );
    assert!(
        wait_for(Duration::from_secs(5), || {
            let s = stats.snapshot();
            s.srt_messages_out > 0 && rec.messages() == s.srt_messages_out
        })
        .await,
        "caller got every message: {} of {} (send timeouts {})",
        rec.messages(),
        stats.snapshot().srt_messages_out,
        stats.snapshot().srt_messages_dropped
    );
    let rec_dir = ingest.recording_dir();
    let server = ingest.stop().await;
    let ts = rec.join().await;
    eprintln!("phone: {report:?}\nserver: {server:?}");
    assert_eq!(report.frames_withheld, withheld.len() as u64);
    assert_eq!(server.frames_lost, withheld.len() as u64, "withheld = lost");
    assert_eq!(server.frames_late, 0);
    let ts_file = test_dir(&format!("{name}-ts")).join("pulled.ts");
    std::fs::write(&ts_file, &ts).unwrap();
    let ts = demux(&ts).expect("valid TS");
    assert_eq!(ts.cc_errors, 0);
    LossRun {
        frames,
        report,
        server,
        ts,
        ts_file,
        rec_dir,
    }
}

/// End to end: the fake phone never delivers some audio frames, so the
/// ingest gives them up at their deadline (`Lost`, type unknown). The SRT
/// caller's TS audio and the recorded `.aac` stay continuous and decode
/// cleanly, and video is untouched: no frame skipped, no keyframe
/// requested for the audio loss.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lost_audio_frames_become_silence_over_srt() {
    let audio_lost = |frames: &[MediaFrame]| {
        audio_indexes(frames, |n| {
            n == 10 || (40..45).contains(&n) || n == 110 || n == 111
        })
    };
    let r = loss_run("srt-audio-loss", 24, audio_lost).await;
    let withheld = audio_lost(&r.frames);
    let n_audio = fixture_audio(&r.frames).len();
    let n_video = fixture_video(&r.frames).len();
    let s = r.server;
    assert_eq!(s.audio_silence_frames, withheld.len() as u64);
    assert_eq!(s.recording_audio_silence_frames, withheld.len() as u64);
    // Only the caller's join asked for a keyframe.
    assert_eq!(s.keyframe_requests, 1, "no keyframe request for audio loss");
    assert_eq!(r.report.keyframe_requests, 1);

    // TS: every video frame, and audio continuous from the caller's first
    // audio frame on, with the silent frames in the withheld slots.
    let video = ts_video(&r.ts);
    let want_video: Vec<Vec<u8>> = fixture_video(&r.frames)
        .iter()
        .map(|f| f.data.clone())
        .collect();
    assert_eq!(video.len(), n_video, "no video frame skipped");
    assert_eq!(video, want_video);
    let audio = ts_audio(&r.ts);
    assert_audio_continuous(&audio);
    let got: Vec<Vec<u8>> = audio.iter().map(|(_, p)| p.clone()).collect();
    assert_eq!(
        got,
        caller_expected_audio(&r.frames, &withheld),
        "the caller got all audio from its start, silence in the holes"
    );
    ffprobe_check(&r.ts_file, n_video, caller_audio(&r.frames, 1.0));
    let want = expected_audio(&r.frames, &withheld);
    ffmpeg_decodes_cleanly(&r.ts_file);

    // Recording: the .aac has every slot, silent where frames were lost,
    // and the video file every frame.
    let aac = r.rec_dir.join("feed0.aac");
    assert_eq!(adts_payloads(&std::fs::read(&aac).unwrap()), want);
    if let Some(probe) = ffprobe(&aac) {
        assert_eq!(probe, format!("aac,{n_audio}"));
    }
    ffmpeg_decodes_cleanly(&aac);
    if let Some(probe) = ffprobe(&r.rec_dir.join("feed0.h264")) {
        assert_eq!(probe, format!("h264,{n_video}"));
    }
}

/// A video delta that never arrives (also `Lost` of unknown type) still
/// skips video until the next keyframe and asks for one; a lost audio
/// frame next to it is filled as before. Since SWIRL-185 (`fill`, the
/// default) the caller gets skip frames (the last picture) in the hole
/// instead of nothing, at the frame rate from 100 ms in, and the keyframe
/// after them has an end-of-sequence NAL unit in front.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lost_video_delta_still_skips_to_the_next_keyframe() {
    let lost = |frames: &[MediaFrame]| {
        let mut w = video_indexes(frames, |n| n == 40);
        w.extend(audio_indexes(frames, |n| n == 20));
        w
    };
    let r = loss_run("srt-video-loss", 25, lost).await;
    let s = r.server;
    assert_eq!(s.audio_silence_frames, 1);
    // The caller's join asks (the interval is not known yet). Since
    // SWIRL-144 the loss asks only while the interval is still unknown:
    // it is released at about 2.13 s, the regular keyframe at 2.8 s, before
    // a requested one could be (+800 ms), so that one serves it.
    assert!(
        (1..=2).contains(&s.keyframe_requests),
        "join, maybe the video loss: {s:?}"
    );
    // Video 40 lost, 41..59 skipped until the keyframe at 60 (2 s).
    let fv = fixture_video(&r.frames);
    assert_eq!(fv[60].frame_type, FrameType::VideoKey);
    let want_video: Vec<Vec<u8>> = fv[..40]
        .iter()
        .chain(&fv[60..])
        .map(|f| f.data.clone())
        .collect();
    let all = ts_video(&r.ts);
    // Skip frames: our PPS, then a P slice.
    let is_skip = |v: &Vec<u8>| v.starts_with(&[0, 0, 0, 1, 0x68]);
    let skips = all.iter().filter(|v| is_skip(v)).count();
    assert!(
        (18..=20).contains(&skips),
        "{skips} skip frames in the 20-frame hole"
    );
    let first_skip = all.iter().position(is_skip).unwrap();
    assert_eq!(first_skip, 40, "skip frames from the lost frame's slot on");
    assert!(all[40..40 + skips].iter().all(is_skip));
    let video: Vec<Vec<u8>> = all.into_iter().filter(|v| !is_skip(v)).collect();
    assert_eq!(video.len(), fv.len() - 20);
    assert_eq!(video, want_video);
    assert_audio_continuous(&ts_audio(&r.ts));
    ffprobe_check(
        &r.ts_file,
        fv.len() - 20 + skips,
        caller_audio(&r.frames, 1.0),
    );
    ffmpeg_decodes_cleanly(&r.ts_file);
    if let Some(probe) = ffprobe(&r.rec_dir.join("feed0.h264")) {
        assert_eq!(probe, format!("h264,{}", fv.len() - 20));
    }
}
