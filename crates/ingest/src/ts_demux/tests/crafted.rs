use super::*;

// ----- hand-made TS -----

#[derive(Default)]
struct Ts {
    cc: HashMap<u16, u8>,
    out: Vec<u8>,
}

fn timestamp(prefix: u8, ts: u64) -> [u8; 5] {
    let ts = ts & (TIMESTAMP_MODULO - 1);
    [
        (prefix << 4) | (((ts >> 30) as u8 & 0x07) << 1) | 1,
        (ts >> 22) as u8,
        (((ts >> 15) as u8 & 0x7f) << 1) | 1,
        (ts >> 7) as u8,
        (((ts & 0x7f) as u8) << 1) | 1,
    ]
}

impl Ts {
    /// One packet: `payload` fits, the rest is adaptation stuffing.
    fn packet(&mut self, pid: u16, pusi: bool, discontinuity: bool, payload: &[u8]) {
        let cc = self.cc.entry(pid).or_insert(15);
        *cc = (*cc + 1) & 0x0f;
        let room = TS_PACKET_LEN - 4;
        let af = discontinuity || payload.len() < room;
        self.out.push(0x47);
        self.out
            .push(if pusi { 0x40 } else { 0 } | (pid >> 8) as u8);
        self.out.push(pid as u8);
        self.out.push(if af { 0x30 } else { 0x10 } | *cc);
        if af {
            let len = room - 1 - payload.len();
            self.out.push(len as u8);
            if len > 0 {
                self.out.push(if discontinuity { 0x80 } else { 0 });
                self.out.extend(std::iter::repeat_n(0xff, len - 1));
            }
        }
        self.out.extend_from_slice(payload);
    }

    fn psi(&mut self, pid: u16, mut s: Vec<u8>) {
        let len = s.len() - 3 + 4;
        s[1] = 0xb0 | ((len >> 8) as u8 & 0x0f);
        s[2] = len as u8;
        let crc = crc32_mpeg2(&s);
        s.extend_from_slice(&crc.to_be_bytes());
        let mut p = vec![0];
        p.extend_from_slice(&s);
        self.packet(pid, true, false, &p);
    }

    fn pat(&mut self) {
        self.psi(0, vec![0, 0, 0, 0, 1, 0xc1, 0, 0, 0, 1, 0xf0, 0x00]);
    }

    /// PMT on 0x1000, PCR on 0x100.
    fn pmt(&mut self, version: u8, streams: &[(u8, u16, &[u8])]) {
        let mut s = vec![
            0x02,
            0,
            0,
            0,
            1,
            0xc1 | (version << 1),
            0,
            0,
            0xe1,
            0x00,
            0xf0,
            0,
        ];
        for (t, pid, desc) in streams {
            s.push(*t);
            s.extend_from_slice(&(0xe000 | pid).to_be_bytes());
            s.extend_from_slice(&(0xf000 | desc.len() as u16).to_be_bytes());
            s.extend_from_slice(desc);
        }
        self.psi(0x1000, s);
    }

    fn pes(
        &mut self,
        pid: u16,
        pts: u64,
        dts: Option<u64>,
        payload: &[u8],
        bounded: bool,
        discontinuity: bool,
    ) {
        let mut pes = vec![
            0,
            0,
            1,
            if pid == PID_AUDIO { 0xc0 } else { 0xe0 },
            0,
            0,
            0x80,
        ];
        match dts {
            None => {
                pes.extend_from_slice(&[0x80, 5]);
                pes.extend_from_slice(&timestamp(2, pts));
            }
            Some(d) => {
                pes.extend_from_slice(&[0xc0, 10]);
                pes.extend_from_slice(&timestamp(3, pts));
                pes.extend_from_slice(&timestamp(1, d));
            }
        }
        pes.extend_from_slice(payload);
        if bounded {
            let l = (pes.len() - 6) as u16;
            pes[4..6].copy_from_slice(&l.to_be_bytes());
        }
        let first = if discontinuity { 182 } else { 184 };
        let (head, mut rest) = pes.split_at(first.min(pes.len()));
        self.packet(pid, true, discontinuity, head);
        while !rest.is_empty() {
            let (c, r) = rest.split_at(184.min(rest.len()));
            self.packet(pid, false, false, c);
            rest = r;
        }
    }

