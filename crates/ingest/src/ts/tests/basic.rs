use super::*;

#[test]
fn helpers() {
    assert_eq!(us_to_90k(1_000_000), 90_000);
    assert_eq!(us_to_90k(33_333), 3000); // 2999.97
    assert_eq!(us_to_90k(11), 1); // 0.99
    assert_eq!(us_to_90k(5), 0);
    // CRC-32/MPEG-2 check value.
    assert_eq!(crc32_mpeg2(b"123456789"), 0x0376_e6e7);
    let ts = timestamp_bytes(2, 0x1_2345_6789);
    assert_eq!(ts[0] & 0xf1, 0x21);
    assert_eq!(ts[2] & 1, 1);
}

#[test]
fn full_stream_demuxes_with_correct_timing() {
    let base = 7_000_000_000;
    let mut frames = stream(3, base);
    // Video ends before audio: the PCR keeps coming.
    frames.extend((140..150).map(|i| {
        frame(
            FrameType::Audio,
            base + i * 1024 * 1_000_000 / 48_000,
            &[0x21; 300],
        )
    }));
    let mut m = TsMuxer::new(0);
    let (ts, ra) = mux_all(&mut m, &frames);
    let d = demux(&ts).unwrap();
    assert_eq!(d.cc_errors, 0, "continuity counters");
    assert_eq!(d.pat_packets[0], 0, "starts with the PAT");
    assert_eq!(d.pmt_pid, Some(PID_PMT));
    assert_eq!(d.pcr_pid, Some(PID_VIDEO));
    assert_eq!(
        d.streams,
        [
            (PID_VIDEO, STREAM_TYPE_H264),
            (PID_AUDIO, STREAM_TYPE_AAC_ADTS)
        ]
    );
    assert!(d.pmt_versions.iter().all(|&v| v == 0));
    let video: Vec<_> = d.stream_pes(PID_VIDEO).collect();
    let audio: Vec<_> = d.stream_pes(PID_AUDIO).collect();
    assert_eq!(video.len(), 90);
    assert_eq!(audio.len(), 150);
    assert_eq!(ra.iter().filter(|&&r| r).count(), 3);
    // PTS: 1.4 s start, exact frame spacing, no DTS (= PTS).
    for (i, p) in video.iter().enumerate() {
        assert_eq!(p.stream_id, STREAM_ID_VIDEO);
        assert_eq!(
            p.pts,
            Some(PTS_OFFSET + us_to_90k(i as u64 * 1_000_000 / 30))
        );
        assert_eq!(p.dts, None);
        assert_eq!(p.random_access, i % 30 == 0);
        // AUD first; keyframes carry SPS/PPS after it.
        assert!(p.data.starts_with(H264_AUD));
        if i % 30 == 0 {
            assert!(p.data[H264_AUD.len()..].starts_with(SPS_PPS));
            assert!(
                d.pat_packets.contains(&(p.first_packet - 2)),
                "PAT, PMT, keyframe"
            );
        }
    }
    for (i, p) in audio.iter().take(140).enumerate() {
        assert_eq!(p.stream_id, STREAM_ID_AUDIO);
        assert_eq!(
            p.pts,
            Some(PTS_OFFSET + us_to_90k(i as u64 * 1024 * 1_000_000 / 48_000))
        );
        let f = media::adts_frames(&p.data).unwrap();
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].payload.len(), 300 + i % 5);
    }
    // PAT/PMT: before every keyframe and at most 100 ms apart.
    assert!(
        d.pat_count >= 27 && d.pat_count == d.pmt_count,
        "{}",
        d.pat_count
    );
    // PCR: on the video PID, monotonic, at most 40 ms apart, behind the
    // PTS of what follows.
    let mut prev: Option<u64> = None;
    for &(_, pcr) in &d.pcrs {
        if let Some(p) = prev {
            assert!(pcr >= p);
            assert!(pcr - p <= PCR_MAX_INTERVAL, "PCR gap {} ticks", pcr - p);
        }
        prev = Some(pcr);
    }
    assert_eq!(d.pcrs[0].1, PTS_OFFSET - PCR_DELAY);
    assert_eq!(m.stats().video_frames, 90);
    assert_eq!(m.stats().audio_frames, 150);
}

