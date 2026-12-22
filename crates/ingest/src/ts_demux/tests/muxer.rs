use super::*;

/// The access unit without the AUD and parameter sets the muxer adds.
fn strip_added(au: &[u8]) -> Vec<u8> {
    let mut v = Vec::new();
    for n in media::nal_units(au) {
        let t = VideoCodec::H264.nal_type(n.unit[0]);
        if !matches!(t, media::H264_AUD | media::H264_SPS | media::H264_PPS) {
            v.extend_from_slice(n.span);
        }
    }
    v
}

#[test]
fn round_trip_through_our_muxer() {
    let input = fixture_frames();
    let ts = mux(&input);
    let (events, d) = run(&ts);
    let out = frames(&events);
    check_rules(&out);
    let st = d.stats();
    assert_eq!(st.cc_errors, 0);
    assert_eq!(st.video_gaps, 0);
    assert_eq!(st.reordered_frames, 0);
    assert_eq!(d.program().unwrap().video, Some(VideoCodec::H264));
    assert!(d.program().unwrap().audio);
    assert!(
        !events
            .iter()
            .any(|e| matches!(e, DemuxEvent::Discontinuity | DemuxEvent::BFrames))
    );

    // Video: every frame, same types, same payload, same timing.
    let vin: Vec<&Frame> = input
        .iter()
        .filter(|f| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta))
        .collect();
    let vout: Vec<&&Frame> = out
        .iter()
        .filter(|f| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta))
        .collect();
    assert_eq!(vin.len(), vout.len());
    let (t_in, t_out) = (vin[0].capture_ts, vout[0].capture_ts);
    for (a, b) in vin.iter().zip(&vout) {
        assert_eq!(a.frame_type, b.frame_type);
        assert_eq!(strip_added(&a.data), strip_added(&b.data));
        let (da, db) = (a.capture_ts - t_in, b.capture_ts - t_out);
        assert!(da.abs_diff(db) <= 12, "{da} vs {db}");
    }
    // Video config: the parameter sets of the input.
    let vc_in = input
        .iter()
        .find(|f| f.frame_type == FrameType::VideoConfig)
        .unwrap();
    assert_eq!(out[0].data, vc_in.data);
    // Audio: every frame from the first keyframe on, same payload and
    // timing; the config.
    let ain: Vec<&Frame> = input
        .iter()
        .filter(|f| f.frame_type == FrameType::Audio && f.capture_ts >= t_in)
        .collect();
    let aout: Vec<&&Frame> = out
        .iter()
        .filter(|f| f.frame_type == FrameType::Audio)
        .collect();
    assert_eq!(ain.len(), aout.len());
    for (a, b) in ain.iter().zip(&aout) {
        assert_eq!(a.data, b.data);
        let (da, db) = (a.capture_ts - t_in, b.capture_ts - t_out);
        assert!(da.abs_diff(db) <= 12, "{da} vs {db}");
    }
    let ac_in = input
        .iter()
        .find(|f| f.frame_type == FrameType::AudioConfig)
        .unwrap();
    let ac_out = out
        .iter()
        .find(|f| f.frame_type == FrameType::AudioConfig)
        .unwrap();
    assert_eq!(ac_in.data, ac_out.data);
    // Every keyframe has its configs again.
    let keys = out
        .iter()
        .filter(|f| f.frame_type == FrameType::VideoKey)
        .count();
    assert!(keys >= 5, "{keys}");
    assert_eq!(st.video_configs, keys as u64);
    assert_eq!(st.audio_configs, keys as u64);
}

#[test]
fn tags_name_the_message_of_the_pes_start() {
    let ts = mux(&fixture_frames());
    let (events, _) = run(&ts);
    let mut last = 0;
    for e in &events {
        if let DemuxEvent::Frame { frame, tag } = e
            && matches!(
                frame.frame_type,
                FrameType::VideoKey | FrameType::VideoDelta
            )
        {
            assert!(*tag >= last, "decode order");
            last = *tag;
        }
    }
    assert!(last > 10);
}

fn fixture_ts(name: &str) -> Vec<u8> {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    std::fs::read(dir.join(name)).expect("fixture")
}

/// ffmpeg's TS: 60 video frames (2 keyframes), 95 AAC frames.
fn check_ffmpeg(name: &str, codec: VideoCodec, b_frames: bool) {
    let (events, d) = run(&fixture_ts(name));
    let out = frames(&events);
    check_rules(&out);
    let st = d.stats();
    assert_eq!(d.program().unwrap().video, Some(codec));
    assert_eq!(st.cc_errors + st.video_gaps + st.bad_packets, 0, "{st:?}");
    assert_eq!(st.video_frames, 60, "{st:?}");
    assert_eq!(st.keyframes, 2, "{st:?}");
    assert_eq!(media::detect_codec(&out[0].data), Some(codec));
    // All audio from the first keyframe's time on (ffmpeg starts audio
    // a little before video).
    assert!((93..=95).contains(&st.audio_frames), "{st:?}");
    let ac = out
        .iter()
        .find(|f| f.frame_type == FrameType::AudioConfig)
        .unwrap();
    assert_eq!(ac.data, [0x11, 0x90], "AAC-LC 48 kHz stereo");
    let video: Vec<&Frame> = out
        .iter()
        .copied()
        .filter(|f| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta))
        .collect();
    // SWIRL-174: capture_ts is the decode time, rising; the PTS is
    // capture_ts + pts_offset, out of order with B-frames.
    assert!(video.windows(2).all(|w| w[1].capture_ts > w[0].capture_ts));
    let pts: Vec<u64> = video
        .iter()
        .map(|f| f.capture_ts + u64::from(f.pts_offset))
        .collect();
    let monotonic = pts.windows(2).all(|w| w[1] > w[0]);
    assert_eq!(st.reordered_frames > 0, b_frames, "{st:?}");
    assert_eq!(events.contains(&DemuxEvent::BFrames), b_frames);
    assert_eq!(monotonic, !b_frames, "PTS in decode order");
    assert_eq!(video.iter().any(|f| f.pts_offset > 0), b_frames);
    // Presentation times: every 1/30 s, once each.
    let mut sorted = pts.clone();
    sorted.sort_unstable();
    for w in sorted.windows(2) {
        assert!((33_300..=33_400).contains(&(w[1] - w[0])), "{w:?}");
    }
    let audio: Vec<u64> = out
        .iter()
        .filter(|f| f.frame_type == FrameType::Audio)
        .map(|f| f.capture_ts)
        .collect();
    for w in audio.windows(2) {
        assert!((21_300..=21_400).contains(&(w[1] - w[0])), "{w:?}");
    }
}

