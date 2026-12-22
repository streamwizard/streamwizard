use super::*;

/// A valid new session starts while the node is over rest-api's miss limit
/// (SWIRL-180), also in the next window. Only an id that rest-api does not
/// know gets 429, and the ingest holds that id for `negative_ttl` (1 s
/// here), then looks it up again (SWIRL-179).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn valid_sessions_start_over_the_miss_limit() {
    const NEGATIVE_TTL: Duration = Duration::from_secs(1);
    let mock = MockServer::start().await;
    let api = MissLimitedApi::mount(&mock).await;
    let (id, key) = api.insert(1424, in_a_day());
    let ingest = TestIngest::start("swirl142-miss-limit", &mock, |c| {
        tweak(c);
        c.negative_ttl = NEGATIVE_TTL;
    })
    .await;

    let mut unknown = UnknownIds::from(&SIX).await;
    unknown
        .use_up_misses(&ingest, &api, MISS_LIMIT as usize)
        .await;
    let s = ingest.snap();
    eprintln!(
        "unknown ids: {} lookups, {} misses counted; ingest lookups = {}, not found = {}, \
         dropped by the lookup budget = {}",
        api.lookups(),
        api.misses_counted().unwrap_or(0),
        s.lookups,
        s.lookups_not_found,
        s.lookups_budget_dropped
    );
    assert_eq!(api.count(404), 60, "one lookup per random id");
    assert_eq!(api.misses_counted(), Some(MISS_LIMIT));
    assert_eq!(s.rate_limited, 0, "within the invalid-packet budget");
    // SWIRL-179: 10 ids per address, more lookups at once than the budget
    // allows, so some were dropped and sent again.
    assert!(unknown.sent > 60 && s.lookups_budget_dropped > 0, "{s:?}");

    // A real phone with a valid session, on another address.
    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    let up = phone.handshake(Duration::from_secs(3)).await;
    let answers = api.answers_for(id);
    eprintln!("valid phone over the miss limit: up = {up}, rest-api answers = {answers:?}");
    // SWIRL-180: rest-api serves the valid session over the miss limit.
    assert!(up, "the valid session starts");
    assert_eq!(answers.len(), 1, "one lookup");
    assert_eq!(answers[0].status, 200);
    assert_eq!(api.misses_counted(), Some(MISS_LIMIT), "not counted");
    assert_eq!(ingest.snap().lookups_failed, 0);

    // An id rest-api does not know yet gets 429 instead of 404 now.
    // The key `insert(1430, …)` gives the session below.
    let (late_id, late_key) = (session_id(1430), secret(1430u64 as u8));
    let mut late = RawPhone::new(ingest.addr, late_id, late_key, "127.0.0.4:0")
        .await
        .unwrap();
    let end = Instant::now() + Duration::from_secs(5);
    while api.answers_for(late_id).is_empty() && Instant::now() < end {
        late.hello().await;
        assert_eq!(late.recv_authentic(Duration::from_millis(100)).await, 0);
    }
    let answers = api.answers_for(late_id);
    assert_eq!(answers.len(), 1, "one lookup: {answers:?}");
    assert_eq!(answers[0].status, 429);
    let retry = answers[0].retry_after.unwrap();
    assert!((590..=600).contains(&retry), "Retry-After {retry}");
    let s = ingest.snap();
    assert_eq!((s.lookups_failed, s.lookups_rate_limited), (1, 1), "{s:?}");
    assert_eq!(api.misses_counted(), Some(MISS_LIMIT), "not counted");

    // rest-api gets the session and its window ends (its clock moves on
    // 601 s).
    api.insert(1430, in_a_day());
    api.advance(WINDOW + Duration::from_secs(1));
    // SWIRL-179: the ingest holds the refused id for negative_ttl only,
    // then the phone's hellos look it up again and the session starts.
    let up = late.handshake(Duration::from_secs(10)).await;
    let answers = api.answers_for_raw(late_id.get());
    let statuses: Vec<u16> = answers.iter().map(|(a, _)| a.status).collect();
    eprintln!("id refused with 429: rest-api answers {statuses:?}, up = {up}");
    assert!(up, "the session starts after the hold");
    assert_eq!(statuses, [429, 200]);
    let held = answers[1].1 - answers[0].1;
    eprintln!("held for {held:?} (Retry-After was {retry} s)");
    // Held for negative_ttl (no lookup per hello), not for the Retry-After.
    assert!(held >= NEGATIVE_TTL, "{held:?}");
    assert!(held < NEGATIVE_TTL + Duration::from_secs(5), "{held:?}");

    // Over the limit again in the next window: the same (SWIRL-180).
    let mut unknown = UnknownIds::from(&SIX_MORE).await;
    unknown
        .use_up_misses(&ingest, &api, MISS_LIMIT as usize)
        .await;
    assert_eq!(api.misses_counted(), Some(MISS_LIMIT));
    let (id3, key3) = api.insert(1426, in_a_day());
    let mut phone3 = RawPhone::new(ingest.addr, id3, key3, "127.0.0.4:0")
        .await
        .unwrap();
    assert!(
        phone3.handshake(Duration::from_secs(3)).await,
        "a valid session starts in the next window too"
    );
    assert_eq!(api.answers_for(id3)[0].status, 200);
    ingest.stop().await;
}