#[test]
fn packet_layout_and_stuffing() {
    let mut m = TsMuxer::new(0);
    m.push(&frame(FrameType::VideoConfig, 0, SPS_PPS));
    m.push(&frame(FrameType::AudioConfig, 0, ASC));
    // Payload sizes around the packet boundaries, so every stuffing
    // length (0, 1, 2, many) occurs.
    let mut ts = Vec::new();
    let key = m.push(&frame(FrameType::VideoKey, 0, &idr(100))).unwrap();
    assert!(key.random_access);
    ts.extend_from_slice(key.bytes);
    for n in 150..400 {
        let f = frame(FrameType::Audio, n as u64 * 1000, &vec![0x33; n]);
        ts.extend_from_slice(m.push(&f).unwrap().bytes);
    }
    let d = demux(&ts).unwrap();
    assert_eq!(d.cc_errors, 0);
    let audio: Vec<_> = d.stream_pes(PID_AUDIO).collect();
    assert_eq!(audio.len(), 250);
    for (i, p) in audio.iter().enumerate() {
        let f = media::adts_frames(&p.data).unwrap();
        assert_eq!(f[0].payload, vec![0x33; 150 + i]);
    }
    // The keyframe's first packet: PAT, PMT, then video with PUSI,
    // RAI and PCR.
    let p = &ts[2 * 188..3 * 188];
    assert_eq!(p[1] & 0x40, 0x40);
    assert_eq!((u16::from(p[1] & 0x1f) << 8) | u16::from(p[2]), PID_VIDEO);
    assert_eq!(p[3] & 0x30, 0x30);
    assert_eq!(p[5] & 0x50, 0x50);
    // PCR-only packets keep the counter (they have no payload).
    assert!(d.pcrs.len() > 1);
}

#[test]
fn waits_for_keyframe_and_recovers_after_gap() {
    let mut m = TsMuxer::new(0);
    assert!(m.push(&frame(FrameType::Audio, 0, &[1; 10])).is_none());
    assert!(
        m.push(&frame(FrameType::VideoDelta, 0, &p_frame(10)))
            .is_none()
    );
    // Keyframe without any parameter sets: undecodable, skipped.
    assert!(m.push(&frame(FrameType::VideoKey, 0, &idr(10))).is_none());
    m.push(&frame(FrameType::VideoConfig, 0, SPS_PPS));
    assert!(
        m.push(&frame(FrameType::Audio, 0, &[1; 10])).is_none(),
        "no ASC yet / not started"
    );
    assert!(
        m.push(&frame(FrameType::VideoKey, 33_333, &idr(10)))
            .unwrap()
            .random_access
    );
    assert!(
        m.push(&frame(FrameType::VideoDelta, 66_666, &p_frame(10)))
            .is_some()
    );
    m.video_gap();
    assert!(
        m.push(&frame(FrameType::VideoDelta, 99_999, &p_frame(10)))
            .is_none()
    );
    // Audio config after the start: the next PSI carries a new PMT
    // version with the audio stream.
    m.push(&frame(FrameType::AudioConfig, 100_000, ASC));
    let a = m.push(&frame(FrameType::Audio, 100_000, &[1; 10])).unwrap();
    let d = demux(a.bytes).unwrap();
    assert_eq!(d.pmt_versions, [1]);
    assert_eq!(d.streams.len(), 2);
    assert!(
        m.push(&frame(FrameType::VideoKey, 133_333, &idr(10)))
            .is_some()
    );
    let s = m.stats();
    assert_eq!((s.video_frames, s.video_skipped), (3, 3));
    assert_eq!((s.audio_frames, s.audio_skipped), (1, 2));
    // Other feeds are ignored.
    let mut other = frame(FrameType::VideoKey, 0, &idr(10));
    other.feed_id = 1;
    assert!(m.push(&other).is_none());
}

#[test]
fn in_band_params_and_existing_aud_are_kept_as_is() {
    let mut m = TsMuxer::new(0);
    m.push(&frame(FrameType::VideoConfig, 0, SPS_PPS));
    let au = [H264_AUD, SPS_PPS, &idr(20)].concat();
    let ts = m
        .push(&frame(FrameType::VideoKey, 0, &au))
        .unwrap()
        .bytes
        .to_vec();
    let d = demux(&ts).unwrap();
    assert_eq!(d.pes[0].data, au);
}

#[test]
fn hevc_stream_type_and_aud() {
    let vps_sps = [0, 0, 0, 1, 0x40, 0x01, 0x0c, 0, 0, 0, 1, 0x42, 0x01, 0x01];
    let irap = [0, 0, 1, 0x26, 0x01, 0xaf, 0x11];
    let mut m = TsMuxer::new(0);
    m.push(&frame(FrameType::VideoConfig, 0, &vps_sps));
    let ts = m
        .push(&frame(FrameType::VideoKey, 0, &irap))
        .unwrap()
        .bytes
        .to_vec();
    let d = demux(&ts).unwrap();
    assert_eq!(d.streams, [(PID_VIDEO, STREAM_TYPE_HEVC)]);
    assert_eq!(d.pes[0].data, [HEVC_AUD, &vps_sps, &irap].concat());
}

