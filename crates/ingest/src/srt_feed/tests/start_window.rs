use super::*;

#[test]
fn capture_map_takes_the_windowed_minimum() {
    let c = clock();
    let mut m = CaptureMap {
        clock: c,
        latency_us: 200_000,
        window_start: None,
        current: None,
        previous: None,
    };
    let t0 = Instant::now();
    // No srctime: nothing known.
    assert_eq!(m.update(5_000, 0, t0), None);
    // origin = srctime − latency; offset = origin − pts.
    let at = |pts: u64, extra: i64| 1_000_000_000 + 200_000 + 50_000 + pts as i64 + extra;
    let first = m.update(0, at(0, 30_000), t0).unwrap();
    assert_eq!(first, c.instant(1_000_080_000));
    // A sample sent sooner after its PTS lowers the offset; a later one
    // does not raise it.
    let second = m.update(33_333, at(33_333, 0), t0).unwrap();
    assert_eq!(second, c.instant(1_000_050_000 + 33_333));
    let third = m.update(66_666, at(66_666, 90_000), t0).unwrap();
    assert_eq!(third, c.instant(1_000_050_000 + 66_666));
    // Two windows later the old minimum is gone: the mapping follows a
    // slower clock.
    let t1 = t0 + SLEW_WINDOW;
    m.update(100_000, at(100_000, 5_000), t1);
    let t2 = t1 + SLEW_WINDOW;
    let late = m.update(200_000, at(200_000, 5_000), t2).unwrap();
    assert_eq!(late, c.instant(1_000_055_000 + 200_000));
    m.reset();
    assert_eq!(m.update(1, 0, t2), None);
}

#[test]
fn notification_is_taken_once() {
    let n = Notify::new();
    assert!(!take_notification(&n));
    n.notify_one();
    assert!(take_notification(&n));
    assert!(!take_notification(&n), "the permit is used up");
}

#[test]
fn start_window_takes_the_largest_delay() {
    let mut sim = Sim::new();
    // A keyframe at PTS 0 arriving at 250 ms (d = 250 ms), then audio
    // with d of 10 ms and, every 5th, 250 ms (a big audio PES).
    sim.push(frame(FrameType::VideoConfig, 0, 0), 250 * MS);
    sim.push(frame(FrameType::VideoKey, 0, 1), 250 * MS);
    let mut n = 2;
    for i in 1..40u64 {
        let pts = i * 40 * MS;
        let d = if i % 5 == 0 { 250 * MS } else { 10 * MS };
        if pts + d < 1_250 * MS {
            sim.push(frame(FrameType::Audio, pts, n), pts + d);
            n += 1;
        }
    }
    assert!(sim.frames().is_empty(), "nothing during the window");
    sim.run_to(1_300 * MS);
    let st = sim.s.stats();
    assert_eq!(st.offset_us, 350_000, "max d + hold");
    assert_eq!(st.start_spread_us, 240_000);
    assert_eq!(st.start_us, 1_000_000, "1 s, the delay never grew");
    // Released at PTS + 350 ms; what was due before the window's end
    // (1.25 s) is skipped.
    let f = sim.frames();
    assert!(!f.is_empty());
    for (_, pts, release, now) in &f {
        assert_eq!(*release, pts + 350 * MS);
        assert!(*now >= *release && *now - *release <= 1, "{now} {release}");
    }
    assert_eq!(f[0].1, 920 * MS, "first not yet due at 1.25 s");
    assert_eq!(st.start_skipped, 24);
    assert_eq!(st.late, 0);
}

