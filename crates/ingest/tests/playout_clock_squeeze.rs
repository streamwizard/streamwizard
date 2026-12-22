//! SWIRL-189: a standing uplink queue is not taken for clock drift. Real
//! sockets: the ingest, the adaptive fake phone and the throttle proxy
//! (`common/throttle.rs`) on loopback. The link is squeezed to 250 kbit/s
//! for 25 s, below the lowest target (200 kbit/s video plus audio,
//! SWIRL-492; 400 kbit/s before, under the 500 kbit/s floor), so the
//! controller cannot drain the queue: it stands at the drop-tail limit
//! (1 s) for the whole squeeze, as in the S24 audit (2026-11-24). Before
//! SWIRL-189 the playout clock took that for drift once it outlasted the
//! 10 s window: `clock_error_ms` near +1000 and the warning "clock drift
//! exceeds playout slew limit".
//!
//! Checks, from the `session stats` lines (every second; 2 s budget): the
//! squeeze really queued (`queue_ms` ≥ 500), `clock_error_ms` stays within
//! 10 ms, the warning never appears, and `capture_latency_ms` (capture →
//! release on the session clock) during and after the squeeze is the one
//! of before it: the queue eats into the budget, the release time does not
//! move. SWIRL-195: also during the squeeze (no lower by more than 20 ms),
//! because the clock sync no longer takes the queued probe replies for
//! clock offset; `clock_sync_drift_ppm` stays within ±50, no clock step,
//! and the playout clock's `clock_queue_ms` / `clock_held_s` show the
//! squeeze.
//!
//! About 50 s in real time, so ignored by default:
//! `cargo test --release -p ingest --test playout_clock_squeeze -- --ignored --nocapture`.
//! This binary installs a global log subscriber, so it holds a single test.

mod common;

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::throttle::{Throttle, ThrottleConfig};
use common::*;
use ingest::fake_phone::{self, AdaptiveVideo};
use protocol::ReliabilityConfig;
use wiremock::MockServer;

/// Collects the log output of the test binary.
#[derive(Clone, Default)]
struct LogSink(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for LogSink {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for LogSink {
    type Writer = LogSink;
    fn make_writer(&'a self) -> LogSink {
        self.clone()
    }
}

impl LogSink {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.0.lock().unwrap()).into_owned()
    }
    fn len(&self) -> usize {
        self.0.lock().unwrap().len()
    }
}

/// `key=value` of a log line, `None` when missing or `-`.
fn field(line: &str, key: &str) -> Option<f64> {
    let pat = format!(" {key}=");
    let start = line.find(&pat)? + pat.len();
    let value = line[start..].split_whitespace().next()?;
    value.parse().ok()
}

fn stats_lines(text: &str) -> Vec<&str> {
    text.lines()
        // Not the ws_report warning that mentions "live session stats".
        .filter(|l| l.contains(": session stats"))
        .collect()
}

fn median(mut v: Vec<f64>) -> Option<f64> {
    v.sort_by(f64::total_cmp);
    v.get(v.len() / 2).copied()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "about 50 s in real time; run with --release -- --ignored --nocapture"]
