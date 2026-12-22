use super::*;
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, Request, ResponseTemplate};

const KEY: &str = "test-node-key-swirl413";
const STATS: &str = "/api/ingest-nodes/session-stats";

fn auth(n: u32) -> Authorization {
    Authorization {
        session_id: format!("0d3f8a2e-0000-4000-8000-{n:012}"),
        user_id: "4b1d7c2e-0000-4000-8000-000000000413".into(),
        output_keys: vec![].into(),
        srt_passphrase: None,
    }
}

fn report(kbps: f64) -> StatsReport {
    StatsReport {
        kbps: Some(kbps),
        ..StatsReport::default()
    }
}

fn bridge(mock: &MockServer, every: Duration) -> StatsBridge {
    let session = Arc::new(SessionClient::new(&mock.uri(), KEY).unwrap());
    let c = ControlConfig {
        batch_interval: every,
        ..ControlConfig::default()
    };
    StatsBridge::new(session, &c)
}

async fn mount(mock: &MockServer, stats_status: u16) {
    let bearer = format!("Bearer {KEY}");
    Mock::given(method("POST"))
        .and(path(STATS))
        .and(header("authorization", bearer.as_str()))
        .respond_with(ResponseTemplate::new(stats_status))
        .mount(mock)
        .await;
    Mock::given(method("POST"))
        .and(header("authorization", bearer.as_str()))
        .respond_with(ResponseTemplate::new(200))
        .mount(mock)
        .await;
}

async fn calls(mock: &MockServer, p: &str) -> Vec<Request> {
    let all = mock.received_requests().await.unwrap_or_default();
    all.into_iter().filter(|r| r.url.path() == p).collect()
}

fn rows(r: &Request) -> Vec<serde_json::Value> {
    let v: serde_json::Value = serde_json::from_slice(&r.body).unwrap();
    v["rows"].as_array().unwrap().clone()
}

async fn until(mut f: impl AsyncFnMut() -> bool) -> bool {
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(5) {
        if f().await {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    false
}

#[test]
fn cap_drops_the_oldest() {
    let stats = ControlStats::default();
    let b = Batch::with_cap(2);
    let at = OffsetDateTime::now_utc();
    for n in 1..=3 {
        b.push(
            StatsRow::new(&auth(n), Protocol::Srt, &report(1.0), at),
            &stats,
        );
    }
    assert_eq!(stats.snapshot().stats_dropped, 1);
    let left = b.take();
    assert_eq!(
        left,
        [2, 3].map(|n| StatsRow::new(&auth(n), Protocol::Srt, &report(1.0), at))
    );
    assert!(b.take().is_empty());
    assert_eq!(Batch::new().cap, MAX_ROWS_PER_CALL);
}

/// Samples of every session go out together, one call per interval; the
/// end goes out at once; a sample queued after the last flush still goes
/// out on drain.
#[tokio::test]
async fn batches_per_node_and_flushes_on_drain() {
    let mock = MockServer::start().await;
    mount(&mock, 202).await;
    let b = bridge(&mock, Duration::from_millis(300));
    let one = b.authorized(auth(1), Protocol::Srt);
    let two = b.authorized(auth(2), Protocol::Srtla);
    one.stats(report(1000.0));
    two.stats(report(2000.0));
    assert!(until(async || calls(&mock, STATS).await.len() == 1).await);
    let mut first = rows(&calls(&mock, STATS).await[0]);
    first.sort_by_key(|r| r["session_id"].as_str().unwrap().to_owned());
    assert_eq!(first.len(), 2, "{first:?}");
    assert_eq!(first[0]["protocol"], "srt");
    assert_eq!(first[1]["protocol"], "srtla");
    assert_eq!(first[1]["kbps"], 2000.0);
    assert!(first[0]["recorded_at"].as_str().unwrap().ends_with('Z'));
    assert_eq!(b.stats().snapshot().stats_sent, 2);

    // The end is not held back by the batch.
    one.stats(report(1100.0));
    one.end(Some(1050), None);
    let end = format!("/api/ingest-nodes/sessions/{}/end", auth(1).session_id);
    assert!(until(async || calls(&mock, &end).await.len() == 1).await);
    let body: serde_json::Value =
        serde_json::from_slice(&calls(&mock, &end).await[0].body).unwrap();
    assert_eq!(body, serde_json::json!({"last_bitrate_kbps": 1050}));
    two.stats(report(2100.0));
    drop(two);
    assert!(b.drain(Duration::from_secs(2)).await);
    let posts = calls(&mock, STATS).await;
    let all: Vec<_> = posts.iter().flat_map(rows).collect();
    assert_eq!(all.len(), 4, "every sample went out: {all:?}");
    assert_eq!(all[3]["kbps"], 2100.0, "the last one on drain");
    let s = b.stats().snapshot();
    assert_eq!((s.stats_sent, s.stats_failed, s.stats_dropped), (4, 0, 0));
    assert_eq!(s.sessions_ended, 2);
}

/// A failed batch is dropped and counted, not retried.
#[tokio::test]
async fn failed_batch_is_dropped() {
    let mock = MockServer::start().await;
    mount(&mock, 500).await;
    let b = bridge(&mock, Duration::from_millis(200));
    let one = b.authorized(auth(1), Protocol::Srt);
    one.stats(report(1.0));
    one.stats(report(2.0));
    assert!(until(async || b.stats().snapshot().stats_failed == 2).await);
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(calls(&mock, STATS).await.len(), 1, "not retried");
    drop(one);
    assert!(b.drain(Duration::from_secs(2)).await);
    assert_eq!(calls(&mock, STATS).await.len(), 1, "nothing left to post");
}

/// SWIRL-485: a sample at once never goes into the batch, never takes a
/// queued 1 s sample's place, and the end carries its reason.
#[tokio::test]
async fn sample_at_once_stays_out_of_the_batch_and_the_end_has_its_reason() {
    let mock = MockServer::start().await;
    mount(&mock, 202).await;
    let b = bridge(&mock, Duration::from_millis(200));
    let one = b.authorized(auth(1), Protocol::Swl);
    one.stats(report(1000.0));
    // The worker may not have taken the 1 s sample yet: then this one is
    // dropped (counted) instead of queued behind it.
    one.stats_now(report(10.0));
    assert!(until(async || calls(&mock, STATS).await.len() == 1).await);
    one.stats_now(report(20.0));
    one.stats(report(1100.0));
    one.end(Some(1050), Some(SessionEndReason::Replaced));
    let end = format!("/api/ingest-nodes/sessions/{}/end", auth(1).session_id);
    assert!(until(async || calls(&mock, &end).await.len() == 1).await);
    let body: serde_json::Value =
        serde_json::from_slice(&calls(&mock, &end).await[0].body).unwrap();
    assert_eq!(
        body,
        serde_json::json!({"last_bitrate_kbps": 1050, "reason": "replaced"})
    );
    assert!(b.drain(Duration::from_secs(2)).await);
    let kbps: Vec<f64> = calls(&mock, STATS)
        .await
        .iter()
        .flat_map(rows)
        .map(|r| r["kbps"].as_f64().unwrap())
        .collect();
    assert_eq!(kbps, vec![1000.0, 1100.0], "1 s samples only");
}
