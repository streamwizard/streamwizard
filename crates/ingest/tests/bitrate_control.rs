//! SWIRL-38: server-driven bitrate control end to end:
//! throttling a link makes the bitrate drop before the receiver's jitter
//! buffer runs dry.
//!
//! - In the protocol simulation (default run, a few seconds): the
//!   production controller (`ingest::bitrate`, through
//!   `bitrate_spike/production.rs`) on an 8 → 3 → 8 Mbit/s uplink loses no
//!   video frame, where the fixed 6 Mbit/s stream freezes.
//! - With real sockets (default run): the ingest's `FEEDBACK` reaches the
//!   adaptive fake phone with targets under the session's ceiling; the off
//!   switch; a bad `max_bitrate_kbps`; the throttle helper itself.
//! - Acceptance with real sockets (about 70 s, ignored by default): the
//!   real ingest, the adaptive fake phone and the throttle proxy at
//!   3 Mbit/s for 20 s. Run it with
//!   `cargo test --release -p ingest --test bitrate_control -- --ignored --nocapture`.

#[path = "../../protocol/tests/harness/mod.rs"]
mod harness;

#[path = "bitrate_spike/production.rs"]
mod production;

mod common;

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::throttle::{Throttle, ThrottleConfig};
use common::*;
use harness::{
    Bottleneck, LinkSpec, NoFallback, QueueLimit, RateDecision, RcSetup, Scenario,
    ServerRateControl, VideoMark,
};
use ingest::bitrate::{BitrateConfig, DEFAULT_MAX_KBPS, wire_bps};
use ingest::fake_phone::{self, AdaptiveVideo, FakePhoneReport};
use ingest::live::{VideoEvent, VideoHook};
use production::Production;
use protocol::{Receiver, ReliabilityConfig};
use tokio::net::UdpSocket;
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};
#[path = "bitrate_control/cases.rs"]
mod cases;

const S: u64 = 1_000_000;
const M: u64 = 1_000_000;

/// 90 % of the default ceiling: "back at 6 Mbit/s".
const RESTORED_KBPS: u32 = DEFAULT_MAX_KBPS * 9 / 10;

/// The video target whose wire rate (with audio and headers) fits `bps`.
fn fits(kbps: u32, bps: u64) -> bool {
    wire_bps(kbps) <= bps as f64
}

// ---------------------------------------------------------------------------
// Simulation

/// Today's behaviour without bitrate control: no target at all.
struct NoControl;

impl ServerRateControl for NoControl {
    fn on_data(&mut self, _: &harness::DataArrival, _: &Receiver) {}
    fn poll(&mut self, _: u64, _: &Receiver) -> Option<RateDecision> {
        None
    }
}

/// Cellular-like uplink (30 ms one way, ±15 ms walk) with a bottleneck of
/// `capacity` and a 500 ms drop-tail queue; the downlink without one.
fn throttled_link(seed: u64, capacity: Vec<(u64, u64)>, duration_us: u64) -> Scenario {
    let mut sc = Scenario::baseline("swirl-38 throttle", seed);
    sc.duration_us = duration_us;
    sc.config = ReliabilityConfig::with_latency(2 * S);
    let mut up = LinkSpec::new(30_000, 15_000, 0.0);
    up.bottleneck = Some(Bottleneck::new(capacity, QueueLimit::Ms(500)));
    sc.up = up;
    sc.down = LinkSpec::new(30_000, 15_000, 0.0);
    sc
}

/// Video frames lost or late, and the longest gap between shown frames (a
/// decoder skips deltas after a lost frame until the next keyframe), µs.
fn freezes(video: &[(u64, VideoMark)]) -> (usize, u64) {
    let mut broken = false;
    let mut last_shown: Option<u64> = None;
    let mut longest = 0;
    let mut dropped = 0;
    for &(t, mark) in video {
        let shown = match mark {
            VideoMark::Dropped => {
                broken = true;
                dropped += 1;
                false
            }
            VideoMark::Key => {
                broken = false;
                true
            }
            VideoMark::Delta => !broken,
        };
        if shown {
            if let Some(p) = last_shown {
                longest = longest.max(t - p);
            }
            last_shown = Some(t);
        }
    }
    // A freeze that lasts to the end of the run.
    if let (Some(p), Some(&(end, _))) = (last_shown, video.last()) {
        longest = longest.max(end - p);
    }
    (dropped, longest)
}

/// Encoder target in effect at `t`.
fn applied_at(applied: &[(u64, u32)], t: u64) -> u32 {
    let i = applied.partition_point(|&(s, _)| s <= t);
    applied[i.saturating_sub(1)].1
}

