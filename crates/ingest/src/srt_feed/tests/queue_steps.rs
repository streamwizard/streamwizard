use super::*;

/// 30 fps video and 48 kHz audio, each frame arriving one frame after
/// its PTS + 50 ms + `queue(pts)`, for `seconds`. Returns the
/// scheduler's stats sampled once per second of arrival time (from 1 s
/// on), the frames pushed, and whether release times stayed monotonic
/// per stream.
fn queued_run(seconds: u64, queue: impl Fn(u64) -> u64) -> (Vec<SchedStats>, u64, bool) {
    let mut sim = Sim::new();
    let mut events: Vec<(u64, FrameType, u64)> = Vec::new();
    for i in 0..seconds * 30 {
        let pts = i * 1_000_000 / 30;
        let t = if i % 30 == 0 {
            FrameType::VideoKey
        } else {
            FrameType::VideoDelta
        };
        events.push((pts + 33_333 + 50 * MS + queue(pts), t, pts));
    }
    for k in 0..seconds * 48_000 / 1024 {
        let pts = audio_pts(k, 48_000);
        events.push((pts + 21_333 + 50 * MS + queue(pts), FrameType::Audio, pts));
    }
    events.sort_by_key(|e| e.0);
    let (mut samples, mut next) = (Vec::new(), 1_000_000);
    let mut last = [0u64; 2];
    let mut monotonic = true;
    let mut n = 0u64;
    for (at, t, pts) in events {
        while at >= next {
            sim.run_to(next);
            samples.push(sim.s.stats());
            next += 1_000_000;
        }
        sim.push(frame(t, pts, n as u32), at);
        n += 1;
        for (r, _) in sim.out.drain(..) {
            if let Release::Frame {
                frame, release_at, ..
            } = r
            {
                let s = usize::from(frame.frame_type == FrameType::Audio);
                let us = release_at.saturating_duration_since(sim.base).as_micros() as u64;
                monotonic &= us >= last[s];
                last[s] = us;
            }
        }
    }
    // What is still queued goes out.
    sim.run_to(next + 5_000_000);
    samples.push(sim.s.stats());
    (samples, n, monotonic)
}

/// SWIRL-186: a 2 s standing queue for 2 min (TSBPD delivers late, so
/// arrival − PTS rises; built up and drained at 0.5 s per s). Before
/// SWIRL-186 every frame of the queue (9787) was late, the very late
/// frames raised the slew target to the queue + hold, and the offset
/// went on slewing up at 1 ms/s for 35 min after the queue had drained
/// (+2 s at 2220 s), then down again: back at its start value after
/// ~4400 s. Now it steps up with the queue (late frames only while it
/// builds) and back down when it drains; the rest slews out.
#[test]
fn a_standing_queue_is_stepped_over_and_back() {
    let q = |t: u64| -> u64 {
        let s = 20_000 * MS;
        match t {
            _ if t < s => 0,
            _ if t < s + 4_000 * MS => (t - s) / 2,
            _ if t < s + 124_000 * MS => 2_000 * MS,
            _ if t < s + 128_000 * MS => 2_000 * MS - (t - s - 124_000 * MS) / 2,
            _ => 0,
        }
    };
    let (s, pushed, monotonic) = queued_run(600, q);
    let at = |sec: usize| s[sec - 1];
    for sec in [10, 22, 24, 30, 140, 148, 150, 160, 200, 300, 400, 600] {
        let st = at(sec);
        eprintln!(
            "t={sec:>3}s offset {:>5} ms late {:>4} steps {}/{} slew +{}/-{} ms",
            st.offset_us / 1000,
            st.late,
            st.steps_up,
            st.steps_down,
            st.slew_up_us / 1000,
            st.slew_down_us / 1000
        );
    }
    assert!(monotonic, "release times monotonic per stream");
    let start = at(10).offset_us;
    assert_eq!(at(19).offset_us, start);
    // Up with the queue within its build-up (+ one 1 s run).
    let up = at(30);
    assert!((up.offset_us - start - 2_000_000).abs() <= 60_000, "{up:?}");
    assert!(up.late < 400, "late only while the queue builds: {up:?}");
    // Through the queue: nothing late, the offset stands.
    let end = at(140);
    assert_eq!(end.late, up.late);
    assert_eq!(end.offset_us, up.offset_us);
    // Drained: stepped back down within seconds, at most hold +
    // EARLY_STEP above the start, then slewed out.
    let back = at(152);
    assert!(
        back.offset_us - start <= micros(HOLD + EARLY_STEP) as i64,
        "{back:?}"
    );
    assert!(back.steps_down >= 1);
    let fin = *s.last().unwrap();
    assert!((fin.offset_us - start).abs() <= 2_000, "{fin:?}");
    assert_eq!(fin.late, up.late, "no late frames after the queue");
    assert_eq!(
        fin.released + fin.start_skipped + fin.step_skipped,
        pushed,
        "only the catch-up left frames out"
    );
    // The catch-up left out at most what the queue held beyond hold +
    // EARLY_STEP (≈ 1.8 s of 77 frames/s).
    assert!(fin.step_skipped <= 160, "{fin:?}");
}

