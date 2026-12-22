//! SWIRL-492: the S24 case of 2026-12-15 on loopback. Wi-Fi and LTE both
//! behind one 700 kbit/s bottleneck with a 100 kB drop-tail queue (`tc tbf
//! rate 700kbit limit 100000`, about 1.1 s), 2 s budget, a keyframe every
//! 2 s, AAC at the app's default 128 kbit/s. The real ingest, the adaptive
//! fake phone (the app's sender) with two links and the throttle proxy as
//! the shared bottleneck. Judged on the picture the outputs show: after a
//! loss nothing is shown until the next keyframe (as the session's
//! `VideoMeter`).
//!
//! About 40 s of real time per run, so ignored by default:
//! `cargo test --release -p ingest --test low_bitrate -- --ignored
//! --nocapture`. `RUST_LOG=ingest::live=info` adds the session stats lines
//! (every 5 s).

mod common;

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::throttle::{Throttle, ThrottleConfig};
use common::*;
use ingest::fake_phone::{self, AdaptiveVideo, LinkShape, MediaFrame};
use ingest::live::{VideoEvent, VideoHook};
use protocol::{FrameType, LinkKind, ReliabilityConfig};
use wiremock::MockServer;

/// What one run varies.
#[derive(Debug, Clone, Copy)]
pub struct Shape {
    pub rate_bps: u64,
    /// The drop-tail limit in bytes (with `overhead`).
    pub queue_bytes: u64,
    pub links: usize,
    /// Keyframe interval, in keyframes of the 1 s fixture GOP.
    pub gop_s: usize,
    /// A keyframe is this many delta frames.
    pub key_factor: u32,
    /// Audio payload scaled from the fixture's ~96 kbit/s to this.
    pub audio_kbps: u32,
    /// Bytes counted per datagram on top of the payload (IPv4 + UDP).
    pub overhead: u64,
    /// The ingest's video floor (`SWL_BITRATE_MIN_KBPS`).
    pub ingest_min_kbps: u32,
    /// The latency budget (the streamer's delay), both ends.
    pub latency_ms: u64,
}

/// The S24 run of 2026-12-15.
pub const S24: Shape = Shape {
    rate_bps: 700_000,
    queue_bytes: 100_000,
    links: 2,
    gop_s: 2,
    key_factor: 10,
    audio_kbps: 128,
    overhead: 28,
    ingest_min_kbps: ingest::bitrate::DEFAULT_MIN_KBPS,
    latency_ms: 2_000,
};

#[derive(Debug)]
pub struct Outcome {
    /// Longest gap between shown frames that starts in the first 3 s of
    /// the squeeze (from the squeeze on), whole. The picture runs the
    /// latency budget (2 s) behind capture, so the hit of the squeeze
    /// starts about 2 s in.
    pub first_freeze: Duration,
    /// Longest gap between shown frames that starts after the first 3 s.
    pub later_freeze: Duration,
    /// Shown frames per second after the first 3 s.
    pub fps: f64,
    pub min_target_kbps: u32,
}

const FIXTURE_AUDIO_KBPS: f64 = 96.0;

/// The fixture with every `gop_s`-th keyframe kept (the others and the
/// config frames before them become delta frames / go) and audio padded.
fn frames(shape: Shape, times: usize) -> Vec<MediaFrame> {
    let all = fake_phone::repeat_av(&fixture_frames(), 30.0, times);
    let scale = f64::from(shape.audio_kbps) / FIXTURE_AUDIO_KBPS;
    // Backwards, so a config frame knows its keyframe; keyframes counted
    // from the front, so the first one stays.
    let mut left = all
        .iter()
        .filter(|f| f.frame_type == FrameType::VideoKey)
        .count();
    let mut dropped_key = false;
    let mut out: Vec<MediaFrame> = Vec::with_capacity(all.len());
    for mut f in all.into_iter().rev() {
        match f.frame_type {
            FrameType::VideoKey => {
                left -= 1;
                dropped_key = left % shape.gop_s != 0;
                if dropped_key {
                    f.frame_type = FrameType::VideoDelta;
                }
            }
            FrameType::VideoDelta => dropped_key = false,
            // Config of a keyframe that became a delta frame.
            FrameType::VideoConfig | FrameType::AudioConfig if dropped_key => continue,
            FrameType::Audio => {
                let len = (f.data.len() as f64 * scale) as usize;
                f.data.resize(len.max(f.data.len()), 0);
            }
            _ => {}
        }
        out.push(f);
    }
    out.reverse();
    out
}

