use super::demux::demux;
use super::*;

const SPS_PPS: &[u8] = &[
    0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x0d, 0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80,
];
const ASC: &[u8] = &[0x11, 0x90]; // AAC-LC 48 kHz stereo

fn frame(frame_type: FrameType, ts_us: u64, data: &[u8]) -> Frame {
    Frame {
        pts_offset: 0,
        feed_id: 0,
        frame_seq: 0,
        capture_ts: ts_us,
        frame_type,
        priority: 0,
        data: data.to_vec(),
    }
}

fn idr(len: usize) -> Vec<u8> {
    let mut v = vec![0, 0, 1, 0x65, 0x88];
    v.extend((0..len).map(|i| (i % 200) as u8 + 1));
    v
}

fn p_frame(len: usize) -> Vec<u8> {
    let mut v = vec![0, 0, 1, 0x41, 0x9a];
    v.extend((0..len).map(|i| (i % 200) as u8 + 1));
    v
}

/// A GOP pattern: 30 fps video, 48 kHz AAC (21.333 ms), interleaved by
/// capture time like the phone sends.
pub(crate) fn stream(seconds: u64, base_us: u64) -> Vec<Frame> {
    let mut v = Vec::new();
    let n_video = seconds * 30;
    let n_audio = seconds * 48_000 / 1024;
    let mut events: Vec<(u64, u8, u64)> = Vec::new();
    for i in 0..n_video {
        events.push((i * 1_000_000 / 30, 0, i));
    }
    for i in 0..n_audio {
        events.push((i * 1024 * 1_000_000 / 48_000, 1, i));
    }
    events.sort();
    for (ts, kind, i) in events {
        let ts = base_us + ts;
        if kind == 0 {
            if i % 30 == 0 {
                v.push(frame(FrameType::AudioConfig, ts, ASC));
                v.push(frame(FrameType::VideoConfig, ts, SPS_PPS));
                v.push(frame(
                    FrameType::VideoKey,
                    ts,
                    &idr(3000 + (i as usize % 7) * 11),
                ));
            } else {
                v.push(frame(
                    FrameType::VideoDelta,
                    ts,
                    &p_frame(400 + (i as usize % 13) * 17),
                ));
            }
        } else {
            v.push(frame(
                FrameType::Audio,
                ts,
                &vec![0x21; 300 + (i as usize % 5)],
            ));
        }
    }
    v
}

fn mux_all(m: &mut TsMuxer, frames: &[Frame]) -> (Vec<u8>, Vec<bool>) {
    let mut out = Vec::new();
    let mut ra = Vec::new();
    for f in frames {
        if let Some(x) = m.push(f) {
            assert_eq!(x.bytes.len() % TS_PACKET_LEN, 0);
            assert!(!x.bytes.is_empty());
            assert!(x.bytes.chunks(188).all(|p| p[0] == 0x47));
            out.extend_from_slice(x.bytes);
            ra.push(x.random_access);
        }
    }
    (out, ra)
}

/// Audio PES of a demuxed stream: (PTS, raw access unit).
fn audio_units(d: &demux::Demuxed) -> Vec<(u64, Vec<u8>)> {
    d.stream_pes(PID_AUDIO)
        .map(|p| {
            let f = media::adts_frames(&p.data).unwrap();
            assert_eq!(f.len(), 1);
            (p.pts.unwrap(), f[0].payload.to_vec())
        })
        .collect()
}

fn is_audio(f: &Frame) -> bool {
    f.frame_type == FrameType::Audio
}

/// Drops the audio frames whose index (among audio frames) `drop`
/// selects, as if they never arrived.
fn drop_audio(frames: &[Frame], drop: impl Fn(usize) -> bool) -> Vec<Frame> {
    let mut i = 0;
    frames
        .iter()
        .filter(|f| {
            if !is_audio(f) {
                return true;
            }
            i += 1;
            !drop(i - 1)
        })
        .cloned()
        .collect()
}

// ----- release clock (SWIRL-145) -----

/// One frame of a simulated session with its scheduled release time.
pub(crate) struct Released {
    pub(crate) frame: Frame,
    pub(crate) release_us: u64,
}

/// The phone's clock starts here (arbitrary epoch, far from the
/// session clock's; the playout clock handles it modulo 2^64).
const PHONE_EPOCH_US: u64 = (1 << 60) + 123_456_789;
/// Session-clock release of a frame captured at the stream start.
const RELEASE0_US: u64 = 2_500_000;

/// `seconds` of 30 fps video (keyframes with configs every second) and
/// 48 kHz AAC captured on a phone clock running `ppm` fast against the
/// ingest's, released at ingest time + a constant + `step(t)` (the
/// playout clock's warm-up steps, `t` in real seconds). Audio is
/// sample-continuous on the phone clock; small payloads keep it fast.
pub(crate) fn simulated(seconds: u64, ppm: f64, step: impl Fn(f64) -> i64) -> Vec<Released> {
    simulated_frames(0..seconds * 30, 0..seconds * 48_000 / 1024, ppm, step)
}

/// [`simulated`] with only the video frames `video` and the audio frames
/// `audio` (indexes on the 30 fps and the 48 kHz AAC grid; video frame
/// `i` is a keyframe with configs when `i` is a multiple of 30), e.g. a
/// sparse stretch to reach a far-off time quickly.
pub(crate) fn simulated_frames(
    video: impl IntoIterator<Item = u64>,
    audio: impl IntoIterator<Item = u64>,
    ppm: f64,
    step: impl Fn(f64) -> i64,
) -> Vec<Released> {
    let mut events: Vec<(u64, u8, u64)> = Vec::new();
    for i in video {
        events.push((i * 1_000_000 / 30, 0, i));
    }
    for i in audio {
        events.push((i * 1024 * 1_000_000 / 48_000, 1, i));
    }
    events.sort();
    let mut out = Vec::with_capacity(events.len() * 11 / 10);
    for (ts, kind, i) in events {
        let capture = PHONE_EPOCH_US.wrapping_add(ts);
        // Real (ingest) time of the capture: the phone clock ran ppm
        // fast.
        let real_s = ts as f64 / (1.0 + ppm * 1e-6) / 1e6;
        let release_us = RELEASE0_US
            .wrapping_add((real_s * 1e6).round() as u64)
            .wrapping_add_signed(step(real_s));
        let mut push = |frame_type, data: &[u8]| {
            out.push(Released {
                frame: frame(frame_type, capture, data),
                release_us,
            })
        };
        if kind == 0 {
            if i % 30 == 0 {
                push(FrameType::AudioConfig, ASC);
                push(FrameType::VideoConfig, SPS_PPS);
                push(FrameType::VideoKey, &idr(20));
            } else {
                push(FrameType::VideoDelta, &p_frame(10));
            }
        } else {
            push(FrameType::Audio, &[0x21; 8]);
        }
    }
    out
}

mod basic;
mod release_clock;
mod wrap;