/// An idle session (keys parked, the common case after a short outage)
/// resumes while the node is over its miss limit (SWIRL-180). When a resume lookup does fail (here:
/// the route's request limit), the parked id stays held (SWIRL-178): the
/// phone's datagrams, which it keeps sending while disconnected, are not
/// charged to its address, so a new session from that address (the app's
/// next try) is still looked up and starts.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn parked_session_resumes_over_the_miss_limit() {
    let mock = MockServer::start().await;
    let api = MissLimitedApi::mount(&mock).await;
    let (id, key) = api.insert(1427, in_a_day());
    let (id_new, key_new) = api.insert(1428, in_a_day());
    let ingest = TestIngest::start("swirl142-parked", &mock, |c| {
        tweak(c);
        c.idle_timeout = Duration::from_millis(500);
        // Count-only budget (as in junk_shared_source.rs): burst 200,
        // refilled once per 100 s.
        c.invalid_limit = RateLimit {
            burst: 200,
            per_second: 0.01,
        };
    })
    .await;
    let stats = ingest.stats.clone();

    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone.handshake(Duration::from_secs(3)).await, "session up");
    // The phone goes quiet (outage); the session idles out and parks.
    assert!(
        wait_for(Duration::from_secs(3), || stats.snapshot().sessions_parked
            == 1)
        .await,
        "{:?}",
        stats.snapshot()
    );

    // What the server sent before the idle end is still queued.
    phone.recv_authentic(Duration::from_millis(100)).await;
    let mut unknown = UnknownIds::from(&SIX).await;
    unknown
        .use_up_misses(&ingest, &api, MISS_LIMIT as usize)
        .await;

    // The phone comes back.
    let resumed = phone.handshake(Duration::from_secs(3)).await;
    let s = ingest.snap();
    eprintln!(
        "resume over the miss limit: resumed = {resumed}, rest-api answers = {:?}, \
         sessions_resumed = {}, parked_dropped = {}",
        api.answers_for(id),
        s.sessions_resumed,
        s.parked_dropped
    );
    // SWIRL-180: the idle session comes back while the node is over its
    // miss limit.
    assert!(resumed);
    assert_eq!(api.answers_for(id).last().unwrap().status, 200);
    assert_eq!(s.sessions_resumed, 1);
    assert_eq!(s.parked_dropped, 0);
    assert_eq!(api.misses_counted(), Some(MISS_LIMIT));

    // A second outage; this time the resume lookup fails (request limit).
    assert!(
        wait_for(Duration::from_secs(3), || stats.snapshot().sessions_parked
            == 2)
        .await,
        "{:?}",
        stats.snapshot()
    );
    phone.recv_authentic(Duration::from_millis(100)).await;
    api.refuse_for_load(true);

    // The phone keeps sending (media while disconnected; here 250
    // datagrams). Its id is parked, so held (SWIRL-178): none is charged to
    // its address, and none is looked up while the refused resume is in
    // the negative cache.
    let mark = ingest.snap();
    let resume_lookups = api.answers_for(id).len();
    for chunk in 0..10 {
        for _ in 0..25 {
            phone.hello().await;
        }
        let want = mark.datagrams_in + (chunk + 1) * 25;
        assert!(
            wait_for(Duration::from_secs(5), || stats.snapshot().datagrams_in
                >= want)
            .await
        );
    }
    let s = ingest.snap();
    eprintln!(
        "250 datagrams of the held id: {} dropped as unknown (uncharged), {} dropped by the \
         source budget",
        s.unknown_session - mark.unknown_session,
        s.rate_limited - mark.rate_limited
    );
    // The first datagram starts the resume lookup, which is refused (429);
    // the rest wait it out: dropped while it is in flight, then while the
    // refusal is in the negative cache. None is charged.
    let resume = &api.answers_for(id)[resume_lookups..];
    assert_eq!(resume.len(), 1, "one resume lookup: {resume:?}");
    assert_eq!(resume[0].status, 429);
    assert_eq!(s.sessions_resumed, 1, "{s:?}");
    assert_eq!(s.rate_limited, mark.rate_limited, "{s:?}");
    assert_eq!(
        (s.unknown_session - mark.unknown_session) + (s.pending_dropped - mark.pending_dropped),
        250,
        "{s:?}"
    );
    let mut fresh = RawPhone::new(ingest.addr, id_new, key_new, "127.0.0.1:0")
        .await
        .unwrap();
    api.refuse_for_load(false);
    // A new session from the same address is looked up and starts: the
    // address still has its budget (SWIRL-178), and rest-api answers a
    // valid session over the miss limit (SWIRL-180).
    assert!(fresh.handshake(Duration::from_secs(3)).await);
    let answers = api.answers_for(id_new);
    eprintln!("new session from the phone's address: rest-api answers = {answers:?}");
    assert_eq!(answers.last().unwrap().status, 200, "{answers:?}");
    assert_eq!(ingest.snap().rate_limited, mark.rate_limited);
    ingest.stop().await;
}

