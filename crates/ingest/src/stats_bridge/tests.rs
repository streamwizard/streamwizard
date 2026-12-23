use super::*;
use crate::control::Credential;
use crate::session::SessionId;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, Request, ResponseTemplate};

mod ending;
mod privacy;

fn counters(scale: u64) -> SwlCounters {
    SwlCounters {
        data_bytes: 300_000 * scale,
        data_packets: 250 * scale,
        missing: 10 * scale,
        given_up: scale,
        recovered: 9 * scale,
        reorder_fills: 2 * scale,
        too_late: scale,
        auth_failed: 0,
        video_frames: 30 * scale,
        video_lost: 2 * scale,
    }
}

#[test]
fn mapping_window_and_totals() {
    let r = swl_stats(
        &counters(1),
        &counters(2),
        Duration::from_secs(1),
        SwlGauges {
            srtt_ms: Some(12.345),
            buffered_ms: Some(1987.6),
            latency_ms: 2000,
            latency_start_ms: None,
            feed_state: Some("down"),
            ..SwlGauges::default()
        },
    );
    assert_eq!(r.feed_state, Some("down"));
    // 300 000 B in 1 s = 2400 kbit/s.
    assert_eq!(r.kbps, Some(2400.0));
    assert_eq!(r.mbps_recv_rate, Some(2.4));
    assert_eq!(r.rtt_ms, Some(12.3));
    assert_eq!(r.pkt_recv, Some(250));
    assert_eq!(r.pkt_recv_loss, Some(10));
    assert_eq!(r.pkt_recv_drop, Some(1));
    // 9 gaps filled, 2 of them by late originals: 7 retransmits.
    assert_eq!(r.pkt_recv_retrans, Some(7));
    assert_eq!(r.pkt_recv_belated, Some(1));
    assert_eq!(r.pkt_recv_undecrypt, Some(0));
    assert_eq!(r.ms_rcv_buf, Some(1988.0));
    assert_eq!(r.pkt_recv_loss_total, Some(20));
    assert_eq!(r.pkt_recv_drop_total, Some(2));
    assert_eq!(r.byte_recv_total, Some(600_000));
    assert_eq!(r.latency_ms, Some(2000));
    // Not available: left out, never null.
    for f in [r.mbps_bandwidth, r.mbps_max_bw] {
        assert_eq!(f, None);
    }
    assert_eq!(
        (r.pkt_reorder_distance, r.byte_rcv_buf, r.pkt_flight_size),
        (None, None, None)
    );
    let json = serde_json::to_value(&r).unwrap();
    assert!(json.get("mbps_bandwidth").is_none(), "{json}");
    assert_eq!(json["feed_state"], "down");
    assert!(
        json.as_object()
            .unwrap()
            .iter()
            .all(|(k, v)| k == "feed_state" || v.is_number()),
        "{json}"
    );

    // The switcher's derived drop_pct: drop / (recv + loss).
    let drop_pct = 100.0 * 1.0 / (250.0 + 10.0);
    assert!((drop_pct - 0.3846_f64).abs() < 1e-3);
}

#[test]
fn mapping_edges() {
    // Half a second: the rate is per second.
    let r = swl_stats(
        &counters(1),
        &counters(2),
        Duration::from_millis(500),
        SwlGauges::default(),
    );
    assert_eq!(r.kbps, Some(4800.0));
    assert_eq!(
        (r.rtt_ms, r.ms_rcv_buf),
        (None, None),
        "unknown gauges left out"
    );
    // Nothing arrived: zeros, not gaps.
    let r = swl_stats(
        &counters(2),
        &counters(2),
        Duration::from_secs(1),
        SwlGauges::default(),
    );
    assert_eq!(
        (r.kbps, r.pkt_recv, r.pkt_recv_loss),
        (Some(0.0), Some(0), Some(0))
    );
    // A zero window and a buffer behind the clock.
    let r = swl_stats(
        &counters(1),
        &counters(2),
        Duration::ZERO,
        SwlGauges {
            srtt_ms: None,
            buffered_ms: Some(-3.0),
            latency_ms: 800,
            latency_start_ms: None,
            feed_state: None,
            ..SwlGauges::default()
        },
    );
    assert_eq!((r.kbps, r.ms_rcv_buf), (Some(0.0), Some(0.0)));
    // More reorder fills than recoveries in a window (counters read at
    // slightly different moments) never underflow.
    let mut a = counters(1);
    a.reorder_fills += 5;
    let r = swl_stats(
        &counters(1),
        &a,
        Duration::from_secs(1),
        SwlGauges::default(),
    );
    assert_eq!(r.pkt_recv_retrans, Some(0));
    assert_eq!(average_kbps(750_000, Duration::from_secs(2)), Some(3000));
    assert_eq!(average_kbps(1, Duration::ZERO), None);
}