#[test]
fn ffmpeg_h264_without_b_frames() {
    check_ffmpeg("h264-nobf.ts", VideoCodec::H264, false);
}

#[test]
fn ffmpeg_h264_with_b_frames() {
    check_ffmpeg("h264-bf.ts", VideoCodec::H264, true);
}

#[test]
fn ffmpeg_hevc() {
    check_ffmpeg("hevc-nobf.ts", VideoCodec::Hevc, false);
}

#[test]
fn loss_on_the_video_pid_is_a_gap_until_the_next_keyframe() {
    let input = fixture_frames();
    let ts = mux(&input);
    let packets: Vec<&[u8]> = ts.chunks(TS_PACKET_LEN).collect();
    // Drop three video packets in the middle of the second GOP.
    let video: Vec<usize> = (0..packets.len())
        .filter(|&i| pid(packets[i]) == PID_VIDEO)
        .collect();
    let at = video[video.len() * 3 / 10];
    let mut cut = Vec::new();
    let mut dropped = 0;
    for (i, p) in packets.iter().enumerate() {
        if i >= at && pid(p) == PID_VIDEO && dropped < 3 {
            dropped += 1;
            continue;
        }
        cut.extend_from_slice(p);
    }
    let (events, d) = run(&cut);
    let st = d.stats();
    assert_eq!(st.cc_errors, 1);
    assert_eq!(st.video_gaps, 1);
    let gap = events
        .iter()
        .position(|e| *e == DemuxEvent::VideoGap)
        .unwrap();
    // After the gap: no delta until a config + keyframe; audio goes on.
    let after = frames(&events[gap..]);
    let first_video = after.iter().find(|f| f.frame_type.is_video()).unwrap();
    assert_eq!(first_video.frame_type, FrameType::VideoConfig);
    let key = after
        .iter()
        .position(|f| f.frame_type == FrameType::VideoKey)
        .unwrap();
    assert!(
        after[..key]
            .iter()
            .any(|f| f.frame_type == FrameType::Audio)
    );
    assert!(
        after[key..]
            .iter()
            .any(|f| f.frame_type == FrameType::VideoDelta)
    );
    let total = input
        .iter()
        .filter(|f| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta))
        .count() as u64;
    assert!(
        st.video_dropped > 1 && st.video_frames + st.video_dropped == total,
        "{st:?}"
    );
}

#[test]
fn duplicates_transport_errors_and_lost_messages() {
    let ts = mux(&fixture_frames());
    let packets: Vec<&[u8]> = ts.chunks(TS_PACKET_LEN).collect();
    let video: Vec<usize> = (0..packets.len())
        .filter(|&i| pid(packets[i]) == PID_VIDEO)
        .collect();
    // A duplicate is dropped quietly.
    let dup = video[40];
    let mut with_dup = Vec::new();
    for (i, p) in packets.iter().enumerate() {
        with_dup.extend_from_slice(p);
        if i == dup {
            with_dup.extend_from_slice(p);
        }
    }
    let (_, d) = run(&with_dup);
    assert_eq!((d.stats().duplicates, d.stats().video_gaps), (1, 0));
    // A transport error on a video packet is a gap.
    let mut tei = ts.clone();
    tei[video[40] * TS_PACKET_LEN + 1] |= 0x80;
    let (events, d) = run(&tei);
    assert_eq!((d.stats().transport_errors, d.stats().video_gaps), (1, 1));
    assert!(events.contains(&DemuxEvent::VideoGap));
    // Lost SRT messages: up to two are left to the counters.
    let mut d = TsDemuxer::new();
    let mut out = Vec::new();
    let half = ts.len() / MSG / 2 * MSG;
    d.push(&ts[..half], 0, &mut out);
    d.input_lost(2, &mut out);
    assert!(!out.contains(&DemuxEvent::VideoGap));
    d.input_lost(3, &mut out);
    assert!(out.contains(&DemuxEvent::VideoGap));
    d.push(&ts[half..], 1, &mut out);
    let after = frames(&out[out.iter().position(|e| *e == DemuxEvent::VideoGap).unwrap()..]);
    assert_eq!(
        after
            .iter()
            .find(|f| f.frame_type.is_video())
            .unwrap()
            .frame_type,
        FrameType::VideoConfig
    );
}