/// A running session's re-checks are answered over the miss limit
/// (SWIRL-180), so it sees the phone's renewal and runs on past the expiry the ingest
/// first saw. Expiry 5 s here instead of 24 h.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn running_session_picks_up_its_renewal_over_the_miss_limit() {
    let mock = MockServer::start().await;
    let api = MissLimitedApi::mount(&mock).await;
    let (id, key) = api.insert(1429, OffsetDateTime::now_utc() + Duration::from_secs(5));
    let ingest = TestIngest::start("swirl142-renewal", &mock, |c| {
        tweak(c);
        c.recheck_interval = Duration::from_millis(300);
    })
    .await;

    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone.handshake(Duration::from_secs(3)).await, "session up");
    let mut unknown = UnknownIds::from(&SIX).await;
    unknown
        .use_up_misses(&ingest, &api, MISS_LIMIT as usize)
        .await;
    // The phone renews its session at rest-api, in time.
    api.renew(id, in_a_day());

    // The phone keeps sending, to 3 s past the old expiry (5 s).
    let started = Instant::now();
    let mut answered = 0;
    let mut answered_after_old_expiry = 0;
    while started.elapsed() < Duration::from_secs(8) {
        phone.hello().await;
        let n = phone.recv_authentic(Duration::from_millis(100)).await;
        answered += n;
        if started.elapsed() > Duration::from_secs(6) {
            answered_after_old_expiry += n;
        }
    }
    let s = ingest.snap();
    let rechecks: Vec<u16> = api
        .answers_for(id)
        .iter()
        .skip(1)
        .map(|a| a.status)
        .collect();
    eprintln!(
        "running session: {} answers in {:?}, {} of them after the old expiry; \
         re-checks: {:?}",
        answered,
        started.elapsed(),
        answered_after_old_expiry,
        rechecks
    );
    assert_eq!(
        api.misses_counted(),
        Some(MISS_LIMIT),
        "node over its limit"
    );
    assert!(rechecks.len() >= 3, "{rechecks:?}");
    // SWIRL-180: every re-check is answered...
    assert!(rechecks.iter().all(|&st| st == 200), "{rechecks:?}");
    // ...so the session sees the renewal and runs past the old expiry.
    assert_eq!(s.sessions_expired, 0, "{s:?}");
    assert!(answered_after_old_expiry > 0, "{s:?}");
    ingest.stop().await;
}
