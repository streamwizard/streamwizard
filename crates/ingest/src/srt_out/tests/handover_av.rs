use super::*;

/// SWIRL-185 follow-up: a hand-over to a new session (gaps of 1 to 20 s
/// at several sub-frame phases). The new session's audio cadence falls
/// anywhere against the running audio timeline; before the fix its
/// audio stayed that far off (up to 0.75 frame, 16 ms: the hold's
/// dead band; OBS measured +14 ms), now the new source is shifted onto
/// the timeline's frame grid: its A/V relation is the one of the phone
/// within 2 ms, the shift is at most half an audio frame (its latency
/// changes by that much; `audio`) or 280 ms (`av`, which shifts the
/// first keyframe with the rest), and the timeline stays continuous.
#[test]
fn handover_keeps_the_av_relation() {
    for (grid, gap_us) in [HandoverGrid::Audio, HandoverGrid::Av]
        .into_iter()
        .flat_map(|g| {
            [
                1_000_000u64,
                1_005_000,
                1_011_000,
                1_016_000,
                5_003_000,
                20_013_000,
            ]
            .map(|gap| (g, gap))
        })
    {
        let run = handover_case(HandoverCase {
            grid,
            ..HandoverCase::new(gap_us)
        });
        let (ts, expected, fa, fb) = (run.ts, run.expected, run.fa, run.fb);
        let c = continuity(&ts);
        assert!(
            c.max_audio_gap <= 1_925,
            "{gap_us}: audio gap {}",
            c.max_audio_gap
        );
        let (va, _) = real_pts(&ts, &fa);
        let split = va.last().unwrap().1 + 1;
        let rel = |frames: &[(Frame, u64)], from: u64, epoch: u64| {
            let (v, a) = real_pts_from(&ts, frames, from);
            // From the second frame on: the new session's first
            // keyframe goes out before its first audio frame says
            // where the timeline is.
            (av_relation(&v, &a, epoch, 100_000..u64::MAX), v)
        };
        let (before, _) = rel(&fa, 0, 5 << 40);
        let (after, vb) = rel(&fb, split, 11 << 40);
        assert!(
            before.0.abs() <= AV_TOLERANCE,
            "{gap_us}: before {before:?}"
        );
        assert!(after.1 > 60 && after.2 > 100, "{gap_us}: {after:?}");
        assert!(
            after.0.abs() <= AV_TOLERANCE,
            "{gap_us}: A/V relation after the hand-over {:.2} ms",
            after.0 / 90.0
        );
        let keys: Vec<u64> = c.video.iter().filter(|v| v.1).map(|v| v.0).collect();
        let step = vb[1].1 as i64 - vb[0].1 as i64 - us_to_90k(vb[1].0 - vb[0].0) as i64;
        match grid {
            HandoverGrid::Audio => {
                // The new keyframe at its own time (the span the old
                // test checks), the frames after it shifted by at most
                // half an audio frame (960 ticks at 48 kHz).
                assert!((keys[4] - keys[0]).abs_diff(expected) <= 2, "{gap_us}");
                assert!(step.abs() <= 960, "{gap_us}: shift {step}");
            }
            HandoverGrid::Av => {
                // The whole new source shifted, its first keyframe too.
                let shift = run.alignment.expect("aligned").shift;
                assert!(shift.abs() <= 25_200, "{gap_us}: shift {shift}");
                let span = (keys[4] - keys[0]) as i64;
                assert!(
                    (span - expected as i64 - shift).abs() <= 2,
                    "{gap_us}: {span}, {expected} + {shift} expected"
                );
                assert!(step.abs() <= 2, "{gap_us}: step {step}");
            }
        }
    }
}

/// `SWL_SRT_HANDOVER_GRID=audio` is the behaviour before the `av`
/// alignment, byte for byte: the caller's TS of the hand-over runs of
/// the tests above (gaps of 1, 5 and 20 s and the sub-frame ones) has
/// the length and CRC-32 that main (723b483, before SWIRL-185's video
/// grid) gave for the same runs. So `av` can be switched off without
/// any other change.
#[test]
fn audio_handover_is_the_output_before() {
    let before = [
        (1_000_000u64, 440_860usize, 0x9bc0_962bu32),
        (5_000_000, 518_128, 0x64c1_005c),
        (20_000_000, 811_408, 0xc02c_84e2),
        (1_005_000, 440_860, 0xf980_3dad),
        (1_011_000, 441_048, 0x2406_4c08),
        (1_016_000, 441_612, 0x1a80_2c36),
        (5_003_000, 518_692, 0xce50_d6d6),
        (20_013_000, 811_784, 0x433c_d6d0),
    ];
    for (gap_us, len, crc) in before {
        let run = handover_case(HandoverCase {
            grid: HandoverGrid::Audio,
            ..HandoverCase::new(gap_us)
        });
        assert_eq!(
            (run.ts.len(), crate::ts::crc32_mpeg2(&run.ts)),
            (len, crc),
            "gap {gap_us} us: not the TS of before"
        );
    }
}

