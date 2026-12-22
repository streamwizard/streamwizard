//! SWIRL-459: one plugin-token holder cannot fill the node-wide plugin
//! connection or known-id capacity.

use super::*;

const USER_A: &str = "4b1d7c2e-0000-4000-8000-00000000000a";
const USER_C: &str = "4b1d7c2e-0000-4000-8000-00000000000c";

/// One datagram with a bad tag for `id` (the dispatcher does no crypto):
/// enough for a lookup.
async fn junk(to: SocketAddr, id: SessionId) {
    Client::new(to, id, &secret(0xee)).await.probe().await;
}

/// Waits until `n` found sessions were answered: connected or refused.
async fn answered(ingest: &TestIngest, n: u64) {
    let stats = ingest.stats.clone();
    let done = wait_for(MARGIN, || {
        let s = stats.snapshot();
        s.plugin_sessions_looked_up + s.plugin_lookups_refused >= n
    })
    .await;
    assert!(done, "{:?}", ingest.snap());
}

/// Tenant A creates many sessions of one instance (each replacing the
/// last) and of several instances, one junk datagram per id; the node has
/// room for 4 connections. Tenant C is still looked up and served.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn one_tenant_cannot_fill_the_node() {
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    let ingest = ingest("plugin-lookup-tenant-caps", &mock, |c| {
        c.max_plugin_conns = 4;
        c.max_plugin_conns_per_user = 2;
        // A's junk connections must not end as unused before the
        // refusals are counted (slow machine).
        c.plugin_idle_timeout = Duration::from_secs(30);
    })
    .await;
    let to = ingest.plugin_addr.unwrap();
    let base = OffsetDateTime::now_utc();
    let in_an_hour = base + Duration::from_secs(3600);
    let mut n = 0;
    // Instance a1: six sessions, each newer than the last.
    for i in 0..6u64 {
        let id = plugin_id(0x4590 + i);
        let created = base + Duration::from_secs(i);
        api.insert_with(id, secret(0x40 + i as u8), &[K1], created, in_an_hour);
        api.set_owner(id, USER_A, "a1");
        junk(to, id).await;
        n += 1;
        answered(&ingest, n).await;
    }
    // Instances a2..a4: one session each.
    for i in 2..5u64 {
        let id = plugin_id(0x45a0 + i);
        api.insert(id, secret(0x50 + i as u8), &[K1]);
        api.set_owner(id, USER_A, &format!("a{i}"));
        junk(to, id).await;
        n += 1;
        answered(&ingest, n).await;
    }
    let snap = ingest.snap();
    assert_eq!(snap.plugin_sessions_looked_up, 7, "{snap:?}");
    // Two of a4 and a3: the per-user cap.
    assert_eq!(snap.plugin_lookups_refused, 2, "{snap:?}");
    let stats = ingest.stats.clone();
    assert!(
        wait_for(MARGIN, || stats.snapshot().plugin_conns_ended_revoked == 5).await,
        "the five replaced sessions of a1 end at once: {:?}",
        ingest.snap()
    );

    // Tenant C: looked up and served.
    let (pc, sc) = (plugin_id(0x45c0), secret(0x5c));
    api.insert(pc, sc, &[K1]);
    api.set_owner(pc, USER_C, "c1");
    let mut c = Client::new(to, pc, &sc).await;
    assert!(c.answered_within(Duration::from_secs(5)).await, "C served");
    let fs = c.apply(&set(1, &[(0, K1)])).await;
    assert_eq!(fs.version, 1);
    ingest.stop().await;
}

