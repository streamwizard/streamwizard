//! SWIRL-334: a phone clock 2 % fast (a forced clock fault, as in
//! SWIRL-151's health test) gets no fitted drift: beyond ±1000 ppm the clock
//! sync restarts again and again (§4.8), and each restart drops the playout
//! clock's baseline. The `session stats` line then says
//! `clock_drift_ppm=out_of_range` instead of `-`, and `/health`'s
//! `clock_drift_ppm_max` counts it with the 1000 ppm cap, so the alerter's
//! `ingest.clock_drift` (crit 450 ppm) fires. Real sockets on loopback,
//! about 20 s. This binary installs a global log subscriber, so it holds a
//! single test.

mod common;

use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::*;
use ingest::{fake_phone, health};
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
async fn broken_phone_clock_shows_drift_out_of_range() {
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
    let (id, key) = (session_id(34), secret(34));
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("clock-out-of-range", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.stats_interval = Duration::from_secs(1);
    })
    .await;
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 8);
    let mut config = phone_config(ingest.addr, id, key, frames);
    config.speed = 1.0;
    config.clock_ppm = 20_000;
    config.tolerate_drops = true;
    let phone = tokio::spawn(fake_phone::run(config));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(health::serve(listener, ingest.stats.clone(), None));

    let flagged = |log: &str| {
        log.lines()
            .any(|l| l.contains("session stats") && l.contains(" clock_drift_ppm=out_of_range "))
    };
    let end = Instant::now() + Duration::from_secs(40);
    while Instant::now() < end && !flagged(&seen()) && !phone.is_finished() {
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    // `/health` after the flagged stats line: each session records its
    // clock there once per second, so give it a few.
    let get = move || {
        tokio::task::spawn_blocking(move || {
            let mut s = std::net::TcpStream::connect(addr).unwrap();
            s.write_all(b"GET /health HTTP/1.1\r\n\r\n").unwrap();
            let mut reply = String::new();
            s.read_to_string(&mut reply).unwrap();
            let body = reply.split("\r\n\r\n").nth(1).unwrap().to_owned();
            let v: serde_json::Value = serde_json::from_str(&body).unwrap();
            v["clock_drift_ppm_max"].as_u64()
        })
    };
    let mut drift_max = None;
    let end = Instant::now() + Duration::from_secs(3);
    while Instant::now() < end && drift_max.is_none() {
        drift_max = get().await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    phone.abort();
    server.abort();
    ingest.stop().await;

    let log = seen();
    let stats: Vec<&str> = log
        .lines()
        .filter(|l| l.contains("session stats"))
        .collect();
    let field = |l: &str, k: &str| {
        let key = format!(" {k}=");
        l.find(&key)
            .and_then(|i| l[i + key.len()..].split_whitespace().next())
            .unwrap_or("?")
            .to_owned()
    };
    for l in &stats {
        eprintln!(
            "clock_drift_ppm={} clock_error_ms={} clock_sync_drift_ppm={} clock_sync_resets={}",
            field(l, "clock_drift_ppm"),
            field(l, "clock_error_ms"),
            field(l, "clock_sync_drift_ppm"),
            field(l, "clock_sync_resets"),
        );
    }
    assert!(
        flagged(&log),
        "never out_of_range in {} stats lines",
        stats.len()
    );
    eprintln!("/health clock_drift_ppm_max={drift_max:?}");
    assert_eq!(drift_max, Some(1_000), "the cap stands in for the drift");
}
