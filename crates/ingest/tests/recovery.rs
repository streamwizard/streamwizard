//! Session recovery (SWIRL-132, architecture §4.3, §6): a restarted ingest
//! refuses sessions created before it started, and the phone requests a
//! new session when the ingest stops answering, but not because of a mere
//! network outage.

mod common;

use std::path::Path;
use std::time::{Duration, Instant};

use common::*;
use ingest::fake_phone::{self, FakePhoneConfig, FakePhoneReport, SessionRequest};
use ingest::session::SessionId;
use secrecy::SecretString;
use time::OffsetDateTime;
use wiremock::MockServer;

/// The fixture `loops` times (5 s each), in real time.
fn phone(to: std::net::SocketAddr, id: SessionId, key: [u8; 32], loops: usize) -> FakePhoneConfig {
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, loops);
    let mut c = phone_config(to, id, key, frames);
    c.speed = 1.0;
    c
}

fn request(mock: &MockServer) -> SessionRequest {
    SessionRequest {
        base_url: mock.uri(),
        access_token: SecretString::from(ACCESS_TOKEN),
        stream_key: SecretString::from(STREAM_KEY),
        to_override: None,
        latency_ms: None,
        stream_id: None,
    }
}

const STREAM_A: &str = "0b6ff6a4-5a0e-4c0c-9d5b-0f3b7a1c0a01";
const STREAM_B: &str = "0b6ff6a4-5a0e-4c0c-9d5b-0f3b7a1c0b02";

/// The body of the phone's first create request.
async fn create_request(mock: &MockServer) -> serde_json::Value {
    let create = mock
        .received_requests()
        .await
        .unwrap_or_default()
        .into_iter()
        .find(|r| r.method == wiremock::http::Method::POST && r.url.path() == "/api/live/sessions")
        .expect("the create request");
    serde_json::from_slice(&create.body).unwrap()
}

