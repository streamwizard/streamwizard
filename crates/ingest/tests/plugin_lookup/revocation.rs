use super::*;

/// Cases 1, 2, 4: a looked-up session is served and gets the phone's media;
/// revoked (404 at a re-check), it ends within one re-check interval, its
/// probes get no answer and cause no lookup, also when rest-api serves it
/// again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn looked_up_session_is_served_then_revoked_for_good() {
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    let (pid, ps) = (plugin_id(1), secret(0xa1));
    api.insert(pid, ps, &[K1]);
    let ingest = ingest("plugin-lookup-revoke", &mock, |_| {}).await;
    let mut client = Client::new(ingest.plugin_addr.unwrap(), pid, &ps).await;
    let state = client.apply(&set(1, &[(0, K1), (1, K2)])).await;
    assert_eq!(
        states(&state),
        [(0, SlotState::Offline), (1, SlotState::UnknownKey)]
    );
    let snap = ingest.snap();
    assert_eq!(
        (snap.plugin_lookups, snap.plugin_sessions_looked_up),
        (1, 1)
    );

    let phone = phone(&mock, &ingest, 1, &[K1, K2], 3).await;
    let t0 = Instant::now();
    assert!(
        client
            .pump_until(t0 + Duration::from_secs(15), |s| s
                .data
                .iter()
                .filter(|d| d.1 == 0)
                .count()
                > 60)
            .await,
        "media of the phone session on slot 0"
    );
    assert!(
        client
            .seen
            .feed_states
            .iter()
            .any(|(_, s)| states(s) == [(0, SlotState::Live), (1, SlotState::UnknownKey)])
    );
    assert_eq!(client.data_for(1, t0 - Duration::from_secs(60)), 0);
    assert!(
        ingest.snap().plugin_rechecks >= 1,
        "re-checked while served"
    );

    // Revoked.
    api.set_answer(pid, Answer::NotFound);
    let revoked = Instant::now();
    let stats = ingest.stats.clone();
    client
        .pump_until(revoked + RECHECK + MARGIN, |_| {
            stats.snapshot().plugin_conns_ended_revoked == 1
        })
        .await;
    let ended_after = revoked.elapsed();
    let snap = ingest.snap();
    assert_eq!(snap.plugin_conns_ended_revoked, 1, "{snap:?}");
    assert!(ended_after < RECHECK + MARGIN, "{ended_after:?}");
    assert!(
        ingest.plugin.as_ref().unwrap().conn_stats(pid).is_none(),
        "the hub forgot it"
    );
    let ended = Instant::now();
    let requests = api.requests(pid);
    client.pump(TTL + Duration::from_secs(1)).await;
    // Anything in flight at the end is in by 200 ms.
    assert_eq!(
        client.replies_after(ended + Duration::from_millis(200)),
        0,
        "no answer after the end"
    );
    assert_eq!(api.requests(pid), requests, "no lookup of a spent id");
    assert!(ingest.snap().plugin_keys_spent_dropped > 0);

    // Case 4: rest-api serves it again; it is never derived again.
    api.set_answer(pid, Answer::Ok);
    let again = Instant::now();
    client.pump(TTL + Duration::from_secs(1)).await;
    assert_eq!(client.replies_after(again), 0);
    assert_eq!(api.requests(pid), requests);
    let snap = ingest.snap();
    assert_eq!(snap.plugin_sessions_looked_up, 1, "{snap:?}");
    assert_eq!(snap.plugin_conns_ended, 1);
    drop(phone);
    ingest.stop().await;
}

/// Case 3: created before the process start: refused, no answer, counted,
/// never looked up again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn session_created_before_the_start_is_refused_for_good() {
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    let (pid, ps) = (plugin_id(3), secret(0xa3));
    // The ingest stands for a node up for an hour.
    let now = OffsetDateTime::now_utc();
    api.insert_with(
        pid,
        ps,
        &[K1],
        now - Duration::from_secs(7200),
        now + Duration::from_secs(3600),
    );
    let ingest = ingest("plugin-lookup-before-start", &mock, |_| {}).await;
    let mut client = Client::new(ingest.plugin_addr.unwrap(), pid, &ps).await;
    client.pump(2 * TTL + Duration::from_secs(1)).await;
    assert!(client.seen.probe_replies.is_empty());
    assert!(client.seen.feed_states.is_empty());
    let snap = ingest.snap();
    assert_eq!(snap.plugin_sessions_before_start, 1, "{snap:?}");
    assert_eq!(snap.plugin_sessions_looked_up, 0);
    assert_eq!(api.requests(pid), 1, "never looked up again");
    assert!(snap.plugin_keys_spent_dropped > 3, "{snap:?}");
    assert!(ingest.plugin.as_ref().unwrap().conn_stats(pid).is_none());
    ingest.stop().await;
}

