//! Property tests ("fuzz tests") of the SRT input's TS demuxer
//! (SWIRL-165, `src/ts_demux.rs`): arbitrary packets on the PIDs it reads,
//! a real stream with bytes flipped, packets dropped, duplicated or
//! shuffled, and arbitrary message cuts never panic, and what comes out
//! still follows the payload rules (§4.4).

use ingest::media;
use ingest::ts::TsMuxer;
use ingest::ts_demux::{DemuxEvent, TsDemuxer};
use proptest::collection::vec;
use proptest::prelude::*;
use protocol::{Frame, FrameType};

const PACKET: usize = 188;

/// A muxed A/V stream (H.264 + AAC, 3 s, a keyframe every second).
fn stream() -> Vec<u8> {
    let sps_pps: &[u8] = &[
        0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x0d, 0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80,
    ];
    let mut m = TsMuxer::new(0);
    let mut out = Vec::new();
    let mut push = |f: Frame| {
        if let Some(x) = m.push(&f) {
            out.extend_from_slice(x.bytes);
        }
    };
    let frame = |frame_type, capture_ts, data: Vec<u8>| Frame {
        pts_offset: 0,
        feed_id: 0,
        frame_seq: 0,
        capture_ts,
        frame_type,
        priority: 0,
        data,
    };
    push(frame(FrameType::AudioConfig, 0, vec![0x11, 0x90]));
    for i in 0..90u64 {
        let ts = 1_000_000 + i * 33_333;
        if i % 30 == 0 {
            push(frame(FrameType::VideoConfig, ts, sps_pps.to_vec()));
            let mut idr = vec![0, 0, 1, 0x65, 0x88];
            idr.extend((0..2000).map(|k| (k % 251) as u8 + 1));
            push(frame(FrameType::VideoKey, ts, idr));
        } else {
            let mut p = vec![0, 0, 1, 0x41, 0x9a];
            p.extend((0..300).map(|k| (k % 251) as u8 + 1));
            push(frame(FrameType::VideoDelta, ts, p));
        }
        if i % 3 != 2 {
            push(frame(FrameType::Audio, ts, vec![0x21; 200]));
        }
    }
    out
}

fn check(events: &[DemuxEvent]) {
    for e in events {
        if let DemuxEvent::Frame { frame, .. } = e {
            assert!(!frame.data.is_empty());
            assert_eq!(frame.feed_id, 0);
            match frame.frame_type {
                FrameType::VideoKey | FrameType::VideoDelta => {
                    assert!(media::starts_with_start_code(&frame.data))
                }
                FrameType::VideoConfig => assert!(media::starts_with_start_code(&frame.data)),
                FrameType::AudioConfig => {
                    assert!(media::AudioSpecificConfig::parse(&frame.data).is_some())
                }
                FrameType::Audio => assert!(frame.data.len() < media::ADTS_MAX_FRAME_LEN),
            }
        }
    }
}

/// Demuxes `msgs`; with `lost`, every 17th message also reports SRT
/// messages lost before it.
fn demux(msgs: &[Vec<u8>], lost: bool) -> (Vec<DemuxEvent>, TsDemuxer) {
    let mut d = TsDemuxer::new();
    let mut out = Vec::new();
    for (i, m) in msgs.iter().enumerate() {
        d.push(m, i as i64, &mut out);
        if lost && i % 17 == 16 {
            d.input_lost((i % 5) as u64, &mut out);
        }
    }
    d.flush(&mut out);
    (out, d)
}

/// One TS packet on one of the PIDs the demuxer reads, otherwise random.
fn packet() -> impl Strategy<Value = Vec<u8>> {
    (
        prop::sample::select(vec![0u16, 0x1000, 0x0100, 0x0101, 0x1fff]),
        any::<u8>(),
        vec(any::<u8>(), PACKET - 4),
    )
        .prop_map(|(pid, flags, body)| {
            let mut p = vec![
                0x47,
                (flags & 0xe0) | (pid >> 8) as u8,
                pid as u8,
                flags.rotate_right(4),
            ];
            p.extend(body);
            p
        })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    #[test]
    fn random_packets_never_panic(ps in vec(packet(), 0..64)) {
        let msgs: Vec<Vec<u8>> = ps.chunks(7).map(|c| c.concat()).collect();
        let (events, _) = demux(&msgs, true);
        check(&events);
    }

    #[test]
    fn random_bytes_never_panic(bytes in vec(any::<u8>(), 0..4000)) {
        let msgs: Vec<Vec<u8>> = bytes.chunks(1316).map(<[u8]>::to_vec).collect();
        let (events, _) = demux(&msgs, true);
        check(&events);
    }

    /// A real stream with a few bytes changed (headers included).
    #[test]
    fn mutated_stream_never_panics(flips in vec((any::<prop::sample::Index>(), any::<u8>()), 1..40)) {
        let mut ts = stream();
        for (i, b) in flips {
            let at = i.index(ts.len());
            ts[at] ^= b | 1;
        }
        let msgs: Vec<Vec<u8>> = ts.chunks(7 * PACKET).map(<[u8]>::to_vec).collect();
        let (events, _) = demux(&msgs, true);
        check(&events);
    }

    /// Packets dropped, duplicated or swapped, and messages cut anywhere.
    #[test]
    fn damaged_stream_never_panics(
        ops in vec((any::<prop::sample::Index>(), 0u8..3), 0..30),
        cut in 1usize..3000,
    ) {
        let ts = stream();
        let mut packets: Vec<Vec<u8>> = ts.chunks(PACKET).map(<[u8]>::to_vec).collect();
        for (i, op) in ops {
            let at = i.index(packets.len());
            match op {
                0 => { packets.remove(at); }
                1 => { let p = packets[at].clone(); packets.insert(at, p); }
                _ => { let j = (at + 1) % packets.len(); packets.swap(at, j); }
            }
        }
        let bytes = packets.concat();
        let msgs: Vec<Vec<u8>> = bytes.chunks(cut).map(<[u8]>::to_vec).collect();
        let (events, d) = demux(&msgs, true);
        check(&events);
        // Whatever was lost, video restarts at keyframes only: a delta never
        // follows a gap without a keyframe in between.
        let mut waiting = true;
        for e in &events {
            match e {
                DemuxEvent::VideoGap => waiting = true,
                DemuxEvent::Frame { frame, .. } if frame.frame_type == FrameType::VideoKey => waiting = false,
                DemuxEvent::Frame { frame, .. } if frame.frame_type == FrameType::VideoDelta => {
                    prop_assert!(!waiting, "delta after a gap");
                }
                _ => {}
            }
        }
        prop_assert!(d.stats().packets <= packets.len() as u64);
    }
}

#[test]
fn undamaged_stream_has_no_gaps() {
    let ts = stream();
    let msgs: Vec<Vec<u8>> = ts.chunks(7 * PACKET).map(<[u8]>::to_vec).collect();
    let (events, d) = demux(&msgs, false);
    check(&events);
    let st = d.stats();
    assert_eq!(
        (st.video_frames, st.keyframes, st.video_gaps),
        (90, 3, 0),
        "{st:?}"
    );
}
