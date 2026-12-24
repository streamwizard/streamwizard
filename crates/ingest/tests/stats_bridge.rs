//! Stats bridge (SWIRL-139, SWIRL-421): a live session reports to a fake
//! control plane (rest-api's ingest-node routes and a ws-server socket,
//! [`common::control_plane`]): session open with its wire id, one
//! `ingest_stats` frame per second on the socket, the rows in the batch,
//! session end on idle, revocation, a silent phone and shutdown; the socket
//! comes back with a fresh token after ws-server drops it; and a slow or
//! dead control plane never delays the stream. The fake phone runs in real
//! time here, so these tests take a few seconds each.

mod common;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::control_plane::{
    Call, ControlPlane, DIAL, FRAME, INGEST_SESSION, NODE_HEALTH, OPEN, Options, ROWS, TOKEN,
    end_path,
};
use common::*;
use ingest::fake_phone::{self, MediaFrame};
use ingest::session::SessionId;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};
#[path = "stats_bridge/ending.rs"]
mod ending;
#[path = "stats_bridge/privacy.rs"]
mod privacy;
#[path = "stats_bridge/socket.rs"]
mod socket;
#[path = "stats_bridge/switcher.rs"]
mod switcher;

/// Media payload bit rate of `frames`, kbit/s, over their capture span.
fn media_kbps(frames: &[MediaFrame]) -> f64 {
    let bytes: usize = frames.iter().map(|f| f.data.len()).sum();
    let span = frames.last().unwrap().ts_us - frames.first().unwrap().ts_us;
    bytes as f64 * 8.0 / 1000.0 / (span as f64 / 1e6)
}

fn real_time(
    to: std::net::SocketAddr,
    id: SessionId,
    key: [u8; 32],
    frames: Vec<MediaFrame>,
) -> fake_phone::FakePhoneConfig {
    let mut c = phone_config(to, id, key, frames);
    c.speed = 1.0;
    c
}

fn num(v: &serde_json::Value, k: &str) -> f64 {
    v["stats"][k]
        .as_f64()
        .unwrap_or_else(|| panic!("{k} in {v}"))
}

