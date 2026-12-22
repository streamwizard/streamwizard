use super::*;

fn frame(t: FrameType, pts_us: u64, n: u32) -> Frame {
    Frame {
        pts_offset: 0,
        feed_id: 0,
        frame_seq: n,
        capture_ts: pts_us,
        frame_type: t,
        priority: 0,
        data: vec![n as u8; 10],
    }
}

#[test]
fn shifted_never_panics() {
    let now = Instant::now();
    assert_eq!(shifted(now, 1_500), now + Duration::from_micros(1_500));
    assert_eq!(shifted(now, -1_500), now - Duration::from_micros(1_500));
    let _ = shifted(now, i128::MIN / 2);
    let _ = shifted(now, i128::MAX / 2);
}

/// AAC-LC, 48 kHz, stereo.
pub(crate) const LC_48K: AudioSpecificConfig = AudioSpecificConfig {
    object_type: 2,
    sampling_index: 3,
    channel_config: 2,
};
/// 0.75 AAC frame at 48 kHz, µs.
pub(crate) const THREE_QUARTERS_US: i64 = 16_000;

/// PTS (µs, as the demuxer gives them: whole 90 kHz ticks, rounded
/// down) of audio frame `n` at `rate`.
pub(crate) fn audio_pts(n: u64, rate: u64) -> u64 {
    let ticks = (n * 1024 * 90_000 + rate / 2) / rate;
    ticks * 100 / 9
}

/// What the plugin got for one stream.
#[derive(Debug, Default)]
pub(crate) struct Stamping {
    /// Video: (PTS, stamp µs).
    pub(crate) video: Vec<(u64, i64)>,
    /// Real audio frames that went out: (PTS, release time, stamp,
    /// `capture_ts` handed over, capture time handed over), µs.
    pub(crate) audio: Vec<(u64, i64, i64, u64, i64)>,
    /// Every audio stamp in order, silent frames included.
    pub(crate) all_audio: Vec<i64>,
    pub(crate) silent: u64,
    pub(crate) stats: AudioStampStats,
}

impl Stamping {
    /// Largest |audio stamp − release time| of the real frames, µs.
    pub(crate) fn release_error_max(&self) -> i64 {
        self.audio
            .iter()
            .map(|&(_, release, stamp, ..)| (stamp - release).abs())
            .max()
            .unwrap_or(0)
    }

    /// Largest |audio stamp − video stamp at the same PTS|, the video
    /// stamps interpolated, µs.
    pub(crate) fn av_error_max(&self) -> i64 {
        let mut worst = 0i64;
        for &(pts, _, stamp, ..) in &self.audio {
            let i = self.video.partition_point(|v| v.0 <= pts);
            if i == 0 || i == self.video.len() {
                continue;
            }
            let (p0, s0) = self.video[i - 1];
            let (p1, s1) = self.video[i];
            let v = s0 + (s1 - s0) * (pts - p0) as i64 / (p1 - p0) as i64;
            worst = worst.max((stamp - v).abs());
        }
        worst
    }
}