    fn video(&mut self, pts: u64, key: bool) {
        self.video_at(pts, None, key, false);
    }

    fn video_at(&mut self, pts: u64, dts: Option<u64>, key: bool, discontinuity: bool) {
        let mut au = vec![0, 0, 0, 1, 0x09, 0xf0];
        if key {
            au.extend_from_slice(SPS_PPS);
            au.extend_from_slice(&[0, 0, 1, 0x65, 0x88]);
        } else {
            au.extend_from_slice(&[0, 0, 1, 0x41, 0x9a]);
        }
        au.extend((0..400).map(|i| (i % 200) as u8 + 1));
        self.pes(PID_VIDEO, pts, dts, &au, false, discontinuity);
    }

    /// `n` ADTS frames (48 kHz stereo, CRC if asked) in one PES.
    fn audio(&mut self, pts: u64, n: usize, crc: bool) {
        let asc = AudioSpecificConfig::parse(&[0x11, 0x90]).unwrap();
        let mut payload = Vec::new();
        for k in 0..n {
            let body = vec![0x20 + k as u8; 50];
            let mut h = asc
                .adts_header(body.len() + if crc { 2 } else { 0 })
                .unwrap()
                .to_vec();
            if crc {
                h[1] &= 0xfe;
                h.extend_from_slice(&[0xab, 0xcd]);
            }
            payload.extend_from_slice(&h);
            payload.extend_from_slice(&body);
        }
        self.pes(PID_AUDIO, pts, None, &payload, true, false);
    }

    fn standard(&mut self) {
        self.pat();
        self.pmt(0, &[(0x1b, PID_VIDEO, &[]), (0x0f, PID_AUDIO, &[])]);
    }
}

#[test]
fn several_adts_frames_in_one_pes_and_crc_headers() {
    let mut t = Ts::default();
    t.standard();
    t.video(90_000, true);
    t.audio(90_000, 3, false);
    t.audio(90_000 + 3 * 1920, 2, true);
    t.video(93_000, false);
    let (events, d) = run(&t.out);
    let fs = frames(&events);
    let audio: Vec<&&Frame> = fs
        .iter()
        .filter(|f| f.frame_type == FrameType::Audio)
        .collect();
    assert_eq!(audio.len(), 5, "{:?}", d.stats());
    let base = audio[0].capture_ts;
    for (k, a) in audio.iter().enumerate() {
        let n = if k < 3 { k } else { k - 3 } as u8;
        assert_eq!(a.data, vec![0x20 + n; 50], "{k}: header and CRC stripped");
        let want = k as u64 * 21_333;
        assert!(
            (a.capture_ts - base).abs_diff(want) <= 12,
            "{k}: {}",
            a.capture_ts - base
        );
    }
}

#[test]
fn adts_frame_split_across_pes_packets() {
    let asc = AudioSpecificConfig::parse(&[0x11, 0x90]).unwrap();
    let mut adts = Vec::new();
    for k in 0..3u8 {
        adts.extend_from_slice(&asc.adts_header(60).unwrap());
        adts.extend(std::iter::repeat_n(k + 1, 60));
    }
    let mut t = Ts::default();
    t.standard();
    t.video(90_000, true);
    t.video(93_000, false);
    // 1.5 frames, then the rest.
    t.pes(PID_AUDIO, 90_000, None, &adts[..100], true, false);
    t.pes(PID_AUDIO, 90_000 + 1920, None, &adts[100..], true, false);
    t.video(96_000, false);
    let (events, _) = run(&t.out);
    let audio: Vec<&Frame> = frames(&events)
        .into_iter()
        .filter(|f| f.frame_type == FrameType::Audio)
        .collect();
    assert_eq!(audio.len(), 3);
    for (k, a) in audio.iter().enumerate() {
        assert_eq!(a.data, vec![k as u8 + 1; 60]);
    }
    assert!((audio[1].capture_ts - audio[0].capture_ts).abs_diff(21_333) <= 12);
    assert!((audio[2].capture_ts - audio[1].capture_ts).abs_diff(21_333) <= 12);
}

