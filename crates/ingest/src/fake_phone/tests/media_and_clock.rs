use super::*;

/// A fake clock: 1 s per call, from 2^60 (so the skew wraps nothing).
fn stepping() -> u64 {
    use std::sync::atomic::AtomicU64;
    static T: AtomicU64 = AtomicU64::new(1 << 60);
    T.fetch_add(1_000_000, Ordering::Relaxed)
}

#[test]
fn skewed_clock_runs_at_its_rate_and_frees_its_slot() {
    // 10 s after an origin just below the u64 wrap (a clock skewed by
    // any constant): `ppm` µs per second on top.
    fn ten_s_after_origin() -> u64 {
        (u64::MAX - 5_000_000).wrapping_add(10_000_000)
    }
    for ppm in [100, -100, 100_000, -100_000] {
        let skew = Skew {
            inner: ten_s_after_origin,
            origin: u64::MAX - 5_000_000,
            ppm,
        };
        let t = ten_s_after_origin();
        assert_eq!(skew.now().wrapping_sub(t) as i64, ppm * 10, "{ppm}");
    }
    // Through the slots: the clock advances (1 + ppm) per real second.
    let c = SkewedClock::take(stepping, 100).unwrap();
    let f = c.clock();
    let (a, b) = (f(), f());
    assert_eq!(b - a, 1_000_100);
    let slot = c.0;
    drop(c);
    assert!(SKEWS[slot].read().unwrap().is_none(), "freed");
    let held: Vec<_> = (0..CLOCK_SLOTS)
        .map_while(|_| SkewedClock::take(stepping, -100).ok())
        .collect();
    // Other tests may hold slots at the same time; none is left now.
    assert!(matches!(
        SkewedClock::take(stepping, 1),
        Err(FakePhoneError::ClockSlots)
    ));
    drop(held);
}

#[test]
fn interleave_orders_by_capture_and_adds_configs() {
    let v = |t, ft| MediaFrame {
        frame_type: ft,
        ts_us: t,
        data: vec![1],
    };
    let video = vec![
        v(0, FrameType::VideoConfig),
        v(0, FrameType::VideoKey),
        v(33_333, FrameType::VideoDelta),
    ];
    let audio = vec![
        v(0, FrameType::Audio),
        v(21_333, FrameType::Audio),
        v(42_666, FrameType::Audio),
    ];
    let asc = AudioSpecificConfig::parse(&[0x11, 0x90]);
    let out = interleave(video, asc, audio);
    let types: Vec<_> = out.iter().map(|f| (f.frame_type, f.ts_us)).collect();
    assert_eq!(
        types,
        [
            (FrameType::AudioConfig, 0),
            (FrameType::VideoConfig, 0),
            (FrameType::VideoKey, 0),
            (FrameType::Audio, 0),
            (FrameType::Audio, 21_333),
            (FrameType::VideoDelta, 33_333),
            (FrameType::Audio, 42_666),
        ]
    );
    assert_eq!(out[0].data, [0x11, 0x90]);
}

#[test]
fn repeat_keeps_timestamps_monotonic() {
    let v = |t, ft| MediaFrame {
        frame_type: ft,
        ts_us: t,
        data: vec![1],
    };
    let asc = AudioSpecificConfig::parse(&[0x11, 0x90]);
    let video = vec![
        v(0, FrameType::VideoConfig),
        v(0, FrameType::VideoKey),
        v(33_333, FrameType::VideoDelta),
        v(66_667, FrameType::VideoDelta),
    ];
    // 21.333 ms frames up to 85 ms: the one at 85.3 ms runs past 100 ms.
    let audio = (0..5).map(|i| v(i * 21_333, FrameType::Audio)).collect();
    let one = interleave(video, asc, audio);
    let out = repeat_av(&one, 30.0, 3);
    assert_eq!(out.len(), 3 * (one.len() - 1));
    let mut last_audio = None;
    for f in &out {
        if f.frame_type == FrameType::Audio {
            assert!(last_audio.is_none_or(|t| f.ts_us > t), "{out:?}");
            last_audio = Some(f.ts_us);
        }
    }
    let keys: Vec<_> = out
        .iter()
        .filter(|f| f.frame_type == FrameType::VideoKey)
        .map(|f| f.ts_us)
        .collect();
    assert_eq!(keys, [0, 100_000, 200_000]);
    assert_eq!(repeat_av(&one, 30.0, 1), one);
}

