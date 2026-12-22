use super::*;

// ----- the 33-bit wrap (SWIRL-187) -----

const WRAP: u64 = 1 << 33;
/// Ticks from the first keyframe's PTS to the wrap.
const WRAP_TICKS: u64 = WRAP - PTS_OFFSET;
/// Clock time after the first keyframe at which the PTS wrap, to a
/// tick: 95,442.3 s (26 h 30 min).
const WRAP_US: u64 = (WRAP_TICKS * 100).div_ceil(9);
/// First audio frame (index on the 48 kHz grid, first keyframe at 0)
/// with a PTS at or after the wrap.
const WRAP_AUDIO: u64 = WRAP_TICKS.div_ceil(1920);

/// `a - b` of two 33-bit timestamps, the short way round.
fn mod_diff(a: u64, b: u64) -> i64 {
    let d = a.wrapping_sub(b) & TIMESTAMP_MASK;
    if d >= WRAP / 2 {
        d as i64 - WRAP as i64
    } else {
        d as i64
    }
}

/// Unwraps 33-bit timestamps read in order: each one is the last plus
/// [`mod_diff`].
#[derive(Default)]
struct Unwrap(Option<u64>);

impl Unwrap {
    fn next(&mut self, raw: u64) -> u64 {
        assert!(raw <= TIMESTAMP_MASK);
        let v = match self.0 {
            None => raw,
            Some(last) => last.wrapping_add_signed(mod_diff(raw, last & TIMESTAMP_MASK)),
        };
        self.0 = Some(v);
        v
    }
}

/// A session that reaches the wrap quickly: a keyframe (with configs)
/// every 600 s from the start, then 30 fps video and 48 kHz AAC
/// ([`simulated_frames`]) from `dense_s` before the wrap to `dense_s`
/// after it, without the audio frames `lost` selects. The wrap is at
/// [`WRAP_US`] of the mode's clock: in `release` mode that is real
/// (release) time, later on a phone clock running `ppm` fast. Returns
/// the frames and the capture time (after the first keyframe) where
/// the dense stretch starts.
fn across_the_wrap(
    mode: TimestampMode,
    ppm: f64,
    dense_s: u64,
    lost: impl Fn(u64) -> bool,
) -> (Vec<Released>, u64) {
    let wrap_capture = match mode {
        TimestampMode::Capture => WRAP_US,
        TimestampMode::Release => (WRAP_US as f64 * (1.0 + ppm * 1e-6)).round() as u64,
    };
    let from = wrap_capture - dense_s * 1_000_000;
    let to = wrap_capture + dense_s * 1_000_000;
    // Starts on a keyframe, audio not before it.
    let first_video = from * 30 / 1_000_000 / 30 * 30;
    let from = first_video * 1_000_000 / 30;
    let first_audio = (from * 48_000).div_ceil(1024 * 1_000_000);
    let video = (0..first_video)
        .step_by(30 * 600)
        .chain(first_video..to * 30 / 1_000_000);
    let audio = (first_audio..to * 48_000 / 1024 / 1_000_000).filter(|&j| !lost(j));
    (simulated_frames(video, audio, ppm, |_| 0), from)
}

/// The muxed output of a run.
struct WrapRun {
    d: demux::Demuxed,
    /// First packet of the dense stretch.
    dense_packet: usize,
    /// (capture, release) of every muxed video and real audio frame.
    video: Vec<(u64, u64)>,
    audio: Vec<(u64, u64)>,
    /// [`Muxed::silence_frames`] of the frames that had any.
    silence: Vec<u32>,
}

fn mux_wrap(m: &mut TsMuxer, frames: &[Released], dense_from: u64) -> WrapRun {
    let mut out = Vec::new();
    let mut dense_packet = None;
    let (mut video, mut audio, mut silence) = (Vec::new(), Vec::new(), Vec::new());
    for r in frames {
        let f = &r.frame;
        if dense_packet.is_none() && f.capture_ts.wrapping_sub(PHONE_EPOCH_US) >= dense_from {
            dense_packet = Some(out.len() / TS_PACKET_LEN);
        }
        let Some(x) = m.push_at(f, Some(r.release_us)) else {
            continue;
        };
        out.extend_from_slice(x.bytes);
        if x.silence_frames > 0 {
            silence.push(x.silence_frames);
        }
        match f.frame_type {
            FrameType::VideoKey | FrameType::VideoDelta => video.push((f.capture_ts, r.release_us)),
            FrameType::Audio => audio.push((f.capture_ts, r.release_us)),
            _ => {}
        }
    }
    WrapRun {
        d: demux(&out).unwrap(),
        dense_packet: dense_packet.unwrap(),
        video,
        audio,
        silence,
    }
}