#[test]
fn pts_wrap_is_unwrapped() {
    let mut t = Ts::default();
    t.standard();
    let start = TIMESTAMP_MODULO - 3 * 3000;
    for i in 0..8u64 {
        t.video(start + i * 3000, i == 0);
    }
    let (events, d) = run(&t.out);
    assert_eq!(d.stats().discontinuities, 0);
    let v: Vec<u64> = frames(&events)
        .iter()
        .filter(|f| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta))
        .map(|f| f.capture_ts)
        .collect();
    assert_eq!(v.len(), 8);
    for w in v.windows(2) {
        assert!((w[1] - w[0]).abs_diff(33_333) <= 1, "{w:?}");
    }
}

#[test]
fn jumps_and_the_discontinuity_indicator_re_anchor() {
    let mut t = Ts::default();
    t.standard();
    t.video(90_000, true);
    t.video(93_000, false);
    // 10 s ahead.
    t.video(93_000 + 900_000, false);
    t.video(96_000 + 900_000, false);
    // Back, signalled on the PCR PID.
    t.video_at(10_000, None, false, true);
    t.video(13_000, false);
    let (events, d) = run(&t.out);
    assert_eq!(d.stats().discontinuities, 2);
    let kinds: Vec<&str> = events
        .iter()
        .filter_map(|e| match e {
            DemuxEvent::Frame { frame, .. } if frame.frame_type == FrameType::VideoDelta => {
                Some("d")
            }
            DemuxEvent::Frame { frame, .. } if frame.frame_type == FrameType::VideoKey => Some("k"),
            DemuxEvent::Discontinuity => Some("|"),
            _ => None,
        })
        .collect();
    assert_eq!(kinds.concat(), "kd|dd|dd");
    // Within each segment the times follow the PTS.
    let v: Vec<u64> = frames(&events)
        .iter()
        .filter(|f| f.frame_type == FrameType::VideoDelta)
        .map(|f| f.capture_ts)
        .collect();
    assert!((v[2] - v[1]).abs_diff(33_333) <= 1);
    assert!((v[4] - v[3]).abs_diff(33_333) <= 1);
    // A short step back (B-frames, interleaving) is no jump.
    let mut t = Ts::default();
    t.standard();
    // I P B B in decode order.
    t.video_at(96_000, Some(90_000), true, false);
    t.video_at(105_000, Some(93_000), false, false);
    t.video_at(99_000, Some(96_000), false, false);
    t.video_at(102_000, Some(99_000), false, false);
    let (events, d) = run(&t.out);
    assert_eq!(d.stats().discontinuities, 0);
    assert!(events.contains(&DemuxEvent::BFrames));
    assert_eq!(d.stats().reordered_frames, 4);
    let fs = frames(&events);
    // The configs go first, at the keyframe's DTS.
    let base = fs[0].capture_ts;
    let video: Vec<&&Frame> = fs
        .iter()
        .filter(|f| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta))
        .collect();
    assert_eq!(video.len(), 4);
    // SWIRL-174: capture_ts is the DTS (rising), the PTS rides as its
    // offset: in decode order 66.7, 166.7, 100, 133.3 ms.
    let dts: Vec<u64> = video.iter().map(|f| f.capture_ts - base).collect();
    let pts: Vec<u64> = video
        .iter()
        .map(|f| f.capture_ts + u64::from(f.pts_offset) - base)
        .collect();
    for (got, want) in dts.iter().zip([0u64, 33_333, 66_667, 100_000]) {
        assert!(got.abs_diff(want) <= 1, "{dts:?}");
    }
    for (got, want) in pts.iter().zip([66_667u64, 166_667, 100_000, 133_333]) {
        assert!(got.abs_diff(want) <= 1, "{pts:?}");
    }
    assert!(
        fs.iter()
            .filter(|f| matches!(
                f.frame_type,
                FrameType::VideoConfig | FrameType::AudioConfig
            ))
            .all(|f| f.pts_offset == 0 && f.capture_ts == base)
    );
}

