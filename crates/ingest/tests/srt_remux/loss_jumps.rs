use super::analysis::*;
use super::*;

// ---------------------------------------------------------------------------
// (b) Loss

/// A disturbance 4 s into a 12 s stream, then the rules and the A/V
/// relation before (1–3.5 s of output) and after (the last 3 s).
async fn disturbed(
    name: &str,
    codec: Codec,
    audio: Audio,
    disturb: impl FnOnce(&mut Stream),
) -> (Report, ingest::StatsSnapshot) {
    let mut s = Stream::new(codec, audio, 12);
    disturb(&mut s);
    let (got, snap) = run(
        name,
        std::slice::from_ref(&s),
        Duration::ZERO,
        false,
        |_| {},
    )
    .await;
    let bytes = concat(&got);
    // For the decode check (next to the test ingest's directory).
    let file = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("{name}.ts"));
    std::fs::write(&file, &bytes).unwrap();
    let r = analyze(&bytes, std::slice::from_ref(&s));
    r.print(name);
    r.assert_clean(name);
    let t_end = (r.video.last().unwrap().pts_us - r.video[0].pts_us) / 1e6;
    let before = r.relation_in(0.5, 2.5).expect("relation before");
    let after = r
        .relation_in(t_end - 5.0, t_end - 3.5)
        .expect("relation after");
    eprintln!(
        "{name}: relation before {before:.0} µs, after {after:.0} µs; {snap:?}",
        snap = (
            snap.srt_in_remux_late_dropped,
            snap.srt_in_release_steps_up,
            snap.srt_in_release_steps_down,
            snap.audio_silence_frames
        )
    );
    assert!(
        (after - before).abs() <= audio.frame_us(),
        "{name}: relation {before:.0} → {after:.0} µs"
    );
    assert!(
        r.relation_max_abs() <= 2.0 * audio.frame_us(),
        "{name}: relation max {}",
        r.relation_max_abs()
    );
    (r, snap)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn loss_of_200ms_1s_and_3s() {
    for (ms, codec, audio) in [
        (200, Codec::H264, Audio::Stereo48),
        (1000, Codec::Hevc, Audio::Mono44),
        (3000, Codec::H264, Audio::Stereo48),
    ] {
        let name = format!("remux-loss-{ms}");
        let (r, _) = disturbed(&name, codec, audio, |s| s.lose(4000, 4000 + ms)).await;
        assert!(
            r.skip_frames > 0,
            "{name}: the hole is filled with skip frames"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn loss_of_audio_only() {
    let (r, snap) = disturbed("remux-loss-audio", Codec::H264, Audio::Stereo48, |s| {
        s.drop_packets(4000, 7000, |pid, _, _| pid == PID_AUDIO)
    })
    .await;
    // 3 s without audio, video on: silence (no hole), no skip frames.
    assert_eq!(r.skip_frames, 0);
    assert!(
        snap.audio_silence_frames + snap.srt_in_remux_late_dropped > 0
            || r.audio.len() > r.real_audio() + 100
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn loss_of_video_only() {
    let (r, _) = disturbed("remux-loss-video", Codec::Hevc, Audio::Mono44, |s| {
        s.drop_packets(4000, 7000, |pid, _, _| pid == PID_VIDEO)
    })
    .await;
    assert!(r.skip_frames >= 80, "3 s of skip frames: {}", r.skip_frames);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn loss_in_the_middle_of_pes() {
    let (r, _) = disturbed("remux-loss-mid-pes", Codec::H264, Audio::Stereo48, |s| {
        // Every 7th packet of either PID that does not start a PES, for
        // 2 s: most video PES and some audio PES broken.
        s.drop_packets(4000, 6000, |pid, pusi, n| {
            (pid == PID_VIDEO || pid == PID_AUDIO) && !pusi && n % 7 == 0
        })
    })
    .await;
    assert!(r.skip_frames > 0);
}

/// Outputs with skip frames, silence and a step decode with ffmpeg
/// without an error, one picture per video PES.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "needs ffmpeg"]
async fn disturbed_outputs_decode_with_ffmpeg() {
    type Run = (&'static str, Codec, Audio, fn(&mut Stream));
    let runs: [Run; 4] = [
        ("remux-decode-loss", Codec::H264, Audio::Stereo48, |s| {
            s.lose(4000, 7000)
        }),
        ("remux-decode-video", Codec::Hevc, Audio::Mono44, |s| {
            s.drop_packets(4000, 7000, |pid, _, _| pid == PID_VIDEO)
        }),
        ("remux-decode-mid-pes", Codec::Hevc, Audio::Mono44, |s| {
            s.drop_packets(4000, 6000, |pid, pusi, n| {
                (pid == PID_VIDEO || pid == PID_AUDIO) && !pusi && n % 7 == 0
            })
        }),
        ("remux-decode-jump", Codec::H264, Audio::Stereo48, |s| {
            s.jump(4000, -3_000_000)
        }),
    ];
    for (name, codec, audio, disturb) in runs {
        let (r, _) = disturbed(name, codec, audio, disturb).await;
        let file = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("{name}.ts"));
        let (pictures, err) = decode(&file);
        assert!(err.is_empty(), "{name}: ffmpeg: {err}");
        assert_eq!(pictures, r.video.len(), "{name}: a picture per video PES");
    }
}

// ---------------------------------------------------------------------------
// (c) Jumps and restarts

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn timestamp_jumps_keep_one_timeline() {
    for (delta, codec, audio) in [
        (3_000_000i64, Codec::H264, Audio::Stereo48),
        (-3_000_000, Codec::Hevc, Audio::Mono44),
    ] {
        let name = format!("remux-jump-{}", if delta > 0 { "fwd" } else { "back" });
        let (_, snap) = disturbed(&name, codec, audio, |s| s.jump(4000, delta)).await;
        assert_eq!(
            snap.srt_in_release_steps_up + snap.srt_in_release_steps_down,
            1,
            "{name}: one step"
        );
    }
}

/// The sender restarts on the same stream key: closes and connects again
/// 1 s later, or stalls and connects again 1 s later (the old connection
/// times out 5 s later). The caller stays connected and gets one timeline.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sender_restart_keeps_one_timeline() {
    for abrupt in [false, true] {
        let name = format!("remux-restart-{}", if abrupt { "abrupt" } else { "clean" });
        let a = Stream::with_ids(Codec::H264, Audio::Stereo48, 8, 0, 80, 0);
        let b = Stream::with_ids(Codec::H264, Audio::Stereo48, 8, 80, 80, 100_000);
        let (got, snap) = run(
            &name,
            &[a.clone(), b.clone()],
            Duration::from_secs(1),
            abrupt,
            |_| {},
        )
        .await;
        let r = analyze(&concat(&got), &[a, b]);
        r.print(&name);
        r.assert_clean(&name);
        // One connection (the puller never reconnects): both senders'
        // frames in it, on one clean timeline, are the caller kept
        // through the restart.
        let first = r
            .video
            .iter()
            .filter(|v| v.id.is_some_and(|i| i < 100_000))
            .count();
        let second = r
            .video
            .iter()
            .filter(|v| v.id.is_some_and(|i| i >= 100_000))
            .count();
        assert!(
            first > 150 && second > 150,
            "{name}: {first} + {second} frames"
        );
        assert_eq!(snap.srt_in_relay_fallbacks, 0);
        // Both halves keep the sender's A/V relation.
        let t_end = (r.video.last().unwrap().pts_us - r.video[0].pts_us) / 1e6;
        let before = r.relation_in(0.5, 4.0).unwrap();
        let after = r.relation_in(t_end - 7.0, t_end - 4.0).unwrap();
        eprintln!("{name}: relation {before:.0} → {after:.0} µs");
        assert!(
            (after - before).abs() <= Audio::Stereo48.frame_us(),
            "{name}"
        );
    }
}
