use super::*;

/// What the release-mode checks need from the muxed output.
#[derive(Default)]
struct Timeline {
    /// Video: (capture, release, PTS).
    video: Vec<(u64, u64, u64)>,
    /// Real audio frames: (capture, PTS).
    audio: Vec<(u64, u64)>,
    /// Every audio PES (real and silent), in order.
    audio_pts: Vec<u64>,
    pcrs: Vec<u64>,
    /// The largest PCR minus the PTS of a PES after it (negative: the
    /// PCR stays behind every PTS).
    pcr_lead: i64,
}

enum Scanned {
    Pcr(u64),
    /// (PID, PTS) of a PES start.
    Pes(u16, u64),
}

/// PCRs and PES PTS of whole packets, in order.
fn scan(ts: &[u8], mut on: impl FnMut(Scanned)) {
    for p in ts.chunks(TS_PACKET_LEN) {
        let pid = (u16::from(p[1] & 0x1f) << 8) | u16::from(p[2]);
        let pusi = p[1] & 0x40 != 0;
        let afc = (p[3] >> 4) & 3;
        let mut pos = 4;
        if afc & 2 != 0 {
            let len = usize::from(p[4]);
            if len > 0 && p[5] & 0x10 != 0 {
                let b = &p[6..12];
                on(Scanned::Pcr(
                    u64::from(b[0]) << 25
                        | u64::from(b[1]) << 17
                        | u64::from(b[2]) << 9
                        | u64::from(b[3]) << 1
                        | u64::from(b[4] >> 7),
                ));
            }
            pos = 5 + len;
        }
        if afc & 1 != 0 && pusi && (pid == PID_VIDEO || pid == PID_AUDIO) {
            let h = &p[pos..];
            assert_eq!(h[..3], [0, 0, 1]);
            let t = &h[9..14];
            let pts = (u64::from(t[0] >> 1) & 7) << 30
                | u64::from(t[1]) << 22
                | u64::from(t[2] >> 1) << 15
                | u64::from(t[3]) << 7
                | u64::from(t[4] >> 1);
            on(Scanned::Pes(pid, pts));
        }
    }
}

fn run_release(m: &mut TsMuxer, frames: &[Released]) -> Timeline {
    let mut tl = Timeline {
        pcr_lead: i64::MIN,
        ..Timeline::default()
    };
    let mut last_pcr = 0;
    for r in frames {
        let f = &r.frame;
        let Some(x) = m.push_at(f, Some(r.release_us)) else {
            continue;
        };
        let mut real_audio = None;
        scan(x.bytes, |ev| match ev {
            Scanned::Pcr(pcr) => {
                tl.pcrs.push(pcr);
                last_pcr = pcr;
            }
            Scanned::Pes(pid, pts) => {
                tl.pcr_lead = tl.pcr_lead.max(last_pcr as i64 - pts as i64);
                if pid == PID_VIDEO {
                    tl.video.push((f.capture_ts, r.release_us, pts));
                } else {
                    tl.audio_pts.push(pts);
                    real_audio = Some(pts); // the real frame comes last
                }
            }
        });
        if let (FrameType::Audio, Some(pts)) = (f.frame_type, real_audio) {
            tl.audio.push((f.capture_ts, pts));
        }
    }
    tl
}

/// Least-squares slope of `y` over `x`.
fn slope(points: &[(f64, f64)]) -> f64 {
    let n = points.len() as f64;
    let (mx, my) = points
        .iter()
        .fold((0.0, 0.0), |(a, b), (x, y)| (a + x / n, b + y / n));
    let (num, den) = points.iter().fold((0.0, 0.0), |(a, b), (x, y)| {
        (a + (x - mx) * (y - my), b + (x - mx) * (x - mx))
    });
    num / den
}

/// Largest |audio PTS − the video timeline at the audio frame's capture
/// time| in ticks: co-captured frames have the same correction, so this
/// is the A/V offset a player shows.
fn av_offset_max(tl: &Timeline) -> i64 {
    let mut k = 0;
    let mut worst = 0i64;
    for &(capture, pts) in &tl.audio {
        while k + 1 < tl.video.len() && tl.video[k + 1].0 <= capture {
            k += 1;
        }
        let (vc, _, vpts) = tl.video[k];
        let d = capture.wrapping_sub(vc) as i64;
        let at = vpts as i64 + (d as f64 * 0.09).round() as i64;
        worst = worst.max((pts as i64 - at).abs());
    }
    worst
}

