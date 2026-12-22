//! Phone clock sync (SWIRL-101, §4.8): the ingest estimates the phone's
//! clock from its probe replies and logs the true capture → release
//! latency in `session stats`. On loopback the one-way delay is about
//! zero, so that latency must equal the latency budget.
//!
//! The fake phone's clock is skewed by 2^60 µs (about 36 000 years) on top
//! of CLOCK_BOOTTIME, so only a real estimate of the offset can give the
//! right latency. This binary installs a global log subscriber, so it holds
//! a single test.

mod common;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::*;
use ingest::fake_phone;
use wiremock::MockServer;

/// Added to the fake phone's clock.
const SKEW_US: u64 = 1 << 60;

fn skewed_clock() -> u64 {
    sender::clock::now_us() + SKEW_US
}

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

/// The value of `name=` in a log line.
fn field<'a>(line: &'a str, name: &str) -> Option<&'a str> {
    let key = format!(" {name}=");
    let start = line.find(&key)? + key.len();
    line[start..].split_whitespace().next()
}

fn ms(line: &str, name: &str) -> Option<f64> {
    field(line, name)?.parse().ok()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn capture_to_release_latency_matches_the_budget_with_a_skewed_phone_clock() {
    let sink = LogSink::default();
    tracing::subscriber::set_global_default(
        tracing_subscriber::fmt()
            .with_writer(sink.clone())
            .with_ansi(false)
            .finish(),
    )
    .expect("no other global subscriber in this test binary");
    let seen = || String::from_utf8_lossy(&sink.0.lock().unwrap()).into_owned();

    let mock = MockServer::start().await;
    let id = session_id(101);
    let key = secret(101);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("clock-sync", &mock, |c| {
        c.trace_dir = None;
        c.stats_interval = Duration::from_millis(250);
    })
    .await;

    // Real time (about 4 s), so the session runs well past the first
    // second the sync needs.
    let frames = fixture_frames();
    let n = frames.len() as u64;
    let mut config = phone_config(ingest.addr, id, key, frames);
    config.speed = 1.0;
    config.clock = skewed_clock;
    fake_phone::run(config).await.expect("fake phone runs");
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().frames_released
            >= n)
        .await,
        "all frames released"
    );
    // One more stats interval for the last frames.
    tokio::time::sleep(Duration::from_millis(300)).await;
    ingest.stop().await;

    let log = seen();
    assert!(log.contains("phone clock synced"), "{log}");
    assert!(!log.contains("clock sync restarted"), "{log}");
    let budget_ms = LATENCY_US as f64 / 1000.0;
    let mut checked = 0;
    for line in log.lines().filter(|l| l.contains("session stats")) {
        if field(line, "clock_sync") != Some("yes") {
            continue;
        }
        let uncertainty = ms(line, "clock_sync_uncertainty_ms").expect("uncertainty");
        assert!(uncertainty < 2.0, "loopback RTT: {line}");
        assert_eq!(field(line, "clock_sync_resets"), Some("0"), "{line}");
        let Some(median) = ms(line, "capture_latency_ms") else {
            continue; // no frame released in this interval
        };
        let max = ms(line, "capture_latency_max_ms").expect("max with median");
        eprintln!(
            "capture_latency_ms={median} capture_latency_max_ms={max} uncertainty_ms={uncertainty}"
        );
        assert!(
            (median - budget_ms).abs() <= 2.0,
            "capture → release {median} ms, budget {budget_ms} ms: {line}"
        );
        assert!(
            (max - budget_ms).abs() <= 2.0,
            "capture → release up to {max} ms, budget {budget_ms} ms: {line}"
        );
        checked += 1;
    }
    assert!(
        checked >= 5,
        "only {checked} stats lines with a latency: {log}"
    );
}