/// Case 5: a re-check's account keys apply in place: slot 0's key leaves
/// (unknown key, its media stops), slot 1's comes in (live, media from a
/// keyframe), and back again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn changed_account_keys_apply_at_a_recheck() {
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    let (pid, ps) = (plugin_id(5), secret(0xa5));
    api.insert(pid, ps, &[K1]);
    let ingest = ingest("plugin-lookup-keys", &mock, |_| {}).await;
    let mut client = Client::new(ingest.plugin_addr.unwrap(), pid, &ps).await;
    client.apply(&set(1, &[(0, K1), (1, K2)])).await;
    let phone = phone(&mock, &ingest, 5, &[K1, K2], 4).await;
    let t0 = Instant::now();
    assert!(
        client
            .pump_until(t0 + Duration::from_secs(15), |s| s
                .data
                .iter()
                .filter(|d| d.1 == 0)
                .count()
                > 30)
            .await,
        "media on slot 0"
    );

    api.set_keys(pid, &[K2]);
    let swapped = |s: &Seen| {
        s.feed_states
            .last()
            .is_some_and(|(_, f)| states(f) == [(0, SlotState::UnknownKey), (1, SlotState::Live)])
    };
    assert!(
        client
            .pump_until(Instant::now() + RECHECK + MARGIN, swapped)
            .await,
        "FEED_STATE after the key change"
    );
    let changed_at = client.seen.feed_states.last().unwrap().0;
    let max_seq_before = client
        .seen
        .data
        .iter()
        .filter(|d| d.0 <= changed_at)
        .map(|d| d.2)
        .max()
        .unwrap();
    assert!(
        client
            .pump_until(Instant::now() + Duration::from_secs(8), |s| s
                .data
                .iter()
                .filter(|d| d.1 == 1 && d.0 > changed_at)
                .count()
                > 30)
            .await,
        "media on slot 1 after its key came in"
    );
    assert!(
        !client
            .seen
            .data
            .iter()
            .any(|d| d.1 == 0 && d.2 > max_seq_before),
        "no new media on slot 0 after its key left"
    );
    assert!(ingest.snap().plugin_output_keys_changed >= 1);

    // And back.
    api.set_keys(pid, &[K1]);
    let back = |s: &Seen| {
        s.feed_states
            .last()
            .is_some_and(|(_, f)| states(f) == [(0, SlotState::Live), (1, SlotState::UnknownKey)])
    };
    assert!(
        client
            .pump_until(Instant::now() + RECHECK + MARGIN, back)
            .await
    );
    let back_at = client.seen.feed_states.last().unwrap().0;
    assert!(
        client
            .pump_until(Instant::now() + Duration::from_secs(8), |s| s
                .data
                .iter()
                .filter(|d| d.1 == 0 && d.0 > back_at)
                .count()
                > 30)
            .await,
        "media on slot 0 again"
    );
    let snap = ingest.snap();
    assert_eq!(snap.plugin_output_keys_changed, 2, "{snap:?}");
    assert_eq!(snap.plugin_conns_ended, 0);
    drop(phone);
    ingest.stop().await;
}