/// The real run with a 4 s SRT latency (ffmpeg `-re`, 2026-11-24): the
/// sender works off its start-up backlog within the latency, so `d`
/// grows by 3.2 s over 4 s after the first keyframe, then stays flat
/// with a ~600 ms spread. The start waits for it: no late frames.
#[test]
fn a_growing_start_delay_waits_until_it_is_stable() {
    let mut sim = Sim::new();
    // d = 0.8 × arrival for the first 4 s of arrival time (0.8 s of
    // media in 4 s), then 3.2 s flat.
    let ramp = |pts: u64| -> u64 { (pts * 4).min(3_200 * MS) };
    let mut late = 0;
    let mut n = 0u32;
    let mut push_av = |sim: &mut Sim, seconds: u64| {
        let mut events: Vec<(u64, FrameType, u64)> = Vec::new();
        for i in 0..seconds * 30 {
            let pts = i * 1_000_000 / 30;
            let t = if i % 30 == 0 {
                FrameType::VideoKey
            } else {
                FrameType::VideoDelta
            };
            events.push((pts + 50 * MS + ramp(pts), t, pts));
        }
        for i in 0..seconds * 47 {
            let pts = i * 21_333;
            // Audio PES of ~28 frames: up to 600 ms behind.
            let pes_end = (i / 28 * 28 + 27) * 21_333;
            events.push((pes_end + 50 * MS + ramp(pts), FrameType::Audio, pts));
        }
        events.sort_by_key(|e| e.0);
        for (at, t, pts) in events {
            if sim.push(frame(t, pts, n), at) {
                late += 1;
            }
            n += 1;
        }
    };
    push_av(&mut sim, 20);
    sim.run_to(25_000 * MS);
    let st = sim.s.stats();
    eprintln!("{st:?}");
    assert_eq!((late, st.late), (0, 0), "{st:?}");
    assert_eq!(st.start_capped, 0);
    // Stable from ~4 s on (plus the audio PES lag): started 1 s later,
    // before the cap (7 s).
    assert!(
        (4_500_000..=6_500_000).contains(&st.start_us),
        "{}",
        st.start_us
    );
    assert!(st.start_spread_us >= 3_200_000, "{st:?}");
    assert!(st.released > 0);
}

/// A delay that never settles: the start window ends at the cap
/// (latency + 3 s), counted.
#[test]
fn the_start_window_is_capped() {
    let mut sim = Sim::new();
    for i in 0..400u64 {
        let pts = i * 33_333;
        // d grows by 200 ms per second, for ever.
        sim.push(frame(FrameType::VideoDelta, pts, i as u32), pts + pts / 5);
    }
    let st = sim.s.stats();
    assert_eq!(st.start_capped, 1, "{st:?}");
    assert_eq!(st.start_us, 7_000_000, "4 s latency + 3 s");
    assert!(st.late > 0, "late frames follow, as logged");
}

/// 30 fps video and 48 kHz audio in ffmpeg's shape: a 0.5 s burst at
/// the start, then audio in PES of 15 frames (up to 320 ms behind).
fn ffmpeg_like(sim: &mut Sim, seconds: u64, delay: impl Fn(u64) -> u64) -> u64 {
    let mut events: Vec<(u64, FrameType, u64)> = Vec::new();
    let mut n = 0;
    for i in 0..seconds * 30 {
        let pts = i * 1_000_000 / 30;
        let t = if i % 30 == 0 {
            FrameType::VideoKey
        } else {
            FrameType::VideoDelta
        };
        // The PES ends with the next one: one frame later.
        events.push((pts + 33_333, t, pts));
    }
    let aframe = 21_333u64;
    for i in 0..seconds * 47 {
        let pts = i * aframe;
        // Written when the 15th frame of its PES is in.
        let pes_end = (i / 15 * 15 + 14) * aframe;
        events.push((pes_end, FrameType::Audio, pts));
    }
    // The burst: the first 0.5 s of media are sent at once, then in
    // real time (`-readrate_initial_burst`).
    for e in &mut events {
        e.0 = e.0.saturating_sub(500 * MS);
    }
    events.sort_by_key(|e| e.0);
    let mut late = 0;
    for (at, t, pts) in events {
        if sim.push(frame(t, pts, n), delay(at)) {
            late += 1;
        }
        n += 1;
    }
    late
}