#[test]
fn sim_throttle_cuts_the_bitrate_before_the_jitter_buffer_runs_dry() {
    let (throttle_at, lift_at) = (15 * S, 30 * S);
    let capacity = vec![(0, 8 * M), (throttle_at, 3 * M), (lift_at, 8 * M)];
    let seed = 0x38_0001;
    let (controlled, fixed) = std::thread::scope(|s| {
        // The production controller with its production settings: start
        // 2500 kbit/s, no target in the first second, 6000 ceiling; the
        // phone starts at the start rate and needs 200 ms per change.
        let controlled = s.spawn(|| {
            harness::run_rc(
                throttled_link(seed, capacity.clone(), 48 * S),
                RcSetup {
                    server: Box::new(Production::new(BitrateConfig::default(), None)),
                    phone: Box::new(NoFallback),
                    start_kbps: 2_500,
                    encoder_lag_us: 200_000,
                    keyframe_requests: true,
                    tick_us: 10_000,
                },
            )
        });
        // Only up to 10 s into the throttle: enough to show the freeze.
        let fixed = harness::run_rc(
            throttled_link(seed, capacity.clone(), 25 * S),
            RcSetup {
                server: Box::new(NoControl),
                phone: Box::new(NoFallback),
                start_kbps: DEFAULT_MAX_KBPS,
                encoder_lag_us: 200_000,
                keyframe_requests: true,
                tick_us: 10_000,
            },
        );
        (controlled.join().unwrap(), fixed)
    });
    {
        let rc = controlled.rc.as_ref().unwrap();
        let (dropped, longest) = freezes(&rc.video);
        let (fixed_dropped, fixed_longest) = freezes(&fixed.rc.as_ref().unwrap().video);
        // When the encoder fits the throttled link, and when it is back.
        let fit = rc
            .applied
            .iter()
            .find(|&&(t, k)| t >= throttle_at && fits(k, 3 * M))
            .map(|&(t, _)| t - throttle_at);
        let restored = rc
            .applied
            .iter()
            .find(|&&(t, k)| t >= lift_at && k >= RESTORED_KBPS)
            .map(|&(t, _)| t - lift_at);
        let before = applied_at(&rc.applied, throttle_at);
        eprintln!(
            "seed {seed:#x}: controlled: {dropped} video drops, longest gap {} ms, \
             {before} kbit/s before the throttle, fits after {:?} ms, back after {:?} s, \
             {} FEEDBACK, peak queue {} ms, {} queue drops; fixed: {fixed_dropped} \
             drops, longest gap {} ms",
            longest / 1000,
            fit.map(|f| f / 1000),
            restored.map(|r| r as f64 / 1e6),
            rc.feedback_sent,
            rc.up_peak_queue_us / 1000,
            rc.up_queue_drops,
            fixed_longest / 1000,
        );
        harness::check_invariants(&controlled, 0);
        assert!(before >= RESTORED_KBPS, "at the ceiling before: {before}");
        assert!(
            fit.is_some_and(|f| f < 2 * S),
            "target fits 3 Mbit/s within 2 s: {fit:?}"
        );
        assert_eq!(dropped, 0, "no video frame lost or late");
        assert!(longest < 100_000, "no freeze: {longest} us");
        assert!(
            restored.is_some_and(|r| r < 30 * S),
            "back within 30 s: {restored:?}"
        );
        // Without bitrate control the same link freezes.
        assert!(fixed_dropped > 0 && fixed_longest > S, "fixed rate freezes");
    }
}

// ---------------------------------------------------------------------------
// Real sockets

/// Mounts a lookup for `id` with extra fields (`latency_ms`,
/// `max_bitrate_kbps`, ...).
async fn mock_session_with(
    mock: &MockServer,
    id: ingest::session::SessionId,
    secret: &[u8; 32],
    extra: serde_json::Value,
) {
    let mut body = session_json(id, secret, in_a_day());
    for (k, v) in extra.as_object().unwrap() {
        body[k] = v.clone();
    }
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .and(header(
            "Authorization",
            format!("Bearer {NODE_KEY}").as_str(),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(mock)
        .await;
}

/// The session's video events, as the outputs get them.
#[derive(Clone, Default)]
struct VideoLog(Arc<Mutex<Vec<(Instant, VideoEvent)>>>);

impl VideoLog {
    fn hook(&self) -> VideoHook {
        let log = self.0.clone();
        VideoHook(Arc::new(move |feed, ev| {
            if feed == 0 {
                log.lock().unwrap().push((Instant::now(), ev));
            }
        }))
    }

    /// Video gaps and the longest time between shown frames.
    fn freezes(&self) -> (usize, Duration, Option<Instant>) {
        let log = self.0.lock().unwrap();
        let mut broken = false;
        let mut last: Option<Instant> = None;
        let mut longest = Duration::ZERO;
        let mut longest_end = None;
        let mut gaps = 0;
        for &(t, ev) in log.iter() {
            let shown = match ev {
                VideoEvent::Gap => {
                    broken = true;
                    gaps += 1;
                    false
                }
                VideoEvent::Frame { key: true } => {
                    broken = false;
                    true
                }
                VideoEvent::Frame { key: false } => !broken,
            };
            if shown {
                if let Some(p) = last
                    && t - p > longest
                {
                    longest = t - p;
                    longest_end = Some(t);
                }
                last = Some(t);
            }
        }
        // A freeze that lasts to the end of the stream.
        if let (Some(p), Some(&(end, _))) = (last, log.last())
            && end - p > longest
        {
            longest = end - p;
            longest_end = Some(end);
        }
        (gaps, longest, longest_end)
    }
}

/// All packet trace lines of the only trace in `dir`.
fn trace_lines(dir: &std::path::Path) -> Vec<serde_json::Value> {
    let file = std::fs::read_dir(dir)
        .unwrap()
        .next()
        .expect("a trace")
        .unwrap()
        .path();
    std::fs::read_to_string(file)
        .unwrap()
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect()
}
