use super::*;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nat_rebinding_keeps_the_session() {
    let mock = MockServer::start().await;
    let id = session_id(2);
    let key = secret(2);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("rebind", &mock, |c| c.trace_dir = None).await;

    let half = fixture_frames().len() / 2;
    let report = stream_fixture(&ingest, id, key, 0.0, 0, Some(half)).await;
    let dir = ingest.recording_dir();
    let s = ingest.stop().await;
    assert!(s.link_rebinds >= 1, "the link moved to the new port: {s:?}");
    assert!(
        report.received_after_rebind > 0,
        "replies reached the new address: {report:?}"
    );
    assert_eq!(
        (s.lookups, s.sessions_started),
        (1, 1),
        "same session, no new lookup"
    );
    assert_recording_matches_fixture(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unknown_session_is_rejected_before_any_crypto() {
    let mock = MockServer::start().await; // every lookup: 404
    let ingest = TestIngest::start("unknown", &mock, |_| {}).await;
    let id = session_id(3);
    let mut phone = RawPhone::new(ingest.addr, id, secret(3), "127.0.0.1:0")
        .await
        .unwrap();
    for _ in 0..50 {
        phone.hello().await;
        tokio::time::sleep(Duration::from_millis(4)).await;
    }
    assert_eq!(phone.recv_authentic(Duration::from_millis(200)).await, 0);
    // Session id 0 is never looked up.
    let mut zero = [0u8; 40];
    zero[0] = 1;
    zero[1] = 1;
    phone.socket.send_to(&zero, ingest.addr).await.unwrap();
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(2), || stats.snapshot().datagrams_in
            == 51)
        .await
    );
    let s = ingest.stop().await;
    assert_eq!(s.open_attempts, 0, "no decrypt attempted: {s:?}");
    assert_eq!(s.lookups, 1, "one lookup, then the negative cache");
    assert_eq!(lookups_for(&mock, id).await, 1);
    // Nothing else but the node's ws-token fetch (its node_health frames).
    let others = mock.received_requests().await.unwrap();
    let others = others
        .iter()
        .filter(|r| r.url.path() != "/api/ingest-nodes/me/ws-token");
    assert_eq!(others.count(), 1);
    assert_eq!(s.unknown_session + s.pending_dropped, 51);
    assert_eq!(s.sessions_started, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn expired_session_stops_being_accepted() {
    let mock = MockServer::start().await;
    let id = session_id(4);
    let key = secret(4);
    mock_session(
        &mock,
        id,
        &key,
        OffsetDateTime::now_utc() + Duration::from_millis(1500),
    )
    .await;
    // An already expired session is not accepted at all.
    let gone = session_id(40);
    mock_session(
        &mock,
        gone,
        &key,
        OffsetDateTime::now_utc() - Duration::from_secs(1),
    )
    .await;
    let ingest = TestIngest::start("expired", &mock, |_| {}).await;

    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(
        phone.handshake(Duration::from_secs(2)).await,
        "accepted before expiry"
    );
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(3), || stats.snapshot().sessions_expired
            == 1)
        .await,
        "session ended at expires_at"
    );
    // Drop replies queued from before the session ended.
    phone.recv_authentic(Duration::from_millis(50)).await;
    let before = ingest.snap();
    for _ in 0..10 {
        phone.hello().await;
    }
    assert_eq!(
        phone.recv_authentic(Duration::from_millis(300)).await,
        0,
        "no answer after expiry"
    );
    let mut old = RawPhone::new(ingest.addr, gone, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(
        !old.handshake(Duration::from_millis(400)).await,
        "expired lookup is rejected"
    );
    let s = ingest.stop().await;
    assert_eq!(
        s.open_attempts, before.open_attempts,
        "dropped before any crypto"
    );
    assert!(s.unknown_session >= before.unknown_session + 10);
    assert_eq!(
        lookups_for(&mock, id).await,
        2,
        "lookup + the final re-check at expiry (SWIRL-140), then the negative cache"
    );
    assert_eq!(lookups_for(&mock, gone).await, 1);
    assert_eq!(s.sessions_started, 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revoked_session_stops_on_recheck() {
    let mock = MockServer::start().await;
    let id = session_id(5);
    let key = secret(5);
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .respond_with(ResponseTemplate::new(200).set_body_json(session_json(id, &key, in_a_day())))
        .up_to_n_times(1)
        .mount(&mock)
        .await;
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .respond_with(revoked())
        .mount(&mock)
        .await;
    let ingest = TestIngest::start("revoked", &mock, |c| {
        c.recheck_interval = Duration::from_millis(300)
    })
    .await;

    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone.handshake(Duration::from_secs(2)).await);
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(3), || stats.snapshot().sessions_revoked
            == 1)
        .await,
        "404 on re-check ends the session"
    );
    // Drop replies queued from before the session ended.
    phone.recv_authentic(Duration::from_millis(50)).await;
    let before = ingest.snap();
    for _ in 0..10 {
        phone.hello().await;
    }
    assert_eq!(phone.recv_authentic(Duration::from_millis(300)).await, 0);
    let s = ingest.stop().await;
    assert_eq!(s.open_attempts, before.open_attempts);
    assert!(s.rechecks >= 1);
    assert_eq!(
        lookups_for(&mock, id).await,
        2,
        "lookup + re-check, then the negative cache"
    );
}

