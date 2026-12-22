use super::*;

type Timed = Vec<(Duration, Vec<u8>)>;

/// `loops` times the fixture (5 s each, keyframes every second) as an
/// SRT sender's messages with their media time, without video in
/// `[from_us, to_us)`: the sender's camera stops while audio goes on
/// (our muxer keeps PSI and PCR-only packets on the video PID going).
fn relayed_hole(loops: usize, from_us: u64, to_us: u64) -> Timed {
    let video = [
        FrameType::VideoConfig,
        FrameType::VideoKey,
        FrameType::VideoDelta,
    ];
    let frames: Vec<_> = crate::fake_phone::repeat_av(&fixture_media(), 30.0, loops)
        .into_iter()
        .filter(|f| !(video.contains(&f.frame_type) && (from_us..to_us).contains(&f.ts_us)))
        .collect();
    timed_messages(&frames)
}

fn relay_output(mode: VideoOutageMode, gate: GateConfig) -> SessionOutput {
    SessionOutput::passthrough(RouteOwner::SrtInput(164), 16, Arc::default(), gate)
        .with_video_outage(VideoOutageConfig {
            mode,
            ..VideoOutageConfig::default()
        })
}

fn rai_missing(out: &SessionOutput) -> bool {
    match &out.source {
        Source::Passthrough(p) => p.rai_missing,
        Source::Mux(_) => unreachable!(),
    }
}

const MS: Duration = Duration::from_millis(1);

/// `close`: audio arriving for more than the threshold without video
/// payload closes every caller (PCR-only packets on the video PID and
/// PSI in the hole do not count as video).
#[test]
fn relayed_outage_closes_the_callers_at_the_threshold() {
    let msgs = relayed_hole(1, 1_500_000, 3_500_000);
    let in_hole = |t: &Duration| (1600 * MS..3400 * MS).contains(t);
    assert!(
        msgs.iter()
            .filter(|(t, _)| in_hole(t))
            .flat_map(|(_, m)| pids(m))
            .any(|p| p == PID_VIDEO),
        "PCR-only packets on the video PID in the hole"
    );
    let mut out = relay_output(VideoOutageMode::Close, GateConfig::default());
    let (a, a_rx) = subscriber(100_000);
    let (b, b_rx) = subscriber(100_000);
    let reasons = [a.counters.clone(), b.counters.clone()];
    out.subscribers.push(a);
    out.subscribers.push(b);
    let t0 = Instant::now();
    let mut closed_at = None;
    let mut before = Vec::new();
    for (t, m) in &msgs {
        out.on_ts_at(m, t0 + *t);
        if closed_at.is_none() {
            if out.callers() == 0 {
                closed_at = Some(*t);
            } else {
                before.extend_from_slice(m);
            }
        }
    }
    let at = closed_at.expect("the callers are closed");
    assert!(at > 3000 * MS && at < 3150 * MS, "closed at {at:?}");
    for rx in [&a_rx, &b_rx] {
        assert!(drain(rx) == before, "every byte up to the outage");
        assert_eq!(
            rx.try_recv().unwrap_err(),
            std::sync::mpsc::TryRecvError::Disconnected
        );
    }
    for c in &reasons {
        assert_eq!(c.close_reason(), CloseReason::VideoOutage);
    }
    assert_eq!(out.stats().video_outages, 1);
    assert_eq!(out.passthrough_stats().unwrap().video_outages, 1);
}

/// `close`: a caller that attaches during an outage longer than the
/// gate's wait bound (3 s) gets nothing from the hole: with the gate on
/// it starts at the first random access point after video is back, PAT
/// and PMT in front; with the gate off at the message where video is
/// back. Neither the bound nor `rai_missing` start it early.
#[test]
fn caller_attaching_during_a_relayed_outage_waits_for_video() {
    // Video back at 6.5 s with a delta frame, next keyframe at 7 s.
    let msgs = relayed_hole(2, 1_500_000, 6_500_000);
    for enabled in [true, false] {
        let gate = GateConfig {
            enabled,
            ..GateConfig::default()
        };
        let mut out = relay_output(VideoOutageMode::Close, gate);
        let (a, _a_rx) = subscriber(100_000);
        out.subscribers.push(a);
        let t0 = Instant::now();
        let mut late = None;
        let mut got: Vec<(Duration, Vec<u8>)> = Vec::new();
        for (t, m) in &msgs {
            out.on_ts_at(m, t0 + *t);
            match &late {
                None if out.callers() == 0 => {
                    assert!(*t < 3150 * MS, "{t:?}");
                    let (mut s, rx) = subscriber(100_000);
                    s.waiting_since = t0 + *t;
                    out.subscribers.push(s);
                    late = Some(rx);
                }
                None => {}
                Some(rx) => got.push((*t, drain(rx))),
            }
        }
        let first = got.iter().position(|(_, b)| !b.is_empty()).unwrap();
        let (start, bytes) = &got[first];
        let all: Vec<u8> = got[first..].iter().flat_map(|(_, b)| b.clone()).collect();
        let d = crate::ts::demux::demux(&all).unwrap();
        assert_eq!(d.cc_errors, 0, "gate {enabled}");
        let p = out.passthrough_stats().unwrap();
        if enabled {
            assert!(
                (7000 * MS..7100 * MS).contains(start),
                "starts at the keyframe after the outage: {start:?}"
            );
            assert_eq!(pids(bytes)[..3], [PID_PAT, PID_PMT, PID_VIDEO]);
            assert!(d.pes[0].pid == PID_VIDEO && d.pes[0].random_access);
            // The first caller started at the stream's first keyframe.
            assert_eq!((p.gate_starts, p.plain_starts), (2, 0));
        } else {
            assert!(
                (6500 * MS..6600 * MS).contains(start),
                "starts where video is back: {start:?}"
            );
            assert!(pids(bytes).contains(&PID_VIDEO));
            assert!(d.stream_pes(PID_VIDEO).next().is_some());
            assert_eq!(p.plain_starts, 2);
        }
        assert!(
            !rai_missing(&out),
            "the outage does not count as no indicator"
        );
        assert_eq!(out.callers(), 1);
        assert_eq!(p.video_outages, 1);
    }
}