/// A newer session of an instance ends the connection of the older one
/// at once; a session older than the connected one is refused for good.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn newer_session_replaces_and_older_is_refused() {
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    let ingest = ingest("plugin-lookup-supersede", &mock, |_| {}).await;
    let to = ingest.plugin_addr.unwrap();
    let base = OffsetDateTime::now_utc();
    let in_an_hour = base + Duration::from_secs(3600);
    let ids = [0x45d0, 0x45d1, 0x45d2].map(plugin_id);
    for (i, id) in ids.iter().enumerate() {
        let created = base + Duration::from_secs(10 * i as u64);
        api.insert_with(*id, secret(0x60 + i as u8), &[K1], created, in_an_hour);
        api.set_owner(*id, USER_A, "a1");
    }
    let [s0, s1, s2] = ids;
    let mut c1 = Client::new(to, s1, &secret(0x61)).await;
    assert!(c1.answered_within(Duration::from_secs(5)).await);

    // The newer s2: s1 ends at once (well before any re-check of it).
    let mut c2 = Client::new(to, s2, &secret(0x62)).await;
    assert!(c2.answered_within(Duration::from_secs(5)).await);
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_millis(500), || stats
            .snapshot()
            .plugin_conns_ended_revoked
            == 1)
        .await,
        "{:?}",
        ingest.snap()
    );
    assert!(
        !c1.answered_within(Duration::from_secs(1)).await,
        "s1 ended"
    );

    // The older s0: refused and spent, never looked up again.
    let mut c0 = Client::new(to, s0, &secret(0x60)).await;
    c0.heartbeat = Some(Duration::from_millis(200));
    c0.pump(TTL + Duration::from_secs(1)).await;
    assert!(c0.seen.probe_replies.is_empty());
    assert_eq!(api.requests(s0), 1, "refused for good");
    assert!(c2.answered_within(Duration::from_secs(2)).await, "s2 kept");
    let snap = ingest.snap();
    assert_eq!(snap.plugin_lookups_refused, 1, "{snap:?}");
    assert!(snap.plugin_keys_spent_dropped >= 1, "{snap:?}");
    ingest.stop().await;
}

/// An idle connection (it had authentic packets) is re-checked slowly; a
/// 404 there ends it. A re-check that finds it does not serve it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn idle_connection_ends_at_the_slow_recheck() {
    const SLOW: Duration = Duration::from_secs(2);
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    let ingest = ingest("plugin-lookup-idle-recheck", &mock, |c| {
        c.plugin_idle_recheck_interval = SLOW;
    })
    .await;
    let (pid, ps) = (plugin_id(0x45e0), secret(0x70));
    api.insert(pid, ps, &[K1]);
    let mut client = Client::new(ingest.plugin_addr.unwrap(), pid, &ps).await;
    assert!(client.answered_within(Duration::from_secs(5)).await);
    let cs = ingest.plugin.as_ref().unwrap().conn_stats(pid).unwrap();
    client.heartbeat = None;
    assert!(wait_for(IDLE + MARGIN, || cs.snapshot().idle_resets == 1).await);
    let stats = ingest.stats.clone();
    let r0 = api.requests(pid);
    assert!(
        wait_for(SLOW + MARGIN, || api.requests(pid) > r0).await,
        "re-checked while idle"
    );
    // Its OK answer applied (none in flight on the one connection) before
    // the client returns: one applied after the return would serve it.
    assert!(
        wait_for(MARGIN, || {
            let s = stats.snapshot();
            s.plugin_rechecks_answered == s.plugin_rechecks
        })
        .await,
        "idle re-check answered"
    );
    assert_eq!(stats.snapshot().plugin_conns_ended, 0);
    // That re-check found it but does not serve it: back with rest-api
    // down, the return re-check fails and nothing is answered.
    api.set_answer(pid, Answer::Fail);
    let back = Instant::now();
    client.heartbeat = Some(Duration::from_millis(300));
    client.pump(Duration::from_secs(1)).await;
    assert_eq!(
        client.replies_after(back),
        0,
        "not served by an idle re-check"
    );
    assert!(cs.snapshot().unserved >= 1, "{:?}", cs.snapshot());
    // Still unserved (idle); the next slow re-check gets the 404.
    client.heartbeat = None;
    api.set_answer(pid, Answer::NotFound);
    assert!(
        wait_for(SLOW + MARGIN, || stats
            .snapshot()
            .plugin_conns_ended_revoked
            == 1)
        .await,
        "{:?}",
        ingest.snap()
    );
    ingest.stop().await;
}