/// SWIRL-485: the picture, the controller and the links.
#[test]
fn mapping_picture_controller_and_links() {
    let gauges = SwlGauges {
        freeze_ms: Some(1200),
        target_kbps: Some(1800),
        floor_kbps: Some(500),
        links: Some(2),
        links_alive: Some(1),
        ..SwlGauges::default()
    };
    // 30 frames shown and 2 lost in 1.5 s.
    let r = swl_stats(
        &counters(1),
        &counters(2),
        Duration::from_millis(1500),
        gauges,
    );
    assert_eq!(r.fps, Some(20.0));
    assert_eq!(r.frames_lost, Some(2));
    assert_eq!(r.freeze_ms, Some(1200));
    assert_eq!((r.target_kbps, r.floor_kbps), (Some(1800), Some(500)));
    assert_eq!((r.links, r.links_alive), (Some(2), Some(1)));
    let json = serde_json::to_value(&r).unwrap();
    for k in [
        "fps",
        "frames_lost",
        "freeze_ms",
        "target_kbps",
        "floor_kbps",
        "links",
        "links_alive",
    ] {
        assert!(json[k].is_number(), "{k}: {json}");
    }
    // A window under 250 ms gives no frame rate; the rest stays.
    let r = swl_stats(
        &counters(1),
        &counters(2),
        Duration::from_millis(40),
        gauges,
    );
    assert_eq!((r.fps, r.frames_lost), (None, Some(2)));
    // Before the first picture, and without a target: left out, not 0.
    let r = swl_stats(
        &counters(1),
        &counters(2),
        Duration::from_secs(1),
        SwlGauges::default(),
    );
    let json = serde_json::to_value(&r).unwrap();
    for k in [
        "fps",
        "frames_lost",
        "freeze_ms",
        "target_kbps",
        "floor_kbps",
    ] {
        assert!(json.get(k).is_none(), "{k}: {json}");
    }
}

#[test]
fn srt_mapping_is_ingest_medias() {
    let s = srt::Stats {
        mbps_recv_rate: 6.25,
        mbps_bandwidth: 120.5,
        mbps_max_bw: 1000.0,
        ms_rtt: 31.5,
        pkt_recv: 600,
        pkt_rcv_loss: 4,
        pkt_rcv_drop: 1,
        pkt_rcv_retrans: 3,
        pkt_rcv_belated: 2,
        pkt_rcv_undecrypt: 0,
        pkt_reorder_distance: 5,
        ms_rcv_buf: 3990,
        byte_rcv_buf: 3_100_000,
        pkt_flight_size: 7,
        pkt_rcv_loss_total: 40,
        pkt_rcv_drop_total: 10,
        pkt_rcv_undecrypt_total: 0,
        byte_recv_total: 9_000_000,
        ..srt::Stats::default()
    };
    // 789 600 bytes in 1 s: 6316.8 kbit/s, rounded as ingest-media does.
    let r = srt_stats(
        789_600,
        Duration::from_secs(1),
        Some(&s),
        Duration::from_secs(4),
    );
    let json = serde_json::to_value(&r).unwrap();
    assert_eq!(
        json,
        serde_json::json!({
            "kbps": 6317.0,
            "mbps_recv_rate": 6.25,
            "mbps_bandwidth": 120.5,
            "mbps_max_bw": 1000.0,
            "rtt_ms": 31.5,
            "pkt_recv": 600,
            "pkt_recv_loss": 4,
            "pkt_recv_drop": 1,
            "pkt_recv_retrans": 3,
            "pkt_recv_belated": 2,
            "pkt_recv_undecrypt": 0,
            "pkt_reorder_distance": 5,
            "ms_rcv_buf": 3990.0,
            "byte_rcv_buf": 3_100_000,
            "pkt_flight_size": 7,
            "pkt_recv_loss_total": 40,
            "pkt_recv_drop_total": 10,
            "pkt_recv_undecrypt_total": 0,
            "byte_recv_total": 9_000_000,
            "latency_ms": 4000,
        })
    );
    // Without libsrt stats (srt_bstats failed): kbps only, as
    // ingest-media; never NaN or null.
    let r = srt_stats(0, Duration::ZERO, None, Duration::from_millis(120));
    assert_eq!(
        serde_json::to_value(&r).unwrap(),
        serde_json::json!({"kbps": 0.0, "latency_ms": 120})
    );
    let bad = srt::Stats {
        ms_rtt: f64::NAN,
        mbps_bandwidth: f64::INFINITY,
        pkt_recv: -1,
        ..srt::Stats::default()
    };
    let r = srt_stats(1, Duration::from_secs(1), Some(&bad), Duration::ZERO);
    assert_eq!(
        (r.rtt_ms, r.mbps_bandwidth, r.pkt_recv),
        (None, None, Some(0))
    );
    let json = serde_json::to_value(&r).unwrap();
    assert!(
        json.as_object().unwrap().values().all(|v| v.is_number()),
        "{json}"
    );
}