/// Packet trace files in `dir` whose name starts with `id`.
fn traces_of(dir: &Path, id: SessionId) -> usize {
    std::fs::read_dir(dir)
        .map(|it| {
            it.filter(|e| {
                e.as_ref()
                    .is_ok_and(|e| e.file_name().to_string_lossy().starts_with(&id.to_string()))
            })
            .count()
        })
        .unwrap_or(0)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn restarted_ingest_refuses_sessions_created_before_it_started() {
    let mock = MockServer::start().await;
    let before = session_id(0x0132_0001);
    let missing = session_id(0x0132_0002);
    let created = OffsetDateTime::now_utc() - Duration::from_secs(10);
    mock_session_created(&mock, before, &secret(1), Some(created), in_a_day()).await;
    mock_session_created(&mock, missing, &secret(2), None, in_a_day()).await;
    let ingest = TestIngest::start("recovery-refuse", &mock, |c| {
        // This process starts now, after `before` was created.
        c.process_start = None;
        // Short, so a second lookup would happen if the id were not spent.
        c.negative_ttl = Duration::from_millis(200);
    })
    .await;
    // Created after the start: served.
    let after = session_id(0x0132_0003);
    mock_session(&mock, after, &secret(3), in_a_day()).await;

    for (id, key) in [(before, secret(1)), (missing, secret(2))] {
        let mut p = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
            .await
            .unwrap();
        assert!(
            !p.handshake(Duration::from_secs(2)).await,
            "{id} must not be served"
        );
        assert!(p.counters.is_empty(), "{id}: no datagram at all came back");
        assert_eq!(
            lookups_for(&mock, id).await,
            1,
            "{id}: one lookup, then spent"
        );
    }
    let mut p = RawPhone::new(ingest.addr, after, secret(3), "127.0.0.1:0")
        .await
        .unwrap();
    assert!(
        p.handshake(Duration::from_secs(2)).await,
        "new session served"
    );

    let s = ingest.stop().await;
    assert_eq!(s.sessions_before_start, 2, "{s:?}");
    assert_eq!(
        s.sessions_started, 1,
        "only the new session got keys: {s:?}"
    );
    assert!(s.keys_spent_dropped > 0, "{s:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn phone_recovers_from_an_ingest_restart() {
    let mock = MockServer::start().await;
    // Instance 1 has been up for an hour; session A is created now.
    let ingest1 = TestIngest::start("recovery-restart-1", &mock, |_| {}).await;
    let addr = ingest1.addr;
    let api = MockRestApi::mount(&mock, addr).await;
    let (a, key_a) = api.insert_for(OffsetDateTime::now_utc(), Some(STREAM_A));

    // Long enough for the switch: it comes after 10 s of silence
    // (SWIRL-496): the sender's 3 s idle timeout, then 7 s after its last
    // connected report.
    let mut config = phone(addr, a, key_a, 4);
    // Every session loses its first DATA packets: repaired by NACK.
    config.drop_first_data = 8;
    // The new session asks for the phone's delay (SWIRL-374); the mock
    // answers without latency_ms, so the budget stays the 2 s fallback.
    config.recovery = Some(SessionRequest {
        latency_ms: Some(7_500),
        stream_id: Some(STREAM_A.to_owned()),
        ..request(&mock)
    });
    let phone = tokio::spawn(fake_phone::run(config));

    // Stream for a while on instance 1.
    assert!(
        wait_for(Duration::from_secs(10), || ingest1.snap().frames_released
            > 90)
        .await,
        "streaming on instance 1"
    );
    tokio::time::sleep(Duration::from_millis(500)).await;

    // The restart: instance 1 goes, instance 2 starts on the same port.
    let killed = Instant::now();
    let s1 = ingest1.stop().await;
    let ingest2 = TestIngest::start("recovery-restart-2", &mock, |c| {
        c.listen = addr;
        c.process_start = None;
    })
    .await;
    let restarted = killed.elapsed();
    let trace2 = ingest2.trace_dir.clone();

    let report: FakePhoneReport = phone.await.unwrap().expect("fake phone runs");
    let s2 = ingest2.stop().await;

    assert_eq!(report.sessions.len(), 2, "{report:?}");
    assert_eq!(report.session_requests, 1);
    assert_eq!(report.session_request_failures, 0);
    assert_eq!(creates(&mock).await, 1);
    let body = create_request(&mock).await;
    assert_eq!(body["stream_id"], STREAM_A);
    assert_eq!(body["recovering"], true);
    assert_eq!(
        body["latency_ms"], 7_500,
        "the create carries the wanted delay"
    );
    let new = &report.sessions[1];
    assert_eq!(report.sessions[0].id, a);
    assert_ne!(new.id, a);
    assert_eq!(api.ids(), [a, new.id]);
    let answer = new
        .first_answer
        .expect("the new session got an authentic answer")
        .duration_since(killed);
    eprintln!(
        "restart: instance 2 up {} ms after the kill; first authentic answer on the new \
         session {} ms after the kill (switch {} ms after the kill)",
        restarted.as_millis(),
        answer.as_millis(),
        new.started.duration_since(killed).as_millis()
    );
    // 10 s of silence + about 1 s for the switch.
    assert!(answer < Duration::from_secs(13), "recovered in {answer:?}");

    // Instance 2 never derived the old session and served the new one.
    assert!(s1.sessions_started >= 1);
    assert_eq!(s2.sessions_before_start, 1, "{s2:?}");
    assert_eq!(s2.sessions_started, 1, "{s2:?}");
    assert!(
        lookups_for(&mock, a).await >= 2,
        "looked up by both instances"
    );
    assert_eq!(traces_of(&trace2, a), 0, "no task for A");
    assert_eq!(traces_of(&trace2, new.id), 1);

    // Repair works on the new session: its first DATA was dropped and
    // NACKed, retransmitted and nothing was lost.
    assert!(new.stats.nacks > 0, "{:?}", new.stats);
    assert!(new.stats.retransmits >= 8, "{:?}", new.stats);
    assert!(s2.frames_released > 60, "{s2:?}");
    assert_eq!(s2.frames_lost, 0, "{s2:?}");
    assert_eq!(s2.frames_late, 0, "{s2:?}");
}

/// SW-882: phone B goes live with the key phone A streams on. A asks once,
/// hears that another phone is live and leaves B's session alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn phone_does_not_take_the_stream_back_from_another_phone() {
    let mock = MockServer::start().await;
    let ingest1 = TestIngest::start("recovery-elsewhere-1", &mock, |_| {}).await;
    let addr = ingest1.addr;
    let api = MockRestApi::mount(&mock, addr).await;
    let (a, key_a) = api.insert_for(OffsetDateTime::now_utc(), Some(STREAM_A));
    let mut config = phone(addr, a, key_a, 4);
    config.recovery = Some(SessionRequest {
        stream_id: Some(STREAM_A.to_owned()),
        ..request(&mock)
    });
    let phone = tokio::spawn(fake_phone::run(config));
    assert!(
        wait_for(Duration::from_secs(10), || ingest1.snap().frames_released
            > 30)
        .await,
        "streaming"
    );

    let (b, _) = api.insert_for(OffsetDateTime::now_utc(), Some(STREAM_B));
    // A new ingest process looks A up again and finds it revoked.
    ingest1.stop().await;
    let ingest2 = TestIngest::start("recovery-elsewhere-2", &mock, |c| c.listen = addr).await;

    let report: FakePhoneReport = phone.await.unwrap().expect("fake phone runs");
    ingest2.stop().await;
    assert!(report.live_elsewhere, "{report:?}");
    // About 5 s of stream are left after the answer: time for a second
    // request, whose backoff is 3 s.
    assert_eq!(report.session_requests, 1, "{report:?}");
    assert_eq!(creates(&mock).await, 1);
    assert_eq!(report.sessions.len(), 1, "{report:?}");
    assert_eq!(api.open(), [b], "B keeps the stream");
}

/// A 10 s network outage, both ways, does not cause a new session: when
/// the network is back, the old session answers again.
async fn outage(name: &str, park: bool) {
    let mock = MockServer::start().await;
    let ingest = TestIngest::start(name, &mock, |c| {
        if park {
            c.idle_timeout = Duration::from_secs(2);
        }
    })
    .await;
    let api = MockRestApi::mount(&mock, ingest.addr).await;
    let (a, key_a) = api.insert(OffsetDateTime::now_utc());
    let mut config = phone(ingest.addr, a, key_a, 4);
    config.recovery = Some(request(&mock));
    config.outages = vec![(Duration::from_secs(3), Duration::from_secs(10))];
    let report = fake_phone::run(config).await.expect("fake phone runs");
    let s = ingest.stop().await;

    assert_eq!(report.session_requests, 0, "{report:?}");
    assert_eq!(creates(&mock).await, 0);
    assert_eq!(report.sessions.len(), 1);
    assert!(report.datagrams_dropped > 0, "the outage dropped datagrams");
    if park {
        assert!(s.sessions_parked >= 1, "{s:?}");
        assert!(s.sessions_resumed >= 1, "{s:?}");
        assert_eq!(s.sessions_started, 2, "started, then resumed: {s:?}");
    } else {
        assert_eq!(s.sessions_idle, 0, "{s:?}");
        assert_eq!(s.sessions_started, 1, "{s:?}");
    }
    // Media flowed again after the outage (about 7 s of it).
    assert!(s.frames_released > 400, "{s:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn network_outage_keeps_the_live_session() {
    outage("recovery-outage-live", false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn network_outage_resumes_the_parked_session() {
    outage("recovery-outage-parked", true).await;
}