/// A user with `max_spent_per_user` spent ids gets no connection; another
/// user still does.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn per_user_spent_cap_refuses() {
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    // Without the per-user cap A could fill the node's known ids and C
    // would get no lookup ("too many known plugin session ids").
    let ingest = ingest("plugin-lookup-spent-cap", &mock, |c| {
        c.max_known_sessions = 4;
        c.max_spent_per_user = 2;
    })
    .await;
    let to = ingest.plugin_addr.unwrap();
    let now = OffsetDateTime::now_utc();
    // Sessions created before the start: refused and spent, for A, until
    // A's share (2) is full; then refused without being spent.
    for i in 0..2u64 {
        let id = plugin_id(0x45f0 + i);
        let before = now - Duration::from_secs(7200);
        api.insert_with(
            id,
            secret(0x80),
            &[K1],
            before,
            now + Duration::from_secs(3600),
        );
        api.set_owner(id, USER_A, &format!("a{i}"));
        junk(to, id).await;
        answered_or_spent(&ingest, i + 1).await;
    }
    // A third, valid one of A: refused at the spent cap.
    let (pa, sa) = (plugin_id(0x45f8), secret(0x88));
    api.insert(pa, sa, &[K1]);
    api.set_owner(pa, USER_A, "a9");
    let mut ca = Client::new(to, pa, &sa).await;
    assert!(!ca.answered_within(Duration::from_secs(1)).await);
    // More old sessions of A: refused at the cap, not spent.
    for i in 2..4u64 {
        let id = plugin_id(0x45f0 + i);
        let before = now - Duration::from_secs(7200);
        api.insert_with(
            id,
            secret(0x80),
            &[K1],
            before,
            now + Duration::from_secs(3600),
        );
        api.set_owner(id, USER_A, &format!("a{i}"));
        junk(to, id).await;
        let stats = ingest.stats.clone();
        assert!(wait_for(MARGIN, || stats.snapshot().plugin_lookups_refused >= i).await);
    }
    let snap = ingest.snap();
    assert_eq!(snap.plugin_sessions_before_start, 2, "{snap:?}");
    assert_eq!(snap.plugin_lookups_refused, 3, "{snap:?}");
    assert_eq!(snap.plugin_sessions_looked_up, 0, "{snap:?}");
    // C is served.
    let (pc, sc) = (plugin_id(0x45fc), secret(0x8c));
    api.insert(pc, sc, &[K1]);
    api.set_owner(pc, USER_C, "c1");
    let mut cc = Client::new(to, pc, &sc).await;
    assert!(cc.answered_within(Duration::from_secs(5)).await);
    ingest.stop().await;
}

async fn answered_or_spent(ingest: &TestIngest, n: u64) {
    let stats = ingest.stats.clone();
    assert!(
        wait_for(MARGIN, || stats.snapshot().plugin_sessions_before_start
            >= n)
        .await,
        "{:?}",
        ingest.snap()
    );
}

/// Back from idle and served again, the connection is re-checked at
/// `plugin_recheck_interval` again (not the slow idle interval, 300 s
/// here): a revocation ends it within a re-check.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn back_from_idle_is_rechecked_at_the_fast_interval() {
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    let ingest = ingest("plugin-lookup-back-recheck", &mock, |_| {}).await;
    let (pid, ps) = (plugin_id(0x45e8), secret(0x78));
    api.insert(pid, ps, &[K1]);
    let mut client = Client::new(ingest.plugin_addr.unwrap(), pid, &ps).await;
    assert!(client.answered_within(Duration::from_secs(5)).await);
    let cs = ingest.plugin.as_ref().unwrap().conn_stats(pid).unwrap();
    client.heartbeat = None;
    assert!(wait_for(IDLE + MARGIN, || cs.snapshot().idle_resets == 1).await);
    client.heartbeat = Some(Duration::from_millis(300));
    assert!(
        client.answered_within(Duration::from_secs(5)).await,
        "served again"
    );
    api.set_answer(pid, Answer::NotFound);
    let revoked = Instant::now();
    let stats = ingest.stats.clone();
    client
        .pump_until(revoked + RECHECK + MARGIN, |_| {
            stats.snapshot().plugin_conns_ended_revoked == 1
        })
        .await;
    let snap = ingest.snap();
    assert_eq!(snap.plugin_conns_ended_revoked, 1, "{snap:?}");
    ingest.stop().await;
}
