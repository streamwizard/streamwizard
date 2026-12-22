//! The frames on the socket: `ingest_stats` (ws-server's
//! `ingestNodeStatsMessageSchema`), `node_health` and `ping`.

use std::sync::atomic::Ordering;

use serde::Serialize;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::control::{Authorization, Protocol, StatsReport};
use crate::health::clock_error_ms;
use crate::server::ServerStats;

#[derive(Serialize)]
struct StatsFrame<'a> {
    kind: &'static str,
    session_id: &'a str,
    protocol: Protocol,
    stats: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    feed_state: Option<&'static str>,
    at: String,
}

/// One `ingest_stats` frame: `feed_state` moves out of the stats (ws-server
/// keeps numbers only there), and the derived rates go in ([`rates`]). A
/// sample at once on a feed state change (SWIRL-485) is kind
/// `ingest_stats_now`: its own kind, not a flag, so a ws-server that does
/// not know it drops it instead of taking it for a 1 s sample.
pub(crate) fn stats_frame(
    auth: &Authorization,
    protocol: Protocol,
    report: &StatsReport,
    at: OffsetDateTime,
    at_once: bool,
) -> String {
    let mut stats = serde_json::to_value(StatsReport {
        feed_state: None,
        ..report.clone()
    })
    .expect("the stats always serialize");
    if let Some(map) = stats.as_object_mut() {
        for (k, v) in rates(report) {
            map.insert(k.into(), v.into());
        }
    }
    serde_json::to_string(&StatsFrame {
        kind: if at_once {
            "ingest_stats_now"
        } else {
            "ingest_stats"
        },
        session_id: &auth.session_id,
        protocol,
        stats,
        feed_state: report.feed_state,
        at: at.format(&Rfc3339).unwrap_or_default(),
    })
    .expect("the stats frame always serializes")
}

/// ingest-control's `deriveRates` (`routes/session-stats.ts`): loss, drop
/// and retransmits as a percentage of the packets that should have arrived
/// this window (received + lost), two decimals, as `Math.round((x * 100 +
/// EPSILON) * 100) / 100`. The auto switcher thresholds `drop_pct`. A rate
/// is left out when its count is missing or nothing should have arrived;
/// a missing `pkt_recv` or `pkt_recv_loss` counts 0 in the denominator, as
/// there.
pub(crate) fn rates(s: &StatsReport) -> Vec<(&'static str, f64)> {
    let denom = s
        .pkt_recv
        .unwrap_or(0)
        .saturating_add(s.pkt_recv_loss.unwrap_or(0));
    if denom == 0 {
        return Vec::new();
    }
    let pct = |n: u64| ((n as f64 / denom as f64 * 100.0 + f64::EPSILON) * 100.0).round() / 100.0;
    [
        ("loss_pct", s.pkt_recv_loss),
        ("drop_pct", s.pkt_recv_drop),
        ("retrans_pct", s.pkt_recv_retrans),
    ]
    .into_iter()
    .filter_map(|(k, n)| n.map(|n| (k, pct(n))))
    .collect()
}

pub(crate) fn ping_frame() -> String {
    let ts = (OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64;
    serde_json::json!({"kind": "ping", "ts": ts}).to_string()
}

#[derive(Serialize)]
struct NodeHealthFrame {
    kind: &'static str,
    at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    clock_drift_ppm_max: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    clock_error_ms_max: Option<f64>,
    sessions_refused_full: u64,
    lookup_failures: u64,
}

/// One `node_health` frame (SWIRL-424): `/health`'s alert fields at `now`,
/// totals since start for the counters. `None` while `/health` would
/// answer 503 (the dispatcher's heartbeat is stale): no frame is the alert.
pub(crate) fn node_health_frame(
    stats: &ServerStats,
    now: std::time::Instant,
    at: OffsetDateTime,
) -> Option<String> {
    if !stats.health.healthy(now) {
        return None;
    }
    let (drift, error_us) = stats.health.clock_worst(now);
    let frame = NodeHealthFrame {
        kind: "node_health",
        at: at.format(&Rfc3339).unwrap_or_default(),
        clock_drift_ppm_max: drift,
        clock_error_ms_max: error_us.map(clock_error_ms),
        sessions_refused_full: stats.sessions_refused_full.load(Ordering::Relaxed),
        lookup_failures: stats.lookup_errors.load(Ordering::Relaxed),
    };
    Some(serde_json::to_string(&frame).expect("the node health frame always serializes"))
}
