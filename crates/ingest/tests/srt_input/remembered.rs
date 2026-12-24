//! SW-829: while rest-api does not answer, a sender gets in again on a stream
//! key that rest-api approved a short time ago, never on another one, and
//! rest-api has the last word once it answers.

use super::*;

const WAIT: Duration = Duration::from_secs(4);
/// The first retry of an open comes after 1 s, the second after 2 s.
const LATE_OPEN: Duration = Duration::from_secs(8);

/// Streams once on [`KEY`] and leaves; the `n`-th session of the ingest.
async fn stream_once(ingest: &TestIngest, n: u64) {
    let sock = Sender::connect(ingest.srt_in_addr.unwrap(), KEY).expect("sender connects");
    assert!(wait_snap(ingest, WAIT, |s| s.srt_in_sessions == n).await);
    drop(sock);
    assert!(wait_snap(ingest, WAIT, |s| s.srt_in_sessions_ended == n).await);
}

/// Connects on [`KEY`] and is closed before a session starts.
async fn is_turned_away(ingest: &TestIngest) {
    let before = ingest.snap();
    let sock = Sender::connect(ingest.srt_in_addr.unwrap(), KEY).expect("handshake passes");
    assert!(
        wait_snap(ingest, WAIT, |s| s.srt_in_auth_failed
            == before.srt_in_auth_failed + 1)
        .await
    );
    let s = ingest.snap();
    assert_eq!(
        (s.srt_in_sessions, s.srt_in_remembered),
        (before.srt_in_sessions, before.srt_in_remembered)
    );
    drop(sock);
}

fn session_id(n: u64) -> String {
    format!("0d3f8a2e-0000-4000-8000-{n:012}")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_sender_that_drops_reconnects_while_rest_api_does_not_answer() {
    for (name, outage) in [
        ("srt-in-remembered-503", Mode::Down),
        ("srt-in-remembered-404", Mode::NoRoute),
    ] {
        let (control_mock, control) = Control::start().await;
        let ingest = ingest(name, &control_mock, |_| {}).await;
        stream_once(&ingest, 1).await;
        control.set(outage);

        let sock = Sender::connect(ingest.srt_in_addr.unwrap(), KEY).expect("sender connects");
        assert!(
            wait_snap(&ingest, WAIT, |s| s.srt_in_sessions == 2).await,
            "{name}: accepted"
        );
        let puller = Puller::start(ingest.srt_addr.unwrap(), OUT, WAIT, true);
        assert!(puller.wait_connected(WAIT).await, "{name}: routed");
        let sender = Sender::start(sock, Arc::new(fixture_ts(20).messages), 1.0, false);
        assert!(
            wait_for(WAIT, || puller.messages() > 0).await,
            "{name}: OBS gets it"
        );
        let s = ingest.snap();
        assert_eq!(
            (s.srt_in_remembered, s.srt_in_auth_failed),
            (1, 0),
            "{name}"
        );

        // rest-api is back: the session is opened, reported and ended there.
        control.set(Mode::Up);
        let of_the_second = |p: &str| {
            let id = session_id(2);
            let calls = control.calls(p);
            calls
                .iter()
                .filter(|c| c.body["session_id"] == id.as_str())
                .count()
        };
        assert!(
            wait_for(LATE_OPEN, || of_the_second(FRAME) > 0).await,
            "{name}: live stats"
        );
        assert_eq!(of_the_second(END), 0, "{name}");
        sender.stop().await;
        assert!(
            wait_for(WAIT, || of_the_second(END) == 1).await,
            "{name}: ended"
        );
        assert_eq!(ingest.snap().srt_in_revoked, 0, "{name}");
        puller.finish().await;
    }
}

/// Nothing listens at rest-api's address any more, and nothing comes back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_sender_that_drops_reconnects_while_rest_api_is_stopped() {
    let (control_mock, _control) = Control::start_on(MockServer::builder().start().await).await;
    let ingest = ingest("srt-in-remembered-stopped", &control_mock, |_| {}).await;
    stream_once(&ingest, 1).await;
    drop(control_mock);
    stream_once(&ingest, 2).await;
    stream_once(&ingest, 3).await;
    assert_eq!(ingest.snap().srt_in_remembered, 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_key_that_was_never_approved_or_refused_since_is_turned_away() {
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srt-in-remembered-refused", &control_mock, |_| {}).await;
    control.set(Mode::Down);
    is_turned_away(&ingest).await;

    control.set(Mode::Up);
    stream_once(&ingest, 1).await;
    control.set(Mode::RefuseAll);
    let refused = Sender::connect(ingest.srt_in_addr.unwrap(), KEY).expect("handshake passes");
    assert!(wait_snap(&ingest, WAIT, |s| s.srt_in_auth_refused == 1).await);
    drop(refused);
    control.set(Mode::Down);
    is_turned_away(&ingest).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stream_on_a_remembered_key_ends_when_rest_api_refuses_it() {
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srt-in-remembered-revoked", &control_mock, |_| {}).await;
    stream_once(&ingest, 1).await;
    control.set(Mode::Down);
    let sock = Sender::connect(ingest.srt_in_addr.unwrap(), KEY).expect("sender connects");
    assert!(wait_snap(&ingest, WAIT, |s| s.srt_in_remembered == 1).await);
    let sender = Sender::start(sock, Arc::new(fixture_ts(20).messages), 1.0, false);
    control.set(Mode::RefuseAll);
    assert!(
        wait_snap(&ingest, LATE_OPEN, |s| (
            s.srt_in_revoked,
            s.srt_in_sessions_ended
        ) == (1, 2))
        .await
    );
    // Closed from our side: the sender's next send fails.
    assert!(tokio::time::timeout(WAIT * 2, sender.join()).await.is_ok());
    control.set(Mode::Down);
    is_turned_away(&ingest).await;
}
