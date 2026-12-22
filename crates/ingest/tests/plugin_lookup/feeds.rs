use super::*;

/// The account's feed (SWIRL-228).
const F1: &str = "9a1f0c3e-0000-4000-8000-0000000000f1";
/// A feed of another account (its key is `K2`).
const F2: &str = "9a1f0c3e-0000-4000-8000-0000000000f2";

/// SWIRL-228: a slot subscribed by a feed id of the account gets that
/// feed's media and state; another account's feed id is an unknown key; a
/// raw output key still works; a feed removed at a re-check acts like a
/// removed key while the raw key keeps working.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn slots_subscribe_by_feed_id() {
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    let (pid, ps) = (plugin_id(8), secret(0xa8));
    api.insert(pid, ps, &[K1]);
    api.set_feeds(pid, &[(F1, K1)]);
    // Another account's session, with the feed F2 → K2.
    let (other, os) = (plugin_id(9), secret(0xa9));
    api.insert(other, os, &[K2]);
    api.set_feeds(other, &[(F2, K2)]);
    let ingest = ingest("plugin-lookup-feeds", &mock, |_| {}).await;
    let mut client = Client::new(ingest.plugin_addr.unwrap(), pid, &ps).await;
    let state = client.apply(&set(1, &[(0, F1), (1, F2), (2, K1)])).await;
    assert_eq!(
        states(&state),
        [
            (0, SlotState::Offline),
            (1, SlotState::UnknownKey),
            (2, SlotState::Offline)
        ]
    );

    let phone = phone(&mock, &ingest, 8, &[K1, K2], 4).await;
    let t0 = Instant::now();
    assert!(
        client
            .pump_until(t0 + Duration::from_secs(15), |s| {
                [0, 2]
                    .iter()
                    .all(|&f| s.data.iter().filter(|d| d.1 == f).count() > 30)
            })
            .await,
        "media on slots 0 (feed id) and 2 (raw key)"
    );
    assert!(client.seen.feed_states.iter().any(|(_, s)| states(s)
        == [
            (0, SlotState::Live),
            (1, SlotState::UnknownKey),
            (2, SlotState::Live)
        ]));
    assert_eq!(
        client.data_for(1, t0 - Duration::from_secs(60)),
        0,
        "no media for another account's feed"
    );

    // The feed is deleted; its key stays in the account.
    api.set_feeds(pid, &[]);
    let removed = |s: &Seen| {
        s.feed_states.last().is_some_and(|(_, f)| {
            states(f)
                == [
                    (0, SlotState::UnknownKey),
                    (1, SlotState::UnknownKey),
                    (2, SlotState::Live),
                ]
        })
    };
    assert!(
        client
            .pump_until(Instant::now() + RECHECK + MARGIN, removed)
            .await,
        "FEED_STATE after the feed was removed"
    );
    let removed_at = client.seen.feed_states.last().unwrap().0;
    let max_seq_before = client
        .seen
        .data
        .iter()
        .filter(|d| d.1 == 0 && d.0 <= removed_at)
        .map(|d| d.2)
        .max()
        .unwrap();
    assert!(
        client
            .pump_until(Instant::now() + Duration::from_secs(8), |s| s
                .data
                .iter()
                .filter(|d| d.1 == 2 && d.0 > removed_at)
                .count()
                > 30)
            .await,
        "media on slot 2 after the feed was removed"
    );
    assert!(
        !client
            .seen
            .data
            .iter()
            .any(|d| d.1 == 0 && d.2 > max_seq_before),
        "no new media on slot 0 after its feed was removed"
    );
    assert_eq!(ingest.snap().plugin_conns_ended, 0);
    drop(phone);
    ingest.stop().await;
}
