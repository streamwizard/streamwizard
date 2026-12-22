use super::*;

/// The session's key 1 is rotated to key 2 while
/// it streams. Within three re-check intervals the key-1 SRT caller is
/// closed, new key-1 callers are refused and the plugin's key-1 slot is
/// offline with no more frames; key 2 routes at once for both. Then
/// rest-api fails for a few re-checks: routing stays as it is.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn rotating_an_output_key_reroutes_srt_and_plugin_within_the_bound() {
    let Setup {
        ingest,
        lookup,
        mut client,
        phone,
        srt_addr,
        _mock,
    } = setup("recheck-keys-rotate", 1, &[K1]).await;
    let stats = ingest.stats.clone();

    // Live on key 1: the SRT caller and the plugin's slot 0 get media; slot
    // 1 (key 2) is offline.
    let on_k1 = Caller::start(srt_addr, K1, Duration::from_secs(10));
    let start = Instant::now();
    assert!(
        client
            .pump_until(start + Duration::from_secs(10), |c| {
                on_k1.messages() > 0
                    && c.state(0) == Some(SlotState::Live)
                    && c.new_data(0, start) > 0
            })
            .await,
        "key 1 live on SRT and plugin"
    );
    assert_eq!(client.state(1), Some(SlotState::Offline));
    assert_eq!(client.new_data(1, start), 0);
    assert_eq!(stats.snapshot().output_key_changes, 0);

    // Rotate: rest-api answers key 2 from now on.
    let rotated = Instant::now();
    lookup.set_keys(&[K2]);
    assert!(
        client
            .pump_until(rotated + BOUND, |c| {
                on_k1.closed()
                    && c.state(0) == Some(SlotState::Offline)
                    && c.state(1) == Some(SlotState::Live)
            })
            .await,
        "key 1 stops and key 2 starts routing within the bound"
    );
    let took = rotated.elapsed();
    eprintln!("rotation applied after {took:?}");
    assert_eq!(stats.snapshot().output_key_changes, 1);
    assert_eq!(reject_code(srt_addr, K1).await, Some(1404), "key 1 refused");
    let offline_at = client
        .state_since(0, SlotState::Offline, rotated)
        .expect("slot 0 went offline");

    // Key 2: a new SRT caller and the plugin's slot 1 get media.
    let on_k2 = Caller::start(srt_addr, K2, Duration::from_secs(2));
    assert!(
        client
            .pump_until(Instant::now() + Duration::from_secs(5), |c| {
                on_k2.messages() > 0 && c.new_data(1, rotated) > 0
            })
            .await,
        "key 2 gets media on SRT and plugin"
    );
    // Slot 0 got nothing new since it went offline (frames already queued
    // for it may arrive just after the state).
    client.pump(Duration::from_millis(500)).await;
    let late = offline_at + Duration::from_millis(300);
    assert_eq!(client.new_data(0, late), 0, "no more media on slot 0");
    assert_eq!(client.state(0), Some(SlotState::Offline));

    // rest-api fails: the session keeps its keys and its routing.
    let failures = stats.snapshot().recheck_failures;
    let lookups = lookup.lookups();
    lookup.set_fail(true);
    let failing = Instant::now();
    assert!(
        client
            .pump_until(failing + 4 * RECHECK, |_| {
                stats.snapshot().recheck_failures >= failures + 2
            })
            .await,
        "failed re-checks are counted"
    );
    assert!(lookup.lookups() >= lookups + 2);
    let k2_messages = on_k2.messages();
    let mark = Instant::now();
    assert!(
        client
            .pump_until(mark + Duration::from_secs(2), |c| {
                on_k2.messages() > k2_messages && c.new_data(1, mark) > 0
            })
            .await,
        "key 2 keeps its media while rest-api fails"
    );
    assert!(!on_k2.closed());
    assert_eq!(client.state(0), Some(SlotState::Offline));
    assert_eq!(client.state(1), Some(SlotState::Live));
    assert_eq!(reject_code(srt_addr, K1).await, Some(1404));
    lookup.set_fail(false);

    let s = stats.snapshot();
    assert_eq!(s.output_key_changes, 1, "{s:?}");
    assert_eq!(s.sessions_started, 1, "{s:?}");
    assert_eq!(s.sessions_revoked + s.sessions_expired, 0, "{s:?}");
    assert!(s.rechecks >= 4, "{s:?}");
    phone.abort();
    on_k2.stop();
    ingest.stop().await;
}

/// A session that starts without output keys gets an SRT output and a
/// plugin feed at the re-check that gives it a key, and loses them at the
/// one that takes it away; the session itself keeps running.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn keys_given_to_a_session_without_keys_and_taken_away() {
    let Setup {
        ingest,
        lookup,
        mut client,
        phone,
        srt_addr,
        _mock,
    } = setup("recheck-keys-from-empty", 2, &[]).await;
    let stats = ingest.stats.clone();

    // Streaming, but no key routes to it.
    let start = Instant::now();
    assert!(
        client
            .pump_until(start + Duration::from_secs(10), |_| {
                stats.snapshot().frames_released > 60
            })
            .await,
        "the session streams"
    );
    assert_eq!(reject_code(srt_addr, K1).await, Some(1404));
    assert_eq!(client.state(0), Some(SlotState::Offline));
    assert_eq!(client.new_data(0, start), 0);

    // A re-check gives it key 1.
    let given = Instant::now();
    lookup.set_keys(&[K1]);
    let on_k1 = Caller::start(srt_addr, K1, BOUND);
    assert!(
        client
            .pump_until(given + BOUND + Duration::from_secs(2), |c| {
                on_k1.messages() > 0
                    && c.state(0) == Some(SlotState::Live)
                    && c.new_data(0, given) > 0
            })
            .await,
        "key 1 routes to the session on SRT and plugin"
    );
    assert_eq!(stats.snapshot().output_key_changes, 1);

    // A re-check takes it away again.
    let taken = Instant::now();
    lookup.set_keys(&[]);
    assert!(
        client
            .pump_until(taken + BOUND, |c| {
                on_k1.closed() && c.state(0) == Some(SlotState::Offline)
            })
            .await,
        "key 1 stops routing within the bound"
    );
    assert_eq!(reject_code(srt_addr, K1).await, Some(1404));
    let released = stats.snapshot().frames_released;
    assert!(
        client
            .pump_until(Instant::now() + Duration::from_secs(2), |_| {
                stats.snapshot().frames_released > released + 15
            })
            .await,
        "the session goes on without keys"
    );
    let s = stats.snapshot();
    assert_eq!(s.output_key_changes, 2, "{s:?}");
    assert_eq!(s.sessions_started, 1, "{s:?}");
    assert_eq!(
        s.sessions_revoked + s.sessions_expired + s.sessions_idle,
        0,
        "{s:?}"
    );
    assert_eq!(s.recheck_failures, 0, "{s:?}");
    phone.abort();
    ingest.stop().await;
}