/// The expected (unwrapped) PTS of a frame: its clock time after the
/// first keyframe's, in ticks, plus the offset.
fn expected_pts(mode: TimestampMode, first: (u64, u64), at: (u64, u64)) -> u64 {
    let d = match mode {
        TimestampMode::Capture => at.0.wrapping_sub(first.0),
        TimestampMode::Release => at.1 - first.1,
    };
    PTS_OFFSET + us_to_90k(d)
}

/// Checks the TS of a run across the wrap from its packets, modulo
/// 2^33: PTS advance and are the frames' clock times, PCR ≤ PTS and
/// PCR keeps advancing at most 40 ms apart, PAT/PMT before keyframes
/// and at most 100 ms of media apart, on both sides of the wrap.
fn check_wrap(w: &WrapRun, mode: TimestampMode, label: &str) {
    let d = &w.d;
    assert_eq!(d.cc_errors, 0, "{label}");
    let mut uw = Unwrap::default();
    let pts: Vec<u64> = d.pes.iter().map(|p| uw.next(p.pts.unwrap())).collect();
    let mut uw = Unwrap::default();
    let pcrs: Vec<(usize, u64, u64)> = d
        .pcrs
        .iter()
        .map(|&(i, raw)| (i, raw, uw.next(raw)))
        .collect();
    let dense = |pes: &demux::Pes| pes.first_packet >= w.dense_packet;

    // The wrap is crossed: on the wire the PTS start again near 0.
    let last = *pts.last().unwrap();
    assert!(
        pts.iter().any(|&p| p < WRAP - CLOCK_HZ) && last > WRAP + CLOCK_HZ,
        "{label}: {last}"
    );
    assert!(d.pes.iter().any(|p| p.pts.unwrap() < CLOCK_HZ), "{label}");
    assert!(pcrs.last().unwrap().2 > WRAP, "{label}: PCR wrapped");

    // Video: every PTS is the frame's clock time, every step in the
    // dense stretch one frame (modulo 2^33).
    let video: Vec<(&demux::Pes, u64)> = d
        .pes
        .iter()
        .zip(pts.iter().copied())
        .filter(|(p, _)| p.pid == PID_VIDEO)
        .collect();
    assert_eq!(video.len(), w.video.len(), "{label}");
    for (k, &(p, u)) in video.iter().enumerate() {
        let want = expected_pts(mode, w.video[0], w.video[k]);
        assert!(u.abs_diff(want) <= 1, "{label}: video {k}: {u} vs {want}");
        if mode == TimestampMode::Capture {
            assert_eq!(u, want, "{label}: video {k}");
        }
        if k > 0 && dense(video[k - 1].0) {
            let step = mod_diff(p.pts.unwrap(), video[k - 1].0.pts.unwrap());
            assert!((2999..=3001).contains(&step), "{label}: video step {step}");
        }
    }
    // Audio: capture mode on the capture times; release mode
    // sample-continuous, within 0.75 frame of the release clock.
    let audio: Vec<(&demux::Pes, u64)> = d
        .pes
        .iter()
        .zip(pts.iter().copied())
        .filter(|(p, _)| p.pid == PID_AUDIO)
        .collect();
    assert_eq!(audio.len(), w.audio.len(), "{label}");
    for (k, &(p, u)) in audio.iter().enumerate() {
        let want = expected_pts(mode, w.video[0], w.audio[k]);
        match mode {
            TimestampMode::Capture => assert_eq!(u, want, "{label}: audio {k}"),
            TimestampMode::Release => {
                assert!(
                    u.abs_diff(want) <= 1442,
                    "{label}: audio {k}: {u} vs {want}"
                );
                if k > 0 {
                    let step = mod_diff(p.pts.unwrap(), audio[k - 1].0.pts.unwrap());
                    assert_eq!(step, 1920, "{label}: audio step {k}");
                }
            }
        }
    }

    // PCR: advancing, at most 40 ms apart in the dense stretch, behind
    // the PTS of every PES after it (modulo 2^33).
    assert!(pcrs.windows(2).all(|p| p[1].2 >= p[0].2), "{label}");
    for p in pcrs.windows(2).filter(|p| p[0].0 >= w.dense_packet) {
        let gap = mod_diff(p[1].1, p[0].1);
        assert!(
            (0..=PCR_MAX_INTERVAL as i64).contains(&gap),
            "{label}: PCR gap {gap}"
        );
    }
    let mut k = 0;
    for (pes, &u) in d.pes.iter().zip(&pts) {
        while k + 1 < pcrs.len() && pcrs[k + 1].0 <= pes.first_packet {
            k += 1;
        }
        let (_, raw, unwrapped) = pcrs[k];
        let lead = mod_diff(pes.pts.unwrap(), raw);
        assert!(
            lead > 0 && lead < 2 * PCR_DELAY as i64,
            "{label}: PTS - PCR {lead}"
        );
        assert!(unwrapped < u, "{label}");
    }

    // PSI: PAT and PMT right before every keyframe; a PES is never
    // 100 ms of media or more after the last PSI (the PTS of the PES
    // that came with it).
    for (p, _) in &video {
        if p.random_access {
            assert!(d.pat_packets.contains(&(p.first_packet - 2)), "{label}");
        }
    }
    let mut psi = Vec::new(); // (PAT packet, PTS it came with)
    let mut next = 0;
    for &a in &d.pat_packets {
        while d.pes[next].first_packet < a {
            next += 1;
        }
        psi.push((a, pts[next]));
    }
    let mut k = 0;
    for (pes, &u) in d.pes.iter().zip(&pts) {
        while k + 1 < psi.len() && psi[k + 1].0 < pes.first_packet {
            k += 1;
        }
        assert!(
            u < psi[k].1 + PSI_INTERVAL,
            "{label}: PSI {} vs {u}",
            psi[k].1
        );
    }
    for s in psi.windows(2).filter(|s| s[0].0 >= w.dense_packet) {
        // Signed: in release mode audio may run up to 0.75 frame ahead
        // of the keyframe that brings the next PSI.
        let gap = s[1].1 as i64 - s[0].1 as i64;
        assert!(
            gap <= (PSI_INTERVAL + 3001) as i64,
            "{label}: PSI interval {gap}"
        );
    }
    let after = psi.iter().filter(|s| s.1 >= WRAP).count() as u64;
    assert!(
        after * (PSI_INTERVAL + 3001) >= last - WRAP,
        "{label}: {after} PSI after the wrap"
    );
}