/// The old video frame grid of `v` (exact): its phase mod 3000 ticks,
/// checked on every frame.
fn grid_phase(v: &[(u64, u64)]) -> u64 {
    let phase = v[0].1 % 3_000;
    for (_, p) in v {
        let e = (p + 3_000 - phase) % 3_000;
        assert!(e.min(3_000 - e) <= 1, "old frame {p} off its grid by {e}");
    }
    phase
}

/// Signed distance of `p` to the 30 fps grid of `phase`.
fn grid_off(p: u64, phase: u64) -> i64 {
    let e = ((p + 3_000 - phase) % 3_000) as i64;
    if e > 1_500 { e - 3_000 } else { e }
}

/// SWIRL-185 follow-up (`av`): after a hand-over the new session's
/// video lands on the old session's frame grid as well as its audio on
/// the audio timeline (OBS measured the grid shift of the new source as
/// an A/V shift of up to a frame for the rest of the stream). Gaps of
/// 1 to 20 s at random sub-frame phases of the new source and random
/// phases between its audio and video (30 fps, 48 kHz): every audio PTS
/// one AAC frame after the one before (the timeline never breaks, no
/// real audio dropped), every video PTS of the new source within 2 ms
/// of the old grid (later shifts only, the default: 13 of the 25
/// residues) and every skip frame on it, the new source's A/V relation
/// the old one's within 0.05 ms, PTS increasing, the new keyframe one
/// frame (and its grid error) after the last skip frame, a shift of 0
/// to 280 ms, a caller that came during the gap starting at the new
/// keyframe, and up to the new session's first frame the TS of
/// `audio` (no filler lag).
#[test]
fn handover_keeps_the_video_grid() {
    video_grid_runs(0, 182);
}

/// [`handover_keeps_the_video_grid`] with shifts earlier allowed
/// (`SWL_SRT_HANDOVER_EARLY_MS=280`, the filler 280 ms behind while the
/// new source is awaited): within 1 ms of the grid, shifts either way.
#[test]
fn handover_keeps_the_video_grid_with_early_shifts() {
    video_grid_runs(280, 92);
}

/// The runs of [`handover_keeps_the_video_grid`] with shifts earlier up
/// to `early_ms`; `bound`: the largest grid error (ticks).
fn video_grid_runs(early_ms: u64, bound: i64) {
    let mut x = 20_261_125u64;
    let (mut worst_err, mut shifts) = (0i64, Vec::new());
    for gap_s in [1u64, 2, 5, 8, 13, 20] {
        for _ in 0..4 {
            x = x
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            let gap_us = gap_s * 1_000_000 + (x >> 33) % 33_334;
            x = x
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            let case = HandoverCase {
                audio_offset_us: (x >> 33) % 21_334,
                early_ms,
                ..HandoverCase::new(gap_us)
            };
            let run = handover_case(case);
            let label = format!("gap {gap_us} us, early {early_ms} ms");
            let a = run.alignment.expect("aligned");
            assert_eq!(a.kind, crate::ts::AlignKind::AudioAndVideo, "{label}");
            let lo = -(early_ms as i64) * 90;
            assert!(
                (lo..=25_200).contains(&a.shift),
                "{label}: shift {}",
                a.shift
            );
            if early_ms == 0 {
                // No lag: the filler sent what `audio` sends.
                let audio = handover_case(HandoverCase {
                    grid: HandoverGrid::Audio,
                    ..case
                });
                assert_eq!(run.before_new, audio.before_new, "{label}");
                assert!(
                    run.ts[..run.before_new] == audio.ts[..audio.before_new],
                    "{label}: the gap is not the one of audio"
                );
            }
            shifts.push(a.shift);
            let c = continuity(&run.ts);
            assert!(
                c.audio.windows(2).all(|w| w[1] - w[0] == 1_920),
                "{label}: audio off its timeline"
            );
            assert_eq!(run.a.audio_drift_dropped + run.b.audio_drift_dropped, 0);
            assert!(
                c.max_video_gap <= 3_000 + bound as u64,
                "{label}: video gap {}",
                c.max_video_gap
            );
            let (va, aa) = real_pts(&run.ts, &run.fa);
            let phase = grid_phase(&va);
            // Skip frames and the new frames: on the grid.
            let split = va.last().unwrap().1 + 1;
            let (vb, ab) = real_pts_from(&run.ts, &run.fb, split);
            assert!(vb.len() > 60 && ab.len() > 100, "{label}: matched");
            for (pts, _) in c.video.iter().filter(|v| v.0 >= split && v.0 < vb[0].1) {
                assert!(
                    grid_off(*pts, phase).abs() <= 1,
                    "{label}: skip frame {pts}"
                );
            }
            for (_, p) in &vb {
                let e = grid_off(*p, phase);
                assert!(
                    e.abs() <= bound,
                    "{label}: new frame {p} {e} ticks off the grid"
                );
                worst_err = worst_err.max(e.abs());
            }
            // The join: one frame after the last skip frame (on the
            // grid), give or take the keyframe's grid error.
            let i = c.video.iter().position(|v| v.0 == vb[0].1).unwrap();
            assert!(
                c.video[i].1,
                "{label}: the new source starts at its keyframe"
            );
            let d = (c.video[i].0 - c.video[i - 1].0) as i64;
            let e0 = grid_off(vb[0].1, phase);
            assert!((d - 3_000 - e0).abs() <= 2, "{label}: join {d}, error {e0}");
            // The new source's own A/V relation.
            let before = av_relation(&va, &aa, 5 << 40, 100_000..u64::MAX);
            let after = av_relation(&vb, &ab, 11 << 40, 0..u64::MAX);
            assert!(
                (after.0 - before.0).abs() <= 4.5,
                "{label}: A/V relation {:.3} ms before, {:.3} ms after",
                before.0 / 90.0,
                after.0 / 90.0
            );
            // The caller that came during the gap.
            let j = continuity(&run.joined);
            assert_eq!(j.video[0].0, vb[0].1, "{label}: joined at the new keyframe");
        }
    }
    let (min, max) = (shifts.iter().min().unwrap(), shifts.iter().max().unwrap());
    eprintln!(
        "hand-over (av, early {early_ms} ms): worst video grid error {:.2} ms, shifts {:.1} to {:.1} ms",
        worst_err as f64 / 90.0,
        *min as f64 / 90.0,
        *max as f64 / 90.0
    );
}

