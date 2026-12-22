use super::*;

/// (a): the phone clock off by `ppm` for 5 simulated minutes.
fn check_drift(ppm: i64) -> Out {
    let out = run(&Sim::new(ppm, 300), &lc48());
    let (av, map) = out.av_error_max();
    eprintln!(
        "{ppm:+} ppm, 300 s: {:?}; release error max {} µs, A/V max {av} µs, ts_offset max {map} µs",
        out.stats,
        out.release_error_max()
    );
    // Sample-continuous: every stamp is the previous one + 1024
    // samples, also across the frames left out or inserted.
    assert_eq!(out.steps(), [], "audio steps");
    assert_eq!(out.stats.resyncs, 0);
    // Held to the release time, so to the video.
    assert!(out.release_error_max() <= THREE_QUARTERS_US + 1);
    assert!(av <= THREE_QUARTERS_US + 50, "A/V {av} µs");
    // CLOCK_MAP stays the video's (its change threshold is 1 ms).
    assert!(map < 1_000, "ts_offset {map} µs");
    // The counts: about a frame per 21.3 ms of drift, each one counted.
    let real = out.real().count() as u64;
    assert_eq!(
        real + out.stats.drift_dropped,
        out.released.len() as u64,
        "every released frame went out or was counted as dropped"
    );
    assert_eq!(out.silent() as u64, out.stats.drift_inserted);
    assert_eq!((out.stats.silence_frames, out.stats.gaps_unfilled), (0, 0));
    let drift_frames = (ppm.unsigned_abs() * 300) as f64 / FRAME_US as f64;
    let corrected = out.stats.drift_dropped + out.stats.drift_inserted;
    assert!(
        (corrected as f64 - drift_frames).abs() <= 1.5,
        "{corrected} corrections for {drift_frames:.1} frames of drift"
    );
    out
}

#[test]
fn a_fast_phone_clock_drops_whole_frames_and_stays_continuous() {
    let out = check_drift(500);
    assert_eq!(out.stats.drift_inserted, 0);
    assert!(out.stats.drift_dropped >= 6, "{:?}", out.stats);
}

#[test]
fn a_slow_phone_clock_inserts_silent_frames_and_stays_continuous() {
    let out = check_drift(-300);
    assert_eq!(out.stats.drift_dropped, 0);
    assert!(out.stats.drift_inserted >= 3, "{:?}", out.stats);
}

/// (b): every 250th audio frame missing, as a `frame_seq` gap or a
/// pure `capture_ts` gap: a silent frame in each hole, no stamp step.
#[test]
fn lost_audio_frames_are_filled_with_silence() {
    let holes: BTreeSet<u64> = (249..60 * 48_000 / 1024).step_by(250).collect();
    for ppm in [0, 80] {
        for seq_gap in [true, false] {
            let mut sim = Sim::new(ppm, 60);
            if seq_gap {
                sim.withheld = holes.clone();
            } else {
                sim.never_sent = holes.clone();
            }
            let out = run(&sim, &lc48());
            eprintln!(
                "{ppm} ppm, frame_seq gap {seq_gap}: {:?}, release error max {} µs",
                out.stats,
                out.release_error_max()
            );
            assert_eq!(out.steps(), [], "audio steps");
            assert_eq!(out.stats.silence_frames, holes.len() as u64);
            assert_eq!(out.silent(), holes.len());
            assert_eq!(
                (
                    out.stats.drift_dropped,
                    out.stats.drift_inserted,
                    out.stats.resyncs,
                    out.stats.gaps_unfilled
                ),
                (0, 0, 0, 0),
                "{:?}",
                out.stats
            );
            assert_filled(&out, &holes);
            assert!(out.release_error_max() <= THREE_QUARTERS_US + 1);
        }
    }
}

/// Holes and drift together (+500 ppm, 5 min): still continuous and
/// held; a hole while the timeline is ahead gets one silent frame
/// fewer instead of a real frame left out.
#[test]
fn holes_and_drift_together() {
    let mut sim = Sim::new(500, 300);
    let holes: BTreeSet<u64> = (100..300 * 48_000 / 1024).step_by(97).collect();
    sim.withheld = holes.clone();
    let out = run(&sim, &lc48());
    eprintln!("{:?}", out.stats);
    assert_eq!(out.steps(), []);
    assert_eq!(out.stats.resyncs, 0);
    assert!(out.release_error_max() <= THREE_QUARTERS_US + 1);
    assert_eq!(out.stats.drift_inserted, 0);
    assert_eq!(out.silent() as u64, out.stats.silence_frames);
    // Each drop left out a real frame or a hole's silent frame.
    let real_dropped = out.released.len() as u64 - out.real().count() as u64;
    let fewer_silent = out.stats.drift_dropped - real_dropped;
    assert_eq!(out.stats.silence_frames + fewer_silent, holes.len() as u64);
    assert!(out.stats.drift_dropped >= 6);
}

