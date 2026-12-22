use super::*;

/// Case 8: an idle connection is re-checked only slowly (every
/// `plugin_idle_recheck_interval`, 300 s here); when it comes back it is
/// re-checked before it is served; a 404 on return ends it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn return_from_idle_is_rechecked_first() {
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    let (pid, ps) = (plugin_id(8), secret(0xa8));
    api.insert(pid, ps, &[K1]);
    let ingest = ingest("plugin-lookup-idle", &mock, |_| {}).await;
    let mut client = Client::new(ingest.plugin_addr.unwrap(), pid, &ps).await;
    assert!(client.answered_within(Duration::from_secs(5)).await);
    let cs = ingest.plugin.as_ref().unwrap().conn_stats(pid).unwrap();

    // Idle: no packets until the reset, then no re-check within seconds
    // (the slow idle one is 300 s away).
    client.heartbeat = None;
    assert!(
        wait_for(IDLE + MARGIN, || cs.snapshot().idle_resets == 1).await,
        "idle reset"
    );
    let r0 = api.requests(pid);
    client.pump(2 * RECHECK + Duration::from_millis(500)).await;
    assert_eq!(api.requests(pid), r0, "no fast re-check while idle");

    // Back: served only after a re-check.
    client.heartbeat = Some(Duration::from_millis(300));
    let back = Instant::now();
    assert!(
        client.answered_within(Duration::from_secs(5)).await,
        "served again"
    );
    assert_eq!(
        api.requests(pid),
        r0 + 1,
        "one re-check before it was served"
    );
    assert!(cs.snapshot().unserved >= 1, "{:?}", cs.snapshot());
    assert!(client.replies_after(back) >= 1);

    // Idle again, revoked meanwhile: the return ends it.
    client.heartbeat = None;
    assert!(wait_for(IDLE + MARGIN, || cs.snapshot().idle_resets == 2).await);
    api.set_answer(pid, Answer::NotFound);
    client.heartbeat = Some(Duration::from_millis(300));
    let back = Instant::now();
    let stats = ingest.stats.clone();
    client
        .pump_until(back + MARGIN, |_| {
            stats.snapshot().plugin_conns_ended_revoked == 1
        })
        .await;
    client.pump(Duration::from_millis(500)).await;
    let snap = ingest.snap();
    assert_eq!(snap.plugin_conns_ended_revoked, 1, "{snap:?}");
    assert_eq!(
        client.replies_after(back),
        0,
        "never served after the return"
    );
    ingest.stop().await;
}

/// Writes the dev sessions file (mode 600) atomically.
fn write_dev(path: &Path, entries: &[(SessionId, [u8; 32])]) {
    let list: Vec<serde_json::Value> = entries
        .iter()
        .map(|(id, s)| {
            serde_json::json!({
                "session_id": id.to_string(),
                "secret": URL_SAFE_NO_PAD.encode(s),
                "output_keys": [K1],
                "created_at": created_now(),
            })
        })
        .collect();
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, serde_json::Value::from(list).to_string()).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    std::fs::rename(&tmp, path).unwrap();
}

