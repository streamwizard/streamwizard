use super::*;

/// The caller's TS of a video outage of `hole_s` with audio flowing,
/// from 2 s on, for `codec`.
fn outage_run(codec: VideoCodec, hole_s: u64) -> (Vec<u8>, SessionOutputStats, Vec<u64>) {
    let from = 2_000_000;
    let media = real_media(codec, hole_s + 5);
    let frames = released(&media, 7 << 40, 400_000, (from, from + hole_s * 1_000_000));
    let mut out = fill_output();
    let (s, rx) = subscriber(1 << 20);
    out.subscribers.push(s);
    assert!(feed(&mut out, &frames), "a keyframe is asked for");
    assert_eq!(out.callers(), 1, "nobody closed");
    assert!(!out.fill_fallback);
    // Real video PTS around the hole (the muxer's PTS of the last frame
    // before it and of the keyframe after it).
    (
        drain(&rx),
        out.stats(),
        vec![from, from + hole_s * 1_000_000],
    )
}

/// (a) A video outage of 3, 10 and 60 s with audio flowing, H.264 and
/// HEVC: the caller stays, video PES keep coming at the frame interval
/// with advancing PTS (the filler starts 100 ms into the hole), no PTS
/// hole over 1 s in either stream (in fact at most ~133 ms in video),
/// PCR and continuity counters continuous, and video is back at the
/// first keyframe after the hole. One fill per outage, counted.
#[test]
fn fill_bridges_video_outages() {
    for codec in [VideoCodec::H264, VideoCodec::Hevc] {
        for hole_s in [3, 10, 60] {
            let (ts, st, _) = outage_run(codec, hole_s);
            let c = continuity(&ts);
            let label = format!("{codec}, {hole_s} s");
            // Skip frames continue the frame grid: no PTS jump at all.
            assert!(
                c.max_video_gap <= 3_010,
                "{label}: video gap {}",
                c.max_video_gap
            );
            assert!(
                c.max_audio_gap <= 1_925,
                "{label}: audio gap {}",
                c.max_audio_gap
            );
            assert_eq!(st.video_fills, 1, "{label}");
            assert_eq!(st.video_outages, 1, "{label}");
            // The hole is filled at 30 fps (from the frame after the
            // last real one, written 100 ms into the hole) until the
            // keyframe at the hole's end.
            let expected = hole_s * 1_000_000 / 33_333;
            assert!(
                st.video_fill_frames + 3 >= expected && st.video_fill_frames <= expected + 3,
                "{label}: {} skip frames, about {expected} expected",
                st.video_fill_frames
            );
            // Skip frames are spaced by the frame interval.
            let skips = c
                .video
                .windows(2)
                .filter(|w| (2_990..=3_010).contains(&(w[1].0 - w[0].0)))
                .count() as u64;
            assert!(skips + 5 >= st.video_fill_frames, "{label}: {skips}");
            // The first random access after the stream start is the
            // keyframe at the end of the hole.
            let back = c
                .video
                .iter()
                .skip(1)
                .find(|v| v.1 && v.0 > c.video[0].0 + 90_000 * 2)
                .unwrap();
            let expected_back = c.video[0].0 + 90_000 * (2 + hole_s);
            assert!(
                back.0.abs_diff(expected_back) < 9_000,
                "{label}: video back at {}",
                back.0
            );
            assert!(
                c.audio.len() as u64 >= (hole_s + 4) * 46,
                "{label}: audio throughout"
            );
        }
    }
}

/// (a) through ffmpeg: the TS of a 3 s outage (both codecs) decodes
/// without an error (`-xerror`), every video PES gives a picture, and
/// the skip frames are the picture before the hole. Needs `ffmpeg`.
#[test]
#[ignore = "needs ffmpeg"]
fn fill_output_decodes_with_ffmpeg() {
    assert!(
        crate::skip_frame::tests::have_ffmpeg(),
        "ffmpeg is not on PATH"
    );
    for codec in [VideoCodec::H264, VideoCodec::Hevc] {
        for hole_s in [3, 10] {
            let (ts, st, _) = outage_run(codec, hole_s);
            let c = continuity(&ts);
            let (md5, err) = ts_framemd5(&ts);
            assert!(err.is_empty(), "{codec} {hole_s} s: ffmpeg: {err}");
            assert_eq!(md5.len(), c.video.len(), "{codec}: a picture per video PES");
            // The skip frames (from the hole's start at 2 s) repeat the
            // picture before them.
            let v0 = c.video[0].0;
            let first_skip = c
                .video
                .iter()
                .position(|v| v.0 + 100 >= v0 + 180_000)
                .unwrap();
            let n = st.video_fill_frames as usize;
            let repeated = &md5[first_skip..first_skip + n];
            assert!(
                repeated.iter().all(|m| *m == md5[first_skip - 1]),
                "{codec}: skip frames repeat the last picture"
            );
        }
    }
    // (c) a session change: decodes too.
    let (ts, ..) = handover_run(5_000_000);
    let (_, err) = ts_framemd5(&ts);
    assert!(err.is_empty(), "hand-over: ffmpeg: {err}");
}