/// 30 fps video and 48 kHz audio with release time = PTS + `offset`
/// (µs, of the PTS: the release clock runs with the media), released in
/// PTS order through [`stamp_audio`]. `restart_at`: PTS at which a video
/// gap restarts the audio timeline.
fn stamp_run(seconds: u64, offset: impl Fn(u64) -> i64, restart_at: Option<u64>) -> Stamping {
    let epoch = Instant::now();
    let base = 10_000_000i64;
    let us = |t: Instant| t.saturating_duration_since(epoch).as_micros() as i64;
    let at = |pts: u64| epoch + Duration::from_micros((base + pts as i64 + offset(pts)) as u64);
    let mut events: Vec<(u64, FrameType)> = Vec::new();
    for i in 0..seconds * 30 {
        events.push((i * 1_000_000 / 30, FrameType::VideoDelta));
    }
    for n in 0..seconds * 48_000 / 1024 {
        events.push((audio_pts(n, 48_000), FrameType::Audio));
    }
    events.sort_by_key(|e| e.0);
    let mut st = AudioStamps::default();
    st.config(&LC_48K.to_bytes());
    let mut r = Stamping::default();
    let mut out = Vec::new();
    let mut restarted = false;
    for (n, (pts, t)) in events.into_iter().enumerate() {
        if let Some(p) = restart_at
            && pts >= p
            && !restarted
        {
            restarted = true;
            st.restart();
        }
        let release = at(pts);
        if t != FrameType::Audio {
            r.video.push((pts, us(release)));
            continue;
        }
        let f = frame(t, pts, n as u32);
        // A capture time 40 ms before the release.
        let captured = Some(CaptureTime {
            at: release - Duration::from_millis(40),
            uncertainty: Duration::ZERO,
        });
        stamp_audio(&mut st, epoch, &f, release, captured, &mut out);
        for (g, stamp, c) in out.drain(..) {
            r.all_audio.push(us(stamp));
            if g.data == f.data {
                r.audio.push((
                    pts,
                    us(release),
                    us(stamp),
                    g.capture_ts,
                    us(c.expect("kept").at),
                ));
            } else {
                assert_eq!(g.data, silence::SILENT_LC_STEREO);
                r.silent += 1;
            }
        }
    }
    r.stats = st.stats();
    r
}

/// The offset slews by `total` µs at 1 ms/s from 5 s on.
fn slewing(total: i64) -> impl Fn(u64) -> i64 {
    move |pts: u64| {
        let t = pts as i64 - 5_000_000;
        let moved = (t / 1000).clamp(0, total.abs());
        200_000 + moved * total.signum()
    }
}

fn check_slew(total: i64) -> Stamping {
    let r = stamp_run(80, slewing(total), None);
    let err = r.av_error_max();
    eprintln!("slew {total} µs: A/V max {err} µs, {:?}", r.stats);
    assert!(r.release_error_max() <= THREE_QUARTERS_US, "{r:?}");
    // + the video stamps' interpolation over a slew kink (≤ 33 µs).
    assert!(err <= THREE_QUARTERS_US + 50, "A/V {err} µs");
    assert_eq!(r.stats.resyncs, 0);
    // Every real frame that went out keeps the video's mapping:
    // `capture_ts` − stamp = PTS − release time, and the capture time
    // moved with the stamp.
    for &(pts, release, stamp, capture_ts, captured) in &r.audio {
        assert_eq!(
            capture_ts as i64 - stamp,
            pts as i64 - release,
            "ts_offset at {pts}"
        );
        assert_eq!(stamp - captured, 40_000, "clock offset at {pts}");
    }
    // Audio is sample-continuous: 1024 samples between stamps.
    for w in r.all_audio.windows(2) {
        let d = w[1] - w[0];
        assert!((21_333..=21_334).contains(&d), "{d}");
    }
    r
}

/// The measured case (2026-11-24, real OBS): the offset slewed +54 ms in
/// 120 s and the plugin's audio fell 66 ms behind its video, as OBS
/// keeps audio sample-continuous. On the timeline it stays within 0.75
/// frame, with whole silent frames inserted.
#[test]
fn audio_stays_within_three_quarters_of_a_frame_while_the_offset_slews_up() {
    let r = check_slew(60_000);
    // 60 ms = 2.8 frames: two or three inserted, none dropped.
    assert!((2..=3).contains(&r.stats.drift_inserted), "{:?}", r.stats);
    assert_eq!(r.silent, r.stats.drift_inserted);
    assert_eq!(r.stats.drift_dropped, 0);
}

#[test]
fn audio_stays_within_three_quarters_of_a_frame_while_the_offset_slews_down() {
    let r = check_slew(-60_000);
    assert!((2..=3).contains(&r.stats.drift_dropped), "{:?}", r.stats);
    assert_eq!((r.stats.drift_inserted, r.silent), (0, 0));
}