fn kbps(bytes: u64, d: Duration) -> u64 {
    (bytes as f64 * 8.0 / d.as_secs_f64() / 1000.0).round() as u64
}

pub async fn squeeze(label: &str, shape: Shape) -> Outcome {
    const FREE_BPS: u64 = 20_000_000;
    let (squeeze_at, lift_at) = (Duration::from_secs(6), Duration::from_secs(31));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .with_ansi(false)
        .with_test_writer()
        .try_init();
    let mock = MockServer::start().await;
    let (id, key) = (session_id(4920), secret(192));
    mock_session(&mock, id, &key, in_a_day()).await;
    // (when, shown)
    let video: Arc<Mutex<Vec<(Instant, bool)>>> = Arc::default();
    let hook = {
        let (v, gap) = (video.clone(), Arc::new(Mutex::new(false)));
        VideoHook(Arc::new(move |feed, ev| {
            if feed != 0 {
                return;
            }
            let mut gap = gap.lock().unwrap();
            match ev {
                VideoEvent::Gap => *gap = true,
                VideoEvent::Frame { key } => {
                    *gap &= !key;
                    v.lock().unwrap().push((Instant::now(), !*gap));
                }
            }
        }))
    };
    let ingest = TestIngest::start("low-bitrate", &mock, |c| {
        c.record = false;
        c.srt_output = None;
        c.plugin_listen = None;
        c.trace_dir = None;
        c.stats_interval = Duration::from_secs(5);
        c.reliability = ReliabilityConfig::with_latency(shape.latency_ms * 1_000);
        c.bitrate.min_kbps = shape.ingest_min_kbps;
        c.video_hook = Some(hook);
    })
    .await;
    // The queue limit is a time at the rate in force: 100 kB at 700 kbit/s.
    let queue = Duration::from_micros(shape.queue_bytes * 8 * 1_000_000 / shape.rate_bps);
    let throttle = Throttle::start(
        ingest.addr,
        ThrottleConfig {
            rate_bps: FREE_BPS,
            queue,
            delay: Duration::from_millis(3),
            seed: 492,
            overhead: shape.overhead,
            ..ThrottleConfig::default()
        },
    )
    .await;
    let mut config = phone_config(throttle.addr, id, key, frames(shape, 8));
    config.speed = 1.0;
    config.reliability = ReliabilityConfig::with_latency(shape.latency_ms * 1_000);
    config.adaptive = Some(AdaptiveVideo {
        start_kbps: 2_500,
        key_factor: shape.key_factor,
        ..AdaptiveVideo::default()
    });
    config.links = [LinkKind::Wifi, LinkKind::Cellular][..shape.links]
        .iter()
        .map(|&k| LinkShape::new(k))
        .collect();
    config.tolerate_drops = true;
    // Per-frame sends, for the wire rate by kind (`scripts` of SWIRL-492).
    config.frame_trace = std::env::var_os("SWIRL492_TRACE").map(|dir| sender::FrameTraceConfig {
        dir: dir.into(),
        max_bytes: sender::frame_trace::DEFAULT_MAX_BYTES,
    });
    let phone = tokio::spawn(fake_phone::run(config));
    let t0 = Instant::now();
    tokio::time::sleep_until((t0 + squeeze_at).into()).await;
    throttle.set_rate(shape.rate_bps);
    let squeezed = Instant::now();
    let squeezed_us = sender::clock::now_us();
    let st = &throttle.stats;
    let load = |s: &common::throttle::ThrottleStats| {
        let b: Vec<u64> = s
            .up_bytes_by_type
            .iter()
            .map(|a| a.load(std::sync::atomic::Ordering::Relaxed))
            .collect();
        (
            b,
            s.up_queue_drops.load(std::sync::atomic::Ordering::Relaxed),
        )
    };
    let before = load(st);
    let carried_before = st.up_bytes_out.load(std::sync::atomic::Ordering::Relaxed);
    tokio::time::sleep_until((t0 + lift_at).into()).await;
    let after = load(st);
    let carried = st.up_bytes_out.load(std::sync::atomic::Ordering::Relaxed) - carried_before;
    throttle.set_rate(FREE_BPS);
    let lifted = Instant::now();
    eprintln!(
        "[{label}] phone clock: squeeze {squeezed_us} us, lift {} us",
        sender::clock::now_us()
    );
    let report = phone.await.unwrap().expect("fake phone runs");
    ingest.stop().await;

    let video = video.lock().unwrap();
    let mark = squeezed + Duration::from_secs(3);
    let shown: Vec<Instant> = std::iter::once(squeezed)
        .chain(
            video
                .iter()
                .filter(|(t, s)| *s && (squeezed..lifted).contains(t))
                .map(|(t, _)| *t),
        )
        .chain(std::iter::once(lifted))
        .collect();
    let (mut first, mut later) = (Duration::ZERO, Duration::ZERO);
    for w in shown.windows(2) {
        if w[1] - w[0] > Duration::from_millis(300) {
            eprintln!(
                "[{label}] freeze {:.2} s from {:.2} s into the squeeze",
                (w[1] - w[0]).as_secs_f64(),
                (w[0] - squeezed).as_secs_f64()
            );
        }
        if w[0] < mark {
            first = first.max(w[1] - w[0]);
        } else {
            later = later.max(w[1] - w[0]);
        }
    }
    let late_shown = shown.iter().filter(|t| **t > mark && **t < lifted).count();
    let fps = late_shown as f64 / (lifted - mark).as_secs_f64();
    let d = lifted - squeezed;
    let by = |i: usize| kbps(after.0[i] - before.0[i], d);
    let total: u64 = (0..after.0.len()).map(by).sum();
    let in_squeeze = |t: &Duration| (squeeze_at..lift_at).contains(t);
    let targets: Vec<u32> = report
        .bitrate_targets
        .iter()
        .filter(|(t, _)| in_squeeze(t))
        .map(|&(_, k)| k)
        .collect();
    let min_target_kbps = targets.iter().copied().min().unwrap_or(0);
    eprintln!(
        "[{label}] {shape:?}\n[{label}] first freeze {:.2} s, later freeze {:.2} s, {fps:.1} shown fps after 3 s; \
         carried {} kbit/s, offered {total} kbit/s: data {} probe {} fec {} other {}; queue drops {}; \
         phone: {} retransmits ({} tail probes), {} nacks, {} keyframe requests, {} forced keyframes; \
         targets in the squeeze: min {min_target_kbps}, {} changes",
        first.as_secs_f64(),
        later.as_secs_f64(),
        kbps(carried, d),
        by(2),
        by(5),
        by(10),
        total - by(2) - by(5) - by(10),
        after.1 - before.1,
        report.retransmits,
        report.tail_probes,
        report.nacks,
        report.keyframe_requests,
        report.forced_keyframes,
        targets.len(),
    );
    Outcome {
        first_freeze: first,
        later_freeze: later,
        fps,
        min_target_kbps,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "about 40 s of real time"]
async fn s24_squeeze_to_700_keeps_the_picture_moving() {
    let o = squeeze("s24", S24).await;
    // Before SWIRL-492 one freeze of 22.9 s; now one of about 2.0 s (from
    // 2.1 s into the squeeze: the picture runs the budget behind) and none
    // after it.
    assert!(
        o.first_freeze < Duration::from_secs(3),
        "first freeze {:?}",
        o.first_freeze
    );
    assert!(
        o.later_freeze < Duration::from_secs(1),
        "longest freeze starting after 3 s: {:?}",
        o.later_freeze
    );
    assert!(
        o.min_target_kbps < 500,
        "below the floor: {}",
        o.min_target_kbps
    );
}

/// One run of [`S24`] with fields from the environment, for the cause
/// table: `SWIRL492=rate_bps=900000,links=1,gop_s=1,key_factor=6,
/// audio_kbps=96,overhead=0,ingest_min_kbps=250,queue_bytes=50000,
/// latency_ms=5000`.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "about 40 s of real time"]
async fn s24_variant() {
    let mut s = S24;
    let spec = std::env::var("SWIRL492").unwrap_or_default();
    for kv in spec.split(',').filter(|kv| !kv.is_empty()) {
        let (k, v) = kv.split_once('=').expect("key=value");
        let v: u64 = v.parse().expect("a number");
        match k {
            "rate_bps" => s.rate_bps = v,
            "queue_bytes" => s.queue_bytes = v,
            "links" => s.links = v as usize,
            "gop_s" => s.gop_s = v as usize,
            "key_factor" => s.key_factor = v as u32,
            "audio_kbps" => s.audio_kbps = v as u32,
            "overhead" => s.overhead = v,
            "ingest_min_kbps" => s.ingest_min_kbps = v as u32,
            "latency_ms" => s.latency_ms = v,
            _ => panic!("unknown field {k}"),
        }
    }
    squeeze(&spec, s).await;
}