/// SWIRL-174: a PTS before its DTS, or more than MAX_PTS_OFFSET_US after
/// it, is a broken access unit: a gap, deltas wait for the next keyframe.
#[test]
fn impossible_pts_offsets_are_gaps() {
    for (pts, dts) in [(95_000u64, 96_000u64), (96_000 + 90_001, 96_000)] {
        let mut t = Ts::default();
        t.standard();
        t.video_at(93_000, Some(90_000), true, false);
        t.video_at(pts, Some(dts), false, false);
        t.video_at(99_000, Some(99_000), false, false);
        let (events, d) = run(&t.out);
        let kinds: Vec<&str> = events
            .iter()
            .filter_map(|e| match e {
                DemuxEvent::Frame { frame, .. } if frame.frame_type == FrameType::VideoDelta => {
                    Some("d")
                }
                DemuxEvent::Frame { frame, .. } if frame.frame_type == FrameType::VideoKey => {
                    Some("k")
                }
                DemuxEvent::VideoGap => Some("g"),
                _ => None,
            })
            .collect();
        assert_eq!(kinds.concat(), "kg", "pts {pts} dts {dts}");
        assert_eq!(d.stats().video_dropped, 2);
        assert_eq!(d.stats().reorder_dropped, 1);
    }
}

/// SWIRL-174: a reordered access unit is at most MAX_REORDERED_AU, what a
/// plugin connection can fragment next to its offset; a larger one is a
/// gap. One without an offset keeps the old limit (MAX_VIDEO_PES).
#[test]
fn reordered_access_units_fit_the_plugin_fragments() {
    let info = |pts_offset| protocol::FrameInfo {
        feed_id: 0,
        frame_seq: 0,
        capture_ts: 0,
        frame_type: FrameType::VideoDelta,
        priority: 0,
        pts_offset,
    };
    let fits = |pts_offset, len| {
        let data = vec![1u8; len];
        protocol::fragment(info(pts_offset), &data, &mut 0).is_ok()
    };
    assert!(fits(1, MAX_REORDERED_AU));
    assert!(!fits(1, MAX_REORDERED_AU + 1));
    assert!(fits(0, MAX_REORDERED_AU + 1));

    let au = |len: usize| {
        let mut au = vec![0, 0, 0, 1, 0x41, 0x9a];
        au.resize(len, 7);
        au
    };
    // The big frame and the next delta, or a gap (deltas then wait).
    for (len, want) in [(MAX_REORDERED_AU, "kdd"), (MAX_REORDERED_AU + 1, "kg")] {
        let mut t = Ts::default();
        t.standard();
        t.video_at(93_000, Some(90_000), true, false);
        t.pes(
            PID_VIDEO,
            96_000 + 3_000,
            Some(96_000),
            &au(len),
            false,
            false,
        );
        t.video_at(102_000, Some(99_000), false, false);
        let (events, d) = run(&t.out);
        let kinds: Vec<&str> = events
            .iter()
            .filter_map(|e| match e {
                DemuxEvent::Frame { frame, .. } if frame.frame_type == FrameType::VideoDelta => {
                    Some("d")
                }
                DemuxEvent::Frame { frame, .. } if frame.frame_type == FrameType::VideoKey => {
                    Some("k")
                }
                DemuxEvent::VideoGap => Some("g"),
                _ => None,
            })
            .collect();
        assert_eq!(kinds.concat(), want, "{len} B");
        assert_eq!(
            d.stats().reorder_dropped,
            u64::from(want == "kg"),
            "{len} B"
        );
    }
}

#[test]
fn unsupported_audio_and_missing_video_are_reported() {
    let mut t = Ts::default();
    t.pat();
    t.pmt(0, &[(0x1b, PID_VIDEO, &[]), (0x11, PID_AUDIO, &[])]);
    let (events, d) = run(&t.out);
    let want = ProgramInfo {
        video: Some(VideoCodec::H264),
        unsupported_video: None,
        audio: false,
        unsupported_audio: Some(0x11),
        other_stream: Some(0x11),
        programs: 1,
    };
    assert_eq!(events, vec![DemuxEvent::Program(want)]);
    assert_eq!(d.program(), Some(want));
    // Opus in a private stream; MPEG-2 video.
    let mut t = Ts::default();
    t.pat();
    t.pmt(
        0,
        &[
            (0x02, PID_VIDEO, &[]),
            (0x06, PID_AUDIO, &[0x05, 4, b'O', b'p', b'u', b's']),
        ],
    );
    let (_, d) = run(&t.out);
    assert_eq!(
        d.program(),
        Some(ProgramInfo {
            video: None,
            unsupported_video: Some(0x02),
            audio: false,
            unsupported_audio: Some(0x06),
            other_stream: Some(0x02),
            programs: 1,
        })
    );
    // AAC next to AC-3: AAC is used, nothing to report.
    let mut t = Ts::default();
    t.pat();
    t.pmt(
        0,
        &[
            (0x81, 0x102, &[]),
            (0x1b, PID_VIDEO, &[]),
            (0x0f, PID_AUDIO, &[]),
        ],
    );
    let (_, d) = run(&t.out);
    assert_eq!(d.program().unwrap().unsupported_audio, None);
    assert!(d.program().unwrap().audio);
    // ... but the AC-3 is another stream (SWIRL-186: no remux).
    assert_eq!(d.program().unwrap().other_stream, Some(0x81));
    // Video and audio only: nothing else.
    let mut t = Ts::default();
    t.standard();
    let (_, d) = run(&t.out);
    assert_eq!(d.program().unwrap().other_stream, None);
    assert_eq!(d.program().unwrap().programs, 1);
}

