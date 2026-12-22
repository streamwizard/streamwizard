//! `SWL_STATS_INTERVAL_MS`: a live session logs `session stats` on the
//! session's own timer. This binary installs a global log subscriber, so it
//! holds a single test.

mod common;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::*;
use ingest::fake_phone;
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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn live_session_logs_periodic_stats() {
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
    let id = session_id(21);
    let key = secret(21);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("stats-line", &mock, |c| {
        c.trace_dir = None;
        c.stats_interval = Duration::from_millis(100);
    })
    .await;

    let frames = fixture_frames();
    let n = frames.len() as u64;
    let config = phone_config(ingest.addr, id, key, frames);
    fake_phone::run(config).await.expect("fake phone runs");
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().frames_released
            >= n)
        .await,
        "all frames released"
    );
    assert!(
        wait_for(Duration::from_secs(3), || seen().contains("session stats")).await,
        "no stats line: {}",
        seen()
    );
    ingest.stop().await;

    let log = seen();
    let line = log
        .lines()
        .rfind(|l| l.contains("session stats"))
        .expect("a stats line");
    eprintln!("{line}");
    for field in [
        // The budget; the leading space keeps `capture_latency_ms` out.
        " latency_ms=800 ",
        "kbps=",
        "frames=",
        "lost=",
        "nacks=",
        "srtt_ms=",
        "rttvar_ms=",
        "clock_error_ms=",
        "clock_drift_ppm=",
        "capture_latency_ms=",
        "capture_latency_max_ms=",
        "clock_sync=",
        "clock_sync_uncertainty_ms=",
        "clock_sync_drift_ppm=",
        "clock_sync_resets=",
        // Bitrate control (SWIRL-38).
        "target_kbps=",
        "queue_ms=",
        "recv_kbps=",
        "cuts=",
        "feedback_sent=",
        // Loop stalls and the phone socket's kernel drops (SWIRL-268).
        " stalls=",
        " d_stalls=",
        " dispatcher_stalls=",
        " socket_drops=",
        " d_socket_drops=",
    ] {
        assert!(line.contains(field), "{field} in {line}");
    }
    assert!(!log.contains(&"21".repeat(32)), "no key in the log");
}