/// 93 consecutive frames missing (1.98 s, under `MAX_FILL_US`): all
/// filled.
#[test]
fn holes_up_to_two_seconds_are_filled() {
    let mut sim = Sim::new(0, 30);
    let holes: BTreeSet<u64> = (500..593).collect();
    sim.withheld = holes.clone();
    let out = run(&sim, &lc48());
    assert_eq!(out.stats.silence_frames, 93);
    assert_eq!(out.stats.resyncs, 0);
    assert_eq!(out.steps(), []);
    assert_filled(&out, &holes);
}

/// (c): an outage longer than `MAX_FILL_US` (94 frames, just over 2 s,
/// and 3 s; audio only or with the video): not filled, no flood of
/// silence; the timeline re-anchors at the first frame after it, at its
/// release time, and is continuous again from there.
#[test]
fn an_outage_over_two_seconds_resyncs_without_silence() {
    for (missing, video) in [(94u64, false), (141, false), (141, true)] {
        let mut sim = Sim::new(0, 40);
        let first = 469; // 10 s
        sim.withheld = (first..first + missing).collect();
        if video {
            sim.video_outage = Some((10_000_000, missing * 21_334));
        }
        let out = run(&sim, &lc48());
        eprintln!("{missing} missing, video too {video}: {:?}", out.stats);
        assert_eq!(out.silent(), 0, "no silence");
        assert_eq!(
            (
                out.stats.silence_frames,
                out.stats.gaps_unfilled,
                out.stats.resyncs,
                out.stats.drift_dropped,
                out.stats.drift_inserted
            ),
            (0, 1, 1, 0, 0)
        );
        // One step: the hole.
        let steps = out.steps();
        assert_eq!(steps.len(), 1, "{steps:?}");
        let (i, d) = steps[0];
        assert!(
            (d - (missing as i64 + 1) * FRAME_US).abs() <= THREE_QUARTERS_US,
            "step {d} µs"
        );
        // The frame after the hole is at its release time.
        let (stamp, n, _) = out.audio[i + 1];
        let n = n.unwrap();
        assert_eq!(n, first + missing);
        assert_eq!(stamp, out.released[&n].1);
        assert!(out.release_error_max() <= THREE_QUARTERS_US + 1);
    }
}

/// A new `AUDIO_CONFIG` mid-session (48 kHz stereo → 44.1 kHz mono):
/// the timeline re-anchors once and is continuous at the new rate.
#[test]
fn a_new_audio_config_restarts_the_timeline() {
    let mono_44k = AudioSpecificConfig {
        object_type: 2,
        sampling_index: 4,
        channel_config: 1,
    };
    // The simulated frames stay 1024 samples of 48 kHz apart: the
    // 44.1 kHz timeline (23.2 ms a frame) runs ahead of their release
    // times and leaves frames out, as a wrong rate would.
    let out = run(&Sim::new(0, 20), &[(0, LC_48K), (500, mono_44k)]);
    eprintln!("{:?}", out.stats);
    assert_eq!(out.stats.resyncs, 1);
    let k = out.audio.iter().position(|a| a.1 == Some(500)).unwrap();
    for (i, d) in out.steps() {
        // Before the change: no step; at it: the re-anchor; after it:
        // 44.1 kHz frames (23 219 or 23 220 µs).
        assert!(i + 1 >= k, "a step before the change at {i}: {d}");
        assert!(
            i + 1 == k || (23_219..=23_220).contains(&d),
            "step {d} at {i}"
        );
    }
    assert!(out.stats.drift_dropped > 0);
    assert!(out.release_error_max() <= 23_220 * 3 / 4 + 1);
}

/// No silent frame for the config (AAC Main): each frame keeps its own
/// release time, nothing is filled, as before SWIRL-183. The same in
/// `frame` mode with AAC-LC.
#[test]
fn without_a_timeline_audio_keeps_its_release_time() {
    let main = AudioSpecificConfig {
        object_type: 1,
        ..LC_48K
    };
    let mut sim = Sim::new(500, 30);
    sim.withheld = [100, 200].into();
    let mut frame_mode = sim.clone();
    frame_mode.mode = PluginAudioMode::Frame;
    for (sim, c) in [(sim, main), (frame_mode, LC_48K)] {
        let out = run(&sim, &[(0, c)]);
        assert_eq!(out.stats, AudioStampStats::default());
        assert_eq!(out.silent(), 0);
        assert_eq!(out.real().count(), out.released.len());
        for (stamp, n, handed) in out.real() {
            let (c, r) = out.released[&n];
            assert_eq!((stamp, handed), (r, c), "frame {n}");
        }
    }
}

/// Audio before the first `AUDIO_CONFIG` keeps its release time; the
/// timeline starts at the config (not a resync) and is continuous.
#[test]
fn audio_before_its_config_keeps_its_release_time() {
    let out = run(&Sim::new(0, 10), &[(50, LC_48K)]);
    for (stamp, n, _) in out.real().filter(|r| r.1 < 50) {
        assert_eq!(stamp, out.released[&n].1);
    }
    assert_eq!(out.stats.resyncs, 0);
    let k = out.audio.iter().position(|a| a.1 == Some(50)).unwrap();
    assert!(out.steps().iter().all(|&(i, _)| i < k), "{:?}", out.steps());
}
