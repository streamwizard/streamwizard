use super::*;

/// ws-server drops the node's socket mid-stream: the node fetches a fresh
/// token, dials again and the same session's frames continue on the new
/// socket; frames while it was down are dropped (counted), never queued
/// into the stream.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn socket_reconnects_with_a_fresh_token() {
    let mock = MockServer::start().await;
    let control = ControlPlane::mount(&mock, Options::default()).await;
    let id = session_id(1421);
    let key = secret(121);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("bridge-socket", &mock, |c| {
        c.trace_dir = None;
    })
    .await;
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 3);
    let phone = tokio::spawn(fake_phone::run(real_time(ingest.addr, id, key, frames)));

    assert!(
        wait_for(Duration::from_secs(8), || control.count(FRAME) >= 2).await,
        "{:?}",
        control.all()
    );
    control.kick();
    let kicked = Instant::now();
    // Back after the first backoff (2 s), with a new token.
    assert!(
        wait_for(Duration::from_secs(6), || control.count(DIAL) == 2).await,
        "{:?}",
        control.all()
    );
    let before = control.count(FRAME);
    assert!(
        wait_for(Duration::from_secs(4), || control.count(FRAME)
            >= before + 2)
        .await
    );
    let dials = control.calls(DIAL);
    assert_eq!(control.count(TOKEN), 2, "a token per dial");
    assert_eq!(dials[0].body["authorization"], "Bearer tok-1");
    assert_eq!(dials[1].body["authorization"], "Bearer tok-2");
    assert!(dials[1].at > kicked);
    let after: Vec<_> = control
        .calls(FRAME)
        .into_iter()
        .filter(|f| f.at > dials[1].at)
        .collect();
    assert!(
        after
            .iter()
            .all(|f| f.body["session_id"] == INGEST_SESSION && f.body["protocol"] == "swl"),
        "{after:?}"
    );

    phone.await.unwrap().expect("fake phone runs");
    assert!(wait_for(Duration::from_secs(6), || control.count(&end_path()) == 1).await);
    let c = ingest.control.as_ref().unwrap().snapshot();
    assert_eq!(c.ws_connects, 2, "{c:?}");
    assert!(c.ws_dropped >= 1, "frames while down: {c:?}");
    assert_eq!(control.count(OPEN), 1, "the session stays open");
    ingest.stop().await;
}
