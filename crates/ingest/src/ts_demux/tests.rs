use std::collections::HashMap;

use super::*;
use crate::ts::{PID_AUDIO, PID_VIDEO, TsMuxer};

const SPS_PPS: &[u8] = &[
    0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x0d, 0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80,
];
const MSG: usize = 7 * TS_PACKET_LEN;

fn run_with(d: &mut TsDemuxer, ts: &[u8]) -> Vec<DemuxEvent> {
    let mut out = Vec::new();
    for (i, m) in ts.chunks(MSG).enumerate() {
        d.push(m, i as i64, &mut out);
    }
    d.flush(&mut out);
    out
}

fn run(ts: &[u8]) -> (Vec<DemuxEvent>, TsDemuxer) {
    let mut d = TsDemuxer::new();
    let e = run_with(&mut d, ts);
    (e, d)
}

fn frames(events: &[DemuxEvent]) -> Vec<&Frame> {
    events
        .iter()
        .filter_map(|e| match e {
            DemuxEvent::Frame { frame, .. } => Some(frame),
            _ => None,
        })
        .collect()
}

fn mux(frames: &[Frame]) -> Vec<u8> {
    let mut m = TsMuxer::new(0);
    let mut out = Vec::new();
    for f in frames {
        if let Some(x) = m.push(f) {
            out.extend_from_slice(x.bytes);
        }
    }
    out
}

fn fixture_frames() -> Vec<Frame> {
    crate::ts_gate::tests::fixture_media()
        .into_iter()
        .enumerate()
        .map(|(i, f)| Frame {
            pts_offset: 0,
            feed_id: 0,
            frame_seq: i as u32,
            capture_ts: 5_000_000 + f.ts_us,
            frame_type: f.frame_type,
            priority: 0,
            data: f.data,
        })
        .collect()
}

/// Checks the §4.4 order: configs right before every keyframe (same
/// time), nothing before the first one, frame_seq counting up.
fn check_rules(fs: &[&Frame]) {
    assert_eq!(fs[0].frame_type, FrameType::VideoConfig, "{:?}", fs[0]);
    for (i, f) in fs.iter().enumerate() {
        assert_eq!(f.frame_seq, i as u32);
        assert_eq!(f.feed_id, 0);
        assert!(!f.data.is_empty());
        assert_eq!(f.priority, sender::uplink::priority(f.frame_type));
        if f.frame_type == FrameType::VideoKey {
            let mut j = i - 1;
            if fs[j].frame_type == FrameType::AudioConfig {
                assert_eq!(fs[j].capture_ts, f.capture_ts);
                j -= 1;
            }
            assert_eq!(fs[j].frame_type, FrameType::VideoConfig);
            assert_eq!(fs[j].capture_ts, f.capture_ts);
            assert!(media::detect_codec(&fs[j].data).is_some());
        }
        if f.frame_type.is_video() {
            assert!(media::starts_with_start_code(&f.data));
        }
    }
    let first_audio = fs.iter().position(|f| f.frame_type == FrameType::Audio);
    if let Some(a) = first_audio {
        assert!(
            fs[..a]
                .iter()
                .any(|f| f.frame_type == FrameType::AudioConfig),
            "AUDIO_CONFIG before the first audio frame"
        );
    }
}

fn pid(p: &[u8]) -> u16 {
    (u16::from(p[1] & 0x1f) << 8) | u16::from(p[2])
}

mod crafted;
mod muxer;
