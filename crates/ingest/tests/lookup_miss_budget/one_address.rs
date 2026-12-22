use super::*;

/// 60 random ids from one address reach rest-api as at most 14 lookups
/// (10 misses, 4 in flight; a lookup in flight reserves a miss token, so
/// here exactly 10). The first 20 go in rounds of 4 (the in-flight cap),
/// each waited out, so the miss bucket is what stops them; the other 40 at
/// once. Every dropped one is counted in `lookups_budget_dropped` and is
/// not charged to the address (SWIRL-179).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn random_ids_from_one_address_get_at_most_ten_misses() {
    let mock = MockServer::start().await;
    let api = MissLimitedApi::mount(&mock).await;
    let ingest = TestIngest::start("swirl179-one-address", &mock, tweak).await;
    let mut unknown = UnknownIds::from(&["127.0.0.3"]).await;

    for _ in 0..5 {
        let mark = ingest.snap();
        unknown.send_new_ids(ingest.addr, SOURCE_IN_FLIGHT).await;
        settle(&ingest.stats, &mark, SOURCE_IN_FLIGHT).await;
    }
    let after_rounds = api.lookups();
    let mark = ingest.snap();
    unknown.send_new_ids(ingest.addr, 40).await;
    settle(&ingest.stats, &mark, 40).await;
    let s = ingest.snap();
    let lookups = api.lookups();
    eprintln!(
        "one address: {} random ids -> {} lookups ({} in the rounds of 4), {} dropped by the \
         lookup budget, {} charged to the address",
        unknown.sent,
        lookups,
        after_rounds,
        s.lookups_budget_dropped,
        s.unknown_session - s.lookups_budget_dropped
    );
    assert_eq!(unknown.sent, 60);
    assert!(
        (SOURCE_MISSES..=SOURCE_MISSES + SOURCE_IN_FLIGHT).contains(&lookups),
        "{lookups} lookups: {s:?}"
    );
    // The whole burst is reachable in rounds, then nothing (no refill in
    // 30 s unless this machine is very slow).
    assert_eq!(after_rounds, SOURCE_MISSES, "{s:?}");
    assert_eq!(api.count(404), lookups);
    assert_eq!(s.lookups as usize, lookups);
    assert_eq!(s.lookups_budget_dropped as usize, 60 - lookups, "{s:?}");
    assert_eq!((s.lookups_refused, s.rate_limited), (0, 0), "{s:?}");
    assert_eq!(api.misses_counted(), Some(lookups as u32));
    ingest.stop().await;
}

/// A datagram the lookup budget drops leaves no negative entry: its id is
/// looked up as soon as the budget lets it, well inside `negative_ttl`
/// (10 s). Here the address's one lookup in flight is held up by a slow
/// rest-api.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_id_dropped_by_the_budget_is_looked_up_later() {
    let mock = MockServer::start().await;
    let api = MissLimitedApi::mount(&mock).await;
    let ingest = TestIngest::start("swirl179-dropped-later", &mock, |c| {
        tweak(c);
        c.lookup_limits.per_source_in_flight = 1;
    })
    .await;
    let mut unknown = UnknownIds::from(&["127.0.0.3"]).await;
    let (a, b) = (unknown.random_id(), unknown.random_id());

    api.delay(Duration::from_secs(2));
    unknown.send(0, a, ingest.addr).await;
    assert!(
        wait_for(Duration::from_secs(5), || ingest.snap().lookups == 1).await,
        "{:?}",
        ingest.snap()
    );
    // a is in flight: b is dropped by the budget.
    unknown.send(0, b, ingest.addr).await;
    assert!(
        wait_for(Duration::from_secs(5), || ingest
            .snap()
            .lookups_budget_dropped
            == 1)
        .await,
        "{:?}",
        ingest.snap()
    );
    api.delay(Duration::ZERO);
    assert!(
        wait_for(Duration::from_secs(10), || ingest.snap().lookups_not_found
            == 1)
        .await
    );
    // b again, at once: looked up (it was not negative-cached).
    let started = Instant::now();
    unknown.send(0, b, ingest.addr).await;
    assert!(
        wait_for(Duration::from_secs(5), || api.answers_for_raw(b).len() == 1).await,
        "{:?}",
        ingest.snap()
    );
    eprintln!(
        "dropped id looked up {:?} after it was sent again",
        started.elapsed()
    );
    assert_eq!(api.answers_for_raw(b)[0].0.status, 404);
    ingest.stop().await;
}

/// 60 random ids from 16 addresses (about 4 each, so the per-source budget
/// does not bind), then more for 2.5 s: rest-api sees at most 32 + 10/s
/// lookups. The bound is checked against the time measured after the
/// count is read, so a slow machine can only make the count smaller.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn random_ids_from_sixteen_addresses_get_at_most_ten_lookups_per_second() {
    let mock = MockServer::start().await;
    let api = MissLimitedApi::mount(&mock).await;
    let ingest = TestIngest::start("swirl179-sixteen", &mock, tweak).await;
    let addrs: Vec<String> = (30..46).map(|n| format!("127.0.0.{n}")).collect();
    let addrs: Vec<&str> = addrs.iter().map(String::as_str).collect();
    let mut unknown = UnknownIds::from(&addrs).await;
    let bound = |elapsed: Duration| NODE_BURST + NODE_PER_SECOND * elapsed.as_secs_f64();

    // The node's bucket is full (32) when the first datagram arrives.
    let t0 = Instant::now();
    let mark = ingest.snap();
    unknown.send_new_ids(ingest.addr, 60).await;
    settle(&ingest.stats, &mark, 60).await;
    let first = api.lookups();
    let first_elapsed = t0.elapsed();
    let s = ingest.snap();
    eprintln!(
        "16 addresses, 60 ids at once: {first} lookups in {first_elapsed:?}, {} dropped by the \
         budget, {} refused at capacity",
        s.lookups_budget_dropped, s.lookups_refused
    );
    assert!(first as f64 <= bound(first_elapsed), "{first}: {s:?}");
    // The burst is there: the first 32 (2 per address) all start. The
    // rest is dropped by the node's budget, or refused at capacity while
    // 32 are in flight.
    assert!(first >= NODE_BURST as usize, "{first}: {s:?}");

    // More: one id per address every 50 ms (320/s offered).
    while t0.elapsed() < Duration::from_millis(2500) {
        unknown.send_new_ids(ingest.addr, addrs.len()).await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        let n = api.lookups();
        let elapsed = t0.elapsed();
        assert!(n as f64 <= bound(elapsed), "{n} lookups in {elapsed:?}");
    }
    let n = api.lookups();
    let elapsed = t0.elapsed();
    let s = ingest.snap();
    eprintln!(
        "16 addresses: {} ids -> {n} lookups in {elapsed:?} (bound {:.0}), {} dropped by the budget",
        unknown.sent,
        bound(elapsed),
        s.lookups_budget_dropped
    );
    assert!(n as f64 <= bound(elapsed), "{n} lookups in {elapsed:?}");
    assert!(s.lookups_budget_dropped > 0, "{s:?}");
    assert_eq!(s.rate_limited, 0, "{s:?}");
    ingest.stop().await;
}
