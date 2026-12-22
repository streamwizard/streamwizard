//! SWIRL-137: the phone's `CMD_SESSION_END` ends the session at once.

use super::*;

use sender::{NoCallbacks, Sender, SenderConfig, State};
use zeroize::Zeroizing;

fn start_sender(ingest: &TestIngest, id: ingest::session::SessionId, key: [u8; 32]) -> Sender {
    let mut c = SenderConfig::new(id.get(), Zeroizing::new(key), ingest.addr);
    c.bind = Some("127.0.0.1:0".parse().unwrap());
    Sender::start(c, Box::new(NoCallbacks)).unwrap()
}

async fn connected(s: &Sender) -> bool {
    for _ in 0..200 {
        if s.stats().state == State::Connected {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    false
}

/// The longest a stopped session drains: one latency budget (+200 ms in
/// the ingest), checked with some slack.
fn drain_bound() -> Duration {
    Duration::from_micros(LATENCY_US) + Duration::from_millis(500)
}

/// `Sender::stop` (and `Sender::end` alone, with the sender still running)
/// ends the session as `stopped` within the drain bound, long before the
/// idle timeout; its keys are spent, not parked. With media, the drain
/// releases the held tail first.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sender_stop_and_end_end_the_session_at_once() {
    let mock = MockServer::start().await;
    let (a, b, c) = (session_id(137), session_id(138), session_id(140));
    let key = secret(137);
    for id in [a, b, c] {
        mock_session(&mock, id, &key, in_a_day()).await;
    }
    let ingest = TestIngest::start("session-end", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.idle_timeout = Duration::from_secs(30);
    })
    .await;
    let stats = ingest.stats.clone();

    // stop(): the end message goes out on the way down.
    let s = start_sender(&ingest, a, key);
    assert!(connected(&s).await, "sender connected");
    let t = Instant::now();
    tokio::task::spawn_blocking(move || s.stop()).await.unwrap();
    assert!(
        wait_for(drain_bound(), || stats.snapshot().sessions_stopped == 1).await,
        "stopped within the drain bound: {:?}",
        stats.snapshot()
    );
    eprintln!("sender stop -> session ended stopped: {:?}", t.elapsed());

    // end(): the session ends while the sender still runs.
    let s = start_sender(&ingest, b, key);
    assert!(connected(&s).await, "sender connected");
    let t = Instant::now();
    assert!(s.end());
    assert!(
        wait_for(drain_bound(), || stats.snapshot().sessions_stopped == 2).await,
        "stopped within the drain bound: {:?}",
        stats.snapshot()
    );
    eprintln!("sender end -> session ended stopped: {:?}", t.elapsed());
    assert!(s.is_running());
    tokio::task::spawn_blocking(move || s.stop()).await.unwrap();

    // The fake phone (the app's sender) streams the fixture and stops: the
    // tail still held in the jitter buffer is released before the end.
    let n = fixture_frames().len() as u64;
    let report = fake_phone::run(phone_config(ingest.addr, c, key, fixture_frames()))
        .await
        .expect("fake phone runs");
    let t = Instant::now();
    let held = n - stats.snapshot().frames_released;
    assert!(held > 0, "frames were still held at the stop");
    assert!(
        wait_for(drain_bound(), || stats.snapshot().sessions_stopped == 3).await,
        "stopped within the drain bound: {:?} / phone {report:?}",
        stats.snapshot()
    );
    eprintln!(
        "fake phone stop -> session ended stopped: {:?} ({held} frames held at the stop)",
        t.elapsed()
    );
    assert_eq!(stats.snapshot().frames_released, n, "the tail was released");

    let st = ingest.stop().await;
    assert_eq!(st.sessions_started, 3);
    assert_eq!(st.sessions_stopped, 3);
    assert_eq!((st.sessions_idle, st.sessions_parked), (0, 0), "{st:?}");
    assert_eq!(st.sessions_shutdown, 0);
}

/// (a) A copy of the end datagram that reaches the live session with the
/// same counter is a replay: dropped, counted once. (b) After the session
/// ended, the captured datagram (and any new one of that id) is dropped as
/// spent, without a lookup or a new session.
///
/// One worker thread: the dispatcher queues both copies for the session
/// before its task runs, so they are handled in one batch.
#[tokio::test]
async fn captured_end_datagram_cannot_be_replayed() {
    let mock = MockServer::start().await;
    let id = session_id(139);
    let key = secret(139);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("session-end-replay", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.idle_timeout = Duration::from_secs(30);
    })
    .await;
    let stats = ingest.stats.clone();
    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone.handshake(Duration::from_secs(3)).await, "handshake");
    let end = phone.uplink.session_end_on(0).unwrap().expect("link 0");
    let mark = stats.snapshot();

    // (a) The datagram and its exact copy, without yielding in between
    // (`try_send_to`), so both are queued before the session task runs.
    phone.socket.try_send_to(&end.bytes, ingest.addr).unwrap();
    phone.socket.try_send_to(&end.bytes, ingest.addr).unwrap();
    assert!(
        wait_for(drain_bound(), || stats.snapshot().sessions_stopped == 1).await,
        "{:?}",
        stats.snapshot()
    );
    let s = stats.snapshot();
    assert_eq!(s.replayed - mark.replayed, 1, "the copy is a replay: {s:?}");
    assert_eq!(s.keys_spent_dropped, mark.keys_spent_dropped);

    // What the session sent before its end is not counted below.
    phone.recv_authentic(Duration::from_millis(100)).await;
    // (b) After the end: the capture again, and a fresh hello.
    phone.socket.send_to(&end.bytes, ingest.addr).await.unwrap();
    phone.hello().await;
    assert!(
        wait_for(Duration::from_secs(2), || stats
            .snapshot()
            .keys_spent_dropped
            - mark.keys_spent_dropped
            == 2)
        .await,
        "{:?}",
        stats.snapshot()
    );
    assert_eq!(phone.recv_authentic(Duration::from_millis(200)).await, 0);
    let st = ingest.stop().await;
    assert_eq!((st.lookups, st.sessions_started), (1, 1), "{st:?}");
    assert_eq!(st.sessions_stopped, 1);
    assert_eq!(lookups_for(&mock, id).await, 1);
}