#[test]
fn pmt_version_change_to_hevc_waits_for_its_keyframe() {
    const HEVC_PARAMS: &[u8] = &[
        0, 0, 0, 1, 0x40, 0x01, 0x0c, 0, 0, 0, 1, 0x42, 0x01, 0x01, 0, 0, 0, 1, 0x44, 0x01, 0xc1,
    ];
    let mut t = Ts::default();
    t.standard();
    t.video(90_000, true);
    t.video(93_000, false);
    t.pmt(1, &[(0x24, PID_VIDEO, &[]), (0x0f, PID_AUDIO, &[])]);
    // An HEVC delta, then a CRA keyframe (type 21) with VPS/SPS/PPS.
    let mut delta = vec![0, 0, 0, 1, 0x46, 0x01, 0x50, 0, 0, 1, 0x02, 0x01];
    delta.extend([7u8; 100]);
    t.pes(PID_VIDEO, 96_000, None, &delta, false, false);
    let mut key = HEVC_PARAMS.to_vec();
    key.extend_from_slice(&[0, 0, 1, 0x2a, 0x01]);
    key.extend([9u8; 100]);
    t.pes(PID_VIDEO, 99_000, None, &key, false, false);
    t.pes(PID_VIDEO, 102_000, None, &delta, false, false);
    let (events, d) = run(&t.out);
    let fs = frames(&events);
    let types: Vec<FrameType> = fs.iter().map(|f| f.frame_type).collect();
    use FrameType::*;
    assert_eq!(
        types,
        [VideoConfig, VideoKey, VideoConfig, VideoKey, VideoDelta]
    );
    // The H.264 delta before the PMT change is cut by it (open PES).
    assert!(events.contains(&DemuxEvent::VideoGap));
    assert_eq!(media::detect_codec(&fs[2].data), Some(VideoCodec::Hevc));
    assert_eq!(fs[2].data, HEVC_PARAMS);
    assert_eq!(d.program().unwrap().video, Some(VideoCodec::Hevc));
}

#[test]
fn nothing_before_a_keyframe_with_parameter_sets() {
    let mut t = Ts::default();
    t.standard();
    t.audio(80_000, 2, false);
    t.video(90_000, false);
    // An IDR without SPS/PPS and none seen yet.
    let mut idr = vec![0, 0, 1, 0x65, 0x88];
    idr.extend([3u8; 50]);
    t.pes(PID_VIDEO, 93_000, None, &idr, false, false);
    t.video(96_000, true);
    t.audio(96_000, 1, false);
    t.video(99_000, false);
    let (events, d) = run(&t.out);
    let types: Vec<FrameType> = frames(&events).iter().map(|f| f.frame_type).collect();
    use FrameType::*;
    assert_eq!(
        types,
        [VideoConfig, AudioConfig, VideoKey, Audio, VideoDelta]
    );
    assert_eq!(d.stats().video_dropped, 2);
    assert_eq!(d.stats().audio_dropped, 2, "before the keyframe's PTS");
}

