use super::*;

mod socket;

fn auth() -> Authorization {
    Authorization {
        session_id: "0d3f8a2e-0000-4000-8000-000000000421".into(),
        user_id: "4b1d7c2e-0000-4000-8000-000000000421".into(),
        output_keys: vec!["out-1".into()].into(),
        srt_passphrase: None,
    }
}

#[test]
fn stats_frame_matches_ws_servers_schema() {
    let report = StatsReport {
        kbps: Some(2500.5),
        rtt_ms: Some(31.0),
        pkt_recv: Some(297),
        pkt_recv_loss: Some(3),
        latency_ms: Some(2000),
        feed_state: Some("live"),
        ..StatsReport::default()
    };
    let at = OffsetDateTime::from_unix_timestamp(1_800_000_000).unwrap();
    let v: serde_json::Value =
        serde_json::from_str(&stats_frame(&auth(), Protocol::Swl, &report, at, false)).unwrap();
    assert_eq!(
        v,
        serde_json::json!({
            "kind": "ingest_stats",
            "session_id": "0d3f8a2e-0000-4000-8000-000000000421",
            "protocol": "swl",
            // Numbers only; the feed state next to them.
            "stats": {
                "kbps": 2500.5,
                "rtt_ms": 31.0,
                "pkt_recv": 297,
                "pkt_recv_loss": 3,
                "latency_ms": 2000,
                "loss_pct": 1.0,
            },
            "feed_state": "live",
            "at": "2027-01-15T08:00:00Z",
        })
    );
    // No owner, output key or node id: ws-server takes them from the
    // session and the token.
    let s = v.to_string();
    assert!(!s.contains("4b1d7c2e") && !s.contains("out-1"), "{s}");
}

#[test]
fn srt_frame_without_feed_state() {
    let at = OffsetDateTime::UNIX_EPOCH;
    let v: serde_json::Value = serde_json::from_str(&stats_frame(
        &auth(),
        Protocol::Srtla,
        &StatsReport::default(),
        at,
        false,
    ))
    .unwrap();
    assert_eq!(v["protocol"], "srtla");
    assert_eq!(v["stats"], serde_json::json!({}));
    assert!(v.get("feed_state").is_none(), "{v}");
    assert_eq!(v["kind"], "ingest_stats");
}

/// SWIRL-485: a sample at once is flagged; the new fields are numbers in
/// the stats.
#[test]
fn frame_at_once_and_picture_fields() {
    let report = StatsReport {
        fps: Some(29.5),
        frames_lost: Some(3),
        freeze_ms: Some(800),
        links: Some(2),
        links_alive: Some(1),
        feed_state: Some("degraded"),
        ..StatsReport::default()
    };
    let at = OffsetDateTime::UNIX_EPOCH;
    let v: serde_json::Value =
        serde_json::from_str(&stats_frame(&auth(), Protocol::Swl, &report, at, true)).unwrap();
    assert_eq!(v["kind"], "ingest_stats_now");
    assert!(v.get("at_once").is_none(), "a kind, not a flag: {v}");
    assert_eq!(v["feed_state"], "degraded");
    assert_eq!(
        v["stats"],
        serde_json::json!({
            "fps": 29.5, "frames_lost": 3, "freeze_ms": 800, "links": 2, "links_alive": 1,
        })
    );
}

/// ingest-control's `deriveRates`, value for value.
#[test]
fn rates_as_ingest_control_derived_them() {
    let r = |recv, loss, drop, retrans| {
        frame::rates(&StatsReport {
            pkt_recv: recv,
            pkt_recv_loss: loss,
            pkt_recv_drop: drop,
            pkt_recv_retrans: retrans,
            ..StatsReport::default()
        })
    };
    // 1 / 3 of 100 % → 33.33; 2 / 3 → 66.67; 1 / 8 → 12.5.
    assert_eq!(
        r(Some(2), Some(1), Some(1), Some(2)),
        [
            ("loss_pct", 33.33),
            ("drop_pct", 33.33),
            ("retrans_pct", 66.67)
        ]
    );
    assert_eq!(
        r(Some(7), Some(1), Some(0), None),
        [("loss_pct", 12.5), ("drop_pct", 0.0)]
    );
    // A missing loss counts 0 in the denominator but gets no rate.
    assert_eq!(
        r(Some(400), None, Some(1), Some(3)),
        [("drop_pct", 0.25), ("retrans_pct", 0.75)]
    );
    // Nothing expected this window, or no counts at all: no rates.
    assert!(r(Some(0), Some(0), Some(0), Some(0)).is_empty());
    assert!(r(None, None, Some(5), Some(5)).is_empty());
    assert!(r(None, None, None, None).is_empty());
    // Half-way values round up, as Math.round does: 1 / 800 = 0.125 %.
    assert_eq!(r(Some(800), Some(0), Some(1), None)[1], ("drop_pct", 0.13));
}