/// A sudden extra delay of 300 ms that stays: late frames for 1 s, then
/// one step up; nothing dropped. 120 ms (late by less than
/// [`LATE_STEP`]) is slewed as before SWIRL-186.
#[test]
fn a_sudden_extra_delay_steps_up_once_and_drops_nothing() {
    let run = |extra_ms: u64| {
        let mut sim = Sim::new();
        let mut pushed = 0u64;
        let mut late = 0u64;
        let mut releases = Vec::new();
        for i in 0..(400 * 30u64) {
            let pts = i * 1_000_000 / 30;
            let extra = if pts >= 20_000_000 { extra_ms * MS } else { 0 };
            let t = if i % 30 == 0 {
                FrameType::VideoKey
            } else {
                FrameType::VideoDelta
            };
            if sim.push(frame(t, pts, i as u32), pts + 50 * MS + extra) {
                late += 1;
            }
            pushed += 1;
            for (r, _) in sim.out.drain(..) {
                if let Release::Frame { release_at, .. } = r {
                    releases
                        .push(release_at.saturating_duration_since(sim.base).as_micros() as i64);
                }
            }
        }
        sim.run_to(500_000 * MS);
        let st = sim.s.stats();
        eprintln!("+{extra_ms} ms: {st:?}");
        assert!(late > 0 && st.late == late);
        assert_eq!(st.released + st.start_skipped, pushed, "none dropped");
        for w in releases.windows(2) {
            assert!(w[1] >= w[0], "monotonic");
        }
        // Spacing changes at most at the slew rate, but at a step.
        let jumps = releases
            .windows(3)
            .skip(1)
            .filter(|w| ((w[1] - w[0]) - (w[2] - w[1])).abs() > 40)
            .count();
        (st, late, jumps)
    };
    let (st, late, jumps) = run(300);
    assert_eq!((st.steps_up, st.steps_down), (1, 0));
    assert!(late <= 35, "about 1 s of frames late: {late}");
    // The jump in the spacing and its end.
    assert!(jumps <= 2, "{jumps}");
    assert!(st.offset_us >= 350_000 + 33_333, "{st:?}");
    let (st, _, jumps) = run(120);
    assert_eq!((st.steps_up, st.steps_down), (0, 0));
    assert_eq!(jumps, 0);
    assert!(st.slew_up_us >= 120_000, "{st:?}");
}

