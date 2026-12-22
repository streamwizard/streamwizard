use super::*;

/// Capture time of the last video frame before 1.2 s (30 fps).
const LAST_VIDEO_US: u64 = 35 * 1_000_000 / 30;
/// Audio captured after this starts an outage (default threshold).
const OUTAGE_FROM_US: u64 = LAST_VIDEO_US + 1_500_000;

/// `seconds` of the muxer's test stream (keyframes every second, 30 fps,
/// AAC) without video in `[from_us, to_us)`, as the phone sends it when
/// the camera stops.
fn without_video(seconds: u64, from_us: u64, to_us: u64) -> Vec<Frame> {
    let video = [
        FrameType::VideoConfig,
        FrameType::VideoKey,
        FrameType::VideoDelta,
    ];
    stream(seconds, 0)
        .into_iter()
        .filter(|f| !(video.contains(&f.frame_type) && (from_us..to_us).contains(&f.capture_ts)))
        .collect()
}

fn outage_output(mode: VideoOutageMode) -> SessionOutput {
    SessionOutput::new(sid(161), 16, Arc::default()).with_video_outage(VideoOutageConfig {
        mode,
        ..VideoOutageConfig::default()
    })
}

/// Feeds `frames`; the bytes each one put in `rx`.
fn per_frame(
    out: &mut SessionOutput,
    frames: &[Frame],
    rx: &std::sync::mpsc::Receiver<Arc<[u8]>>,
) -> Vec<Vec<u8>> {
    frames
        .iter()
        .map(|f| {
            assert!(!out.on_frame(f, release(f)), "no keyframe wanted");
            drain(rx)
        })
        .collect()
}

/// `ts` as a caller that starts at its first packet (a keyframe) gets
/// it (SWIRL-185): without the audio PES whose PTS is before the first
/// video PTS + [`START_AUDIO_AFTER`] (found with the demuxer, not the
/// output's own packet filter).
fn as_caller_gets(ts: &[u8]) -> Vec<u8> {
    let d = crate::ts::demux::demux(ts).unwrap();
    let v0 = d.stream_pes(PID_VIDEO).next().unwrap().pts.unwrap();
    let from = v0 + us_to_90k(START_AUDIO_AFTER.as_micros() as u64);
    let mut left_out = vec![false; d.packets];
    let audio: Vec<_> = d.stream_pes(PID_AUDIO).collect();
    for (i, p) in audio.iter().enumerate() {
        if p.pts.unwrap() >= from {
            break;
        }
        let end = audio.get(i + 1).map_or(d.packets, |n| n.first_packet);
        for (j, flag) in left_out
            .iter_mut()
            .enumerate()
            .take(end)
            .skip(p.first_packet)
        {
            *flag |= pids(&ts[j * TS_PACKET_LEN..][..TS_PACKET_LEN])[0] == PID_AUDIO;
        }
    }
    ts.chunks(TS_PACKET_LEN)
        .zip(left_out)
        .filter(|(_, out)| !out)
        .flat_map(|(p, _)| p.iter().copied())
        .collect()
}

/// The bytes of a muxer without an SRT output around it.
fn plain_mux(frames: &[Frame]) -> Vec<u8> {
    let mut m = TsMuxer::new(0);
    frames
        .iter()
        .filter_map(|f| m.push(f).map(|x| x.bytes.to_vec()))
        .flatten()
        .collect()
}

/// `ts` starts as a keyframe's output does: PAT, PMT, then a random
/// access video PES carrying the parameter sets.
fn assert_entry_point(ts: &[u8]) {
    assert_eq!(pids(ts)[..3], [PID_PAT, PID_PMT, PID_VIDEO]);
    let d = crate::ts::demux::demux(ts).unwrap();
    assert!(d.pes[0].pid == PID_VIDEO && d.pes[0].random_access);
    let sets = crate::media::parameter_sets(crate::media::VideoCodec::H264, &d.pes[0].data);
    assert!(!sets.is_empty(), "SPS/PPS in front");
}