#[test]
fn audio_holes_are_filled_with_silence() {
    let frames = stream(3, 5_000_000_000);
    // 1 missing (10), 5 missing (40..45), 2 missing (100, 101), and
    // one right after a keyframe's configs (frame 47 is near 1 s).
    let lost = |i: usize| i == 10 || (40..45).contains(&i) || i == 100 || i == 101;
    let mut m = TsMuxer::new(0);
    let (ts, _) = mux_all(&mut m, &drop_audio(&frames, lost));
    let d = demux(&ts).unwrap();
    assert_eq!(d.cc_errors, 0);
    let audio = audio_units(&d);
    assert_eq!(audio.len(), 140, "every slot has a frame");
    // Continuous: every step is one AAC frame (1920 ticks at 48 kHz).
    for (i, w) in audio.windows(2).enumerate() {
        assert_eq!(w[1].0 - w[0].0, 1920, "PTS step after audio frame {i}");
    }
    assert_eq!(audio[0].0, PTS_OFFSET);
    for (i, (_, data)) in audio.iter().enumerate() {
        if lost(i) {
            assert_eq!(data, crate::silence::SILENT_LC_STEREO, "slot {i}");
        } else {
            assert_eq!(data.len(), 300 + i % 5, "slot {i} is the real frame");
        }
    }
    let s = m.stats();
    assert_eq!((s.audio_frames, s.audio_silence_frames), (132, 8));
    assert_eq!(s.audio_gaps_unfilled, 0);
    // The PCR rules still hold.
    for w in d.pcrs.windows(2) {
        assert!(w[1].1 >= w[0].1 && w[1].1 - w[0].1 <= PCR_MAX_INTERVAL);
    }
    // Video is untouched.
    assert_eq!(d.stream_pes(PID_VIDEO).count(), 90);
}

#[test]
fn silent_frames_go_out_with_the_next_real_frame() {
    let mut m = TsMuxer::new(0);
    m.push(&frame(FrameType::VideoConfig, 0, SPS_PPS));
    m.push(&frame(FrameType::AudioConfig, 0, ASC));
    m.push(&frame(FrameType::VideoKey, 0, &idr(10))).unwrap();
    let a0 = m.push(&frame(FrameType::Audio, 0, &[1; 10])).unwrap();
    assert_eq!(a0.silence_frames, 0);
    // Frames 1 to 3 missing.
    let a4 = m
        .push(&frame(FrameType::Audio, 4 * 21_333, &[1; 10]))
        .unwrap();
    assert_eq!(a4.silence_frames, 3);
    let d = demux(a4.bytes).unwrap();
    let pts: Vec<_> = d.stream_pes(PID_AUDIO).map(|p| p.pts.unwrap()).collect();
    assert_eq!(
        pts,
        (1..=4).map(|k| PTS_OFFSET + k * 1920).collect::<Vec<_>>()
    );
}

#[test]
fn small_jitter_and_long_holes_are_not_filled() {
    // Audio timestamps off by up to +-5 ms each (so steps between 11
    // and 31 ms, under 1.5 frames): nothing is inserted.
    let mut frames = stream(3, 5_000_000_000);
    let mut n = 0u64;
    for f in frames.iter_mut().filter(|f| is_audio(f)) {
        n += 1;
        let jitter = (n * 7919 % 11) * 1_000; // 0..10 ms
        f.capture_ts = f.capture_ts + jitter - 5_000;
    }
    let mut m = TsMuxer::new(0);
    mux_all(&mut m, &frames);
    assert_eq!(m.stats().audio_silence_frames, 0);
    assert_eq!(m.stats().audio_frames, 140);

    // A 3 s hole (an outage, not loss) stays a hole.
    let frames = stream(6, 5_000_000_000);
    let hole = |i: usize| (40..181).contains(&i); // 141 frames, 3.0 s
    let mut m = TsMuxer::new(0);
    let (ts, _) = mux_all(&mut m, &drop_audio(&frames, hole));
    let audio = audio_units(&demux(&ts).unwrap());
    assert_eq!(audio.len(), 281 - 141);
    assert_eq!(audio[40].0 - audio[39].0, 142 * 1920);
    let s = m.stats();
    assert_eq!((s.audio_silence_frames, s.audio_gaps_unfilled), (0, 1));
}

#[test]
fn unsupported_audio_config_is_not_filled() {
    // AAC-LC 48 kHz, 6 channels: no silent frame.
    let asc_51 = AudioSpecificConfig {
        object_type: 2,
        sampling_index: 3,
        channel_config: 6,
    }
    .to_bytes();
    let mut m = TsMuxer::new(0);
    m.push(&frame(FrameType::VideoConfig, 0, SPS_PPS));
    m.push(&frame(FrameType::AudioConfig, 0, &asc_51));
    m.push(&frame(FrameType::VideoKey, 0, &idr(10))).unwrap();
    m.push(&frame(FrameType::Audio, 0, &[1; 10])).unwrap();
    let a = m
        .push(&frame(FrameType::Audio, 3 * 21_333, &[1; 10]))
        .unwrap();
    assert_eq!(a.silence_frames, 0);
    let s = m.stats();
    assert_eq!((s.audio_silence_frames, s.audio_gaps_unfilled), (0, 1));
}