/// A straggler (a frame older than the newest one before the end, e.g. a
/// retransmit or a slower link) still counts during the drain; a newer
/// frame does not.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stragglers_are_released_during_the_drain() {
    let mock = MockServer::start().await;
    let id = session_id(141);
    let key = secret(141);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("session-end-straggler", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.idle_timeout = Duration::from_secs(30);
    })
    .await;
    let stats = ingest.stats.clone();
    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone.handshake(Duration::from_secs(3)).await, "handshake");
    phone.uplink.set_pacing(sender::PacingConfig::off());
    let mut dgs = Vec::new();
    for i in 0..3u64 {
        let ts = 10_000_000 + i * 20_000;
        phone
            .uplink
            .queue_frame(0, protocol::FrameType::Audio, ts, vec![i as u8; 50], 0)
            .unwrap();
        while let Some(o) = phone.uplink.poll_send(0).unwrap() {
            dgs.push(o.bytes);
        }
    }
    assert_eq!(dgs.len(), 3);
    let end = phone.uplink.session_end_on(0).unwrap().unwrap();
    let mark = stats.snapshot();
    // Frame 1, the end, then frame 0 (straggler) and frame 2 (newer).
    for d in [&dgs[1], &end.bytes, &dgs[0], &dgs[2]] {
        phone.socket.send_to(d, ingest.addr).await.unwrap();
    }
    assert!(
        wait_for(drain_bound(), || stats.snapshot().sessions_stopped == 1).await,
        "{:?}",
        stats.snapshot()
    );
    let s = ingest.stop().await;
    assert_eq!(s.frames_released - mark.frames_released, 2, "{s:?}");
    assert_eq!(s.ignored - mark.ignored, 1, "the newer frame: {s:?}");
}

/// SWIRL-396: rest-api ends the session when the phone stops, so a
/// re-check during the drain gets 404. That must not end the session as
/// `revoked` nor cut the drain short: the held frames are released and the
/// session ends `stopped`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recheck_404_during_the_drain_keeps_the_stop() {
    let mock = MockServer::start().await;
    let id = session_id(142);
    let key = secret(142);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("session-end-recheck", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.idle_timeout = Duration::from_secs(30);
        c.recheck_interval = Duration::from_millis(100);
    })
    .await;
    let stats = ingest.stats.clone();
    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone.handshake(Duration::from_secs(3)).await, "handshake");
    phone.uplink.set_pacing(sender::PacingConfig::off());
    let mut dgs = Vec::new();
    for i in 0..3u64 {
        let ts = 10_000_000 + i * 20_000;
        phone
            .uplink
            .queue_frame(0, protocol::FrameType::Audio, ts, vec![i as u8; 50], 0)
            .unwrap();
        while let Some(o) = phone.uplink.poll_send(0).unwrap() {
            dgs.push(o.bytes);
        }
    }
    dgs.push(phone.uplink.session_end_on(0).unwrap().unwrap().bytes);
    let mark = stats.snapshot();
    for d in &dgs {
        phone.socket.send_to(d, ingest.addr).await.unwrap();
    }
    // The phone's stop ended the session on rest-api. The wait lets the
    // ingest take the end first (the drain is 800 ms).
    tokio::time::sleep(Duration::from_millis(50)).await;
    mock.reset().await;
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .respond_with(
            ResponseTemplate::new(404)
                .set_body_json(serde_json::json!({"error": "Session not found"})),
        )
        .mount(&mock)
        .await;
    assert!(
        wait_for(drain_bound(), || stats.snapshot().sessions_stopped == 1).await,
        "{:?}",
        stats.snapshot()
    );
    let s = ingest.stop().await;
    assert_eq!(s.sessions_revoked, 0, "{s:?}");
    assert!(
        s.rechecks - mark.rechecks >= 2,
        "re-checks ran in the drain: {s:?}"
    );
    assert_eq!(s.frames_released - mark.frames_released, 3, "{s:?}");
    assert!(
        lookups_for(&mock, id).await >= 1,
        "a re-check got 404 during the drain"
    );
}
