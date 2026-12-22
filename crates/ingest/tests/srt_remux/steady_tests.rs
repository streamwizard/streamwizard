use super::analysis::*;
use super::*;

// ---------------------------------------------------------------------------
// (a) Steady

async fn steady(codec: Codec, audio: Audio, name: &str) -> (Report, std::path::PathBuf) {
    let s = Stream::new(codec, audio, 10);
    let (got, snap) = run(
        name,
        std::slice::from_ref(&s),
        Duration::ZERO,
        false,
        |_| {},
    )
    .await;
    let bytes = concat(&got);
    let r = analyze(&bytes, std::slice::from_ref(&s));
    r.print(name);
    r.assert_clean(name);
    // A/V of the output = the input's within one audio frame (0.75 frame
    // by the muxer's hold, plus PTS rounding).
    assert!(
        r.relation_max_abs() <= audio.frame_us(),
        "{name}: relation {} µs",
        r.relation_max_abs()
    );
    assert!(
        r.relation.len() > 300,
        "{name}: {} matched",
        r.relation.len()
    );
    // Nothing missing between the first and the last frame the caller got
    // (the 1 s start window's frames were skipped before it).
    assert_eq!(r.skip_frames, 0, "{name}: no skip frames");
    let ids: Vec<u32> = r.video.iter().filter_map(|v| v.id).collect();
    assert!(
        ids.windows(2).all(|w| w[1] == w[0] + 1),
        "{name}: every video frame in order"
    );
    assert!(ids.len() >= 200, "{name}: {} video frames", ids.len());
    assert_eq!(snap.srt_in_remux_sessions, 1);
    assert_eq!(snap.srt_in_relay_fallbacks, 0);
    assert_eq!(snap.srt_in_remux_late_dropped, 0, "{name}");
    assert_eq!(
        snap.srt_in_release_steps_up + snap.srt_in_release_steps_down,
        0
    );
    // Next to the test ingest's directory (`test_dir` would clear it).
    let file = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("{name}.ts"));
    std::fs::write(&file, &bytes).unwrap();
    (r, file)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn steady_h264_48k_stereo() {
    steady(Codec::H264, Audio::Stereo48, "remux-steady-h264").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn steady_hevc_44k_mono() {
    steady(Codec::Hevc, Audio::Mono44, "remux-steady-hevc").await;
}

/// The steady outputs decode with ffmpeg without an error, one picture per
/// video PES.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "needs ffmpeg"]
async fn steady_outputs_decode_with_ffmpeg() {
    for (codec, audio, name) in [
        (Codec::H264, Audio::Stereo48, "remux-decode-h264"),
        (Codec::Hevc, Audio::Mono44, "remux-decode-hevc"),
    ] {
        let (r, file) = steady(codec, audio, name).await;
        let (pictures, err) = decode(&file);
        assert!(err.is_empty(), "{name}: ffmpeg: {err}");
        assert_eq!(pictures, r.video.len(), "{name}: a picture per video PES");
    }
}
