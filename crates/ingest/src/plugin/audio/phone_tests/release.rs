use super::*;

// -----------------------------------------------------------------------
// `release` (SWIRL-175)

fn release_sim(ppm: i64, seconds: u64) -> Sim {
    Sim {
        mode: PluginAudioMode::Release,
        ..Sim::new(ppm, seconds)
    }
}

/// Steps between consecutive audio stamps, silent frames included:
/// `(smallest, largest)` µs; asserts they increase strictly.
fn spacing(out: &Out) -> (i64, i64) {
    let (mut lo, mut hi) = (i64::MAX, i64::MIN);
    for w in out.audio.windows(2) {
        let d = w[1].0 - w[0].0;
        assert!(d > 0, "audio stamps not increasing: {w:?}");
        lo = lo.min(d);
        hi = hi.max(d);
    }
    (lo, hi)
}

/// Every real frame went out at its release time with its own
/// `capture_ts` (so `CLOCK_MAP` is exactly the video's).
fn assert_at_release(out: &Out) {
    for (stamp, n, handed) in out.real() {
        let (c, r) = out.released[&n];
        assert_eq!((stamp, handed), (r, c), "frame {n}");
    }
}

/// The phone clock off by `ppm` for 5 simulated minutes: no frame left
/// out or inserted, every real frame at its release time, the spacing
/// off one frame by the drift only.
fn check_release_drift(ppm: i64) {
    let out = run(&release_sim(ppm, 300), &lc48());
    let (lo, hi) = spacing(&out);
    let (av, map) = out.av_error_max();
    let span = out.audio.last().unwrap().0 - out.audio[0].0;
    let mean = span as f64 / (out.audio.len() - 1) as f64;
    eprintln!(
        "release {ppm:+} ppm, 300 s: {:?}; release error max {} µs, A/V max {av} µs, \
         ts_offset max {map} µs, spacing {lo}..={hi} µs, mean {mean:.3} µs",
        out.stats,
        out.release_error_max()
    );
    assert_eq!(out.stats, AudioStampStats::default());
    assert_eq!(out.silent(), 0);
    assert_eq!(out.real().count(), out.released.len(), "none left out");
    assert_at_release(&out);
    assert!(av <= 50, "A/V {av} µs");
    assert!(map < 1_000, "ts_offset {map} µs");
    // 1024 samples of the phone clock on the ingest clock (the stamps
    // are the release times, so the mean is the playout clock's rate,
    // within ~0.4 µs a frame of the true one); every step the release
    // clock's jitter only, never a frame (or a ms).
    let expected = 1024.0 * 1e6 / 48_000.0 / (1.0 + ppm as f64 * 1e-6);
    assert!((mean - expected).abs() < 1.0, "mean {mean} vs {expected}");
    for d in [lo, hi] {
        assert!(
            (d as f64 - expected).abs() <= 1_000.0,
            "step {d} µs vs {expected:.1}"
        );
    }
}

#[test]
fn release_a_fast_phone_clock_keeps_every_frame_at_its_release_time() {
    check_release_drift(500);
}

#[test]
fn release_a_slow_phone_clock_keeps_every_frame_at_its_release_time() {
    check_release_drift(-300);
}