/// Checks shared by the release-mode runs; returns the A/V offset
/// bound and the video offset against the release time (ms, min/max).
fn check_release_timeline(tl: &Timeline, label: &str) -> (i64, f64, f64) {
    assert!(!tl.video.is_empty() && !tl.audio.is_empty(), "{label}");
    // Both streams strictly increase; audio is sample-continuous (one
    // AAC frame, 1920 ticks, per step).
    assert!(tl.video.windows(2).all(|w| w[1].2 > w[0].2), "{label}");
    for (i, w) in tl.audio_pts.windows(2).enumerate() {
        assert_eq!(w[1] - w[0], 1920, "{label}: audio step {i}");
    }
    // PCR: never decreasing, at most 40 ms apart, behind every PTS.
    for w in tl.pcrs.windows(2) {
        assert!(w[1] >= w[0], "{label}: PCR decreases");
        assert!(
            w[1] - w[0] <= PCR_MAX_INTERVAL,
            "{label}: PCR gap {} ticks",
            w[1] - w[0]
        );
    }
    assert!(tl.pcr_lead < 0, "{label}: PCR ahead of a PTS");
    // 0.75 frame = 1440 ticks (16 ms), plus the rounding of the
    // measurement (µs to ticks, twice).
    let av = av_offset_max(tl);
    assert!(av <= 1442, "{label}: A/V offset {av} ticks (16 ms = 1440)");
    let (_, r0, p0) = tl.video[0];
    let (mut lo, mut hi) = (f64::MAX, f64::MIN);
    for &(_, r, p) in &tl.video {
        let off = (p - p0) as f64 / 90.0 - (r - r0) as f64 / 1000.0;
        lo = lo.min(off);
        hi = hi.max(off);
    }
    (av, lo, hi)
}

/// The playout clock's warm-up: the target jumps 20 ms down, then 40 ms
/// up (20 ms above the start), early on.
fn warmup(t: f64) -> i64 {
    if t < 0.3 {
        0
    } else if t < 0.6 {
        -20_000
    } else {
        20_000
    }
}

/// 2 h at +100 and -100 ppm (simulated time): video PTS run at the
/// release clock's rate (slope 1 ± 1 ppm) with a bounded offset after
/// the warm-up steps; audio stays sample-continuous and within 16 ms of
/// the video timeline; one AAC frame is left out (fast phone) or
/// inserted (slow phone) per 21.3 ms of drift, 720 ms over 2 h.
#[test]
fn release_clock_follows_the_ingest_for_two_hours_of_drift() {
    const SECONDS: u64 = 7200;
    for ppm in [100.0, -100.0] {
        let frames = simulated(SECONDS, ppm, warmup);
        let mut m = TsMuxer::with_timestamps(0, TimestampMode::Release);
        let tl = run_release(&mut m, &frames);
        let label = format!("{ppm} ppm");
        let (av, lo, hi) = check_release_timeline(&tl, &label);
        // After the warm-up steps are absorbed (40 ms at 1000 ppm), the
        // video PTS are the release times exactly.
        let settled: Vec<_> = tl
            .video
            .iter()
            .filter(|v| v.1 - RELEASE0_US > 60_000_000)
            .map(|&(_, r, p)| (r as f64 / 1e6, p as f64 / 90_000.0))
            .collect();
        let k = slope(&settled);
        let (_, r0, p0) = tl.video[0];
        let off_end = {
            let &(_, r, p) = tl.video.last().unwrap();
            (p - p0) as f64 / 90.0 - (r - r0) as f64 / 1000.0
        };
        let s = m.stats();
        eprintln!(
            "{label}: slope {:+.3} ppm, video - release offset {lo:.2}..{hi:.2} ms (end \
             {off_end:.2}), A/V max {av} ticks, dropped {}, inserted {}, resyncs {}",
            (k - 1.0) * 1e6,
            s.audio_drift_dropped,
            s.audio_drift_inserted,
            s.audio_resyncs
        );
        assert!((k - 1.0).abs() <= 1e-6, "{label}: slope {k}");
        // Off the release times by at most the warm-up steps while the
        // correction slews; back on them to a tick (11 µs) after.
        assert!(lo >= -20.5 && hi <= 20.5, "{label}: {lo}..{hi}");
        assert!(off_end.abs() <= 0.012, "{label}: {off_end}");
        // 720 ms of drift = 33.75 frames; the warm-up's net +20 ms
        // (release 20 ms later) is about one frame inserted on top:
        // 700 ms = 32.8 frames dropped net (fast phone), 740 ms = 34.7
        // inserted net (slow phone).
        let (expected, net) = if ppm > 0.0 {
            (
                33,
                s.audio_drift_dropped as i64 - s.audio_drift_inserted as i64,
            )
        } else {
            (
                35,
                s.audio_drift_inserted as i64 - s.audio_drift_dropped as i64,
            )
        };
        assert!((net - expected).abs() <= 1, "{label}: {s:?}");
        assert_eq!(s.audio_resyncs, 0, "{label}");
        assert_eq!(s.audio_silence_frames, 0, "{label}: no holes");
        assert_eq!(s.audio_frames, tl.audio.len() as u64, "{label}");
        assert_eq!(
            tl.audio_pts.len() as u64,
            s.audio_frames + s.audio_drift_inserted,
            "{label}"
        );
    }
}