/// Case 6: rest-api down at re-checks keeps the connection and its media
/// (fail open); the failures are counted.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn failed_rechecks_keep_the_connection() {
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    let (pid, ps) = (plugin_id(6), secret(0xa6));
    api.insert(pid, ps, &[K1]);
    let ingest = ingest("plugin-lookup-fail-open", &mock, |_| {}).await;
    let mut client = Client::new(ingest.plugin_addr.unwrap(), pid, &ps).await;
    client.apply(&set(1, &[(0, K1)])).await;
    let phone = phone(&mock, &ingest, 6, &[K1], 3).await;
    assert!(
        client
            .pump_until(Instant::now() + Duration::from_secs(15), |s| s.data.len()
                > 30)
            .await
    );
    api.set_answer(pid, Answer::Fail);
    let down = Instant::now();
    let stats = ingest.stats.clone();
    assert!(
        client
            .pump_until(down + 3 * RECHECK + MARGIN, |_| stats
                .snapshot()
                .plugin_recheck_failures
                >= 3)
            .await,
        "failed re-checks counted"
    );
    // A 404 without rest-api's `revoked` is a failed re-check too.
    api.set_answer(pid, Answer::PlainNotFound);
    let failed = ingest.snap().plugin_recheck_failures;
    client
        .pump_until(Instant::now() + 3 * RECHECK + MARGIN, |_| {
            stats.snapshot().plugin_recheck_failures >= failed + 2
        })
        .await;
    assert!(client.data_for(0, down + RECHECK) > 30, "media went on");
    assert!(client.replies_after(down + RECHECK) > 1, "probes answered");
    let snap = ingest.snap();
    assert_eq!(snap.plugin_conns_ended, 0, "{snap:?}");
    assert!(snap.plugin_recheck_failures >= failed + 2, "{snap:?}");
    drop(phone);
    ingest.stop().await;
}

/// Case 7 and case 4 for an expiry: not renewed, the connection ends at
/// `expires_at` and is never derived again; renewed, it runs on across the
/// old expiry without a gap.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn expiry_ends_unless_renewed() {
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    let ingest = ingest("plugin-lookup-expiry", &mock, |_| {}).await;
    let now = OffsetDateTime::now_utc();
    let (a, sa) = (plugin_id(0x71), secret(0xb1));
    let (b, sb) = (plugin_id(0x72), secret(0xb2));
    let lifetime = Duration::from_secs(4);
    api.insert_with(a, sa, &[K1], now, now + lifetime);
    api.insert_with(b, sb, &[K1], now, now + lifetime);
    let mut ca = Client::new(ingest.plugin_addr.unwrap(), a, &sa).await;
    let mut cb = Client::new(ingest.plugin_addr.unwrap(), b, &sb).await;
    assert!(ca.answered_within(Duration::from_secs(5)).await);
    assert!(cb.answered_within(Duration::from_secs(5)).await);
    let old_expiry = Instant::now() + lifetime;
    // b is renewed in place (the plugin does it 1 h before the end).
    api.set_expires(b, OffsetDateTime::now_utc() + Duration::from_secs(3600));

    let stats = ingest.stats.clone();
    let until = old_expiry + MARGIN;
    loop {
        ca.pump(Duration::from_millis(50)).await;
        cb.pump(Duration::from_millis(50)).await;
        if stats.snapshot().plugin_conns_ended_expired == 1 || Instant::now() >= until {
            break;
        }
    }
    let snap = ingest.snap();
    assert_eq!(snap.plugin_conns_ended_expired, 1, "{snap:?}");
    assert!(
        ingest.plugin.as_ref().unwrap().conn_stats(a).is_none(),
        "a ended"
    );
    assert!(ingest.plugin.as_ref().unwrap().conn_stats(b).is_some());
    // b keeps being answered across the old expiry, without a gap.
    let end = old_expiry + Duration::from_secs(2);
    while Instant::now() < end {
        cb.pump(Duration::from_millis(100)).await;
    }
    let replies: Vec<Instant> = cb
        .seen
        .probe_replies
        .iter()
        .copied()
        .filter(|t| *t > old_expiry - Duration::from_secs(2))
        .collect();
    assert!(replies.len() >= 4, "{} replies", replies.len());
    let gap = replies.windows(2).map(|w| w[1] - w[0]).max().unwrap();
    assert!(gap < Duration::from_millis(1500), "gap {gap:?}");
    // a: rest-api serves it again with a later expiry; spent all the same.
    api.set_expires(a, OffsetDateTime::now_utc() + Duration::from_secs(3600));
    let requests = api.requests(a);
    let again = Instant::now();
    ca.pump(TTL + Duration::from_secs(1)).await;
    assert_eq!(ca.replies_after(again), 0);
    assert_eq!(api.requests(a), requests);
    let snap = ingest.snap();
    assert_eq!(snap.plugin_sessions_looked_up, 2, "{snap:?}");
    assert_eq!(snap.plugin_conns_ended, 1);
    ingest.stop().await;
}