/// Case 9: the dev file still works next to the rest-api client: a dev
/// session at the start and one picked up later, neither looked up nor
/// re-checked, and neither expires; an id not in the file is looked up.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn dev_sessions_work_beside_the_lookup() {
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    let file = test_dir("plugin-lookup-dev-sessions").join("plugin-sessions.json");
    let (d1, s1) = (plugin_id(0x91), secret(0xc1));
    let (d2, s2) = (plugin_id(0x92), secret(0xc2));
    write_dev(&file, &[(d1, s1)]);
    let f = file.clone();
    let ingest = ingest("plugin-lookup-dev", &mock, |c| {
        c.plugin_dev_sessions = Some(f);
    })
    .await;
    let to = ingest.plugin_addr.unwrap();
    let mut c1 = Client::new(to, d1, &s1).await;
    assert!(c1.answered_within(Duration::from_secs(5)).await);
    write_dev(&file, &[(d1, s1), (d2, s2)]);
    let mut c2 = Client::new(to, d2, &s2).await;
    assert!(
        c2.answered_within(Duration::from_secs(5)).await,
        "picked up"
    );
    // Several re-check intervals: no re-check, still served.
    let t = Instant::now();
    while t.elapsed() < 3 * RECHECK {
        c1.pump(Duration::from_millis(100)).await;
        c2.pump(Duration::from_millis(100)).await;
    }
    assert!(c1.answered_within(Duration::from_secs(2)).await);
    assert!(c2.answered_within(Duration::from_secs(2)).await);
    let snap = ingest.snap();
    assert_eq!(snap.plugin_sessions_added, 1, "{snap:?}");
    assert_eq!(
        snap.plugin_rechecks, 0,
        "dev connections are not re-checked"
    );
    assert_eq!(snap.plugin_lookups, 0, "{snap:?}");
    assert_eq!(
        api.requests(d1) + api.requests(d2),
        0,
        "no lookup of a dev id"
    );
    assert_eq!(snap.plugin_conns_ended, 0);

    // A looked-up session next to them.
    let (pid, ps) = (plugin_id(0x93), secret(0xc3));
    api.insert(pid, ps, &[K1]);
    let mut c3 = Client::new(to, pid, &ps).await;
    assert!(c3.answered_within(Duration::from_secs(8)).await);
    assert_eq!(api.requests(pid), 1);
    assert_eq!(api.all_requests(), 1);
    ingest.stop().await;
}

/// A dev connection without authentic packets for `plugin_dev_idle_end`
/// ends, and its id stays spent (SWIRL-503).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_idle_dev_connection_ends() {
    let mock = MockServer::start().await;
    let file = test_dir("plugin-lookup-dev-idle-file").join("plugin-sessions.json");
    let (d, s) = (plugin_id(0x94), secret(0xc4));
    write_dev(&file, &[(d, s)]);
    let f = file.clone();
    let ingest = ingest("plugin-lookup-dev-idle", &mock, |c| {
        c.plugin_dev_sessions = Some(f);
        c.plugin_dev_idle_end = Duration::from_secs(1);
    })
    .await;
    let mut client = Client::new(ingest.plugin_addr.unwrap(), d, &s).await;
    assert!(client.answered_within(Duration::from_secs(5)).await);
    client.heartbeat = None;
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(1) + MARGIN, || stats
            .snapshot()
            .plugin_conns_ended
            == 1)
        .await,
        "the dev connection ends"
    );
    client.heartbeat = Some(Duration::from_millis(300));
    assert!(
        !client.answered_within(Duration::from_secs(2)).await,
        "its id is spent"
    );
    ingest.stop().await;
}

/// Case 10: a source that used up its invalid-packet budget with junk
/// still gets its existing connection served; a new id from it is not
/// looked up.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn held_ids_skip_the_budget() {
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    let (pid, ps) = (plugin_id(10), secret(0xaa));
    api.insert(pid, ps, &[K1]);
    let ingest = ingest("plugin-lookup-junk", &mock, |c| {
        c.invalid_limit = RateLimit {
            burst: 20,
            per_second: 0.01,
        };
    })
    .await;
    let to = ingest.plugin_addr.unwrap();
    let mut client = Client::new(to, pid, &ps).await;
    assert!(client.answered_within(Duration::from_secs(5)).await);
    let junk = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    for _ in 0..200 {
        junk.send_to(&[0u8], to).await.unwrap();
    }
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(5), || stats
            .snapshot()
            .plugin_rate_limited
            > 100)
        .await
    );
    for _ in 0..5 {
        assert!(
            client.answered_within(Duration::from_secs(2)).await,
            "the held id is served"
        );
    }
    // A new id from the address over its budget waits for the budget.
    let lookups = ingest.snap().plugin_lookups;
    let (other, os) = (plugin_id(11), secret(0xab));
    api.insert(other, os, &[K1]);
    let mut c2 = Client::new(to, other, &os).await;
    assert!(!c2.answered_within(Duration::from_secs(2)).await);
    let snap = ingest.snap();
    assert_eq!(snap.plugin_lookups, lookups, "{snap:?}");
    assert_eq!(api.requests(other), 0);
    ingest.stop().await;
}