/// Below the threshold (a 0.7 s hole, a camera flip) `close` sends
/// every byte and closes no one, and `off` sends every byte of the
/// muxer through a long outage too: the output before SWIRL-161.
#[test]
fn short_holes_and_off_leave_the_output_as_it_was() {
    let short = without_video(4, 1_200_000, 1_900_000);
    let long = without_video(6, 1_200_000, 4_000_000);
    let runs = [
        (&short, VideoOutageMode::Off, 0),
        (&short, VideoOutageMode::Close, 0),
        (&long, VideoOutageMode::Off, 1),
    ];
    for (frames, mode, outages) in runs {
        let mut out = outage_output(mode);
        let (s, rx) = subscriber(100_000);
        out.subscribers.push(s);
        let got = per_frame(&mut out, frames, &rx).concat();
        assert_eq!(got, as_caller_gets(&plain_mux(frames)), "{mode:?}");
        assert_eq!(out.callers(), 1);
        assert_eq!(out.stats().video_outages, outages, "{mode:?}");
    }
}

/// `close`: the first audio frame past the threshold closes every
/// caller (their queues go, so their sender threads end, logging the
/// outage as the reason); a caller that attaches during the outage gets
/// nothing until the keyframe after it.
#[test]
fn close_drops_the_callers_at_the_threshold() {
    let frames = without_video(6, 1_200_000, 4_000_000);
    let mut out = outage_output(VideoOutageMode::Close);
    let (a, a_rx) = subscriber(100_000);
    let (b, b_rx) = subscriber(100_000);
    let reasons = [a.counters.clone(), b.counters.clone()];
    out.subscribers.push(a);
    out.subscribers.push(b);
    let mut late_rx = None;
    let mut late = Vec::new();
    for f in &frames {
        let before = out.callers();
        out.on_frame(f, release(f));
        if late_rx.is_none() {
            if f.frame_type == FrameType::Audio && f.capture_ts > OUTAGE_FROM_US {
                assert_eq!((before, out.callers()), (2, 0));
                for rx in [&a_rx, &b_rx] {
                    assert!(!drain(rx).is_empty(), "got the stream before");
                    assert_eq!(
                        rx.try_recv().unwrap_err(),
                        std::sync::mpsc::TryRecvError::Disconnected
                    );
                }
                for c in &reasons {
                    assert_eq!(c.close_reason(), CloseReason::VideoOutage);
                }
                let (s, rx) = subscriber(100_000);
                out.subscribers.push(s);
                late_rx = Some(rx);
            } else {
                assert_eq!(out.callers(), 2, "at {} us", f.capture_ts);
            }
        }
        late.push(late_rx.as_ref().map(drain).unwrap_or_default());
    }
    let start = late.iter().position(|b| !b.is_empty()).unwrap();
    assert_eq!(
        (frames[start].frame_type, frames[start].capture_ts),
        (FrameType::VideoKey, 4_000_000)
    );
    assert_entry_point(&late[start]);
    assert_eq!(out.callers(), 1);
    assert_eq!(out.stats().video_outages, 1);
}

/// `close` with video back as a delta frame (a pause without an encoder
/// restart): the caller that attached during the outage cannot start
/// there, so the output asks for a keyframe; it starts at the next one.
#[test]
fn close_asks_for_a_keyframe_when_video_resumes_with_a_delta() {
    let frames = without_video(6, 1_200_000, 3_500_000);
    let mut out = outage_output(VideoOutageMode::Close);
    let (s, _rx) = subscriber(100_000);
    out.subscribers.push(s);
    let mut late_rx = None;
    let mut late = Vec::new();
    let mut wanted = Vec::new();
    for f in &frames {
        if out.on_frame(f, release(f)) {
            wanted.push(f.capture_ts);
        }
        if late_rx.is_none() && out.callers() == 0 {
            let (s, rx) = subscriber(100_000);
            out.subscribers.push(s);
            late_rx = Some(rx);
        }
        late.push(late_rx.as_ref().map(drain).unwrap_or_default());
    }
    assert_eq!(wanted, [3_500_000], "a keyframe is asked for at the delta");
    let start = late.iter().position(|b| !b.is_empty()).unwrap();
    assert_eq!(
        (frames[start].frame_type, frames[start].capture_ts),
        (FrameType::VideoKey, 4_000_000)
    );
    assert_entry_point(&late[start]);
    assert_eq!(out.stats().video_outages, 1);
}