/// 0 ppm and no warm-up: nothing is dropped or inserted, audio sits
/// exactly on the video timeline, video PTS are the release times.
#[test]
fn release_clock_without_drift_changes_nothing() {
    let frames = simulated(120, 0.0, |_| 0);
    let mut m = TsMuxer::with_timestamps(0, TimestampMode::Release);
    let tl = run_release(&mut m, &frames);
    let (av, lo, hi) = check_release_timeline(&tl, "0 ppm");
    assert!(av <= 1, "A/V {av} ticks");
    assert!(lo >= -0.012 && hi <= 0.012, "{lo}..{hi}");
    let s = m.stats();
    assert_eq!(
        (
            s.audio_drift_dropped,
            s.audio_drift_inserted,
            s.audio_resyncs
        ),
        (0, 0, 0)
    );
    assert_eq!(s.audio_frames, 120 * 48_000 / 1024);
    assert_eq!(tl.video[0].2, PTS_OFFSET);
}

/// `capture` mode ignores release times: the output is the old muxer's
/// byte for byte.
#[test]
fn capture_mode_is_the_old_output() {
    let frames = simulated(20, 100.0, warmup);
    let mut old = TsMuxer::new(0);
    let mut capture = TsMuxer::with_timestamps(0, TimestampMode::Capture);
    let (mut a, mut b) = (Vec::new(), Vec::new());
    for r in &frames {
        if let Some(x) = old.push(&r.frame) {
            a.extend_from_slice(x.bytes);
        }
        if let Some(x) = capture.push_at(&r.frame, Some(r.release_us)) {
            b.extend_from_slice(x.bytes);
        }
    }
    assert!(!a.is_empty() && a == b);
    assert_eq!(old.stats(), capture.stats());
    // And at +100 ppm its video PTS run 100 ppm fast against the
    // release times: what OBS's Media Source fell behind on.
    let tl = run_release(&mut TsMuxer::new(0), &frames);
    let points: Vec<_> = tl
        .video
        .iter()
        .map(|&(_, r, p)| (r as f64 / 1e6, p as f64 / 90_000.0))
        .filter(|(r, _)| *r > (RELEASE0_US + 1_000_000) as f64 / 1e6)
        .collect();
    let k = slope(&points);
    assert!(((k - 1.0) * 1e6 - 100.0).abs() < 2.0, "{k}");
}

/// The correction: the first release time is taken as it is, a step
/// afterwards moves it at 1000 ppm of capture time, `None` keeps it;
/// nothing is muxed before the first release time.
#[test]
fn correction_takes_the_first_value_and_slews_after() {
    let mut m = TsMuxer::with_timestamps(0, TimestampMode::Release);
    m.push(&frame(FrameType::VideoConfig, 0, SPS_PPS));
    let key = frame(FrameType::VideoKey, PHONE_EPOCH_US, &idr(10));
    assert!(m.push_at(&key, None).is_none(), "no release time yet");
    assert_eq!(m.stats().video_skipped, 1);
    let target = 5_000_000i64 - PHONE_EPOCH_US as i64;
    assert!(m.push_at(&key, Some(5_000_000)).is_some());
    assert_eq!(m.corr, Some(target));
    // The target jumps 100 ms up: 10 s of capture time later the
    // correction has moved 10 ms.
    let mut pts = Vec::new();
    for k in 1..=300u64 {
        let t = PHONE_EPOCH_US + k * 33_333;
        let ft = if k % 30 == 0 {
            FrameType::VideoKey
        } else {
            FrameType::VideoDelta
        };
        let data = if ft == FrameType::VideoKey {
            idr(10)
        } else {
            p_frame(10)
        };
        let release = (k % 2 == 0).then(|| 5_000_000 + k * 33_333 + 100_000);
        let x = m.push_at(&frame(ft, t, &data), release).unwrap();
        let d = demux(x.bytes).unwrap();
        pts.push(d.stream_pes(PID_VIDEO).next().unwrap().pts.unwrap());
    }
    let moved = m.corr.unwrap() - target;
    assert!((9_900..=10_000).contains(&moved), "{moved}");
    // No jump: every step is one frame (33.333 ms, 2999.97 ticks) plus
    // at most the slew of one frame (33 µs = 3 ticks, twice that after
    // a `None`).
    for w in pts.windows(2) {
        assert!((2999..=3006).contains(&(w[1] - w[0])), "{w:?}");
    }
}