/// Both modes, with capture times across 95,443 s: PTS advance modulo
/// 2^33 on the frames' clock times, PCR stays behind them and keeps
/// coming, PSI keeps its interval, audio does not resync (release
/// mode) at the wrap.
#[test]
fn timestamps_run_on_across_the_33_bit_wrap() {
    for (mode, ppm) in [
        (TimestampMode::Capture, 0.0),
        (TimestampMode::Capture, 100.0),
        (TimestampMode::Release, 0.0),
        (TimestampMode::Release, 100.0),
        (TimestampMode::Release, -100.0),
    ] {
        let label = format!("{} {ppm} ppm", mode.as_str());
        let (frames, dense_from) = across_the_wrap(mode, ppm, 4, |_| false);
        let mut m = TsMuxer::with_timestamps(0, mode);
        let w = mux_wrap(&mut m, &frames, dense_from);
        check_wrap(&w, mode, &label);
        let s = m.stats();
        let pushed = |video: bool| {
            frames
                .iter()
                .filter(|r| match r.frame.frame_type {
                    FrameType::VideoKey | FrameType::VideoDelta => video,
                    FrameType::Audio => !video,
                    _ => false,
                })
                .count() as u64
        };
        assert_eq!(s.video_frames, pushed(true), "{label}");
        assert_eq!(s.audio_frames, pushed(false), "{label}");
        assert_eq!(
            (
                s.video_skipped,
                s.audio_skipped,
                s.audio_silence_frames,
                s.audio_gaps_unfilled
            ),
            (0, 0, 0, 0),
            "{label}"
        );
        assert_eq!(
            (
                s.audio_resyncs,
                s.audio_drift_dropped,
                s.audio_drift_inserted
            ),
            (0, 0, 0),
            "{label}"
        );
        assert!(w.silence.is_empty(), "{label}");
    }
}