/// Case 11: one lookup per id in flight, and the negative cache.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn one_lookup_in_flight_and_the_negative_cache() {
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    api.set_delay(Duration::from_millis(1500));
    let ingest = ingest("plugin-lookup-in-flight", &mock, |_| {}).await;
    let to = ingest.plugin_addr.unwrap();
    // Unknown to rest-api: a slow 404.
    let (pid, ps) = (plugin_id(0xb1), secret(0xd1));
    let mut client = Client::new(to, pid, &ps).await;
    client.heartbeat = Some(Duration::from_millis(50));
    client.pump(Duration::from_secs(1)).await;
    assert_eq!(api.requests(pid), 1, "one lookup in flight");
    assert!(ingest.snap().plugin_pending_dropped >= 10);
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(5), || stats
            .snapshot()
            .plugin_lookup_misses
            == 1)
        .await
    );
    let missed = Instant::now();
    api.set_delay(Duration::ZERO);
    // Within the TTL: no second lookup.
    client
        .pump_until(missed + TTL - Duration::from_millis(300), |_| false)
        .await;
    assert_eq!(api.requests(pid), 1, "negative-cached");
    // After it: looked up again.
    client
        .pump_until(missed + TTL + MARGIN, |_| api.requests(pid) >= 2)
        .await;
    assert_eq!(api.requests(pid), 2);
    assert!(client.seen.probe_replies.is_empty());
    let snap = ingest.snap();
    assert_eq!(snap.plugin_lookups, 2, "{snap:?}");
    ingest.stop().await;
}

/// SWIRL-459 (was: re-checked before it is served): a looked-up
/// connection without any authentic packet for `plugin_idle_timeout` after
/// its start ends (`unused`) and its id is spent: junk datagrams for a new
/// session id do not hold a slot. A late authentic packet gets no answer
/// and no lookup.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn never_authentic_connection_ends_after_the_idle_timeout() {
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    let ingest = ingest("plugin-lookup-unused", &mock, |_| {}).await;
    let to = ingest.plugin_addr.unwrap();
    let (pid, ps) = (plugin_id(0xc1), secret(0xe1));
    api.insert(pid, ps, &[K1]);
    // The lookup comes from a datagram with a bad tag (the dispatcher does
    // no crypto): a connection, but no authentic packet.
    let mut fake = Client::new(to, pid, &secret(0xf1)).await;
    fake.probe().await;
    let stats = ingest.stats.clone();
    assert!(
        wait_for(MARGIN, || stats.snapshot().plugin_sessions_looked_up == 1).await,
        "looked up"
    );
    let looked_up = Instant::now();
    assert!(
        wait_for(IDLE + MARGIN, || stats.snapshot().plugin_conns_ended_unused
            == 1)
        .await,
        "ends unused"
    );
    assert!(looked_up.elapsed() >= IDLE - Duration::from_millis(500));
    assert!(ingest.plugin.as_ref().unwrap().conn_stats(pid).is_none());

    let mut c = Client::new(to, pid, &ps).await;
    c.heartbeat = Some(Duration::from_millis(300));
    c.pump(Duration::from_secs(1)).await;
    assert!(c.seen.probe_replies.is_empty(), "spent: never served");
    assert_eq!(api.requests(pid), 1, "no second lookup");
    assert!(ingest.snap().plugin_keys_spent_dropped >= 1);
    ingest.stop().await;
}