/// The 1 s samples: the `ingest_stats` frames without the ones sent at
/// once on a feed state change (SWIRL-485).
fn one_hz(control: &ControlPlane) -> Vec<Call> {
    control
        .calls(FRAME)
        .into_iter()
        .filter(|p| p.body["kind"] == "ingest_stats")
        .collect()
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(f64::total_cmp);
    v[v.len() / 2]
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn live_session_reports_start_stats_and_end() {
    let mock = MockServer::start().await;
    let control = ControlPlane::mount(&mock, Options::default()).await;
    let id = session_id(139);
    let key = secret(139);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("bridge-basic", &mock, |c| {
        c.idle_timeout = Duration::from_secs(2);
        c.trace_dir = None;
    })
    .await;

    let frames = fixture_frames();
    let expected_kbps = media_kbps(&frames);
    let n = frames.len() as u64;
    let started = Instant::now();
    let report = fake_phone::run(real_time(ingest.addr, id, key, frames))
        .await
        .expect("fake phone runs");
    let streamed = started.elapsed();
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(3), || stats.snapshot().frames_released
            >= n)
        .await,
        "{:?} / {report:?}",
        stats.snapshot()
    );
    // The phone's stop ends it (SWIRL-137): the end goes out at once.
    assert!(
        wait_for(Duration::from_secs(6), || control.count(&end_path()) == 1).await,
        "session end: {:?}",
        control.all()
    );
    // The task counts its end once it has finished (after the report's).
    assert!(
        wait_for(Duration::from_secs(2), || stats.snapshot().sessions_stopped
            == 1)
        .await
    );
    // The last sample waits for the socket task while the end goes out over
    // HTTP, so it may come after the end. ws-server then drops it and
    // rest-api keeps its row, so what counts is that every sample arrives.
    // The 30 s batch goes out on shutdown: one row per sample, swl.
    let counters = ingest.control.clone().unwrap();
    ingest.stop().await;
    assert_eq!(control.count(&end_path()), 1, "ended once");
    let rows: Vec<serde_json::Value> = control
        .calls(ROWS)
        .iter()
        .flat_map(|c| c.body["rows"].as_array().unwrap().clone())
        .collect();
    assert!(
        wait_for(Duration::from_secs(3), || one_hz(&control).len()
            >= rows.len())
        .await,
        "{} rows: {:?}",
        rows.len(),
        control.all()
    );

    // Session open: our wire id, protocol swl, the phone's address.
    let open = control.calls(OPEN);
    assert_eq!(open.len(), 1, "{open:?}");
    assert_eq!(
        open[0].body,
        serde_json::json!({
            "protocol": "swl",
            "live_session_id": id.to_string(),
            "remote_ip": "127.0.0.1",
        })
    );
    // One socket, dialed with the token as a bearer header, never in the URL.
    let dial = control.calls(DIAL);
    assert_eq!(dial.len(), 1, "{dial:?}");
    assert_eq!(dial[0].body["uri"], "/ws?role=ingest-node");
    assert_eq!(dial[0].body["authorization"], "Bearer tok-1");
    assert_eq!(control.count(TOKEN), 1);
    let posts = one_hz(&control);
    let end = &control.calls(&end_path())[0];
    // SWIRL-485: the phone's stop is the reason.
    assert_eq!(end.body["reason"], "stopped", "{}", end.body);
    eprintln!(
        "streamed {streamed:?}, {} frames, expected {expected_kbps:.0} kbit/s",
        posts.len()
    );
    for p in &posts {
        eprintln!("{}", p.body);
    }
    // About one per second, from the start to the last packet plus the
    // idle time (at most 2 s of zeros before the idle end).
    let secs = streamed.as_secs_f64();
    assert!(
        posts.len() as f64 >= secs - 1.5 && posts.len() as f64 <= secs + 3.0,
        "{} frames in {secs:.1} s",
        posts.len()
    );
    let gaps: Vec<f64> = posts
        .windows(2)
        .map(|w| w[1].at.duration_since(w[0].at).as_secs_f64())
        .collect();
    let gap = median(gaps.clone());
    assert!(
        (0.9..=1.1).contains(&gap),
        "median interval {gap:.3} s: {gaps:?}"
    );
    assert!(gaps.iter().all(|g| (0.5..=1.5).contains(g)), "{gaps:?}");

    for p in &posts {
        assert_eq!(p.body["kind"], "ingest_stats");
        assert_eq!(p.body["session_id"], INGEST_SESSION);
        assert_eq!(p.body["protocol"], "swl");
        assert!(p.body.get("user_id").is_none(), "{}", p.body);
        assert!(p.body["at"].as_str().unwrap().ends_with('Z'));
        // The feed's outage state (SWIRL-40) next to the stats; degraded
        // or down after the phone's stream ends.
        assert!(
            ["live", "degraded", "down"]
                .map(Into::into)
                .contains(&p.body["feed_state"]),
            "{}",
            p.body
        );
        let s = p.body["stats"].as_object().unwrap();
        assert!(s.values().all(|v| v.is_number()), "numbers only: {s:?}");
        for absent in [
            "mbps_bandwidth",
            "mbps_max_bw",
            "pkt_reorder_distance",
            "byte_rcv_buf",
            "feed_state",
        ] {
            assert!(!s.contains_key(absent), "{absent} is not available: {s:?}");
        }
    }
    // While media flowed: bitrate near what was sent, RTT and buffer
    // plausible on loopback, nothing lost.
    let flowing: Vec<&Call> = posts
        .iter()
        .filter(|p| num(&p.body, "kbps") > 100.0)
        .collect();
    assert!(flowing.len() >= 3, "{flowing:?}");
    let kbps = median(flowing.iter().map(|p| num(&p.body, "kbps")).collect());
    assert!(
        (kbps - expected_kbps).abs() < 0.4 * expected_kbps,
        "median {kbps} kbit/s vs {expected_kbps:.0} sent"
    );
    for p in &flowing[1..] {
        let rtt = num(&p.body, "rtt_ms");
        assert!((0.0..50.0).contains(&rtt), "rtt {rtt}");
        let buf = num(&p.body, "ms_rcv_buf");
        assert!(
            (500.0..=(LATENCY_US / 1000) as f64 + 50.0).contains(&buf),
            "buffered {buf} ms of an {} ms budget",
            LATENCY_US / 1000
        );
        assert_eq!(num(&p.body, "latency_ms"), (LATENCY_US / 1000) as f64);
        let mbps = num(&p.body, "mbps_recv_rate");
        assert!(
            (mbps * 1000.0 - num(&p.body, "kbps")).abs() <= 1.0,
            "{mbps} Mbit/s"
        );
    }
    let last = &posts.last().unwrap().body;
    assert_eq!(num(last, "pkt_recv_loss_total"), 0.0);
    assert_eq!(num(last, "pkt_recv_drop_total"), 0.0);
    let total: f64 = posts.iter().map(|p| num(&p.body, "pkt_recv")).sum();
    assert!(total > 0.0);
    let sent: usize = fixture_frames().iter().map(|f| f.data.len()).sum();
    let bytes = num(last, "byte_recv_total");
    assert!(
        bytes >= sent as f64 && bytes < 1.1 * sent as f64,
        "{bytes} bytes received, {sent} sent"
    );
    // The end: the average bitrate.
    let avg = end.body["last_bitrate_kbps"].as_f64().unwrap();
    assert!(
        (avg - expected_kbps).abs() < 0.25 * expected_kbps,
        "average {avg} vs {expected_kbps:.0}"
    );

    let c = counters.snapshot();
    assert_eq!(
        (
            c.sessions_authorized,
            c.sessions_ended,
            c.stats_dropped,
            c.ws_dropped,
            c.ws_connects
        ),
        (1, 1, 0, 0, 1),
        "{c:?}"
    );
    // Plus the node_health frames (SWIRL-424); one may be on the wire.
    let health = control.count(NODE_HEALTH);
    assert!(health >= 1, "the running ingest sends node_health");
    let sent = c.ws_sent as usize - control.count(FRAME);
    assert!(sent.abs_diff(health) <= 1, "{sent} vs {health}");
    // The rows are the same samples, the last one with all bytes included.
    assert_eq!(rows.len(), posts.len(), "{rows:?}");
    assert_eq!(
        rows.last().unwrap()["byte_recv_total"].as_f64(),
        Some(bytes)
    );
    assert!(
        rows.iter()
            .all(|r| r["protocol"] == "swl" && r["session_id"] == INGEST_SESSION)
    );
}