/// An audio hole across the wrap is filled with silent frames with
/// continuous PTS, as before it.
#[test]
fn audio_hole_across_the_wrap_is_filled() {
    // Two missing frames before the wrap, three after it.
    let lost = |j: u64| (WRAP_AUDIO - 2..WRAP_AUDIO + 3).contains(&j);
    for mode in [TimestampMode::Capture, TimestampMode::Release] {
        let label = mode.as_str();
        let (frames, dense_from) = across_the_wrap(mode, 0.0, 2, lost);
        let mut m = TsMuxer::with_timestamps(0, mode);
        let w = mux_wrap(&mut m, &frames, dense_from);
        assert_eq!(w.d.cc_errors, 0, "{label}");
        let units = audio_units(&w.d);
        let mut uw = Unwrap::default();
        let pts: Vec<u64> = units.iter().map(|u| uw.next(u.0)).collect();
        for (k, p) in units.windows(2).enumerate() {
            let step = mod_diff(p[1].0, p[0].0);
            match mode {
                TimestampMode::Capture => {
                    assert!((1919..=1921).contains(&step), "{label}: step {k}: {step}")
                }
                TimestampMode::Release => assert_eq!(step, 1920, "{label}: step {k}"),
            }
        }
        let silent: Vec<usize> = (0..units.len())
            .filter(|&k| units[k].1 == crate::silence::SILENT_LC_STEREO)
            .collect();
        assert_eq!(silent.len(), 5, "{label}");
        assert!(silent.windows(2).all(|s| s[1] == s[0] + 1), "{label}");
        assert!(
            pts[silent[1]] < WRAP && pts[silent[2]] >= WRAP,
            "{label}: the hole straddles the wrap"
        );
        assert_eq!(w.silence, [5], "{label}");
        let s = m.stats();
        assert_eq!(
            (
                s.audio_silence_frames,
                s.audio_gaps_unfilled,
                s.audio_resyncs,
                s.audio_drift_dropped,
                s.audio_drift_inserted
            ),
            (5, 0, 0, 0, 0),
            "{label}"
        );
        assert_eq!(s.audio_frames + 5, units.len() as u64, "{label}");
    }
}

/// Release mode, audio only after a keyframe at capture time 0
/// (released 1 s later): the audio frames `range`, captured `permille`
/// / 1000 of an AAC frame apart, without those in `hole`.
struct DriftRun {
    stats: MuxStats,
    /// Frames the drift correction left out.
    dropped: Vec<u64>,
    /// Frames with drift-inserted silent frames before them.
    inserted: Vec<u64>,
    /// Every audio PES, as written.
    pts: Vec<u64>,
}

fn drift_t(i: u64, permille: u64) -> u64 {
    i * 21_333 * permille / 1000
}

fn drift_run(range: std::ops::Range<u64>, permille: u64, hole: &[u64]) -> DriftRun {
    let mut m = TsMuxer::with_timestamps(0, TimestampMode::Release);
    m.push(&frame(FrameType::VideoConfig, 0, SPS_PPS));
    m.push(&frame(FrameType::AudioConfig, 0, ASC));
    let rel = |t: u64| Some(t + 1_000_000);
    m.push_at(&frame(FrameType::VideoKey, 0, &idr(10)), rel(0))
        .unwrap();
    let mut r = DriftRun {
        stats: MuxStats::default(),
        dropped: Vec::new(),
        inserted: Vec::new(),
        pts: Vec::new(),
    };
    for i in range.filter(|i| !hole.contains(i)) {
        let t = drift_t(i, permille);
        let inserted = m.stats().audio_drift_inserted;
        let Some(x) = m.push_at(&frame(FrameType::Audio, t, &[0x21; 8]), rel(t)) else {
            r.dropped.push(i);
            continue;
        };
        let d = demux(x.bytes).unwrap();
        let p: Vec<u64> = d.stream_pes(PID_AUDIO).map(|p| p.pts.unwrap()).collect();
        // The real frame is within 0.75 frame of its release time.
        let target = PTS_OFFSET + us_to_90k(t);
        let off = mod_diff(*p.last().unwrap(), target & TIMESTAMP_MASK);
        assert!(off.abs() <= 1440, "frame {i}: {off} ticks off");
        if m.stats().audio_drift_inserted > inserted {
            r.inserted.push(i);
        }
        r.pts.extend(p);
    }
    r.stats = m.stats();
    r
}

