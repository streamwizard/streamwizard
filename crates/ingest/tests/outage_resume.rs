//! Fast resume after a total outage (SWIRL-39): a 30 s blackout, both
//! ways, keeps the same session (not parked, the 60 s idle default), the
//! phone asks its encoder for a keyframe once when the link answers again,
//! and the ingest releases that keyframe within the latency budget + 1 s.

mod common;

use std::path::Path;
use std::time::Duration;

use common::*;
use ingest::fake_phone::{self, AdaptiveVideo, SessionRequest};
use secrecy::SecretString;
use time::OffsetDateTime;
use wiremock::MockServer;

/// Every JSON line of the only trace in `dir`.
fn trace(dir: &Path) -> Vec<serde_json::Value> {
    let files: Vec<_> = std::fs::read_dir(dir)
        .expect("trace dir")
        .map(|e| e.unwrap().path())
        .collect();
    assert_eq!(files.len(), 1, "one session trace: {files:?}");
    std::fs::read_to_string(&files[0])
        .unwrap()
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect()
}

/// Real time (about 40 s), so `#[ignore]`d like the crate's other long runs:
///
/// ```text
/// cargo test -p ingest --test outage_resume -- --ignored --nocapture
/// ```
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "real time, about 40 s"]
async fn total_outage_of_30_s_resumes_with_a_keyframe_in_budget() {
    let mock = MockServer::start().await;
    // Default idle_timeout: the point is that 30 s does not reach it.
    let ingest = TestIngest::start("outage-resume", &mock, |c| {
        c.record = false;
        c.srt_output = None;
        c.plugin_listen = None;
    })
    .await;
    let api = MockRestApi::mount(&mock, ingest.addr).await;
    let (id, key) = api.insert(OffsetDateTime::now_utc());
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 8);
    let mut config = phone_config(ingest.addr, id, key, frames);
    config.speed = 1.0;
    config.adaptive = Some(AdaptiveVideo::default());
    config.recovery = Some(SessionRequest {
        base_url: mock.uri(),
        access_token: SecretString::from(ACCESS_TOKEN),
        stream_key: SecretString::from(STREAM_KEY),
        to_override: None,
        latency_ms: None,
        stream_id: None,
    });
    config.outages = vec![(Duration::from_secs(3), Duration::from_secs(30))];
    let report = fake_phone::run(config).await.expect("fake phone runs");
    let trace_dir = ingest.trace_dir.clone();
    let s = ingest.stop().await;

    assert_eq!(report.sessions.len(), 1, "{report:?}");
    assert_eq!(report.session_requests, 0, "{report:?}");
    assert_eq!(creates(&mock).await, 0);
    assert_eq!(s.sessions_parked, 0, "{s:?}");
    assert_eq!(s.sessions_idle, 0, "{s:?}");
    assert_eq!(s.sessions_started, 1, "{s:?}");
    let st = &report.sessions[0].stats;
    assert_eq!(st.local_keyframe_requests, 1, "only the reconnect: {st:?}");
    assert!(report.forced_keyframes >= 1, "{report:?}");

    // The link is back at the first authentic DATA after the 30 s gap.
    let lines = trace(&trace_dir);
    let data_in: Vec<u64> = lines
        .iter()
        .filter(|v| v["dir"] == "in" && v["type"] == "DATA" && v["verdict"] == "ok")
        .map(|v| v["ts_us"].as_u64().unwrap())
        .collect();
    let back = data_in
        .windows(2)
        .find(|w| w[1] - w[0] > 20_000_000)
        .map(|w| w[1])
        .expect("a 20 s+ gap in the inbound DATA");
    let key_at = lines
        .iter()
        .filter(|v| v["ev"] == "release" && v["frame_type"] == "video_key")
        .map(|v| v["ts_us"].as_u64().unwrap())
        .find(|&t| t >= back)
        .expect("a keyframe released after the outage");
    let took_us = key_at - back;
    eprintln!(
        "link back -> keyframe released: {} ms (budget {} ms)",
        took_us / 1000,
        LATENCY_US / 1000
    );
    assert!(
        took_us <= LATENCY_US + 1_000_000,
        "keyframe {} ms after the link came back",
        took_us / 1000
    );
}
