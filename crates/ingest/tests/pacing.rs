//! Sender pacing at the ingest (SWIRL-135, architecture §4.5 "Pacing"): the
//! fake phone streams ~6 Mbit/s at 30 fps into the real ingest over
//! loopback with the packet trace on, once paced and once unpaced.
//!
//! The 6 Mbit/s stream is the fixture (3 s of it) with every video access
//! unit padded to a 6 Mbit/s size by an H.264 filler-data NAL unit (type 12,
//! which decoders skip; it goes after the picture's slices as the spec
//! requires): keyframes 171 150 B (150 datagrams), delta frames 20 000 B
//! (18 datagrams), plus the fixture's AAC audio. So the frames are real,
//! decodable H.264 at a real bitrate, and the ingest muxes and records them
//! as usual.
//!
//! Checks, from the trace (`ts_us` is the ingest's wall clock when it handled
//! each datagram):
//!
//! - inbound `DATA` never exceeds the pacing limit (8) in any 1 ms, plus
//!   [`TRACE_MARGIN`]: the trace stamps a datagram when the session task
//!   handles it, not when it arrived, so a task that was busy for a moment
//!   (a frame release, the recording) writes a few datagrams that arrived
//!   apart with nearly one time. The hard 8-per-ms check is on the send side
//!   (`crates/sender/tests/pacing.rs`).
//! - in 10 ms windows, 95 % within the limit (4 + 4 × 10) plus
//!   [`TRACE_MARGIN`], and fewer than unpaced (see the check).
//! - added delay: when each frame's last fragment was handled, paced minus
//!   unpaced, median under 10 ms.
//!
//! Run with `--nocapture` to see the numbers.

mod common;

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use common::*;
use ingest::fake_phone::{FakePhoneReport, MediaFrame};
use protocol::{FrameType, MAX_FRAGMENT_PAYLOAD};
use sender::PacingConfig;
use wiremock::MockServer;

const KEYFRAME_BYTES: usize = 150 * MAX_FRAGMENT_PAYLOAD;
const DELTA_BYTES: usize = 20_000;
/// Allowed over the send-side limit in the ingest trace (see the module
/// docs).
const TRACE_MARGIN: usize = 4;

/// `au` padded to `len` bytes with one filler-data NAL unit.
fn pad(au: &[u8], len: usize) -> Vec<u8> {
    // Start code, NAL header (nal_ref_idc 0, type 12), 0xFF bytes, then the
    // rbsp stop bit.
    let overhead = 4 + 1 + 1;
    let mut out = au.to_vec();
    if au.len() + overhead >= len {
        return out;
    }
    out.extend_from_slice(&[0, 0, 0, 1, 0x0c]);
    out.resize(len - 1, 0xff);
    out.push(0x80);
    out
}

/// The first `seconds` of the fixture at ~6 Mbit/s (see the module docs).
fn frames_6mbit(seconds: u64) -> Vec<MediaFrame> {
    fixture_frames()
        .into_iter()
        .filter(|f| f.ts_us < seconds * 1_000_000)
        .map(|mut f| {
            f.data = match f.frame_type {
                FrameType::VideoKey => pad(&f.data, KEYFRAME_BYTES),
                FrameType::VideoDelta => pad(&f.data, DELTA_BYTES),
                _ => f.data,
            };
            f
        })
        .collect()
}

/// Inbound authentic `DATA` of the only trace in `dir`: `(ts_us, seq)` in
/// file order.
fn trace_data(dir: &Path) -> Vec<(u64, u32)> {
    let files: Vec<_> = std::fs::read_dir(dir)
        .expect("trace dir")
        .map(|e| e.unwrap().path())
        .collect();
    assert_eq!(files.len(), 1, "one trace: {files:?}");
    let text = std::fs::read_to_string(&files[0]).unwrap();
    text.lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .filter(|v| v["dir"] == "in" && v["type"] == "DATA" && v["verdict"] == "ok")
        .map(|v| {
            (
                v["ts_us"].as_u64().unwrap(),
                v["seq"].as_u64().unwrap() as u32,
            )
        })
        .collect()
}