#[test]
fn oversized_pes_is_a_gap() {
    let mut t = Ts::default();
    t.standard();
    t.video(90_000, true);
    let mut big = vec![0, 0, 1, 0x41, 0x9a];
    big.resize(MAX_VIDEO_PES + 10, 5);
    t.pes(PID_VIDEO, 93_000, None, &big, false, false);
    t.video(96_000, false);
    t.video(99_000, true);
    let (events, d) = run(&t.out);
    assert_eq!(d.stats().pes_overflows, 1);
    assert_eq!(d.stats().video_gaps, 1);
    let types: Vec<FrameType> = frames(&events).iter().map(|f| f.frame_type).collect();
    use FrameType::*;
    assert_eq!(types, [VideoConfig, VideoKey, VideoConfig, VideoKey]);
    assert!(d.video.pes.data.capacity() <= MAX_VIDEO_PES);
}

#[test]
fn a_quiet_video_pid_completes_the_last_frame() {
    let mut t = Ts::default();
    t.standard();
    t.video(90_000, true);
    t.video(93_000, false);
    // The sender went on after it.
    t.audio(93_000, 1, false);
    let mut d = TsDemuxer::new();
    let mut out = Vec::new();
    d.push(&t.out, 0, &mut out);
    let delta = |out: &[DemuxEvent]| {
        frames(out)
            .iter()
            .filter(|f| f.frame_type == FrameType::VideoDelta)
            .count()
    };
    assert_eq!(delta(&out), 0, "the delta is open");
    assert!(d.video_pes_open());
    d.flush_video(&mut out);
    assert!(!d.video_pes_open());
    assert_eq!(delta(&out), 1);
    // Video goes on with a new PES: fine.
    let mut t2 = Ts {
        cc: t.cc.clone(),
        out: Vec::new(),
    };
    t2.video(96_000, false);
    t2.video(99_000, false);
    t2.audio(99_000, 1, false);
    d.push(&t2.out, 1, &mut out);
    assert_eq!(d.stats().video_gaps, 0);
    // A flushed PES that goes on was cut: a gap.
    d.flush_video(&mut out);
    assert_eq!(delta(&out), 3);
    let mut t3 = Ts {
        cc: t2.cc.clone(),
        out: Vec::new(),
    };
    t3.packet(PID_VIDEO, false, false, &[7; 184]);
    d.push(&t3.out, 2, &mut out);
    assert_eq!(d.stats().video_cut, 1);
    assert_eq!(out.last(), Some(&DemuxEvent::VideoGap));
}

/// SWIRL-335: what a flush makes of the open video PES, by what came after
/// it. The quiet video PID (`flush_video`) completes it after anything,
/// also audio the demuxer does not carry (MP2) or a video-only CBR
/// sender's null packets, unless SRT messages went missing since (its rest
/// may be in them: a gap, never a cut frame). At the input's end
/// (`end_video`) only a payload packet on another PID than video and null
/// shows the sender went on after it (CBR muxers pad inside a PES run);
/// else it is dropped, without a gap.
#[test]
fn a_flush_never_emits_a_cut_frame() {
    // (what came after, at the end, outcome)
    for (after, end, want) in [
        ("aac", false, "whole"),
        ("mp2", false, "whole"),
        ("null", false, "whole"),
        ("lost+aac", false, "gap"),
        ("aac", true, "whole"),
        ("mp2", true, "whole"),
        ("null", true, "dropped"),
        ("nothing", true, "dropped"),
        ("lost+aac", true, "dropped"),
    ] {
        let mut t = Ts::default();
        t.pat();
        match after {
            // MPEG-1 audio: the demuxer gives no audio frames for it.
            "mp2" => t.pmt(0, &[(0x1b, PID_VIDEO, &[]), (0x03, PID_AUDIO, &[])]),
            "null" => t.pmt(0, &[(0x1b, PID_VIDEO, &[])]),
            _ => t.pmt(0, &[(0x1b, PID_VIDEO, &[]), (0x0f, PID_AUDIO, &[])]),
        }
        t.video(90_000, true);
        t.video(93_000, false);
        let mut d = TsDemuxer::new();
        let mut out = Vec::new();
        d.push(&t.out, 0, &mut out);
        let mut a = Ts {
            cc: t.cc.clone(),
            out: Vec::new(),
        };
        match after {
            "aac" => a.audio(93_000, 1, false),
            "lost+aac" => {
                d.input_lost(1, &mut out);
                a.audio(93_000, 1, false);
            }
            "mp2" => a.packet(PID_AUDIO, true, false, &[0xaa; 184]),
            "null" => (0..7).for_each(|_| a.packet(0x1fff, false, false, &[0xff; 184])),
            _ => {}
        }
        d.push(&a.out, 1, &mut out);
        if end {
            d.end_video(&mut out);
        } else {
            d.flush_video(&mut out);
        }
        let case = format!("{after}, end {end}");
        assert!(!d.video_pes_open(), "{case}");
        let deltas = frames(&out)
            .iter()
            .filter(|f| f.frame_type == FrameType::VideoDelta)
            .count();
        let gap = out.last() == Some(&DemuxEvent::VideoGap);
        let dropped = d.stats().video_dropped;
        let got = match (deltas, gap, dropped) {
            (1, false, 0) => "whole",
            (0, true, 1) => "gap",
            (0, false, 1) => "dropped",
            _ => "other",
        };
        assert_eq!(
            got, want,
            "{case}: {deltas} deltas, gap {gap}, dropped {dropped}"
        );
    }
}

