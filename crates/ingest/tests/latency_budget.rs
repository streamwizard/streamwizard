//! SWIRL-133: the session owns the latency budget. rest-api states
//! `latency_ms` in the create-session answer (phone) and in the node lookup
//! (ingest), and both ends use it, whatever `SWL_LATENCY_MS` says. A
//! lookup without the field falls back to `SWL_LATENCY_MS`; a value outside
//! 800..=10000 is refused.
//!
//! The ingest in these tests has `SWL_LATENCY_MS` = 800 ms (the test
//! default), so a session that ran on the env value instead of its own
//! would lose most of the outage.

mod common;

use std::time::Duration;

use common::*;
use ingest::StatsSnapshot;
use ingest::fake_phone::{self, FakePhoneConfig, FakePhoneReport};
use secrecy::SecretString;
use wiremock::MockServer;

/// A session from the mock rest-api with `latency_ms`, streamed in real
/// time for 10 s by the fake phone with its budget taken from the create
/// answer; every datagram both ways is dropped from 3 s to 6 s after the
/// stream start.
async fn outage(
    name: &str,
    latency_ms: u32,
) -> (StatsSnapshot, FakePhoneReport, serde_json::Value) {
    let mock = MockServer::start().await;
    let ingest = TestIngest::start(name, &mock, |_| {}).await;
    let api = MockRestApi::mount(&mock, ingest.addr).await;
    api.set_latency_ms(Some(latency_ms));

    let issued = fake_phone::create_session(
        &mock.uri(),
        &SecretString::from(ACCESS_TOKEN),
        &SecretString::from(STREAM_KEY),
        None,
        None,
    )
    .await
    .expect("session from the mock rest-api");
    assert_eq!(issued.latency_ms, Some(latency_ms));
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 2);
    let mut config = FakePhoneConfig::for_session(ingest.addr, issued, frames);
    config.bind = "127.0.0.1:0".parse().unwrap();
    config.outages = vec![(Duration::from_secs(3), Duration::from_secs(3))];
    let report = fake_phone::run(config).await.expect("fake phone runs");
    let trace_dir = ingest.trace_dir.clone();
    let s = ingest.stop().await;
    let stats = trace_stats(&trace_dir);
    eprintln!(
        "budget {latency_ms} ms, 3 s outage: phone frames {}, dropped datagrams {}, retransmits {}, nacks {}; \
         ingest released {}, lost {}, late {}",
        report.frames_sent,
        report.datagrams_dropped,
        report.retransmits,
        report.nacks,
        s.frames_released,
        s.frames_lost,
        s.frames_late
    );
    (s, report, stats)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_4000_ms_session_rides_out_a_3_s_outage() {
    let (s, report, stats) = outage("latency-4000", 4000).await;
    assert_eq!(report.sessions.len(), 1, "{report:?}");
    assert_eq!(report.sessions[0].latency_us, 4_000_000);
    assert_eq!(stats["latency_ms"], 4000, "{stats}");
    assert_eq!(stats["latency_source"], "session");
    assert_eq!(s.sessions_latency_fallback, 0);
    assert!(report.datagrams_dropped > 50, "the outage dropped traffic");
    assert!(report.retransmits > 0, "the outage was repaired");
    assert_eq!(s.frames_lost, 0, "{s:?}");
    assert_eq!(s.frames_late, 0, "{s:?}");
    assert_eq!(s.frames_released, report.frames_sent, "{s:?}");
}

/// Control: the same outage with a 2 s budget on both ends loses frames,
/// so the 4 s run above really ran on its session's value.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_2000_ms_session_loses_frames_in_the_same_outage() {
    let (s, report, stats) = outage("latency-2000", 2000).await;
    assert_eq!(report.sessions[0].latency_us, 2_000_000);
    assert_eq!(stats["latency_ms"], 2000, "{stats}");
    assert_eq!(stats["latency_source"], "session");
    assert!(s.frames_lost + s.frames_late > 10, "{s:?}");
}

/// A lookup without `latency_ms` (rest-api before SWIRL-133) uses
/// `SWL_LATENCY_MS`, counted and logged as a fallback.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_session_without_latency_ms_uses_the_env_fallback() {
    let mock = MockServer::start().await;
    let id = session_id(0x0133_0001);
    let key = secret(0x33);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("latency-fallback", &mock, |c| {
        c.reliability.latency_us = 1_200_000;
    })
    .await;
    let mut config = phone_config(ingest.addr, id, key, fixture_frames());
    config.reliability.latency_us = 1_200_000;
    let report = fake_phone::run(config).await.expect("fake phone runs");
    let trace_dir = ingest.trace_dir.clone();
    let s = ingest.stop().await;
    let stats = trace_stats(&trace_dir);
    assert_eq!(stats["latency_ms"], 1200, "{stats}");
    assert_eq!(stats["latency_source"], "env_fallback");
    assert_eq!(s.sessions_latency_fallback, 1, "{s:?}");
    assert_eq!(s.frames_released, report.frames_sent, "{s:?}");
    assert_eq!(s.frames_lost, 0, "{s:?}");
}

/// A `latency_ms` outside 800..=10000 refuses the session (no clamping):
/// no keys, no task, the id is cached negative.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_out_of_range_latency_refuses_the_session() {
    let mock = MockServer::start().await;
    let cases = [
        (session_id(0x0133_0002), 799),
        (session_id(0x0133_0003), 10001),
        (session_id(0x0133_0004), 0),
    ];
    for (i, (id, ms)) in cases.iter().enumerate() {
        mock_session_latency(&mock, *id, &secret(0x40 + i as u8), (*ms).into()).await;
    }
    let ingest = TestIngest::start("latency-refused", &mock, |_| {}).await;
    for (i, (id, _)) in cases.iter().enumerate() {
        let mut p = RawPhone::new(ingest.addr, *id, secret(0x40 + i as u8), "127.0.0.1:0")
            .await
            .unwrap();
        assert!(
            !p.handshake(Duration::from_millis(1500)).await,
            "{id} must be refused"
        );
        assert!(p.counters.is_empty(), "{id}: nothing came back");
        assert_eq!(lookups_for(&mock, *id).await, 1, "{id}: cached negative");
    }
    let trace_dir = ingest.trace_dir.clone();
    let s = ingest.stop().await;
    assert_eq!(s.sessions_bad_latency, 3, "{s:?}");
    assert_eq!(s.sessions_started, 0, "{s:?}");
    assert_eq!(s.lookups_refused, 3, "{s:?}");
    assert!(
        std::fs::read_dir(&trace_dir).map_or(true, |mut d| d.next().is_none()),
        "no session task"
    );
}
