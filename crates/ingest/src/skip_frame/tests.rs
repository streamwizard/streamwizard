use super::*;
use std::path::Path;
use std::process::{Command, Stdio};

#[test]
fn exp_golomb_round_trips() {
    let mut w = BitWriter::default();
    let values = [0u32, 1, 2, 3, 7, 8, 254, 255, 8160, 65535, 1 << 20];
    for &v in &values {
        w.ue(v);
    }
    for v in [-3i32, -1, 0, 1, 5, -100] {
        w.se(v);
    }
    w.trailing();
    let bytes = w.bytes.clone();
    let mut r = BitReader::new(&bytes);
    for &v in &values {
        assert_eq!(r.ue(), Some(v));
    }
    for v in [-3i32, -1, 0, 1, 5, -100] {
        assert_eq!(r.se(), Some(v));
    }
    assert_eq!(r.bit(), Some(1), "stop bit");
}

#[test]
fn emulation_prevention_round_trips() {
    let mut w = BitWriter::default();
    for b in [0u8, 0, 1, 0, 0, 0, 0, 0, 3, 0xff, 0, 0, 2] {
        w.bits(u32::from(b), 8);
    }
    let nal = w.into_nal(&[0x41]);
    assert_eq!(
        nal,
        [
            0, 0, 0, 1, 0x41, 0, 0, 3, 1, 0, 0, 3, 0, 0, 3, 0, 3, 0xff, 0, 0, 3, 2
        ]
    );
    assert_eq!(
        rbsp(&nal[5..]),
        [0u8, 0, 1, 0, 0, 0, 0, 0, 3, 0xff, 0, 0, 2]
    );
}

/// Context initialisation (HEVC 9.3.2.2) at QP 26: `split_cu_flag`'s
/// first P context is MPS 0, `cu_skip_flag`'s too (a skip starts as the
/// less probable symbol).
#[test]
fn context_init() {
    assert_eq!(Ctx::init(107, 26), Ctx { state: 16, mps: 0 });
    assert_eq!(Ctx::init(197, 26), Ctx { state: 15, mps: 0 });
    assert_eq!(Ctx::init(154, 26), Ctx { state: 0, mps: 1 }); // CNU
}

/// The access units of the H.264 fixture (Constrained Baseline,
/// 320x240) and of the HEVC fixture (x265, 160x90 coded as 160x96).
pub(crate) fn fixture_aus(codec: VideoCodec) -> Vec<Vec<u8>> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    match codec {
        VideoCodec::H264 => {
            let es = std::fs::read(dir.join("av.h264")).unwrap();
            media::access_units(codec, &es)
                .into_iter()
                .map(<[u8]>::to_vec)
                .collect()
        }
        VideoCodec::Hevc => {
            use crate::ts_demux::{DemuxEvent, TsDemuxer};
            let ts = std::fs::read(dir.join("hevc-nobf.ts")).unwrap();
            let mut d = TsDemuxer::new();
            let mut events = Vec::new();
            d.push(&ts, 0, &mut events);
            d.flush(&mut events);
            events
                .into_iter()
                .filter_map(|e| match e {
                    DemuxEvent::Frame { frame, .. }
                        if matches!(
                            frame.frame_type,
                            protocol::FrameType::VideoKey | protocol::FrameType::VideoDelta
                        ) =>
                    {
                        Some(frame.data)
                    }
                    _ => None,
                })
                .collect()
        }
    }
}

#[test]
fn makes_frames_for_both_fixtures() {
    for codec in [VideoCodec::H264, VideoCodec::Hevc] {
        let aus = fixture_aus(codec);
        let mut g = SkipFrames::new(codec);
        assert_eq!(g.check(), Err(Unsupported::NoState));
        for au in &aus[..10] {
            g.observe(au);
        }
        assert_eq!(g.check(), Ok(()), "{codec}");
        let a = g.next_frame().unwrap();
        let b = g.next_frame().unwrap();
        assert_ne!(a, b, "the POC moves on");
        assert!(a.len() < 64, "{codec}: {} bytes", a.len());
        let types: Vec<u8> = media::nal_units(&a)
            .map(|n| codec.nal_type(n.unit[0]))
            .collect();
        match codec {
            VideoCodec::H264 => assert_eq!(types, [8, 1]),
            VideoCodec::Hevc => assert_eq!(types, [34, 1]),
        }
        assert_eq!(g.made(), 2);
        g.observe(&aus[10]);
        assert_eq!(g.made(), 0);
    }
}

/// A PPS NAL unit (with start code) of `codec` with id `id` that names
/// SPS `sps`; only the fields the generator reads.
pub(crate) fn pps_nal(codec: VideoCodec, id: u32, sps: u32) -> Vec<u8> {
    let mut w = BitWriter::default();
    w.ue(id);
    w.ue(sps);
    match codec {
        VideoCodec::H264 => {
            w.trailing();
            w.into_nal(&[0x68])
        }
        VideoCodec::Hevc => {
            w.flag(false); // dependent_slice_segments_enabled_flag
            w.flag(false); // output_flag_present_flag
            w.bits(0, 3); // num_extra_slice_header_bits
            w.trailing();
            w.into_nal(&[34 << 1, 1])
        }
    }
}

pub(crate) fn have_ffmpeg() -> bool {
    Command::new("ffmpeg")
        .arg("-version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

/// The H.264 POC type of the last picture's SPS.
fn poc_type(g: &SkipFrames) -> u32 {
    g.h264_sps[&g.last.unwrap().sps].poc_type
}

mod decode;
mod param_sets;