/// Most entries of sorted `times` in any closed window of `window_us`.
fn max_in_window(times: &[u64], window_us: u64) -> usize {
    let mut best = 0;
    let mut j = 0;
    for i in 0..times.len() {
        while times[j] + window_us < times[i] {
            j += 1;
        }
        best = best.max(i - j + 1);
    }
    best
}

/// For each entry of sorted `times`: the entries in the closed window of
/// `window_us` from it on, sorted.
fn window_counts(times: &[u64], window_us: u64) -> Vec<usize> {
    let mut c: Vec<usize> = (0..times.len())
        .map(|i| times[i..].partition_point(|t| *t <= times[i] + window_us))
        .collect();
    c.sort_unstable();
    c
}

/// Per frame: when its last fragment was handled first (all fragments in)
/// minus its media time, normalized so the quickest frame is 0. The frames
/// got seqs `0..` in order (first_seq 0, nothing dropped before sending).
fn completion(frames: &[MediaFrame], data: &[(u64, u32)]) -> Vec<i64> {
    let mut first: BTreeMap<u32, u64> = BTreeMap::new();
    for &(ts, seq) in data {
        first.entry(seq).or_insert(ts);
    }
    let mut seq = 0u32;
    let raw: Vec<i64> = frames
        .iter()
        .map(|f| {
            let n = f.data.len().div_ceil(MAX_FRAGMENT_PAYLOAD) as u32;
            let done = (seq..seq + n)
                .map(|s| *first.get(&s).expect("every DATA seq arrived"))
                .max()
                .unwrap();
            seq += n;
            done as i64 - f.ts_us as i64
        })
        .collect();
    let min = *raw.iter().min().unwrap();
    raw.iter().map(|d| d - min).collect()
}

fn pct(sorted: &[i64], p: f64) -> i64 {
    sorted[((sorted.len() - 1) as f64 * p / 100.0).round() as usize]
}

struct Run {
    report: FakePhoneReport,
    data: Vec<(u64, u32)>,
    stats: ingest::StatsSnapshot,
}