#[test]
fn audio_and_video_stamps_are_monotonic_per_stream() {
    for total in [60_000, -60_000] {
        let r = stamp_run(80, slewing(total), Some(40_000_000));
        assert_eq!(r.stats.resyncs, 1, "{:?}", r.stats);
        for w in r.all_audio.windows(2) {
            assert!(w[1] > w[0], "audio {w:?}");
        }
        for w in r.video.windows(2) {
            assert!(w[1].1 >= w[0].1, "video {w:?}");
        }
    }
}

#[test]
fn without_slew_audio_stamps_are_the_release_times() {
    let r = stamp_run(120, |_| 250_000, None);
    assert_eq!(r.stats, AudioStampStats::default());
    assert_eq!(r.silent, 0);
    assert_eq!(r.audio.len() as u64, 120 * 48_000 / 1024);
    for &(pts, release, stamp, capture_ts, _) in &r.audio {
        assert!((stamp - release).abs() <= 1, "{pts}: {stamp} vs {release}");
        assert!(capture_ts.abs_diff(pts) <= 1);
    }
}

/// Re-anchors: a restart (video gap, new start window), more than 2 s
/// off, a new config; and a config without a silent frame.
#[test]
fn the_audio_timeline_restarts() {
    let epoch = Instant::now();
    let mut st = AudioStamps::default();
    let mut out = Vec::new();
    let mut next = |st: &mut AudioStamps, target: u64| -> Vec<u64> {
        let f = frame(FrameType::Audio, target, 0);
        let release = epoch + Duration::from_micros(target);
        stamp_audio(st, epoch, &f, release, None, &mut out);
        out.drain(..)
            .map(|(_, s, _)| s.saturating_duration_since(epoch).as_micros() as u64)
            .collect()
    };
    // No config yet: the frame's own time.
    assert_eq!(next(&mut st, 1_000_000), [1_000_000]);
    st.config(&LC_48K.to_bytes());
    // The first timeline frame anchors it (not a resync).
    assert_eq!(next(&mut st, 1_021_333), [1_021_333]);
    assert_eq!(next(&mut st, 1_042_667), [1_042_666]);
    assert_eq!(st.stats().resyncs, 0);
    // A restart: re-anchored at the next frame's time, however close.
    st.restart();
    assert_eq!(next(&mut st, 1_064_010), [1_064_010]);
    assert_eq!(st.stats().resyncs, 1);
    // More than 2 s off.
    assert_eq!(next(&mut st, 4_000_000), [4_000_000]);
    assert_eq!(st.stats().resyncs, 2);
    // Ahead by more than 0.75 frame: left out.
    assert_eq!(next(&mut st, 4_005_000), Vec::<u64>::new());
    assert_eq!(st.stats().drift_dropped, 1);
    // A new config (44.1 kHz mono): re-anchored.
    let c = AudioSpecificConfig {
        object_type: 2,
        sampling_index: 4,
        channel_config: 1,
    };
    st.config(&c.to_bytes());
    assert_eq!(next(&mut st, 4_030_000), [4_030_000]);
    assert_eq!(st.stats().resyncs, 3);
    // Behind by 1.5 frames: one silent frame, then the frame.
    let frame_44k = 1024 * 1_000_000 / 44_100;
    assert_eq!(
        next(&mut st, 4_030_000 + frame_44k * 5 / 2),
        [4_030_000 + frame_44k, 4_030_000 + frame_44k * 2 + 1]
    );
    assert_eq!(st.stats().drift_inserted, 1);
    // No silent frame for AAC Main: each frame's own time, never
    // backwards; logged once.
    st.config(
        &AudioSpecificConfig {
            object_type: 1,
            ..LC_48K
        }
        .to_bytes(),
    );
    let f = frame(FrameType::Audio, 0, 0);
    let mut own = Vec::new();
    let (place, log) = stamp_audio(
        &mut st,
        epoch,
        &f,
        epoch + Duration::from_micros(4_100_000),
        None,
        &mut own,
    );
    assert_eq!((place, log), (AudioPlace::Own(4_100_000), true));
    let (place, log) = stamp_audio(
        &mut st,
        epoch,
        &f,
        epoch + Duration::from_micros(4_050_000),
        None,
        &mut own,
    );
    assert_eq!((place, log), (AudioPlace::Own(4_100_001), false));
    assert_eq!(own.len(), 2);
    // Back on a timeline: re-anchored, after the last stamp.
    st.config(&LC_48K.to_bytes());
    assert_eq!(next(&mut st, 4_090_000), [4_100_002]);
    assert_eq!(st.stats().resyncs, 4);
}