#[test]
fn whole_messages_only() {
    let mut d = TsDemuxer::new();
    let mut out = Vec::new();
    d.push(&[0x47; 100], 0, &mut out);
    d.push(&[0u8; 188], 0, &mut out);
    assert_eq!(d.stats().bad_packets, 2);
    assert!(out.is_empty());
}

/// SWIRL-205: a 4 MiB keyframe PES made of tiny parameter-set units costs
/// linear time and leaves a bounded `params`.
#[test]
fn parameter_set_flood_is_bounded() {
    // An SPS-only flood, then a PPS-only one: the second has to drop every
    // stored SPS, the quadratic case before the cap.
    let flood = |nal: u8| {
        let mut au = Vec::with_capacity(MAX_VIDEO_PES);
        while au.len() < MAX_VIDEO_PES - 64 {
            au.extend_from_slice(&[0, 0, 1, nal, 0x42]);
        }
        au.extend_from_slice(&[0, 0, 1, 0x65, 0x88]);
        au
    };
    let mut t = Ts::default();
    t.standard();
    t.video(90_000, true);
    t.pes(PID_VIDEO, 93_000, None, &flood(0x67), false, false);
    t.pes(PID_VIDEO, 96_000, None, &flood(0x68), false, false);
    t.video(99_000, true);
    let start = std::time::Instant::now();
    let (events, d) = run(&t.out);
    let took = start.elapsed();
    assert!(took < std::time::Duration::from_secs(1), "took {took:?}");
    assert_eq!(d.stats().pes_overflows, 0);
    assert!(d.params.len() <= MAX_PARAM_UNITS, "{}", d.params.len());
    let bytes: usize = d.params.iter().map(|(_, v)| v.len()).sum();
    assert!(bytes <= MAX_PARAM_BYTES);
    let types: Vec<FrameType> = frames(&events).iter().map(|f| f.frame_type).collect();
    use FrameType::*;
    assert_eq!(types.iter().filter(|t| **t == VideoKey).count(), 4);
}

/// SWIRL-205: large parameter sets stop at the byte cap; the keyframe
/// still goes out.
#[test]
fn parameter_set_byte_cap() {
    let mut au = Vec::new();
    for _ in 0..40 {
        au.extend_from_slice(&[0, 0, 1, 0x67]);
        au.extend([0x42u8; 2048]);
    }
    au.extend_from_slice(&[0, 0, 1, 0x65, 0x88]);
    let mut t = Ts::default();
    t.standard();
    t.video(90_000, true);
    t.pes(PID_VIDEO, 93_000, None, &au, false, false);
    t.video(96_000, false);
    let (events, d) = run(&t.out);
    let bytes: usize = d.params.iter().map(|(_, v)| v.len()).sum();
    assert!(bytes <= MAX_PARAM_BYTES, "{bytes}");
    assert!(bytes > MAX_PARAM_BYTES - 2 * 2052, "{bytes}");
    let sps = d.params.iter().filter(|(t, _)| *t == 7).count();
    assert!((1..40).contains(&sps), "{sps} SPS kept");
    assert!(d.params.iter().any(|(t, _)| *t == 8), "the first PPS stays");
    let types: Vec<FrameType> = frames(&events).iter().map(|f| f.frame_type).collect();
    use FrameType::*;
    assert_eq!(
        types,
        [VideoConfig, VideoKey, VideoConfig, VideoKey, VideoDelta]
    );
}