/// `node_health`: `/health`'s alert fields, clock keys left out without a
/// phone session; nothing at all once the heartbeat is stale.
#[test]
fn node_health_frame_only_while_healthy() {
    use std::sync::atomic::Ordering::Relaxed;
    let stats = ServerStats::default();
    let t = std::time::Instant::now();
    stats.health.beat(t);
    stats.sessions_refused_full.store(5, Relaxed);
    stats.lookup_errors.store(2, Relaxed);
    let at = OffsetDateTime::from_unix_timestamp(1_800_000_000).unwrap();
    let frame = |now| node_health_frame(&stats, now, at);
    let v: serde_json::Value = serde_json::from_str(&frame(t).unwrap()).unwrap();
    assert_eq!(
        v,
        serde_json::json!({
            "kind": "node_health",
            "at": "2027-01-15T08:00:00Z",
            "sessions_refused_full": 5,
            "lookup_failures": 2,
        })
    );
    stats.health.clock(
        t,
        protocol::ClockHealth {
            offset_error_us: -412,
            drift_ppm: Some(12),
            slew_limited: false,
            slew_limited_us: 0,
            max_slew_ppm: 500,
        },
        None,
    );
    let v: serde_json::Value = serde_json::from_str(&frame(t).unwrap()).unwrap();
    assert_eq!(v["clock_drift_ppm_max"], 12);
    assert_eq!(v["clock_error_ms_max"], 0.4);
    // The same threshold as `/health`'s 503.
    let hung = crate::health::HUNG_AFTER;
    assert!(frame(t + hung).is_some());
    assert_eq!(frame(t + hung + Duration::from_millis(1)), None);
}

#[test]
fn ping_frame_has_epoch_ms() {
    let v: serde_json::Value = serde_json::from_str(&ping_frame()).unwrap();
    assert_eq!(v["kind"], "ping");
    assert!(v["ts"].as_i64().unwrap() > 1_700_000_000_000, "{v}");
}

/// Both rustls providers are compiled into this test binary (ring through
/// plugin-auth): the default builder would panic; ours names its provider.
#[test]
fn client_config_does_not_need_the_process_default_provider() {
    assert!(rustls::crypto::CryptoProvider::get_default().is_none());
    assert!(native_client_config().is_ok());
    assert!(client_config(RootCertStore::empty()).is_ok());
}

/// Inbound frames: a pong, a reset routed by `ingest_sessions` id; unknown
/// ids, full or closed channels, other kinds and junk are dropped.
#[test]
fn inbound_frames_route_by_session_id() {
    let routes = Routes::default();
    let (tx, mut rx) = mpsc::channel(1);
    let route = routes.register(auth().session_id, tx);
    let reset =
        |id: &str| serde_json::json!({"kind": "reset_latency", "session_id": id}).to_string();
    assert!(inbound::on_text(&routes, r#"{"kind":"pong","ts":5}"#));
    assert!(!inbound::on_text(&routes, &reset(&auth().session_id)));
    // Full: dropped, never waits.
    assert!(!inbound::on_text(&routes, &reset(&auth().session_id)));
    assert_eq!(rx.try_recv(), Ok(LiveCommand::ResetLatency));
    assert!(rx.try_recv().is_err());
    for junk in [
        reset("0d3f8a2e-0000-4000-8000-00000000dead"),
        r#"{"kind":"reset_latency"}"#.into(),
        r#"{"kind":"something_new","session_id":"x"}"#.into(),
        "not json".into(),
    ] {
        assert!(!inbound::on_text(&routes, &junk));
    }
    assert!(rx.try_recv().is_err());
    // A session whose loop is gone: dropped too.
    drop(rx);
    assert!(!inbound::on_text(&routes, &reset(&auth().session_id)));
    drop(route);
    assert!(routes.is_empty());
}