/// `av` with shifts earlier allowed (280 ms) but little room: the new
/// session registers 60 ms before its first frame, so the filler has
/// sent up to about then and the new source can move at most that far
/// earlier. The candidates left still
/// put it within 1.4 ms of the grid (at 30 fps / 48 kHz: one of the
/// residues 1.33 ms apart), with the timeline as continuous.
#[test]
fn handover_with_little_room_before_it() {
    let mut x = 7u64;
    let (mut worst, mut shifts) = (0i64, Vec::new());
    for gap_s in [1u64, 5] {
        for _ in 0..6 {
            x = x
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            let gap_us = gap_s * 1_000_000 + (x >> 33) % 33_334;
            let run = handover_case(HandoverCase {
                handover_before_us: Some(60_000),
                audio_offset_us: (x >> 40) % 21_334,
                early_ms: 280,
                ..HandoverCase::new(gap_us)
            });
            let label = format!("gap {gap_us} us");
            let a = run.alignment.expect("aligned");
            assert_eq!(a.kind, crate::ts::AlignKind::AudioAndVideo, "{label}");
            // The room: the filler sent up to the hand-over (40 to 60 ms
            // before the first frame), plus the first audio frame's
            // place against the timeline.
            assert!(
                a.shift > -9_000 && a.shift <= 25_200,
                "{label}: {}",
                a.shift
            );
            let c = continuity(&run.ts);
            assert!(c.audio.windows(2).all(|w| w[1] - w[0] == 1_920), "{label}");
            // The new keyframe sits up to its grid error off the slot
            // after the last skip frame.
            assert!(
                c.max_video_gap <= 3_128,
                "{label}: video gap {}",
                c.max_video_gap
            );
            let (va, _) = real_pts(&run.ts, &run.fa);
            let phase = grid_phase(&va);
            let (vb, _) = real_pts_from(&run.ts, &run.fb, va.last().unwrap().1 + 1);
            let e = grid_off(vb[0].1, phase);
            assert!(e.abs() <= 126, "{label}: {e} ticks off the grid");
            worst = worst.max(e.abs());
            shifts.push(a.shift);
        }
    }
    eprintln!(
        "hand-over (av, 40-60 ms of room): worst video grid error {:.2} ms, shifts {:.1} to {:.1} ms",
        worst as f64 / 90.0,
        *shifts.iter().min().unwrap() as f64 / 90.0,
        *shifts.iter().max().unwrap() as f64 / 90.0
    );
}

/// `av`, but the old video has no frame grid (±12 ms of jitter, more
/// than a quarter frame of spread): the new source is aligned to the
/// audio timeline only, by at most half an AAC frame, as with `audio`;
/// the timeline stays continuous and the new source's A/V relation is
/// kept.
#[test]
fn handover_without_an_old_grid_aligns_the_audio_only() {
    for gap_us in [1_011_000u64, 5_003_000] {
        let run = handover_case(HandoverCase {
            jitter_us: 12_000,
            ..HandoverCase::new(gap_us)
        });
        let a = run.alignment.expect("aligned");
        assert_eq!(a.kind, crate::ts::AlignKind::Audio, "{gap_us}");
        assert!(a.shift.abs() <= 960, "{gap_us}: shift {}", a.shift);
        let c = continuity(&run.ts);
        assert!(
            c.max_audio_gap <= 1_925,
            "{gap_us}: audio gap {}",
            c.max_audio_gap
        );
        let (va, _) = real_pts(&run.ts, &run.fa);
        let (vb, ab) = real_pts_from(&run.ts, &run.fb, va.last().unwrap().1 + 1);
        let after = av_relation(&vb, &ab, 11 << 40, 100_000..u64::MAX);
        assert!(after.0.abs() <= AV_TOLERANCE, "{gap_us}: {after:?}");
    }
}