/// Below the threshold (a 0.7 s hole, a camera flip) `close` relays
/// every byte and closes no one; `off` relays every byte through a long
/// outage too (it is still logged and counted).
#[test]
fn relayed_short_holes_and_off_leave_the_bytes_as_they_were() {
    let short = relayed_hole(1, 1_500_000, 2_200_000);
    let long = relayed_hole(1, 1_500_000, 3_500_000);
    let runs = [
        (&short, VideoOutageMode::Close, 0),
        (&short, VideoOutageMode::Off, 0),
        (&long, VideoOutageMode::Off, 1),
    ];
    for (msgs, mode, outages) in runs {
        let mut out = relay_output(mode, GateConfig::default());
        let (s, rx) = subscriber(100_000);
        out.subscribers.push(s);
        let t0 = Instant::now();
        for (t, m) in msgs {
            out.on_ts_at(m, t0 + *t);
        }
        assert!(drain(&rx) == concat(msgs), "{mode:?}");
        assert_eq!(out.callers(), 1, "{mode:?}");
        assert_eq!(out.stats().video_outages, outages, "{mode:?}");
    }
}

/// The PMT of `p` (a PMT packet of our muxer) without the video stream.
fn audio_only_pmt(p: &mut [u8]) {
    let mut sec = vec![
        0x02, 0, 0, 0x00, 0x01, 0xc1, 0x00, 0x00, 0xe1, 0x01, 0xf0, 0x00, 0x0f, 0xe1, 0x01, 0xf0,
        0x00,
    ];
    let len = sec.len() - 3 + 4;
    sec[1] = 0xb0 | (len >> 8) as u8;
    sec[2] = len as u8;
    let crc = crate::ts::crc32_mpeg2(&sec);
    sec.extend_from_slice(&crc.to_be_bytes());
    assert_eq!(p[3] & 0x30, 0x10, "payload only");
    p[4] = 0;
    p[5..5 + sec.len()].copy_from_slice(&sec);
    p[5 + sec.len()..].fill(0xff);
}

/// A program without video (a PMT without a video stream) is never
/// closed, however long audio goes on without the video PID's payload.
#[test]
fn audio_only_relay_is_never_closed() {
    let mut msgs = relayed_hole(1, 1_500_000, 3_500_000);
    for (_, m) in &mut msgs {
        for p in m.chunks_mut(TS_PACKET_LEN) {
            if pids(p)[0] == PID_PMT && p[1] & 0x40 != 0 {
                audio_only_pmt(p);
            }
        }
    }
    let mut out = relay_output(VideoOutageMode::Close, GateConfig::default());
    let (s, rx) = subscriber(100_000);
    out.subscribers.push(s);
    let t0 = Instant::now();
    for (t, m) in &msgs {
        out.on_ts_at(m, t0 + *t);
    }
    match &out.source {
        Source::Passthrough(p) => assert!(p.gate.audio_only()),
        Source::Mux(_) => unreachable!(),
    }
    assert!(drain(&rx) == concat(&msgs));
    assert_eq!((out.callers(), out.stats().video_outages), (1, 0));
}

/// Null packets, PSI and PCR-only packets alone in a video hole (no
/// audio either) are no outage.
#[test]
fn null_packets_and_psi_alone_are_no_outage() {
    let mut msgs = relayed_hole(1, 1_500_000, 3_500_000);
    let mut null = [0xffu8; TS_PACKET_LEN];
    null[..4].copy_from_slice(&[0x47, 0x1f, 0xff, 0x10]);
    for (t, m) in &mut msgs {
        if (1500 * MS..3500 * MS).contains(t) {
            for p in m.chunks_mut(TS_PACKET_LEN) {
                if pids(p)[0] == PID_AUDIO {
                    p.copy_from_slice(&null);
                }
            }
        }
    }
    let mut out = relay_output(VideoOutageMode::Close, GateConfig::default());
    let (s, rx) = subscriber(100_000);
    out.subscribers.push(s);
    let t0 = Instant::now();
    for (t, m) in &msgs {
        out.on_ts_at(m, t0 + *t);
    }
    assert!(drain(&rx) == concat(&msgs));
    assert_eq!((out.callers(), out.stats().video_outages), (1, 0));
}