/// The default threshold is 1.5 s: a 1.3 s video hole with audio going
/// on closes no one and leaves the bytes those of a bare muxer; a 1.7 s
/// hole closes the callers. (The default mode is `fill`, but the test
/// stream's SPS is a stub no skip frame can be made for, so it falls
/// back to `close`.)
#[test]
fn default_threshold_is_1500_ms() {
    assert_eq!(DEFAULT_VIDEO_OUTAGE_THRESHOLD, Duration::from_millis(1500));
    let short = without_video(6, 1_200_000, 2_500_000);
    let mut out = SessionOutput::new(sid(171), 16, Arc::default());
    let (s, rx) = subscriber(100_000);
    out.subscribers.push(s);
    let got = per_frame(&mut out, &short, &rx).concat();
    assert_eq!(got, as_caller_gets(&plain_mux(&short)));
    assert_eq!((out.callers(), out.stats().video_outages), (1, 0));
    assert!(out.fill_fallback, "no skip frames for the stub SPS");

    let long = without_video(6, 1_200_000, 2_900_000);
    let mut out = SessionOutput::new(sid(171), 16, Arc::default());
    let (s, _rx) = subscriber(100_000);
    out.subscribers.push(s);
    for f in &long {
        out.on_frame(f, release(f));
    }
    assert_eq!((out.callers(), out.stats().video_outages), (0, 1));
}

/// SWIRL-145: the session output hands each frame's release time to the
/// muxer. A phone clock 100 ppm fast for 5 minutes: on the release
/// clock the video PTS keep the release times' rate and one audio frame
/// is left out (30 ms of drift), counted in the session's and the
/// server's stats; `capture` keeps the phone's rate and drops nothing.
#[test]
fn release_times_reach_the_muxer() {
    let frames = crate::ts::tests::simulated(300, 100.0, |_| 0);
    for mode in [TimestampMode::Release, TimestampMode::Capture] {
        let stats = Arc::new(ServerStats::default());
        let mut out = SessionOutput::new(sid(145), 16, stats.clone()).with_timestamps(mode);
        let (s, rx) = subscriber(1 << 20);
        out.subscribers.push(s);
        let mut video = Vec::new();
        for r in &frames {
            out.on_frame(&r.frame, Some(r.release_us));
            let d = crate::ts::demux::demux(&drain(&rx)).unwrap();
            if let Some(p) = d.stream_pes(PID_VIDEO).next() {
                video.push((r.release_us, p.pts.unwrap()));
            }
        }
        let (r0, p0) = video[0];
        let (r1, p1) = *video.last().unwrap();
        let rate = (p1 - p0) as f64 / 90.0 / ((r1 - r0) as f64 / 1000.0);
        let ppm = (rate - 1.0) * 1e6;
        let o = out.stats();
        let snap = stats.snapshot();
        assert_eq!(snap.audio_drift_dropped, o.audio_drift_dropped);
        assert_eq!(snap.audio_drift_inserted, o.audio_drift_inserted);
        assert_eq!(snap.audio_resyncs, o.audio_resyncs);
        match mode {
            TimestampMode::Release => {
                assert!(ppm.abs() < 0.5, "{ppm}");
                assert_eq!((o.audio_drift_dropped, o.audio_drift_inserted), (1, 0));
            }
            TimestampMode::Capture => {
                assert!((ppm - 100.0).abs() < 0.5, "{ppm}");
                assert_eq!((o.audio_drift_dropped, o.audio_drift_inserted), (0, 0));
            }
        }
    }
}

#[test]
fn video_outage_modes_parse() {
    for (s, m) in [
        ("off", VideoOutageMode::Off),
        (" Close ", VideoOutageMode::Close),
        ("CLOSE", VideoOutageMode::Close),
        ("Fill", VideoOutageMode::Fill),
    ] {
        assert_eq!(VideoOutageMode::parse(s), Some(m));
        assert_eq!(VideoOutageMode::parse(m.as_str()), Some(m));
    }
    for s in ["on", "hold"] {
        assert_eq!(VideoOutageMode::parse(s), None, "{s}");
    }
    assert_eq!(
        VideoOutageConfig::default(),
        VideoOutageConfig {
            mode: VideoOutageMode::Fill,
            threshold: Duration::from_millis(1500),
        }
    );
}