#[test]
fn jitter_moves_only_video_and_keeps_order() {
    let v = |t, ft| MediaFrame {
        frame_type: ft,
        ts_us: t,
        data: vec![1],
    };
    let asc = AudioSpecificConfig::parse(&[0x11, 0x90]);
    let mut video = Vec::new();
    for i in 0..300u64 {
        let ts = (i as f64 * 1_000_000.0 / 30.014).round() as u64;
        if i % 30 == 0 {
            video.push(v(ts, FrameType::VideoConfig));
            video.push(v(ts, FrameType::VideoKey));
        } else {
            video.push(v(ts, FrameType::VideoDelta));
        }
    }
    let audio = (0..470).map(|i| v(i * 21_333, FrameType::Audio)).collect();
    let one = interleave(video, asc, audio);
    let mut out = one.clone();
    jitter_video_ts(&mut out, 2000, 7);
    assert_eq!(out.len(), one.len());
    let ts = |frames: &[MediaFrame], keep: fn(FrameType) -> bool| -> Vec<u64> {
        frames
            .iter()
            .filter(|f| keep(f.frame_type))
            .map(|f| f.ts_us)
            .collect()
    };
    let is_audio = |t| matches!(t, FrameType::Audio | FrameType::AudioConfig);
    let is_pic = |t| matches!(t, FrameType::VideoKey | FrameType::VideoDelta);
    // Audio untouched, video within +-2 ms of its grid time, in order.
    assert_eq!(ts(&out, is_audio), ts(&one, is_audio));
    let (before, after) = (ts(&one, is_pic), ts(&out, is_pic));
    assert_eq!(before[0], after[0]);
    let mut moved = 0;
    for (b, a) in before.iter().zip(&after) {
        assert!(a.abs_diff(*b) <= 2000);
        moved += usize::from(a != b);
    }
    assert!(moved > 250, "{moved}");
    assert!(after.windows(2).all(|w| w[0] < w[1]));
    assert!(out.windows(2).all(|w| w[0].ts_us <= w[1].ts_us));
    // A keyframe keeps its config in front, at the same time.
    for (i, f) in out.iter().enumerate() {
        if f.frame_type == FrameType::VideoKey {
            let cfg = out[..i]
                .iter()
                .rev()
                .find(|g| g.frame_type == FrameType::VideoConfig)
                .unwrap();
            assert_eq!(cfg.ts_us, f.ts_us);
        }
    }
    // Seeded: the same seed gives the same stamps; 0 changes nothing.
    let mut again = one.clone();
    jitter_video_ts(&mut again, 2000, 7);
    assert_eq!(again, out);
    let mut none = one.clone();
    jitter_video_ts(&mut none, 0, 7);
    assert_eq!(none, one);
}

#[test]
fn every_nth_audio_picks_audio_frames() {
    let f = |ft| MediaFrame {
        frame_type: ft,
        ts_us: 0,
        data: vec![],
    };
    let frames = [
        f(FrameType::AudioConfig),
        f(FrameType::VideoKey),
        f(FrameType::Audio), // 2: audio 1
        f(FrameType::Audio), // 3: audio 2
        f(FrameType::VideoDelta),
        f(FrameType::Audio), // 5: audio 3
        f(FrameType::Audio), // 6: audio 4
    ];
    assert_eq!(every_nth_audio(&frames, 2), BTreeSet::from([3, 6]));
    assert_eq!(every_nth_audio(&frames, 1), BTreeSet::from([2, 3, 5, 6]));
    assert!(every_nth_audio(&frames, 0).is_empty());
}

