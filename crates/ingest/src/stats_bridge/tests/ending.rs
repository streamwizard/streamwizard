//! The session end while rest-api is away, against a mock rest-api.

use super::*;

/// rest-api with an end route that answers 503, the first `times` or
/// always.
async fn end_fails(mock: &MockServer, times: Option<u64>) {
    let m = Mock::given(method("POST"))
        .and(path(END))
        .respond_with(ResponseTemplate::new(503));
    match times {
        Some(n) => m.up_to_n_times(n).mount(mock).await,
        None => m.mount(mock).await,
    }
    mount(mock, ok_open()).await;
}

fn open_session(b: &StatsBridge) -> SessionReport {
    let auth = serde_json::from_value(serde_json::json!({
        "user_id": "4b1d7c2e-0000-4000-8000-000000000001",
        "session_id": "0d3f8a2e-0000-4000-8000-000000000139",
        "output_keys": [],
    }))
    .unwrap();
    b.authorized(auth, Protocol::Srt)
}

/// More failed tries than [`END_ATTEMPTS`]: the end still waits, and a
/// shutdown sends it at once instead of after the rest of the wait.
#[tokio::test]
async fn an_end_outlasts_a_rest_api_outage() {
    let mock = MockServer::start().await;
    end_fails(&mock, Some(3)).await;
    let b = bridge(&mock, |_| {});
    open_session(&b).end(Some(1500), Some(SessionEndReason::Stopped));
    let end = Instant::now() + Duration::from_secs(10);
    while calls(&mock, END).await.len() < 3 {
        assert!(Instant::now() < end, "three tries");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // Time for the third answer; the next try is 4 s away.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let s = b.stats().snapshot();
    assert_eq!((s.sessions_ended, s.end_failed), (0, 0), "{s:?}");
    assert!(b.drain(Duration::from_secs(2)).await, "sent at shutdown");
    let s = b.stats().snapshot();
    assert_eq!((s.sessions_ended, s.end_failed), (1, 0), "{s:?}");
    let last = calls(&mock, END).await.pop().unwrap();
    let body: serde_json::Value = serde_json::from_slice(&last.body).unwrap();
    assert_eq!(
        body,
        serde_json::json!({"last_bitrate_kbps": 1500, "reason": "stopped"})
    );
}

/// In a shutdown an end gets [`END_ATTEMPTS`] tries, so a rest-api that is
/// away does not hold the process.
#[tokio::test]
async fn a_shutdown_gives_an_end_three_tries() {
    let mock = MockServer::start().await;
    end_fails(&mock, None).await;
    let b = bridge(&mock, |_| {});
    open_session(&b).end(None, None);
    assert!(b.drain(Duration::from_secs(10)).await, "gave up in time");
    assert_eq!(calls(&mock, END).await.len(), END_ATTEMPTS as usize);
    let s = b.stats().snapshot();
    assert_eq!((s.sessions_ended, s.end_failed), (0, 1), "{s:?}");
}

/// An end is given up once it was retried for `end_retry_for`.
#[tokio::test]
async fn an_end_is_given_up_after_its_retry_time() {
    let mock = MockServer::start().await;
    end_fails(&mock, None).await;
    let b = bridge(&mock, |c| c.end_retry_for = Duration::from_millis(500));
    open_session(&b).end(None, None);
    assert!(until(async || b.stats().snapshot().end_failed == 1).await);
    // One retry after 1 s, past the half second.
    assert_eq!(calls(&mock, END).await.len(), 2);
}

/// A rejection is final.
#[tokio::test]
async fn a_rejected_end_is_not_retried() {
    let mock = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path(END))
        .respond_with(ResponseTemplate::new(404))
        .mount(&mock)
        .await;
    let b = bridge(&mock, |_| {});
    open_session(&b).end(None, None);
    assert!(until(async || b.stats().snapshot().end_failed == 1).await);
    assert_eq!(calls(&mock, END).await.len(), 1);
}