/// SWIRL-331: a remuxed SRT input's release offset slews down at 1 ms/s
/// (here 60 ms from 10 s on, as after an ffmpeg sender's start burst) and
/// the muxer follows it: video DTS still increase strictly, 0.1 % closer
/// than 1/30 s. A tool that re-stamps them in a 1/30 s time base (`ffmpeg
/// -f null`) puts two in one slot once per 1000 frames and reports "non
/// monotonically increasing dts": once per frame interval of slew.
#[test]
fn slew_down_keeps_video_dts_increasing() {
    let frames = simulated(80, 0.0, |t| (-(t - 10.0).clamp(0.0, 60.0) * 1000.0) as i64);
    let mut m = TsMuxer::with_timestamps(0, TimestampMode::Release);
    let pts: Vec<u64> = run_release(&mut m, &frames)
        .video
        .iter()
        .map(|v| v.2)
        .collect();
    assert!(
        pts.windows(2)
            .all(|w| (2996..=3000).contains(&(w[1] - w[0]))),
        "video steps"
    );
    let slot = |p: u64| (p - pts[0] + 1500) / 3000;
    let shared: Vec<usize> = (1..pts.len())
        .filter(|&i| slot(pts[i]) == slot(pts[i - 1]))
        .collect();
    // 60 ms = 1.8 frame intervals: the half-slot phase is crossed twice.
    assert_eq!(shared.len(), 2, "{shared:?}");
    assert!(
        (999..=1001).contains(&(shared[1] - shared[0])),
        "{shared:?}"
    );
}