#[test]
fn adaptive_encoder_follows_targets_after_its_lag() {
    let v = |t, ft| MediaFrame {
        frame_type: ft,
        ts_us: t,
        data: vec![1],
    };
    // 30 fps, a keyframe every 30 frames, 2 s.
    let frames: Vec<MediaFrame> = (0..60u64)
        .map(|i| {
            let ft = if i % 30 == 0 {
                FrameType::VideoKey
            } else {
                FrameType::VideoDelta
            };
            v(i * 1_000_000 / 30, ft)
        })
        .collect();
    let cfg = AdaptiveVideo {
        size_jitter: 0.0,
        ..AdaptiveVideo::default()
    };
    let mut e = Encoder::new(cfg, &frames, 1);
    assert!((e.fps - 30.0).abs() < 0.01 && (e.gop - 30.0).abs() < 0.01);
    // 2500 kbit/s: a GOP (1 s) is 312_500 B, a keyframe 6 deltas.
    let (key, delta) = (e.frame(true), e.frame(false));
    assert_eq!(delta.len(), 312_500 / 35);
    assert_eq!(key.len(), 6 * 312_500 / 35);
    assert_eq!(&key[..5], &[0, 0, 0, 1, 0x65]);
    assert_eq!(&delta[..5], &[0, 0, 0, 1, 0x41]);
    assert!(!delta[5..].contains(&0), "no start code inside");
    // A target applies after the encoder lag, clamped to the maximum.
    let t0 = Instant::now();
    EncoderCallbacks(e.inbox.clone()).on_bitrate_target(9_000);
    assert_eq!(e.tick(t0), None);
    assert_eq!(e.tick(t0 + Duration::from_millis(250)), Some(6_000));
    assert_eq!(e.frame(false).len(), 750_000 / 35);
    assert_eq!(e.log.len(), 1);
    EncoderCallbacks(e.inbox.clone()).on_keyframe_request();
    assert!(e.take_keyframe_request());
    assert!(!e.take_keyframe_request());
}

/// 30 fps video with a keyframe (and its configs) every 30 frames and
/// 48 kHz stereo audio, `secs` long, interleaved like [`load_av`].
fn synthetic_clip(secs: u64) -> Vec<MediaFrame> {
    let v = |t, ft| MediaFrame {
        frame_type: ft,
        ts_us: t,
        data: vec![1],
    };
    let mut video = Vec::new();
    for i in 0..secs * 30 {
        let ts = i * 1_000_000 / 30;
        if i % 30 == 0 {
            video.push(v(ts, FrameType::VideoConfig));
            video.push(v(ts, FrameType::VideoKey));
        } else {
            video.push(v(ts, FrameType::VideoDelta));
        }
    }
    let audio = (0..secs * 48_000 / 1024)
        .map(|i| v(i * 1024 * 1_000_000 / 48_000, FrameType::Audio))
        .collect();
    // AAC-LC, 48 kHz, stereo.
    interleave(video, AudioSpecificConfig::parse(&[0x11, 0x90]), audio)
}

fn secs(s: f64) -> Duration {
    Duration::from_secs_f64(s)
}