#[test]
fn a_burst_then_steady_has_no_late_frames() {
    let mut sim = Sim::new();
    let late = ffmpeg_like(&mut sim, 20, |at| at + 120 * MS);
    sim.run_to(25_000 * MS);
    let st = sim.s.stats();
    eprintln!("{st:?}");
    assert_eq!((late, st.late), (0, 0));
    assert!(st.start_spread_us >= 300_000, "{st:?}");
    let f = sim.frames();
    for w in f.windows(2) {
        assert!(w[1].2 >= w[0].2, "release times monotonic");
    }
    // On time: the slew moves a due time by at most 1 ms/s since the
    // last wake.
    for (_, _, release, now) in &f {
        assert!(now >= release && now - release <= 1_000, "{now} {release}");
    }
    assert_eq!(st.released as usize + st.start_skipped as usize, 20 * 77);
}

/// The sender's clock runs off by `ppm` for 30 min: the offset follows
/// by slew only, nothing late, release times monotonic per stream.
fn drift(ppm: i64) -> SchedStats {
    let mut sim = Sim::new();
    let rate = |pts: u64| (pts as i128 + pts as i128 * ppm as i128 / 1_000_000) as u64;
    let mut n = 0;
    let mut last_release: [u64; 2] = [0, 0];
    let mut last_spacing_ok = true;
    let mut prev_offset: Option<i64> = None;
    let seconds = 1800u64;
    let mut video = 0u64;
    let mut audio = 0u64;
    loop {
        let vp = video * 1_000_000 / 30;
        let ap = audio * 21_333;
        if vp.min(ap) > seconds * 1_000_000 {
            break;
        }
        let (t, pts, done) = if vp <= ap {
            video += 1;
            (FrameType::VideoDelta, vp, vp + 33_333)
        } else {
            audio += 1;
            (FrameType::Audio, ap, ap + 21_333)
        };
        let arrival = rate(done) + 150 * MS + (n % 7) * 3 * MS;
        assert!(!sim.push(frame(t, pts, n as u32), arrival), "late at {pts}");
        n += 1;
        for (r, _) in sim.out.drain(..) {
            if let Release::Frame {
                frame, release_at, ..
            } = r
            {
                let s = usize::from(frame.frame_type == FrameType::Audio);
                let at = release_at.saturating_duration_since(sim.base).as_micros() as u64;
                assert!(at >= last_release[s], "monotonic per stream");
                last_release[s] = at;
            }
        }
        let st = sim.s.stats();
        if st.starts == 0 {
            continue;
        }
        if let Some(p) = prev_offset {
            // Never a step: at most 1 ms/s (frames come every ≤ 33 ms).
            last_spacing_ok &= (st.offset_us - p).unsigned_abs() <= 40;
        }
        prev_offset = Some(st.offset_us);
    }
    assert!(last_spacing_ok, "offset moved in steps");
    sim.s.stats()
}

#[test]
fn sender_clock_drift_is_followed_by_slew() {
    // SWIRL-186: also at ±300 ppm, and never by a step.
    for ppm in [200, 300] {
        let fast = drift(ppm);
        eprintln!("+{ppm} ppm: {fast:?}");
        assert_eq!(fast.late, 0);
        assert!(fast.slew_up_us as i64 > ppm * 1500, "{fast:?}");
        assert_eq!((fast.steps_up, fast.steps_down), (0, 0));
        let slow = drift(-ppm);
        eprintln!("-{ppm} ppm: {slow:?}");
        assert_eq!(slow.late, 0);
        assert!(slow.slew_down_us as i64 > ppm * 1000, "{slow:?}");
        assert_eq!((slow.steps_up, slow.steps_down), (0, 0));
        // The delay stays bounded: within a few holds of the start
        // (150 ms + 18 ms jitter + hold, now within 1.5 holds).
        assert!(slow.offset_us < 350_000, "{slow:?}");
    }
}
