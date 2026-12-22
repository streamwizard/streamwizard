use super::*;

/// A new session from an address over its invalid-packet budget waits for
/// the refill: its id is not held yet, so its hellos meet the budget. A
/// phone on another address starts at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn new_session_waits_for_the_source_budget() {
    let mock = MockServer::start().await;
    let (id, key) = (session_id(1421), secret(142));
    let (other_id, other_key) = (session_id(1422), secret(143));
    mock_session(&mock, id, &key, in_a_day()).await;
    mock_session(&mock, other_id, &other_key, in_a_day()).await;
    let ingest = TestIngest::start("swirl142-new-session", &mock, tweak).await;

    // The neighbour: same IP (127.0.0.1), its own port.
    let neighbour = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    junk(&ingest, &neighbour, 200).await;
    let after_junk = ingest.snap();
    assert_eq!(after_junk.malformed, 200);
    assert_eq!(after_junk.rate_limited, 0);

    // The phone on the same address: every hello is dropped unread.
    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    let up = phone.handshake(Duration::from_secs(2)).await;
    let s = ingest.snap();
    eprintln!(
        "same address: session up = {up}, hellos dropped by the source budget = {}, lookups = {}",
        s.rate_limited - after_junk.rate_limited,
        s.lookups
    );
    // The budget never refills here, so the phone is still waiting; at the
    // default 50/s it waits for one token (see the sims).
    assert!(!up, "no answer while the address is over its budget");
    assert!(s.rate_limited - after_junk.rate_limited >= 10, "{s:?}");
    assert_eq!(s.lookups, 0, "no lookup before the budget allows one");
    assert_eq!(lookups_for(&mock, id).await, 0);

    // Control: a phone on another address (127.0.0.2) starts at once.
    let mut other = RawPhone::new(ingest.addr, other_id, other_key, "127.0.0.2:0")
        .await
        .unwrap();
    assert!(
        other.handshake(Duration::from_secs(3)).await,
        "a phone on another address is not affected"
    );
    ingest.stop().await;
}

/// Sends `n` hellos of `phone` and waits until the ingest has read them.
async fn hellos(ingest: &TestIngest, phone: &mut RawPhone, n: u64) {
    let stats = ingest.stats.clone();
    let start = stats.snapshot().datagrams_in;
    for _ in 0..n {
        phone.hello().await;
    }
    assert!(
        wait_for(Duration::from_secs(5), || stats.snapshot().datagrams_in
            >= start + n)
        .await,
        "ingest reads the hellos"
    );
}

/// Regression test (SWIRL-178). The phone streams (here: hellos, each answered), then a
/// neighbour on its address sends 200 one-byte datagrams, which empty the
/// address's budget. The running session's id is held, so every authentic
/// phone packet still reaches the session task uncharged, and the session
/// does not idle out while the phone keeps sending, over twice the idle
/// timeout.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn junk_from_the_same_address_does_not_touch_a_running_session() {
    let mock = MockServer::start().await;
    let (id, key) = (session_id(1423), secret(144));
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("swirl142-running", &mock, |c| {
        tweak(c);
        c.idle_timeout = Duration::from_secs(1);
    })
    .await;
    let stats = ingest.stats.clone();

    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone.handshake(Duration::from_secs(3)).await, "session up");
    // Running: the session answers (hello acks, probes).
    let mut answered = 0;
    for _ in 0..5 {
        phone.hello().await;
        answered += phone.recv_authentic(Duration::from_millis(100)).await;
    }
    assert!(answered >= 1, "the running session answers: {answered}");

    let neighbour = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    junk(&ingest, &neighbour, 200).await;
    // The address's budget is empty: further junk is dropped unread.
    let drained = ingest.snap();
    junk(&ingest, &neighbour, 10).await;
    assert_eq!(ingest.snap().rate_limited - drained.rate_limited, 10);
    // The phone's first hello (its id was new then) took one token.
    assert_eq!(ingest.snap().malformed, 199);
    let mark = ingest.snap();

    // 2.5 s (over twice the idle timeout) of the phone's packets after the
    // junk: in bursts of 10, so the session gets plenty, then a short wait
    // for its answers.
    let mut sent = 0u64;
    let mut answered = 0;
    let end = Instant::now() + Duration::from_millis(2500);
    while Instant::now() < end {
        hellos(&ingest, &mut phone, 10).await;
        sent += 10;
        answered += phone.recv_authentic(Duration::from_millis(50)).await;
    }
    // Every one reaches the session task (one open attempt each).
    let all_in = wait_for(Duration::from_secs(2), || {
        stats.snapshot().open_attempts >= mark.open_attempts + sent
    })
    .await;
    let s = ingest.snap();
    eprintln!(
        "running session: {sent} authentic phone packets after the junk, {answered} answered, \
         {} dropped by the source budget, {} opened; sessions_idle = {}",
        s.rate_limited - mark.rate_limited,
        s.opened - mark.opened,
        s.sessions_idle
    );
    assert!(all_in, "{s:?}");
    assert_eq!(s.rate_limited, mark.rate_limited, "none rate limited");
    assert_eq!(s.queue_full, mark.queue_full, "{s:?}");
    assert_eq!(s.open_attempts - mark.open_attempts, sent, "{s:?}");
    assert_eq!(s.opened - mark.opened, sent, "all authentic: {s:?}");
    assert_eq!(s.auth_failed, mark.auth_failed);
    assert!(answered > 0, "the session keeps answering");
    assert_eq!(s.sessions_idle, 0, "no idle end while the phone sends");

    // Control: once the phone stops, the session does idle out (so the
    // check above is not vacuous).
    assert!(
        wait_for(Duration::from_secs(3), || stats.snapshot().sessions_idle
            == 1)
        .await,
        "{:?}",
        ingest.snap()
    );
    ingest.stop().await;
}

/// Regression test (SWIRL-178). The session parks
/// (the phone goes quiet past the idle timeout), a neighbour on its address
/// sends 200 one-byte datagrams, then the phone comes back: the parked id
/// is held, so its hello starts the resume lookup uncharged and the session
/// resumes with its parked keys.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn parked_session_resumes_from_an_address_over_its_budget() {
    let mock = MockServer::start().await;
    let (id, key) = (session_id(1430), secret(145));
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("swirl178-parked", &mock, |c| {
        tweak(c);
        c.idle_timeout = Duration::from_millis(500);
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

    let neighbour = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    junk(&ingest, &neighbour, 200).await;
    let drained = ingest.snap();
    junk(&ingest, &neighbour, 10).await;
    assert_eq!(
        ingest.snap().rate_limited - drained.rate_limited,
        10,
        "the address's budget is empty"
    );
    let mark = ingest.snap();

    // The phone comes back.
    let resumed = phone.handshake(Duration::from_secs(3)).await;
    let s = ingest.snap();
    eprintln!(
        "resume from an address over its budget: resumed = {resumed}, sessions_resumed = {}, \
         rate limited = {}, lookups = {}",
        s.sessions_resumed,
        s.rate_limited - mark.rate_limited,
        lookups_for(&mock, id).await
    );
    assert!(resumed, "{s:?}");
    assert_eq!(s.sessions_resumed, 1, "{s:?}");
    assert_eq!(s.rate_limited, mark.rate_limited, "nothing rate limited");
    assert_eq!(s.parked_dropped, 0);
    assert_eq!(lookups_for(&mock, id).await, 2, "lookup + resume lookup");
    ingest.stop().await;
}