const OPEN: &str = "/api/ingest-nodes/sessions";
const END: &str = "/api/ingest-nodes/sessions/0d3f8a2e-0000-4000-8000-000000000139/end";
const STATS: &str = "/api/ingest-nodes/session-stats";

fn bridge(mock: &MockServer, tweak: impl FnOnce(&mut ControlConfig)) -> StatsBridge {
    let mut c = ControlConfig {
        batch_interval: Duration::from_millis(100),
        ..ControlConfig::default()
    };
    tweak(&mut c);
    let session = Arc::new(SessionClient::new(&mock.uri(), "node-key-s3cret").unwrap());
    StatsBridge::new(session, &c)
}

fn req() -> AuthorizeRequest {
    AuthorizeRequest {
        protocol: Protocol::Swl,
        credential: Credential::LiveSession(SessionId::new(0x139).unwrap()),
        remote_ip: None,
    }
}

fn ok_open() -> ResponseTemplate {
    ResponseTemplate::new(201).set_body_json(serde_json::json!({
        "user_id": "4b1d7c2e-0000-4000-8000-000000000001",
        "session_id": "0d3f8a2e-0000-4000-8000-000000000139",
        "output_keys": [],
    }))
}

/// rest-api's open (`open`), end (200) and stats (202) answers.
async fn mount(mock: &MockServer, open: ResponseTemplate) {
    Mock::given(method("POST"))
        .and(path(OPEN))
        .respond_with(open)
        .mount(mock)
        .await;
    Mock::given(method("POST"))
        .and(path(END))
        .respond_with(ResponseTemplate::new(200))
        .mount(mock)
        .await;
    Mock::given(method("POST"))
        .and(path(STATS))
        .respond_with(ResponseTemplate::new(202))
        .mount(mock)
        .await;
}

async fn calls(mock: &MockServer, p: &str) -> Vec<Request> {
    mock.received_requests()
        .await
        .unwrap_or_default()
        .into_iter()
        .filter(|r| r.url.path() == p)
        .collect()
}