/// The drift correction across the wrap: an audio clock 5 % fast
/// (frames left out) or slow (silent frames inserted) is held to the
/// release clock with one sample-continuous timeline through the wrap,
/// never re-anchored, also when the correction acts right at the wrap;
/// a hole right before a frame left out there gets one silent frame
/// fewer, as before the wrap.
#[test]
fn drift_hold_works_across_the_wrap() {
    for permille in [950, 1050] {
        let label = format!("{permille} permille");
        let fast = permille < 1000;
        // First frame whose target is at or after the wrap.
        let at_wrap = (0..)
            .map(|i| WRAP_US * 1000 / (21_333 * permille) - 2 + i)
            .find(|&i| us_to_90k(drift_t(i, permille)) >= WRAP_TICKS)
            .unwrap();
        let end = at_wrap + 250; // ~5 s after it
        // Shift the start (and so the correction's phase) until it acts
        // on one of the two frames at the wrap.
        let (range, r) = (0..40)
            .map(|o| {
                let range = at_wrap - 280 + o..end;
                let r = drift_run(range.clone(), permille, &[]);
                (range, r)
            })
            .find(|(_, r)| {
                let events = if fast { &r.dropped } else { &r.inserted };
                events.contains(&at_wrap) || events.contains(&(at_wrap - 1))
            })
            .expect("the correction acts at the wrap for some start");
        let mut uw = Unwrap::default();
        let pts: Vec<u64> = r.pts.iter().map(|&p| uw.next(p)).collect();
        assert!(pts[0] < WRAP && *pts.last().unwrap() > WRAP, "{label}");
        for (k, p) in r.pts.windows(2).enumerate() {
            assert_eq!(mod_diff(p[1], p[0]), 1920, "{label}: step {k}");
        }
        let s = r.stats;
        assert_eq!(s.audio_resyncs, 0, "{label}");
        let events = if fast { &r.dropped } else { &r.inserted };
        let before = events.iter().filter(|&&i| i < at_wrap).count() as i64;
        let after = events.len() as i64 - before;
        // One frame of correction per 20 frames (5 %), on both sides.
        let n_before = (at_wrap - range.start) as i64;
        let n_after = (range.end - at_wrap) as i64;
        assert!(
            (before - n_before / 20).abs() <= 2,
            "{label}: {before} before"
        );
        assert!((after - n_after / 20).abs() <= 2, "{label}: {after} after");
        if fast {
            assert_eq!(s.audio_drift_dropped, r.dropped.len() as u64, "{label}");
            assert_eq!(s.audio_drift_inserted, 0, "{label}");
            // A hole of 3 right before the frame left out at the wrap:
            // 2 silent frames go in and the real frame stays.
            let d = *r.dropped.iter().find(|&&i| i + 1 >= at_wrap).unwrap();
            let h = drift_run(range, permille, &[d - 3, d - 2, d - 1]);
            assert!(!h.dropped.contains(&d), "{label}: frame {d} is muxed");
            assert_eq!(h.stats.audio_silence_frames, 2, "{label}");
            assert_eq!(h.dropped.len() as u64 + 1, h.stats.audio_drift_dropped);
            assert!(h.pts.windows(2).all(|p| mod_diff(p[1], p[0]) == 1920));
            assert_eq!(h.stats.audio_resyncs, 0, "{label}");
        } else {
            assert_eq!(s.audio_drift_dropped, 0, "{label}");
            assert_eq!(s.audio_drift_inserted, r.inserted.len() as u64, "{label}");
        }
    }
}