/// The sender's timestamps jump 3 s forward and, in a second run, 3 s
/// back (within the demuxer's 5 s, so no discontinuity): the offset
/// steps by the jump instead of slewing 3000 s, and release times stay
/// monotonic.
#[test]
fn a_timestamp_jump_is_stepped_over() {
    // A jump of the PTS by j at 30 s: arrival − PTS changes by −j.
    let jump = |j: i64| {
        move |pts: u64| -> (u64, u64) {
            if pts < 30_000_000 {
                (pts, pts)
            } else {
                (pts, (pts as i64 + j) as u64)
            }
        }
    };
    for j in [3_000_000i64, -3_000_000] {
        let mut sim = Sim::new();
        let f = jump(j);
        let mut events: Vec<(u64, FrameType, u64)> = Vec::new();
        for i in 0..90 * 30u64 {
            let (t, pts) = f(i * 1_000_000 / 30);
            let ty = if i % 30 == 0 {
                FrameType::VideoKey
            } else {
                FrameType::VideoDelta
            };
            events.push((t + 33_333 + 50 * MS, ty, pts));
        }
        for k in 0..90 * 48_000 / 1024 {
            let (t, pts) = f(audio_pts(k, 48_000));
            events.push((t + 21_333 + 50 * MS, FrameType::Audio, pts));
        }
        events.sort_by_key(|e| e.0);
        let mut last = [0u64; 2];
        for (n, (at, ty, pts)) in events.into_iter().enumerate() {
            sim.push(frame(ty, pts, n as u32), at);
            for (r, _) in sim.out.drain(..) {
                // Late frames go out at once with their (past) release
                // time, as before SWIRL-186; the rest stay in order.
                if let Release::Frame {
                    frame,
                    release_at,
                    on_time: true,
                    ..
                } = r
                {
                    let s = usize::from(frame.frame_type == FrameType::Audio);
                    let us = release_at.saturating_duration_since(sim.base).as_micros() as u64;
                    assert!(
                        us >= last[s],
                        "monotonic: {:?} pts {} at {us} after {} (arrival {at}) {:?}",
                        frame.frame_type,
                        frame.capture_ts,
                        last[s],
                        sim.s.stats()
                    );
                    last[s] = us;
                }
            }
        }
        let before = sim.s.stats();
        sim.run_to(100_000 * MS);
        let st = sim.s.stats();
        eprintln!("jump {} ms: {st:?}", j / 1000);
        assert_eq!(st.steps_up + st.steps_down, 1, "{st:?}");
        let step = if j > 0 {
            -(st.step_down_us as i64)
        } else {
            st.step_up_us as i64
        };
        assert!((step + j).abs() <= 60_000, "step {step} for jump {j}");
        // Late frames only before the step (1 s of them), when the
        // timestamps went back.
        assert!(st.late <= 80, "{st:?}");
        assert_eq!(st.late, before.late);
    }
}

#[test]
fn a_discontinuity_starts_over() {
    let mut sim = Sim::new();
    for i in 0..60u64 {
        sim.push(
            frame(FrameType::VideoDelta, i * 33_333, i as u32),
            i * 33_333 + 40 * MS,
        );
    }
    sim.run_to(2_100 * MS);
    let before = sim.frames().len();
    let queued = 60 - before - sim.s.stats().start_skipped as usize;
    assert!(queued > 0);
    sim.s.discontinuity();
    sim.tick();
    // What was queued went out at once, then the gap.
    let after: Vec<bool> = sim.out[before..]
        .iter()
        .map(|(r, _)| matches!(r, Release::Gap))
        .collect();
    assert_eq!(after.len(), queued + 1);
    assert!(after.last().copied().unwrap());
    // A new start window on the new timeline (PTS from 0 again).
    sim.push(frame(FrameType::VideoKey, 0, 100), 2_200 * MS);
    sim.push(frame(FrameType::VideoDelta, 33_333, 101), 2_230 * MS);
    sim.run_to(2_300 * MS);
    assert_eq!(sim.out.len(), before + queued + 1, "waiting");
    sim.run_to(3_300 * MS);
    let st = sim.s.stats();
    assert_eq!((st.discontinuities, st.starts), (1, 2));
    assert_eq!(st.offset_us, 2_200_000 + 100_000, "new max d + hold");
}

#[test]
fn gaps_keep_their_place() {
    // Frames before the gap, the gap, the rest: a frame queued after the
    // gap with an earlier PTS still comes after it.
    let mut sim = Sim::new();
    sim.push(frame(FrameType::VideoKey, 0, 0), 10 * MS);
    sim.run_to(1_100 * MS);
    sim.push(frame(FrameType::Audio, 1_300 * MS, 1), 1_310 * MS);
    sim.s.push_gap();
    sim.push(frame(FrameType::Audio, 1_250 * MS, 2), 1_320 * MS);
    sim.push(frame(FrameType::Audio, 1_400 * MS, 3), 1_330 * MS);
    sim.run_to(5_000 * MS);
    let order: Vec<String> = sim
        .out
        .iter()
        .map(|(r, _)| match r {
            Release::Frame { frame, .. } => frame.frame_seq.to_string(),
            Release::Gap => "gap".into(),
        })
        .collect();
    assert_eq!(order, ["1", "gap", "2", "3"]);
}

