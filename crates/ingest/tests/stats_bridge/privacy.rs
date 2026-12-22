use super::*;

fn privacy_path() -> String {
    format!("{OPEN}/{INGEST_SESSION}/privacy-scene")
}

/// SWIRL-441: the phone's privacy button over SWL. Its copies and repeats
/// on two links post once; rest-api's 503s are retried after the phone
/// stopped and the session ended.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn privacy_posts_once_and_retries_after_the_session_ended() {
    let mock = MockServer::start().await;
    // Mounted first: the first two posts fail, then the control plane
    // answers 200 (and records the call).
    Mock::given(method("POST"))
        .and(path(privacy_path()))
        .respond_with(ResponseTemplate::new(503))
        .up_to_n_times(2)
        .mount(&mock)
        .await;
    let control = ControlPlane::mount(&mock, Options::default()).await;
    let id = session_id(441);
    let key = secret(41);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("bridge-privacy", &mock, |c| {
        c.trace_dir = None;
    })
    .await;

    let scene = [0x5a; 16];
    // 1 s of media: the phone stops before the 503s' retries (1 s, 2 s) end.
    let frames = fixture_frames()
        .into_iter()
        .filter(|f| f.ts_us < 1_000_000)
        .collect();
    let mut config = real_time(ingest.addr, id, key, frames);
    config.links = vec!["wifi".parse().unwrap(), "cell".parse().unwrap()];
    config.privacy = vec![(Duration::from_millis(300), Some(scene))];
    fake_phone::run(config).await.expect("fake phone runs");
    assert!(
        wait_for(Duration::from_secs(6), || control.count(&end_path()) == 1).await,
        "session end: {:?}",
        control.all()
    );
    let ended = Instant::now();
    assert!(
        wait_for(Duration::from_secs(8), || control.count(&privacy_path())
            == 1)
        .await,
        "{:?}",
        control.all()
    );
    let posted = control.calls(&privacy_path());
    assert!(posted[0].at > ended, "posted after the session ended");
    assert_eq!(
        posted[0].body,
        serde_json::json!({"scene_uuid": "5a5a5a5a-5a5a-5a5a-5a5a-5a5a5a5a5a5a"})
    );
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let all = mock.received_requests().await.unwrap();
    let tries = all
        .iter()
        .filter(|r| r.url.path() == privacy_path())
        .count();
    assert_eq!(tries, 3, "two 503s, then one 200");
}