/// `ffmpeg -f framemd5` of the video of a TS, and ffmpeg's errors
/// (audio decoded too, `-xerror`).
fn ts_framemd5(ts: &[u8]) -> (Vec<String>, String) {
    let dir = std::env::temp_dir().join(format!("swl-fill-{}-{}", std::process::id(), ts.len()));
    std::fs::create_dir_all(&dir).unwrap();
    let input = dir.join("out.ts");
    std::fs::write(&input, ts).unwrap();
    let out = std::process::Command::new("ffmpeg")
        .args(["-hide_banner", "-nostdin", "-v", "error", "-xerror", "-i"])
        .arg(&input)
        .args([
            "-map",
            "0:v:0",
            "-f",
            "framemd5",
            "-fps_mode",
            "passthrough",
            "-",
        ])
        .args(["-map", "0:a:0", "-f", "null", "-"])
        .output()
        .unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    let md5 = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter(|l| !l.starts_with('#'))
        .filter_map(|l| l.rsplit(',').next().map(|s| s.trim().to_owned()))
        .collect();
    (md5, String::from_utf8_lossy(&out.stderr).into_owned())
}

/// (b) The start invariant: callers attaching every 100 ms across two
/// GOPs each start at PAT, PMT and a keyframe, and their first audio
/// PES is the first one at or after the keyframe's PTS + 100 ms: the
/// same relation for every caller, within one audio frame (1920 ticks
/// at 48 kHz), and never older audio.
#[test]
fn every_caller_starts_the_same_way() {
    let media = real_media(VideoCodec::H264, 4);
    let frames = released(&media, 9 << 40, 400_000, (u64::MAX, u64::MAX));
    let mut out = fill_output();
    let mut callers = Vec::new();
    let mut next_join = 500_000;
    for (f, r) in &frames {
        if f.capture_ts - (9 << 40) >= next_join && next_join <= 2_500_000 {
            let (s, rx) = subscriber(1 << 20);
            out.subscribers.push(s);
            callers.push((next_join, rx));
            next_join += 100_000;
        }
        out.on_frame(f, Some(*r));
        out.tick(*r);
    }
    assert_eq!(callers.len(), 21);
    let mut relation = Vec::new();
    for (at, rx) in &callers {
        let ts = drain(rx);
        let c = continuity(&ts);
        let (v0, a0) = (c.video[0].0, c.audio[0]);
        let d = a0 as i64 - v0 as i64;
        assert!(
            (9_000..9_000 + 1_920).contains(&d),
            "joined at {at} us: audio {d} ticks after the keyframe"
        );
        // No audio PES older than that anywhere.
        assert!(c.audio.iter().all(|&a| a >= v0 + 9_000));
        relation.push(d);
    }
    let (min, max) = (
        relation.iter().min().unwrap(),
        relation.iter().max().unwrap(),
    );
    assert!(max - min <= 1_920, "{relation:?}");
}

/// (c) The phone comes back with a new session on the same output key
/// after `gap_us` without anything: the old session fills (skip frames
/// and silence from 250 ms on), hands its output and caller to the new
/// session when that registers the key halfway through the gap, the
/// new one fills the rest and goes on at its first keyframe. Returns
/// the caller's TS, both sessions' stats and the PTS distance expected
/// from the old session's first keyframe to the new one's.
fn handover_run(gap_us: u64) -> (Vec<u8>, SessionOutputStats, SessionOutputStats, u64) {
    let r = handover_case(HandoverCase::new(gap_us));
    (r.ts, r.a, r.b, r.expected)
}

/// (c) A session change with a 1, 5 and 20 s gap on a connected
/// caller: one continuous timeline (continuity counters, PCR, PTS of
/// both streams with no hole over 1 s; at most the 250 ms the timer
/// waits plus a frame), and it follows real time across the gap: the
/// new session's first keyframe is the gap after the old one's last
/// frame (`audio`), or that plus the new source's shift (`av`, which
/// shifts the first keyframe too, by at most 280 ms either way).
#[test]
fn session_change_keeps_one_timeline() {
    for (grid, gap_s) in [HandoverGrid::Audio, HandoverGrid::Av]
        .into_iter()
        .flat_map(|g| [1, 5, 20].map(|s| (g, s)))
    {
        let gap = gap_s * 1_000_000;
        let run = handover_case(HandoverCase {
            grid,
            ..HandoverCase::new(gap)
        });
        let (ts, a, b, expected) = (run.ts, run.a, run.b, run.expected);
        let shift = match grid {
            HandoverGrid::Audio => 0,
            HandoverGrid::Av => run.alignment.expect("aligned").shift,
        };
        assert!(shift.abs() <= 25_200, "{gap_s} s: shift {shift}");
        let c = continuity(&ts);
        // Video: the frame grid goes on (the last skip frame before the
        // new keyframe is at most one timer step older); audio: the
        // sample-continuous timeline.
        assert!(
            c.max_video_gap <= 3_000 + 1_800 + 10,
            "{gap_s} s: video gap {}",
            c.max_video_gap
        );
        assert!(
            c.max_audio_gap <= 1_925,
            "{gap_s} s: audio gap {}",
            c.max_audio_gap
        );
        assert_eq!((a.handovers_out, b.handovers_in), (1, 1));
        assert!(a.audio_fill_frames + b.audio_fill_frames > 0);
        assert!(a.video_fill_frames + b.video_fill_frames > 0);
        // Keyframes: the old session's 4 (one per second), then the new
        // one's 3, the gap later in PTS.
        let keys: Vec<u64> = c.video.iter().filter(|v| v.1).map(|v| v.0).collect();
        assert_eq!(keys.len(), 4 + 3, "{gap_s} s: {keys:?}");
        let span = keys[4] - keys[0];
        let expected = expected.checked_add_signed(shift).unwrap();
        assert!(
            span.abs_diff(expected) <= 2,
            "{gap_s} s, {}: new keyframe {span} ticks after the old first one, {expected} expected",
            grid.as_str()
        );
    }
}