/// Every 250th audio frame missing, as a `frame_seq` gap or a pure
/// `capture_ts` gap: one silent frame per hole, one frame before the
/// next real frame, so half-way.
#[test]
fn release_lost_audio_frames_are_filled_back_from_the_next_frame() {
    let holes: BTreeSet<u64> = (249..60 * 48_000 / 1024).step_by(250).collect();
    for ppm in [0, 80] {
        for seq_gap in [true, false] {
            let mut sim = release_sim(ppm, 60);
            if seq_gap {
                sim.withheld = holes.clone();
            } else {
                sim.never_sent = holes.clone();
            }
            let out = run(&sim, &lc48());
            let (lo, hi) = spacing(&out);
            eprintln!(
                "release {ppm} ppm, frame_seq gap {seq_gap}: {:?}, release error max {} µs, \
                 spacing {lo}..={hi} µs",
                out.stats,
                out.release_error_max()
            );
            assert_eq!(
                out.stats,
                AudioStampStats {
                    silence_frames: holes.len() as u64,
                    ..AudioStampStats::default()
                }
            );
            assert_eq!(out.silent(), holes.len());
            assert_filled(&out, &holes);
            assert_at_release(&out);
            assert!(
                (FRAME_US / 2..=FRAME_US * 3 / 2).contains(&lo)
                    && (FRAME_US / 2..=FRAME_US * 3 / 2).contains(&hi),
                "spacing {lo}..={hi}"
            );
            for (i, &(s, n, handed)) in out.audio.iter().enumerate() {
                if n.is_some() {
                    continue;
                }
                // One frame before the next real frame; half-way
                // when the hole is less than two frames on the
                // release clock (its jitter, the drift); its
                // `capture_ts` moved with it.
                let (prev, ..) = out.audio[i - 1];
                let (next, _, next_handed) = out.audio[i + 1];
                if next - prev >= silence::frames_us(2, 48_000) as i64 {
                    assert!(
                        (FRAME_US..=FRAME_US + 1).contains(&(next - s)),
                        "{s} {next}"
                    );
                } else {
                    assert!(((s - prev) - (next - s)).abs() <= 1, "{prev} {s} {next}");
                }
                assert!(
                    (next - s - FRAME_US).abs() <= 50,
                    "silent at {s}, next {next}"
                );
                assert_eq!(next_handed as i64 - handed as i64, next - s);
            }
        }
    }
}

/// An outage longer than `MAX_FILL_US` (94 frames, just over 2 s, and
/// 3 s; audio only or with the video): not filled, no silence, the
/// frame after it at its release time; counted as unfilled.
#[test]
fn release_an_outage_over_two_seconds_is_not_filled() {
    for (missing, video) in [(94u64, false), (141, false), (141, true)] {
        let mut sim = release_sim(0, 40);
        let first = 469; // 10 s
        sim.withheld = (first..first + missing).collect();
        if video {
            sim.video_outage = Some((10_000_000, missing * 21_334));
        }
        let out = run(&sim, &lc48());
        eprintln!(
            "release, {missing} missing, video too {video}: {:?}",
            out.stats
        );
        assert_eq!(out.silent(), 0, "no silence");
        assert_eq!(
            out.stats,
            AudioStampStats {
                gaps_unfilled: 1,
                ..AudioStampStats::default()
            }
        );
        assert_at_release(&out);
        // One step: the hole.
        let big: Vec<_> = out
            .audio
            .windows(2)
            .map(|w| w[1].0 - w[0].0)
            .filter(|&d| d > FRAME_US * 3 / 2)
            .collect();
        assert_eq!(big.len(), 1, "{big:?}");
        assert!(
            (big[0] - (missing as i64 + 1) * FRAME_US).abs() <= 1_000,
            "step {} µs",
            big[0]
        );
        spacing(&out);
    }
}

/// No silent frame for the config (AAC Main), or audio before the
/// first `AUDIO_CONFIG`: each frame its release time, nothing filled.
#[test]
fn release_without_a_silent_frame_or_before_the_config() {
    let main = AudioSpecificConfig {
        object_type: 1,
        ..LC_48K
    };
    let mut sim = release_sim(500, 30);
    sim.withheld = [100, 200].into();
    let out = run(&sim, &[(0, main)]);
    assert_eq!(out.stats, AudioStampStats::default());
    assert_eq!(out.silent(), 0);
    assert_eq!(out.real().count(), out.released.len());
    assert_at_release(&out);

    // Before the config at frame 50: no hole filled across frame 20;
    // after it, frame 300's hole is.
    let mut sim = release_sim(0, 10);
    sim.withheld = [20, 300].into();
    let out = run(&sim, &[(50, LC_48K)]);
    assert_at_release(&out);
    assert_eq!(out.silent(), 1);
    assert_eq!(out.stats.silence_frames, 1);
    let k = out.audio.iter().position(|a| a.1.is_none()).unwrap();
    assert_eq!(out.audio[k + 1].1, Some(301));
    spacing(&out);
}