#[test]
fn timestamps_before_the_start_are_handled() {
    let mut m = TsMuxer::new(0);
    m.push(&frame(FrameType::VideoConfig, 10_000_000, SPS_PPS));
    m.push(&frame(FrameType::AudioConfig, 10_000_000, ASC));
    m.push(&frame(FrameType::VideoKey, 10_000_000, &idr(10)))
        .unwrap();
    // Slightly earlier audio (encoder delay): still representable.
    let a = m
        .push(&frame(FrameType::Audio, 9_990_000, &[1; 10]))
        .unwrap();
    let d = demux(a.bytes).unwrap();
    assert_eq!(d.pes[0].pts, Some(PTS_OFFSET - 900));
    // Far before the start: dropped.
    assert!(
        m.push(&frame(FrameType::Audio, 1_000_000, &[1; 10]))
            .is_none()
    );
}

/// SWIRL-204 (M1): video carrying 100 000 PPS units with distinct ids
/// (1000 per access unit) does not grow the skip-frame generator's
/// tables past the standards' maximum (256 H.264, 64 HEVC PPS).
#[test]
fn many_pps_ids_keep_the_skip_frame_tables_bounded() {
    use crate::skip_frame::tests::pps_nal;
    // An HEVC VPS (enough for the codec), IDR_W_RADL and TRAIL_R heads.
    const HEVC_VPS: &[u8] = &[0, 0, 0, 1, 0x40, 0x01, 0x0c, 0x01];
    for (codec, config, max_pps) in [
        (VideoCodec::H264, SPS_PPS, 256),
        (VideoCodec::Hevc, HEVC_VPS, 64),
    ] {
        let mut m = TsMuxer::new(0);
        m.push(&frame(FrameType::VideoConfig, 0, config));
        let mut muxed = 0;
        for au in 0..100u32 {
            let mut data = Vec::new();
            for id in au * 1000..(au + 1) * 1000 {
                data.extend(pps_nal(codec, id, 0));
            }
            let key = au == 0;
            match (codec, key) {
                (VideoCodec::H264, true) => data.extend(idr(10)),
                (VideoCodec::H264, false) => data.extend(p_frame(10)),
                (VideoCodec::Hevc, true) => data.extend([0, 0, 1, 0x26, 0x01, 0xaf, 0x10]),
                (VideoCodec::Hevc, false) => data.extend([0, 0, 1, 0x02, 0x01, 0xd0, 0x10]),
            }
            let ft = if key {
                FrameType::VideoKey
            } else {
                FrameType::VideoDelta
            };
            if m.push(&frame(ft, u64::from(au) * 33_333, &data)).is_some() {
                muxed += 1;
            }
        }
        assert_eq!(muxed, 100, "{codec}: every access unit muxed");
        let skip = m.skip.as_ref().expect("a skip-frame generator");
        assert_eq!(skip.codec(), codec);
        let (_, _, pps) = skip.table_sizes();
        assert_eq!(pps, max_pps, "{codec}: PPS table at the standard maximum");
    }
}

#[test]
fn timestamp_modes_parse() {
    assert_eq!(TimestampMode::default(), TimestampMode::Release);
    for m in [TimestampMode::Release, TimestampMode::Capture] {
        assert_eq!(TimestampMode::parse(m.as_str()), Some(m));
    }
    assert_eq!(
        TimestampMode::parse(" CAPTURE "),
        Some(TimestampMode::Capture)
    );
    assert_eq!(TimestampMode::parse("phone"), None);
}

#[test]
fn short_psi_section_is_an_error_not_a_panic() {
    // SWIRL-445: a PAT section of length 4..=8 with a valid CRC used to
    // panic on the body slice.
    for len in 4u8..9 {
        let mut p = [0xffu8; TS_PACKET_LEN];
        p[..4].copy_from_slice(&[0x47, 0x40, 0x00, 0x10]); // PID 0, PUSI, payload, cc 0
        p[4] = 0; // pointer field
        let s = 5;
        p[s..s + 3].copy_from_slice(&[0x00, 0xb0, len]);
        let crc_at = s + 3 + usize::from(len) - 4;
        let crc = crc32_mpeg2(&p[s..crc_at]);
        p[crc_at..crc_at + 4].copy_from_slice(&crc.to_be_bytes());
        assert!(
            matches!(demux(&p), Err(super::demux::DemuxError::Section(0))),
            "section length {len}"
        );
    }
}