/// The timer of a fill: due 250 ms after the last output, then every
/// 20 ms while it fills, and never sooner than 20 ms after the last
/// tick, even when a tick finds nothing to send (no spinning).
#[test]
fn fill_timer_is_paced() {
    let media = real_media(VideoCodec::H264, 2);
    let frames = released(&media, 3 << 40, 400_000, (u64::MAX, u64::MAX));
    let mut out = fill_output();
    assert_eq!(out.next_tick(), None, "nothing muxed yet");
    let (s, _rx) = subscriber(1 << 20);
    out.subscribers.push(s);
    feed(&mut out, &frames);
    let last = out.last_out.unwrap();
    let due = out.next_tick().unwrap();
    assert!(due >= last + crate::ts::FILL_IDLE_AFTER, "idle wait");
    // A tick with nothing to fill yet (the same release time again).
    let end = frames.last().unwrap().1;
    assert!(!out.tick(end));
    let next = out.next_tick().unwrap();
    assert!(next >= out.last_tick.unwrap() + FILL_TICK);
    // 300 ms later the fill runs; then every 20 ms.
    assert!(out.tick(end + 300_000), "the fill starts: keyframe wanted");
    let Source::Mux(m) = &out.source else {
        unreachable!()
    };
    assert!(m.filling() && m.audio_filling());
    let next = out.next_tick().unwrap();
    assert!(next >= out.last_tick.unwrap() + FILL_TICK);
    assert!(next <= Instant::now() + FILL_TICK + Duration::from_millis(5));
    let st = out.stats();
    assert!(
        st.video_fill_frames >= 8 && st.audio_fill_frames >= 13,
        "{st:?}"
    );
}

/// After a hand-over the new session sends HEVC instead of H.264: the
/// TS cannot change codec under OBS, so the callers are closed (OBS
/// reconnects) and the output starts afresh with the new codec.
#[test]
fn codec_change_after_a_handover_closes_the_callers() {
    let srt = output();
    let t0 = Instant::now();
    let (reg_a, _rx_a) = srt.register(sid(1), &keys(&[K]));
    let mut a = SessionOutput::new(sid(1), 16, Arc::default()).with_clock(t0);
    let (s, rx) = subscriber(1 << 22);
    let reason = s.counters.clone();
    a.subscribers.push(s);
    let frames = released(
        &real_media(VideoCodec::H264, 2),
        5 << 40,
        400_000,
        (u64::MAX, u64::MAX),
    );
    feed(&mut a, &frames);
    let (reg_b, mut rx_b) = srt.register(sid(2), &keys(&[K]));
    assert_eq!(a.key_moved(&reg_a), 1);
    let mut b = SessionOutput::new(sid(2), 16, Arc::default()).with_clock(t0);
    assert!(b.incoming(rx_b.try_recv().unwrap(), &reg_b));
    let hevc = released(
        &real_media(VideoCodec::Hevc, 2),
        7 << 40,
        3_000_000,
        (u64::MAX, u64::MAX),
    );
    feed(&mut b, &hevc);
    assert_eq!(b.callers(), 0);
    assert_eq!(reason.close_reason(), CloseReason::CodecChanged);
    let got = drain(&rx);
    assert!(!got.is_empty());
    assert_eq!(
        rx.try_recv().unwrap_err(),
        std::sync::mpsc::TryRecvError::Disconnected
    );
    // A new caller gets the HEVC stream from its first keyframe.
    let (s, rx) = subscriber(1 << 22);
    b.subscribers.push(s);
    feed(
        &mut b,
        &released(
            &real_media(VideoCodec::Hevc, 2),
            9 << 40,
            6_000_000,
            (u64::MAX, u64::MAX),
        ),
    );
    let d = crate::ts::demux::demux(&drain(&rx)).unwrap();
    assert!(
        d.streams
            .contains(&(PID_VIDEO, crate::ts::STREAM_TYPE_HEVC))
    );
    drop((reg_a, reg_b));
}