async fn standing_queue_is_not_followed_as_clock_drift() {
    let sink = LogSink::default();
    tracing::subscriber::set_global_default(
        tracing_subscriber::fmt()
            .with_writer(sink.clone())
            .with_ansi(false)
            .finish(),
    )
    .expect("no other global subscriber in this test binary");

    const FREE_BPS: u64 = 20_000_000;
    // Below what the deep floor (200 kbit/s video, SWIRL-492) and audio
    // need, so the queue stands; at 400 kbit/s it drains now.
    const SQUEEZE_BPS: u64 = 250_000;
    let (squeeze_after, lift_after) = (Duration::from_secs(12), Duration::from_secs(37));
    let mock = MockServer::start().await;
    let (id, key) = (session_id(1890), secret(189));
    // A 2 s budget: the 1 s queue fits, so frames sent during it are
    // released (the queue eats into the budget).
    mock_session_latency(&mock, id, &key, serde_json::json!(2000)).await;
    let ingest = TestIngest::start("playout-clock-squeeze", &mock, |c| {
        c.record = false;
        c.srt_output = None;
        c.plugin_listen = None;
        c.trace_dir = None;
        c.stats_interval = Duration::from_secs(1);
    })
    .await;
    let throttle = Throttle::start(
        ingest.addr,
        ThrottleConfig {
            rate_bps: FREE_BPS,
            queue: Duration::from_millis(1_000),
            delay: Duration::from_millis(15),
            seed: 189,
            ..ThrottleConfig::default()
        },
    )
    .await;
    // 50 s of media.
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 10);
    let mut config = phone_config(throttle.addr, id, key, frames);
    config.speed = 1.0;
    config.reliability = ReliabilityConfig::with_latency(2_000_000);
    config.adaptive = Some(AdaptiveVideo::default());
    let phone = tokio::spawn(fake_phone::run(config));
    let t0 = Instant::now();
    tokio::time::sleep_until((t0 + squeeze_after).into()).await;
    throttle.set_rate(SQUEEZE_BPS);
    let squeezed_at = sink.len();
    tokio::time::sleep_until((t0 + lift_after).into()).await;
    throttle.set_rate(FREE_BPS);
    let lifted_at = sink.len();
    let report = phone.await.unwrap().expect("fake phone runs");
    ingest.stop().await;

    let text = sink.text();
    let (before, during, after) = (
        &text[..squeezed_at],
        &text[squeezed_at..lifted_at],
        &text[lifted_at..],
    );
    let before = stats_lines(before);
    let during = stats_lines(during);
    let after = stats_lines(after);
    let all: Vec<&str> = stats_lines(&text);
    let show = |l: &str, key: &str, decimals: usize| {
        field(l, key).map_or("-".into(), |v| format!("{v:.decimals$}"))
    };
    for l in &all {
        eprintln!(
            "queue_ms {:>5} clock_queue_ms {:>7} clock_held_s {:>5} clock_error_ms {:>5} \
             clock_drift_ppm {:>4} capture_latency_ms {:>7} sync_drift_ppm {:>5} \
             sync_unc_ms {:>5} lost {:>4} late {:>4}",
            show(l, "queue_ms", 0),
            show(l, "clock_queue_ms", 1),
            show(l, "clock_held_s", 1),
            show(l, "clock_error_ms", 1),
            show(l, "clock_drift_ppm", 0),
            show(l, "capture_latency_ms", 1),
            show(l, "clock_sync_drift_ppm", 0),
            show(l, "clock_sync_uncertainty_ms", 1),
            field(l, "lost").unwrap_or(-1.0),
            field(l, "late").unwrap_or(-1.0),
        );
    }
    let s = &throttle.stats;
    let ld = |v: &std::sync::atomic::AtomicU64| v.load(std::sync::atomic::Ordering::Relaxed);
    eprintln!(
        "throttle: {} in, {} queue drops, peak queue {} ms; phone: {} retransmits",
        ld(&s.up_in),
        ld(&s.up_queue_drops),
        ld(&s.up_peak_queue_us) / 1000,
        report.retransmits,
    );

    // The squeeze queued for longer than the playout clock's 10 s window.
    let queued = during
        .iter()
        .filter(|l| field(l, "queue_ms").is_some_and(|q| q >= 500.0))
        .count();
    assert!(queued >= 15, "{queued} stats lines with a queue ≥ 500 ms");
    // Not followed as drift.
    assert!(
        !text.contains("clock drift exceeds playout slew limit"),
        "drift warning logged"
    );
    for l in &all {
        if let Some(e) = field(l, "clock_error_ms") {
            assert!(e.abs() <= 10.0, "clock_error_ms {e}: {l}");
        }
    }
    // After the squeeze, the latency of before (capture → release on the
    // session clock, from the clock sync).
    // The last 6 lines with a value of each phase.
    let latency = |lines: &[&str]| {
        let v: Vec<f64> = lines
            .iter()
            .filter_map(|l| field(l, "capture_latency_ms"))
            .collect();
        median(v[v.len().saturating_sub(6)..].to_vec())
    };
    let lat_before = latency(&before).expect("synced before");
    let lat_during = latency(&during).expect("frames released during the squeeze");
    let lat_after = latency(&after).expect("synced after");
    eprintln!(
        "capture latency before {lat_before:.1} ms, end of the squeeze {lat_during:.1} ms, \
         after {lat_after:.1} ms"
    );
    assert!(
        (lat_after - lat_before).abs() <= 5.0,
        "before {lat_before} ms, after {lat_after} ms"
    );
    // SWIRL-195: the probe replies queue on the same uplink, but the clock
    // sync does not take that queue for clock offset any more (before, it
    // read 1700 ms instead of 2016 ms after ~10 s of queue). Every value
    // during the squeeze is at least the one of before, less 20 ms: the
    // release time does not move, so the true latency of the released
    // frames does not either.
    for l in &during {
        if let Some(v) = field(l, "capture_latency_ms") {
            assert!(
                v >= lat_before - 20.0,
                "capture_latency_ms {v} during the squeeze, {lat_before} before: {l}"
            );
        }
    }
    assert!(
        (lat_during - lat_before).abs() <= 20.0,
        "before {lat_before} ms, during {lat_during} ms"
    );
    // Nor its drift (it went to −407 ppm), and no clock step was seen.
    for l in &all {
        if let Some(d) = field(l, "clock_sync_drift_ppm") {
            assert!(d.abs() <= 50.0, "clock_sync_drift_ppm {d}: {l}");
        }
        assert_eq!(field(l, "clock_sync_resets"), Some(0.0), "{l}");
    }
    // The playout clock's own view of the squeeze is in the log
    // (`clock_queue_ms`, `clock_held_s`).
    let queue_seen = during
        .iter()
        .filter_map(|l| field(l, "clock_queue_ms"))
        .fold(0.0, f64::max);
    assert!(queue_seen >= 500.0, "clock_queue_ms at most {queue_seen}");
    let held = all
        .last()
        .and_then(|l| field(l, "clock_held_s"))
        .expect("clock_held_s logged");
    assert!(held >= 5.0, "clock_held_s {held}");
}