#[test]
fn video_gap_withholds_video_and_restarts_at_a_keyframe() {
    let frames = synthetic_clip(5);
    // 1.2 s .. 2.7 s: the clip's next keyframe is at 3.0 s.
    let gap = [(secs(1.2), secs(1.5))];
    let (edits, unsupported) = plan_edits(&frames, &gap, &[], false);
    assert_eq!(unsupported, 0);
    let sent: Vec<&MediaFrame> = frames
        .iter()
        .zip(&edits)
        .filter(|(_, e)| **e != Edit::Withhold)
        .map(|(f, _)| f)
        .collect();
    // Audio throughout, unchanged.
    let audio = |fs: &mut dyn Iterator<Item = &MediaFrame>| {
        fs.filter(|f| f.frame_type == FrameType::Audio).count()
    };
    assert_eq!(audio(&mut sent.iter().copied()), audio(&mut frames.iter()));
    // No video in the gap, none until the 3.0 s keyframe.
    for f in &sent {
        if f.frame_type.is_video() {
            assert!(
                f.ts_us < 1_200_000 || f.ts_us >= 3_000_000,
                "video at {} us",
                f.ts_us
            );
        }
    }
    // The restart: VIDEO_CONFIG then the keyframe, original timestamps,
    // with the AUDIO_CONFIG copy in front as before every keyframe.
    let r = edits.iter().position(|e| *e == Edit::Resume).unwrap();
    assert_eq!(frames[r].frame_type, FrameType::VideoConfig);
    assert_eq!(frames[r].ts_us, 3_000_000);
    assert_eq!(frames[r + 1].frame_type, FrameType::VideoKey);
    assert_eq!(edits[r + 1], Edit::Keep);
    assert_eq!(frames[r - 1].frame_type, FrameType::AudioConfig);
    assert_eq!(edits[r - 1], Edit::Keep);
    assert_eq!(edits.iter().filter(|e| **e == Edit::Resume).count(), 1);
    // The 2.0 s keyframe group is in the gap: its AUDIO_CONFIG copy goes
    // with it; the clip's first AUDIO_CONFIG stays.
    let withheld_configs: Vec<u64> = frames
        .iter()
        .zip(&edits)
        .filter(|(f, e)| f.frame_type == FrameType::AudioConfig && **e == Edit::Withhold)
        .map(|(f, _)| f.ts_us)
        .collect();
    assert_eq!(withheld_configs, [2_000_000]);
    let pictures = frames
        .iter()
        .zip(&edits)
        .filter(|(f, e)| {
            matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta)
                && **e == Edit::Withhold
        })
        .count();
    // 1.2 s up to 3.0 s at 30 fps.
    assert_eq!(pictures, 54);
}

#[test]
fn adaptive_video_restarts_right_after_the_gap() {
    let frames = synthetic_clip(5);
    let (edits, _) = plan_edits(&frames, &[(secs(1.2), secs(1.5))], &[], true);
    let r = edits.iter().position(|e| *e == Edit::Resume).unwrap();
    // The first video frame at or after 2.7 s: a delta, made a keyframe
    // by `run`.
    assert_eq!(frames[r].frame_type, FrameType::VideoDelta);
    assert_eq!(frames[r].ts_us, 81 * 1_000_000 / 30);
    assert!(
        frames[..r].iter().zip(&edits).all(|(f, e)| {
            !f.frame_type.is_video() || f.ts_us < 1_200_000 || *e == Edit::Withhold
        })
    );
    assert!(edits[r + 1..].iter().all(|e| *e != Edit::Withhold));
}

#[test]
fn mute_replaces_audio_in_the_window_with_silence() {
    let frames = synthetic_clip(3);
    let (edits, unsupported) = plan_edits(&frames, &[], &[(secs(1.0), secs(0.5))], false);
    assert_eq!(unsupported, 0);
    let mut muted = 0;
    for (f, e) in frames.iter().zip(&edits) {
        let inside = (1_000_000..1_500_000).contains(&f.ts_us);
        match e {
            Edit::Mute(s) => {
                assert!(f.frame_type == FrameType::Audio && inside);
                assert_eq!(*s, crate::silence::SILENT_LC_STEREO);
                muted += 1;
            }
            Edit::Keep => assert!(f.frame_type != FrameType::Audio || !inside),
            other => panic!("{other:?}"),
        }
    }
    // 0.5 s of 21.33 ms frames.
    assert_eq!(muted, 24);
    // No config: nothing to mute with, counted.
    let no_config: Vec<MediaFrame> = frames
        .into_iter()
        .filter(|f| f.frame_type != FrameType::AudioConfig)
        .collect();
    let (edits, unsupported) = plan_edits(&no_config, &[], &[(secs(1.0), secs(0.5))], false);
    assert_eq!(unsupported, 24);
    assert!(edits.iter().all(|e| *e == Edit::Keep));
}