/// A 404 that is not rest-api's (a proxy, a rest-api without the route) is
/// a failed re-check: counted, and the session goes on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_404_without_revoked_keeps_the_session() {
    let mock = MockServer::start().await;
    let id = session_id(7);
    let key = secret(7);
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .respond_with(ResponseTemplate::new(200).set_body_json(session_json(id, &key, in_a_day())))
        .up_to_n_times(1)
        .mount(&mock)
        .await;
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .respond_with(ResponseTemplate::new(404).set_body_string("404 page not found"))
        .mount(&mock)
        .await;
    let ingest = TestIngest::start("foreign-404", &mock, |c| {
        c.recheck_interval = Duration::from_millis(300)
    })
    .await;

    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone.handshake(Duration::from_secs(2)).await);
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().recheck_failures
            >= 3)
        .await,
        "{:?}",
        ingest.snap()
    );
    let s = ingest.stop().await;
    assert_eq!((s.sessions_revoked, s.sessions_shutdown), (0, 1), "{s:?}");
    assert!(s.lookup_errors >= 3, "{s:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn idle_session_ends_and_comes_back() {
    let mock = MockServer::start().await;
    let id = session_id(6);
    let key = secret(6);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("idle", &mock, |c| {
        c.idle_timeout = Duration::from_millis(300)
    })
    .await;

    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone.handshake(Duration::from_secs(2)).await);
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(2), || stats.snapshot().sessions_idle
            == 1)
        .await
    );
    // Datagrams sent before the idle end (stale replies included).
    phone.recv_authentic(Duration::from_millis(50)).await;
    let before = phone.counters.clone();
    let highest = *before.iter().max().expect("the server answered");
    // Packets return: looked up again (re-authorised), accepted again, with
    // the same keys: the server's counter continues (SWIRL-128; deriving
    // again would restart it at 0 and reuse nonces).
    assert!(phone.handshake(Duration::from_secs(2)).await);
    let after = &phone.counters[before.len()..];
    assert!(!after.is_empty());
    assert!(
        after.iter().all(|&c| c > highest),
        "server counter continues after the idle end: before {before:?}, after {after:?}"
    );
    assert_eq!(phone.uplink.stats().open_errors, 0, "every answer opened");
    let s = ingest.stop().await;
    assert_eq!((s.lookups, s.sessions_started), (2, 2));
    assert_eq!((s.sessions_parked, s.sessions_resumed), (1, 1));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn wrong_key_counts_auth_failures() {
    let mock = MockServer::start().await;
    let id = session_id(7);
    mock_session(&mock, id, &secret(7), in_a_day()).await;
    let ingest = TestIngest::start("wrongkey", &mock, |_| {}).await;

    let mut phone = RawPhone::new(ingest.addr, id, secret(8), "127.0.0.1:0")
        .await
        .unwrap();
    assert!(
        !phone.handshake(Duration::from_millis(600)).await,
        "no answer to a wrong key"
    );
    let s = ingest.stop().await;
    assert!(s.auth_failed >= 2, "{s:?}");
    assert_eq!(s.opened, 0);
    assert_eq!(
        s.datagrams_out, 0,
        "nothing is ever sent to an unauthenticated source"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn junk_from_one_address_is_rate_limited() {
    let mock = MockServer::start().await; // unknown ids: 404
    let id = session_id(9);
    let key = secret(9);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("junk", &mock, |c| {
        c.invalid_limit = ingest::ratelimit::RateLimit {
            burst: 20,
            per_second: 10.0,
        };
        // This test is about the invalid-packet budget alone: the lookup
        // budget of new ids (SWIRL-179) drops random ids without a charge,
        // which would let more of them past this budget.
        let wide = ingest::ratelimit::RateLimit {
            burst: 1_000_000,
            per_second: 1_000_000.0,
        };
        c.lookup_limits = ingest::lookup_budget::LookupLimits {
            per_source_in_flight: 1_000_000,
            misses: wide,
            node: wide,
        };
    })
    .await;

    let sender = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let started = Instant::now();
    let mut x: u64 = 0x1234_5678;
    for i in 0..1000u64 {
        x = x
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        let mut d = vec![0u8; 60];
        d.iter_mut()
            .enumerate()
            .for_each(|(j, b)| *b = (x >> (j % 8 * 8)) as u8);
        if i % 2 == 0 {
            // A valid clear header with a random session id.
            d[0] = 1;
            d[1] = 2;
            d[3] = 0;
        }
        sender.send_to(&d, ingest.addr).await.unwrap();
        // Light pacing so the kernel's default receive buffer keeps up.
        if i % 25 == 24 {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    }
    // Wait until the server has read everything that arrived.
    let mut last = u64::MAX;
    loop {
        tokio::time::sleep(Duration::from_millis(50)).await;
        let n = ingest.snap().datagrams_in;
        if n == last {
            break;
        }
        last = n;
    }
    let elapsed = started.elapsed().as_secs_f64();
    let s = ingest.snap();
    let budget = 20.0 + 10.0 * elapsed + 2.0;
    let worked = (s.malformed + s.unknown_session + s.pending_dropped) as f64;
    eprintln!("junk: {s:?} in {elapsed:.3} s, budget {budget:.1}");
    assert!(
        s.datagrams_in >= 500,
        "most of the junk reached the server: {s:?}"
    );
    assert_eq!(s.rate_limited as f64 + worked, s.datagrams_in as f64);
    assert!(
        s.rate_limited as f64 >= s.datagrams_in as f64 - budget,
        "the rest is dropped unread: {s:?}"
    );
    assert!(
        worked <= budget,
        "at most the budget is processed: {worked} > {budget}"
    );
    assert!((s.lookups as f64) <= budget);
    assert_eq!(s.open_attempts, 0);

    // A phone on another address is not affected (Linux routes all of
    // 127/8 to lo; skip where that bind fails).
    match RawPhone::new(ingest.addr, id, key, "127.0.0.2:0").await {
        Ok(mut phone) => assert!(
            phone.handshake(Duration::from_secs(2)).await,
            "other sources still work"
        ),
        Err(e) => eprintln!("skipping the second-source check: {e}"),
    }
    ingest.stop().await;
}