#[test]
fn fill_stamps_end_one_frame_before_the_next_real_frame() {
    let f = |n: u64| silence::frames_us(n, 48_000);
    // Room for one frame apart: stamped back from the next frame.
    let next = 1_000_000 + f(3) + 500;
    assert_eq!(
        fill_stamps(1_000_000, next, 2, 48_000).collect::<Vec<_>>(),
        [next - f(2), next - f(1)]
    );
    // Exactly one frame apart.
    assert_eq!(
        fill_stamps(0, f(2), 1, 48_000).collect::<Vec<_>>(),
        [f(2) - f(1)]
    );
    // Less room on the release clock: evenly spaced.
    assert_eq!(
        fill_stamps(0, 40_000, 2, 48_000).collect::<Vec<_>>(),
        [13_333, 26_666]
    );
    // After a jump back (a new clock): back from the next frame.
    assert_eq!(
        fill_stamps(10_000_000, 1_000_000, 1, 48_000).collect::<Vec<_>>(),
        [1_000_000 - f(1)]
    );
    assert_eq!(fill_stamps(0, 5, 0, 48_000).count(), 0);
}

/// `release` (SWIRL-175): each real frame at its release time, nothing
/// left out or inserted for drift, holes by capture time filled back
/// from the next frame, strictly increasing.
#[test]
fn release_stamps_keep_the_release_time_and_fill_holes_backwards() {
    let epoch = Instant::now();
    let mut st = AudioStamps::release();
    let mut out = Vec::new();
    let mut next = |st: &mut AudioStamps, target: u64, capture: u64| -> Vec<(u64, bool)> {
        let f = frame(FrameType::Audio, capture, 0);
        let release = epoch + Duration::from_micros(target);
        stamp_audio(st, epoch, &f, release, None, &mut out);
        out.drain(..)
            .map(|(g, s, _)| {
                let us = s.saturating_duration_since(epoch).as_micros() as u64;
                (us, g.data == f.data)
            })
            .collect()
    };
    let frame_us = silence::frames_us(1, 48_000);
    // No config yet: its own time.
    assert_eq!(next(&mut st, 1_000_000, 0), [(1_000_000, true)]);
    st.config(&LC_48K.to_bytes());
    assert_eq!(next(&mut st, 1_021_333, 21_333), [(1_021_333, true)]);
    // 0.75 frame early or late: still its own release time.
    assert_eq!(next(&mut st, 1_026_667, 42_667), [(1_026_667, true)]);
    assert_eq!(next(&mut st, 1_080_000, 64_000), [(1_080_000, true)]);
    // One frame lost (by capture time): a silent frame one frame
    // before the next.
    assert_eq!(
        next(&mut st, 1_123_000, 106_667),
        [(1_123_000 - frame_us, false), (1_123_000, true)]
    );
    assert_eq!(st.stats().silence_frames, 1);
    // A release clock that stood still over a hole: still increasing.
    assert_eq!(
        next(&mut st, 1_123_000, 149_333),
        [(1_123_001, false), (1_123_002, true)]
    );
    // A hole over 2 s: not filled, its own release time.
    assert_eq!(next(&mut st, 4_000_000, 3_000_000), [(4_000_000, true)]);
    // A new config: no hole across it.
    st.config(
        &AudioSpecificConfig {
            sampling_index: 4,
            ..LC_48K
        }
        .to_bytes(),
    );
    assert_eq!(next(&mut st, 4_100_000, 3_100_000), [(4_100_000, true)]);
    assert_eq!(
        st.stats(),
        AudioStampStats {
            silence_frames: 2,
            gaps_unfilled: 1,
            ..AudioStampStats::default()
        }
    );
}