async fn until(mut f: impl AsyncFnMut() -> bool) -> bool {
    for _ in 0..300 {
        if f().await {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    false
}

#[tokio::test]
async fn start_stats_end() {
    let mock = MockServer::start().await;
    mount(&mock, ok_open()).await;
    let b = bridge(&mock, |_| {});
    let r = b.start(req(), None, None);
    for kbps in [1.0, 2.0] {
        r.stats(StatsReport {
            kbps: Some(kbps),
            ..StatsReport::default()
        });
        assert!(until(async || b.stats().snapshot().stats_sent >= kbps as u64).await);
    }
    r.end(Some(1500), None);
    assert!(b.drain(Duration::from_secs(3)).await, "drained");
    let s = b.stats().snapshot();
    assert_eq!(
        (
            s.sessions_authorized,
            s.stats_sent,
            s.sessions_ended,
            s.stats_dropped
        ),
        (1, 2, 1, 0),
        "{s:?}"
    );
    let open = calls(&mock, OPEN).await;
    let body: serde_json::Value = serde_json::from_slice(&open[0].body).unwrap();
    assert_eq!(
        body,
        serde_json::json!({"protocol": "swl", "live_session_id": "0000000000000139"})
    );
    let end = calls(&mock, END).await;
    let body: serde_json::Value = serde_json::from_slice(&end[0].body).unwrap();
    assert_eq!(body["last_bitrate_kbps"], 1500);
}

#[tokio::test]
async fn slow_open_drops_samples_without_blocking() {
    let mock = MockServer::start().await;
    mount(&mock, ok_open().set_delay(Duration::from_millis(800))).await;
    let b = bridge(&mock, |_| {});
    let r = b.start(req(), None, None);
    // Two wait for the open, the rest is dropped at once.
    let t = Instant::now();
    for _ in 0..10 {
        r.stats(StatsReport::default());
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(
        t.elapsed() < Duration::from_millis(500),
        "stats() never blocks"
    );
    let s = b.stats().snapshot();
    assert!(s.stats_dropped >= 7, "{s:?}");
    r.end(None, None);
    assert!(b.drain(Duration::from_secs(3)).await);
    let s = b.stats().snapshot();
    assert_eq!((s.sessions_ended, s.stats_sent), (1, 2), "{s:?}");
}

#[tokio::test]
async fn authorize_retries_then_reports_and_refusal_gives_up() {
    let mock = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path(OPEN))
        .respond_with(ResponseTemplate::new(503))
        .up_to_n_times(1)
        .mount(&mock)
        .await;
    mount(&mock, ok_open()).await;
    let b = bridge(&mock, |_| {});
    let r = b.start(req(), None, None);
    assert!(until(async || b.stats().snapshot().sessions_authorized == 1).await);
    assert_eq!(b.stats().snapshot().authorize_failed, 1);
    r.end(None, None);
    assert!(b.drain(Duration::from_secs(3)).await);
    assert_eq!(b.stats().snapshot().sessions_ended, 1);

    // 403 (unknown or expired live session): given up, no end, stats
    // dropped.
    let mock = MockServer::start().await;
    mount(&mock, ResponseTemplate::new(403)).await;
    let b = bridge(&mock, |_| {});
    let r = b.start(req(), None, None);
    assert!(until(async || b.stats().snapshot().authorize_refused == 1).await);
    r.stats(StatsReport::default());
    r.end(None, None);
    assert!(b.drain(Duration::from_secs(1)).await);
    let s = b.stats().snapshot();
    assert_eq!(
        (s.stats_dropped, s.sessions_ended, s.end_failed),
        (1, 0, 0),
        "{s:?}"
    );
    assert_eq!(calls(&mock, END).await.len(), 0);
}

#[tokio::test]
async fn ended_while_waiting_to_retry() {
    // Nothing listens: every open fails at once.
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let session =
        Arc::new(SessionClient::new(&format!("http://127.0.0.1:{port}"), "node-key").unwrap());
    let b = StatsBridge::new(session, &ControlConfig::default());
    let r = b.start(req(), None, None);
    assert!(until(async || b.stats().snapshot().authorize_failed >= 1).await);
    r.stats(StatsReport::default());
    drop(r);
    assert!(
        b.drain(Duration::from_secs(1)).await,
        "a dropped report ends"
    );
    let s = b.stats().snapshot();
    assert_eq!((s.sessions_authorized, s.sessions_ended), (0, 0), "{s:?}");
}

/// SWIRL-427: `sessions_open` counts the running reports; a phone that
/// resumes after a gap (its report ended, a new one starts) counts once.
#[tokio::test]
async fn sessions_open_counts_running_reports() {
    let mock = MockServer::start().await;
    mount(&mock, ok_open()).await;
    let b = bridge(&mock, |_| {});
    let open = || b.stats().snapshot().sessions_open;
    let phone = b.start(req(), None, None);
    let srt = b.start(req(), None, None);
    assert_eq!(open(), 2);
    phone.end(None, None);
    assert_eq!(open(), 1);
    // The phone resumes: a new report for the same session.
    let phone = b.start(req(), None, None);
    assert_eq!(open(), 2);
    drop(srt);
    phone.end(Some(1000), None);
    assert_eq!(open(), 0);
    assert!(b.drain(Duration::from_secs(3)).await, "drained");
    let s = b.stats().snapshot();
    assert_eq!((s.reports_started, s.sessions_open), (3, 0), "{s:?}");
}
