//! The streams of ingest-media's `tests/test_av_sync.py`, and its numbers.

use super::*;

const VIDEO_PID: u16 = 0x100;
const AUDIO_PID: u16 = 0x101;
const FRAME: i64 = 3000; // 30 fps
const PES_320MS: i64 = 28_800; // ffmpeg's audio PES
const PES_23MS: i64 = 2_090; // one AAC frame per PES
const MSG: usize = 1316;

/// One TS packet starting a PES with `pts` (`test_av_sync.py:ts_packet`).
fn ts_packet(pid: u16, stream_id: u8, pts: i64) -> Vec<u8> {
    let pts = pts.rem_euclid(PTS_MODULO) as u64;
    let mut p = vec![0x47, 0x40 | (pid >> 8) as u8, pid as u8, 0x10];
    p.extend([0, 0, 1, stream_id, 0, 0, 0x80, 0x80, 0x05]);
    p.extend([
        0x21 | ((pts >> 29) & 0x0E) as u8,
        (pts >> 22) as u8,
        ((pts >> 14) & 0xFE) as u8 | 1,
        (pts >> 7) as u8,
        ((pts << 1) & 0xFE) as u8 | 1,
    ]);
    p.resize(TS_PACKET_LEN, 0xFF);
    p
}

/// `test_av_sync.py:build_stream`, starting at PTS `start`.
fn stream(seconds: i64, shift: i64, interval: i64, lead: i64, start: i64) -> Vec<u8> {
    let mut out = Vec::new();
    let mut next_audio = 0;
    for frame in 0..seconds * 30 {
        let video = frame * FRAME;
        while next_audio + lead <= video {
            out.extend(ts_packet(AUDIO_PID, 0xC0, start + next_audio + shift));
            next_audio += interval;
        }
        out.extend(ts_packet(VIDEO_PID, 0xE0, start + video));
    }
    out
}

fn run_chunks(data: &[u8], sizes: &mut impl Iterator<Item = usize>) -> serde_json::Value {
    let mut av = AvSync::default();
    let mut i = 0;
    while i < data.len() {
        let n = sizes.next().unwrap().min(data.len() - i);
        av.feed(&data[i..i + n]);
        i += n;
    }
    let mut r = StatsReport::default();
    av.sample(&mut r);
    serde_json::to_value(r).unwrap()
}

fn run(data: &[u8]) -> serde_json::Value {
    run_chunks(data, &mut std::iter::repeat(MSG))
}

/// The output of ingest-media's tracker on the same streams (python3, its
/// `run()`, `d492702`), to the last digit.
#[test]
fn same_numbers_as_ingest_media() {
    let cases = [
        (
            stream(10, 0, PES_320MS, PES_320MS, 0),
            serde_json::json!({"audio_pes_count": 31, "av_audio_pes_interval_ms": 320.0,
                "av_skew_ms": 20.0, "av_skew_raw_ms": 300.0, "av_skew_raw_ms_max": 313.3,
                "av_skew_raw_ms_min": 286.7, "av_skew_samples": 31, "video_pes_count": 300}),
        ),
        (
            stream(10, 500 * 90, PES_23MS, PES_23MS, 0),
            serde_json::json!({"audio_pes_count": 429, "av_audio_pes_interval_ms": 23.2,
                "av_skew_ms": 516.7, "av_skew_raw_ms": -493.4, "av_skew_raw_ms_max": -476.9,
                "av_skew_raw_ms_min": -510.1, "av_skew_samples": 429, "video_pes_count": 300}),
        ),
        (
            stream(2, -300 * 90, 9000, 0, 0),
            serde_json::json!({"audio_pes_count": 20, "av_audio_pes_interval_ms": 100.0,
                "av_skew_ms": -166.7, "av_skew_raw_ms": 266.7, "av_skew_raw_ms_max": 266.7,
                "av_skew_raw_ms_min": 266.7, "av_skew_samples": 19, "video_pes_count": 60}),
        ),
    ];
    for (data, want) in cases {
        assert_eq!(run(&data), want);
    }
}

#[test]
fn offsets_come_back_one_to_one() {
    let skew = |v: serde_json::Value| v["av_skew_ms"].as_f64().unwrap();
    for interval in [PES_23MS, 9000, PES_320MS] {
        let base = skew(run(&stream(10, 0, interval, interval, 0)));
        for ms in [-400, 500] {
            let s = skew(run(&stream(10, ms * 90, interval, interval, 0)));
            assert!((s - base - ms as f64).abs() <= 20.0, "{interval} {ms}: {s}");
        }
    }
}

#[test]
fn nothing_without_audio_or_from_garbage() {
    let video: Vec<u8> = (0..300)
        .flat_map(|f| ts_packet(VIDEO_PID, 0xE0, f * FRAME))
        .collect();
    assert_eq!(run(&video), serde_json::json!({}));
    let mut x = 2u64;
    let garbage: Vec<u8> = (0..50 * MSG)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x as u8
        })
        .collect();
    assert_eq!(run(&garbage), serde_json::json!({}));
    // Packets cut short or with an adaptation field past the end.
    let mut av = AvSync::default();
    let mut p = ts_packet(AUDIO_PID, 0xC0, 0);
    p[3] = 0x30;
    p[4] = 0xFF;
    av.feed(&p);
    av.feed(&p[..100]);
    av.feed(&[]);
    assert_eq!(av.audio_pes, 0);
}

#[test]
fn ragged_messages_and_a_pts_wrap() {
    let data = stream(10, 0, PES_320MS, PES_320MS, 0);
    let whole = run(&data);
    let mut sizes = [MSG, MSG, 700, 188, 1500].into_iter().cycle();
    // ingest-media's tracker on the same chunking (python3, `d492702`):
    // the packets split across messages are skipped, as there.
    assert_eq!(
        run_chunks(&data, &mut sizes),
        serde_json::json!({"audio_pes_count": 29, "av_audio_pes_interval_ms": 320.0,
            "av_skew_ms": 26.7, "av_skew_raw_ms": 293.3, "av_skew_raw_ms_max": 313.3,
            "av_skew_raw_ms_min": 246.7, "av_skew_samples": 29, "video_pes_count": 243})
    );
    // Wraps five seconds in: the same numbers as without a wrap.
    let wrapped = run(&stream(
        10,
        0,
        PES_320MS,
        PES_320MS,
        PTS_MODULO - 5 * 90_000,
    ));
    assert_eq!(wrapped, whole);
}

#[test]
fn a_sample_starts_a_new_window() {
    let mut av = AvSync::default();
    for m in stream(2, 0, PES_320MS, PES_320MS, 0).chunks(MSG) {
        av.feed(m);
    }
    let mut r = StatsReport::default();
    av.sample(&mut r);
    assert_eq!(r.video_pes_count, Some(60));
    let mut r = StatsReport::default();
    av.sample(&mut r);
    assert_eq!(r, StatsReport::default());
}