async fn run(name: &str, n: u64, frames: Vec<MediaFrame>, pacing: PacingConfig) -> Run {
    let mock = MockServer::start().await;
    let id = session_id(0x0135_0000 + n);
    let key = secret(n as u8);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start(name, &mock, |_| {}).await;
    let mut c = phone_config(ingest.addr, id, key, frames);
    c.speed = 1.0;
    c.pacing = pacing;
    let report = tokio::time::timeout(Duration::from_secs(30), ingest::fake_phone::run(c))
        .await
        .expect("the stream ends")
        .expect("the fake phone runs");
    let trace_dir = ingest.trace_dir.clone();
    let stats = ingest.stop().await;
    Run {
        report,
        data: trace_data(&trace_dir),
        stats,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn paced_fake_phone_sends_no_bursts_and_adds_little_delay() {
    let frames = frames_6mbit(3);
    let video_bytes: usize = frames
        .iter()
        .filter(|f| f.frame_type.is_video())
        .map(|f| f.data.len())
        .sum();
    let kbps = video_bytes as f64 * 8.0 / 3.0 / 1000.0;
    assert!((5_800.0..6_300.0).contains(&kbps), "{kbps} kbit/s video");

    let paced = run("pacing-on", 1, frames.clone(), PacingConfig::default()).await;
    let unpaced = run("pacing-off", 2, frames.clone(), PacingConfig::off()).await;
    for r in [&paced, &unpaced] {
        assert_eq!(r.report.frames_sent, frames.len() as u64);
        assert_eq!(r.report.frames_dropped_pacer, 0, "{:?}", r.report);
        assert_eq!((r.stats.frames_lost, r.stats.frames_late), (0, 0));
    }

    // Bursts, as the trace shows them.
    let burst = |r: &Run| {
        let mut t: Vec<u64> = r.data.iter().map(|d| d.0).collect();
        t.sort_unstable();
        let c = window_counts(&t, 10_000);
        (
            max_in_window(&t, 1_000),
            c[c.len() - 1],
            c[c.len() * 95 / 100],
        )
    };
    let (on_1ms, on_10ms, on_p95) = burst(&paced);
    let (off_1ms, off_10ms, off_p95) = burst(&unpaced);
    let windows_over = |r: &Run| {
        // 1 ms windows starting at each datagram with more than 8.
        let mut t: Vec<u64> = r.data.iter().map(|d| d.0).collect();
        t.sort_unstable();
        let mut over = 0;
        let mut j = 0;
        for i in 0..t.len() {
            while j < t.len() && t[j] <= t[i] + 1_000 {
                j += 1;
            }
            if j - i > 8 {
                over += 1;
            }
        }
        (over, t.len())
    };
    let (over, total) = windows_over(&paced);
    eprintln!(
        "ingest trace, max DATA in 1 ms / 10 ms (p95): paced {on_1ms} / {on_10ms} ({on_p95}) \
         ({over} of {total} 1 ms windows over 8), unpaced {off_1ms} / {off_10ms} ({off_p95})"
    );
    assert!(
        on_1ms <= 8 + TRACE_MARGIN,
        "paced: {on_1ms} DATA in 1 ms at the ingest"
    );
    // The 95th percentile of the 10 ms windows (one from each DATA on),
    // not the maximum (SWIRL-326): the session task, which handles only
    // ~7-9 DATA per ms in a debug build, stalled a few ms under parallel
    // builds and showed paced as 50-67 at once, as much as unpaced (~70).
    // A stall inflates a few dozen of ~2160 windows; unpaced keyframes
    // (150 at once) push the 95th percentile to 51-68 (paced: 41).
    assert!(
        on_p95 <= 4 + 4 * 10 + TRACE_MARGIN,
        "paced: {on_p95} in 10 ms (95th percentile, max {on_10ms})"
    );
    assert!(off_p95 > on_p95, "unpaced {off_p95} vs paced {on_p95}");

    // Added delay at the ingest.
    let (cp, cu) = (
        completion(&frames, &paced.data),
        completion(&frames, &unpaced.data),
    );
    let mut added: Vec<i64> = cp.iter().zip(&cu).map(|(p, u)| p - u).collect();
    let mut added_key: Vec<i64> = cp
        .iter()
        .zip(&cu)
        .zip(&frames)
        .filter(|(_, f)| f.frame_type == FrameType::VideoKey)
        .map(|((p, u), _)| p - u)
        .collect();
    added.sort_unstable();
    added_key.sort_unstable();
    let ms = |us: i64| us as f64 / 1000.0;
    eprintln!(
        "added delay at the ingest (ms): median {:.2} p95 {:.2} max {:.2}; keyframes median {:.2} \
         max {:.2} (n={})",
        ms(pct(&added, 50.0)),
        ms(pct(&added, 95.0)),
        ms(*added.last().unwrap()),
        ms(pct(&added_key, 50.0)),
        ms(*added_key.last().unwrap()),
        added_key.len()
    );
    assert!(
        pct(&added, 50.0) < 10_000,
        "median added delay {} us",
        pct(&added, 50.0)
    );
}

#[test]
fn padding_makes_6_mbit_frames() {
    let au = [0, 0, 0, 1, 0x65, 1, 2, 3];
    let p = pad(&au, 100);
    assert_eq!(p.len(), 100);
    assert_eq!(&p[..8], &au);
    assert_eq!(&p[8..13], &[0, 0, 0, 1, 0x0c]);
    assert!(p[13..99].iter().all(|&b| b == 0xff));
    assert_eq!(p[99], 0x80);
    assert_eq!(pad(&au, 10), au, "too small to pad");
    let frames = frames_6mbit(3);
    assert!(
        frames
            .iter()
            .filter(|f| f.frame_type == FrameType::VideoKey)
            .all(|f| f.data.len() == KEYFRAME_BYTES)
    );
    assert!(
        frames
            .iter()
            .filter(|f| f.frame_type == FrameType::VideoDelta)
            .all(|f| f.data.len() == DELTA_BYTES)
    );
}
