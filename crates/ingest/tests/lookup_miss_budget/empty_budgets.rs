use super::*;

/// Empties the lookup budget of the phone's address (`phone_ip`: its misses)
/// and of the node, with a budget of 4 misses per source and 8 lookups per
/// node that never refill. `node_used` lookups of the node are already
/// gone. Afterwards a new id from the phone's address and one from a fresh
/// address are both dropped by the budget.
async fn empty_the_budgets(ingest: &TestIngest, phone_ip: &str, node_used: usize) {
    let mut unknown = UnknownIds::from(&[phone_ip, "127.0.0.5", "127.0.0.6"]).await;
    for _ in 0..4 {
        unknown.miss(ingest, 0).await;
    }
    for _ in 0..(8 - 4 - node_used) {
        unknown.miss(ingest, 1).await;
    }
    assert!(
        unknown.probe(ingest, 0).await,
        "the phone's address is empty"
    );
    assert!(unknown.probe(ingest, 2).await, "the node is empty");
}

/// A parked session resumes while its address's lookup budget and the
/// node's are empty (SWIRL-179): resume lookups never meet the budget.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn parked_session_resumes_with_the_lookup_budgets_empty() {
    let mock = MockServer::start().await;
    let api = MissLimitedApi::mount(&mock).await;
    let (id, key) = api.insert(1791, in_a_day());
    let ingest = TestIngest::start("swirl179-parked", &mock, |c| {
        tweak(c);
        c.idle_timeout = Duration::from_millis(500);
        c.lookup_limits = stuck_budget(4, 8);
    })
    .await;
    let stats = ingest.stats.clone();

    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone.handshake(Duration::from_secs(3)).await, "session up");
    assert!(
        wait_for(Duration::from_secs(3), || stats.snapshot().sessions_parked
            == 1)
        .await,
        "{:?}",
        stats.snapshot()
    );
    phone.recv_authentic(Duration::from_millis(100)).await;
    // The session's own lookup took one node token.
    empty_the_budgets(&ingest, "127.0.0.1", 1).await;

    let mark = ingest.snap();
    let resumed = phone.handshake(Duration::from_secs(3)).await;
    let s = ingest.snap();
    eprintln!(
        "resume with the lookup budgets empty: resumed = {resumed}, rest-api answers = {:?}, \
         lookups_budget_dropped = {}",
        api.answers_for(id),
        s.lookups_budget_dropped
    );
    assert!(resumed);
    assert_eq!(s.sessions_resumed, 1, "{s:?}");
    assert_eq!(api.answers_for(id).len(), 2, "start and resume");
    assert_eq!(
        s.lookups_budget_dropped, mark.lookups_budget_dropped,
        "{s:?}"
    );
    ingest.stop().await;
}

/// A running session's re-checks run while its address's lookup budget and
/// the node's are empty (SWIRL-179: they go to rest-api from the session
/// task), so it sees the phone's renewal and runs past the expiry the
/// ingest first saw (8 s here).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn running_session_sees_its_renewal_with_the_lookup_budgets_empty() {
    let mock = MockServer::start().await;
    let api = MissLimitedApi::mount(&mock).await;
    let created = Instant::now();
    let (id, key) = api.insert(1792, OffsetDateTime::now_utc() + Duration::from_secs(8));
    let ingest = TestIngest::start("swirl179-renewal", &mock, |c| {
        tweak(c);
        c.recheck_interval = Duration::from_millis(300);
        c.lookup_limits = stuck_budget(4, 8);
    })
    .await;

    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone.handshake(Duration::from_secs(3)).await, "session up");
    empty_the_budgets(&ingest, "127.0.0.1", 1).await;
    let checks_before = api.answers_for(id).len();
    api.renew(id, in_a_day());

    // The phone keeps sending, to 3 s past the old expiry.
    let mut answered_after_old_expiry = 0;
    while created.elapsed() < Duration::from_secs(11) {
        phone.hello().await;
        let n = phone.recv_authentic(Duration::from_millis(100)).await;
        if created.elapsed() > Duration::from_secs(9) {
            answered_after_old_expiry += n;
        }
    }
    let s = ingest.snap();
    let rechecks: Vec<u16> = api.answers_for(id)[checks_before..]
        .iter()
        .map(|a| a.status)
        .collect();
    eprintln!(
        "running session with the lookup budgets empty: re-checks {rechecks:?}, {} answers after \
         the old expiry",
        answered_after_old_expiry
    );
    assert!(rechecks.len() >= 3, "{rechecks:?}");
    assert!(rechecks.iter().all(|&st| st == 200), "{rechecks:?}");
    assert_eq!(s.sessions_expired, 0, "{s:?}");
    assert!(answered_after_old_expiry > 0, "{s:?}");
    ingest.stop().await;
}

/// Lookups that find a session cost the address nothing (SWIRL-179): with
/// 9 of its 10 misses used up, twelve new sessions from one address (more
/// than the burst) all start, one after the other, as phones behind one
/// carrier NAT would.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn valid_sessions_from_one_address_never_use_up_its_misses() {
    let mock = MockServer::start().await;
    let api = MissLimitedApi::mount(&mock).await;
    let ingest = TestIngest::start("swirl179-valid", &mock, tweak).await;
    let mut unknown = UnknownIds::from(&["127.0.0.1"]).await;
    for _ in 0..SOURCE_MISSES - 1 {
        unknown.miss(&ingest, 0).await;
    }
    for n in 0..12u64 {
        let (id, key) = api.insert(1793 + n, in_a_day());
        let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
            .await
            .unwrap();
        assert!(
            phone.handshake(Duration::from_secs(3)).await,
            "session {n}: {:?}",
            ingest.snap()
        );
    }
    let s = ingest.snap();
    eprintln!(
        "one address: 9 misses, then 12 sessions started; lookups_budget_dropped = {}",
        s.lookups_budget_dropped
    );
    assert_eq!(s.sessions_started, 12, "{s:?}");
    assert_eq!(api.count(200), 12);
    // The one miss token left is still there.
    assert!(!unknown.probe(&ingest, 0).await, "{:?}", ingest.snap());
    assert!(unknown.probe(&ingest, 0).await, "now it is used up");
    ingest.stop().await;
}