/// Release mode keeps the hole filling: the same holes as
/// [`audio_holes_are_filled_with_silence`] give the same continuous
/// timeline and counts, a 3 s hole re-anchors the audio, and an audio
/// clock running ahead of the release clock across a hole puts one
/// silent frame fewer in it.
#[test]
fn release_mode_fills_holes_and_resyncs_after_long_ones() {
    let offset = |f: &Frame| Some(f.capture_ts.wrapping_sub(5_000_000_000) + 2_000_000);
    let frames = stream(3, 5_000_000_000);
    let lost = |i: usize| i == 10 || (40..45).contains(&i) || i == 100 || i == 101;
    let mut m = TsMuxer::with_timestamps(0, TimestampMode::Release);
    let mut ts = Vec::new();
    for f in drop_audio(&frames, lost) {
        if let Some(x) = m.push_at(&f, offset(&f)) {
            ts.extend_from_slice(x.bytes);
        }
    }
    let audio = audio_units(&demux(&ts).unwrap());
    assert_eq!(audio.len(), 140);
    assert!(audio.windows(2).all(|w| w[1].0 - w[0].0 == 1920));
    let s = m.stats();
    assert_eq!((s.audio_frames, s.audio_silence_frames), (132, 8));
    assert_eq!((s.audio_drift_dropped, s.audio_drift_inserted), (0, 0));

    // A 3 s hole: not filled, the audio starts again at its release
    // time.
    let frames = stream(6, 5_000_000_000);
    let hole = |i: usize| (40..181).contains(&i);
    let mut m = TsMuxer::with_timestamps(0, TimestampMode::Release);
    let mut ts = Vec::new();
    for f in drop_audio(&frames, hole) {
        if let Some(x) = m.push_at(&f, offset(&f)) {
            ts.extend_from_slice(x.bytes);
        }
    }
    let audio = audio_units(&demux(&ts).unwrap());
    assert_eq!(audio.len(), 281 - 141);
    assert_eq!(audio[40].0 - audio[39].0, 142 * 1920);
    let s = m.stats();
    assert_eq!(
        (
            s.audio_silence_frames,
            s.audio_gaps_unfilled,
            s.audio_resyncs
        ),
        (0, 1, 1)
    );

    // Audio captured 0.5 % fast against video and the release clock
    // (its frames 21.23 ms apart by capture time): the counter runs
    // ahead and a frame is left out every ~4 s.
    let run = |hole: &[u64]| {
        let mut m = TsMuxer::with_timestamps(0, TimestampMode::Release);
        m.push(&frame(FrameType::VideoConfig, 0, SPS_PPS));
        m.push(&frame(FrameType::AudioConfig, 0, ASC));
        let rel = |t: u64| Some(t + 1_000_000);
        m.push_at(&frame(FrameType::VideoKey, 0, &idr(10)), rel(0))
            .unwrap();
        let (mut real, mut dropped, mut out_pts) = (0u64, Vec::new(), Vec::new());
        for i in 0..1000u64 {
            if hole.contains(&i) {
                continue;
            }
            let t = i * 21_333 * 995 / 1000;
            real += 1;
            let Some(x) = m.push_at(&frame(FrameType::Audio, t, &[0x21; 8]), rel(t)) else {
                dropped.push(i);
                continue;
            };
            let d = demux(x.bytes).unwrap();
            let p: Vec<u64> = d.stream_pes(PID_AUDIO).map(|p| p.pts.unwrap()).collect();
            // The real frame is within 0.75 frame of its release time.
            let target = PTS_OFFSET + us_to_90k(t);
            let last = *p.last().unwrap();
            assert!(
                last.abs_diff(target) <= 1440,
                "frame {i}: {last} vs {target}"
            );
            out_pts.extend(p);
        }
        assert!(out_pts.windows(2).all(|w| w[1] - w[0] == 1920));
        let s = m.stats();
        assert_eq!(s.audio_drift_inserted, 0);
        assert_eq!(
            s.audio_silence_frames + s.audio_frames,
            out_pts.len() as u64
        );
        (s, dropped, out_pts.len() as u64, real)
    };
    // 1000 frames 0.5 % short: about 5 frames of drift.
    let (s, dropped, out, real) = run(&[]);
    assert!((4..=6).contains(&s.audio_drift_dropped), "{s:?}");
    assert_eq!(dropped.len() as u64, s.audio_drift_dropped);
    assert_eq!(out, real - s.audio_drift_dropped);
    // A hole of 3 right before the second drop: the fill alone would
    // put the counter too far ahead, so 2 silent frames go in and the
    // real frame stays.
    let d = dropped[1];
    let (s, dropped2, out, real) = run(&[d - 3, d - 2, d - 1]);
    assert!(!dropped2.contains(&d), "frame {d} is muxed");
    assert_eq!(s.audio_silence_frames, 2, "{s:?}");
    assert_eq!(dropped2.len() as u64 + 1, s.audio_drift_dropped);
    assert_eq!(out, real + 2 - dropped2.len() as u64);
}

/// A config without a silent frame: audio PTS are the release-clock
/// times frame by frame, no drift correction.
#[test]
fn release_mode_without_silent_frames_follows_the_release_time() {
    let asc_51 = AudioSpecificConfig {
        object_type: 2,
        sampling_index: 3,
        channel_config: 6,
    }
    .to_bytes();
    let mut m = TsMuxer::with_timestamps(0, TimestampMode::Release);
    m.push(&frame(FrameType::VideoConfig, 0, SPS_PPS));
    m.push(&frame(FrameType::AudioConfig, 0, &asc_51));
    m.push_at(&frame(FrameType::VideoKey, 0, &idr(10)), Some(7_000))
        .unwrap();
    // Audio 1 % fast: no frame is dropped, PTS follow capture + corr.
    for i in 0..200u64 {
        let t = i * 21_333 * 99 / 100;
        let a = m
            .push_at(&frame(FrameType::Audio, t, &[1; 10]), Some(t + 7_000))
            .unwrap();
        let d = demux(a.bytes).unwrap();
        let pts = d.stream_pes(PID_AUDIO).last().unwrap().pts.unwrap();
        assert_eq!(pts, PTS_OFFSET + us_to_90k(t), "frame {i}");
    }
    let s = m.stats();
    assert_eq!(s.audio_frames, 200);
    assert_eq!(
        (
            s.audio_drift_dropped,
            s.audio_drift_inserted,
            s.audio_silence_frames
        ),
        (0, 0, 0)
    );
}