#[test]
fn the_queue_is_bounded() {
    let mut sim = Sim::new();
    // Frames arriving far ahead of their release (a sender with 20 s
    // of PTS in 1 s): more than 10 s of PTS overflows.
    for i in 0..600u64 {
        sim.s.push_frame(
            frame(FrameType::VideoDelta, i * 33_333, i as u32),
            None,
            sim.at(i * MS),
        );
    }
    let st = sim.s.stats();
    assert_eq!(st.overflow, 600 - 301, "{st:?}");
    sim.run_to(100_000 * MS);
    let gaps = sim
        .out
        .iter()
        .filter(|(r, _)| matches!(r, Release::Gap))
        .count();
    assert_eq!(gaps, 1, "one gap per overflow run");
    // Bytes.
    let mut s = Scheduler::new(HOLD, LATENCY, Instant::now());
    let mut big = frame(FrameType::VideoKey, 0, 0);
    big.data = vec![0; MAX_QUEUE_BYTES - 5];
    s.push_frame(big, None, Instant::now());
    s.push_frame(frame(FrameType::Audio, 1, 1), None, Instant::now());
    assert_eq!(s.stats().overflow, 1);
}

// ----- sample-continuous audio stamps (the pure tests are in plugin::audio) -----

/// Through the real scheduler: a sudden extra delay of 60 ms makes the
/// offset slew up 60 ms at 1 ms/s; the audio stamps stay within 0.75
/// frame of the video's.
#[test]
fn scheduler_slew_and_audio_stamps() {
    let mut sim = Sim::new();
    let mut st = AudioStamps::default();
    st.config(&LC_48K.to_bytes());
    let mut stamping = Stamping::default();
    let mut out = Vec::new();
    let mut n = 0u32;
    let mut collect = |sim: &mut Sim, st: &mut AudioStamps| {
        for (r, _) in sim.out.drain(..) {
            let Release::Frame {
                frame, release_at, ..
            } = r
            else {
                continue;
            };
            let us = |t: Instant| t.saturating_duration_since(sim.base).as_micros() as i64;
            if frame.frame_type != FrameType::Audio {
                stamping.video.push((frame.capture_ts, us(release_at)));
                continue;
            }
            stamp_audio(st, sim.s.epoch, &frame, release_at, None, &mut out);
            for (g, stamp, _) in out.drain(..) {
                stamping.all_audio.push(us(stamp));
                if g.data == frame.data {
                    stamping.audio.push((
                        frame.capture_ts,
                        us(release_at),
                        us(stamp),
                        g.capture_ts,
                        0,
                    ));
                }
            }
        }
    };
    let mut events: Vec<(u64, FrameType, u64)> = Vec::new();
    for i in 0..100 * 30u64 {
        let pts = i * 1_000_000 / 30;
        events.push((pts + 33_333, FrameType::VideoDelta, pts));
    }
    for k in 0..100 * 48_000 / 1024 {
        let pts = audio_pts(k, 48_000);
        events.push((pts + 21_333, FrameType::Audio, pts));
    }
    events.sort_by_key(|e| e.0);
    for (at, t, pts) in events {
        let extra = if at >= 10_000_000 { 60 * MS } else { 0 };
        sim.push(frame(t, pts, n), at + 50 * MS + extra);
        n += 1;
        collect(&mut sim, &mut st);
    }
    sim.run_to(110_000 * MS);
    collect(&mut sim, &mut st);
    let s = sim.s.stats();
    let err = stamping.av_error_max();
    eprintln!("{s:?} A/V max {err} µs {:?}", st.stats());
    assert!(s.slew_up_us >= 55_000, "{s:?}");
    assert!(stamping.release_error_max() <= THREE_QUARTERS_US);
    assert!(err <= THREE_QUARTERS_US + 50, "A/V {err} µs");
    assert!(st.stats().drift_inserted >= 2, "{:?}", st.stats());
    assert_eq!(st.stats().drift_dropped, 0);
    for w in stamping.all_audio.windows(2) {
        assert!(w[1] > w[0], "monotonic");
    }
}
