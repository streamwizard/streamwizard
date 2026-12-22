use super::*;

/// SWIRL-327: `FEED_STATE`'s outage states (4..=6, SWIRL-40) go only to a
/// plugin whose session lookup states a build that has them. One phone
/// with an outage of 5 s; four plugins on its key. The plugin of build
/// 0.1.0 sees `Degraded`, `Down` and `Recovering`; one of 0.0.1, one
/// without `client_build` and one with null see only `Live` (what plugins
/// saw before SWIRL-40).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn outage_states_only_for_plugins_that_know_them() {
    use SlotState::{Degraded, Down, Recovering};
    let mock = MockServer::start().await;
    let api = PluginApi::mount(&mock).await;
    let ingest = ingest("plugin-lookup-build-gate", &mock, |_| {}).await;
    let builds = [
        Some(serde_json::json!("0.0.1")),
        None,
        Some(serde_json::Value::Null),
        Some(serde_json::json!("0.1.0")),
    ];
    let mut clients = Vec::new();
    for (i, b) in builds.into_iter().enumerate() {
        let (pid, ps) = (plugin_id(30 + i as u64), secret(0xb0 + i as u8));
        api.insert(pid, ps, &[K1]);
        api.set_client_build(pid, b);
        let mut c = Client::new(ingest.plugin_addr.unwrap(), pid, &ps).await;
        c.apply(&set(1, &[(0, K1)])).await;
        clients.push(c);
    }

    let id = session_id(0x2220_0000 | 30);
    let key = secret(30);
    mock_session_keys(&mock, id, &key, in_a_day(), &[K1]).await;
    let mut c = phone_config(
        ingest.addr,
        id,
        key,
        fake_phone::repeat_av(&fixture_frames(), 30.0, 3),
    );
    c.speed = 1.0;
    c.tolerate_drops = true;
    c.outages = vec![(Duration::from_secs(2), Duration::from_secs(5))];
    let phone = tokio::spawn(fake_phone::run(c));

    let states_seen = |c: &Client| -> Vec<SlotState> {
        c.seen
            .feed_states
            .iter()
            .flat_map(|(_, f)| f.slots.iter().map(|s| s.state))
            .collect()
    };
    let new_saw_all = |c: &Client| {
        let s = states_seen(c);
        [Degraded, Down, Recovering].iter().all(|w| s.contains(w))
    };
    let end = Instant::now() + Duration::from_secs(25);
    while Instant::now() < end && !new_saw_all(&clients[3]) {
        for c in &mut clients {
            c.pump(Duration::from_millis(20)).await;
        }
    }
    // The old plugins get their FEED_STATE of the same change too.
    for _ in 0..10 {
        for c in &mut clients {
            c.pump(Duration::from_millis(20)).await;
        }
    }
    phone.abort();
    assert!(
        new_saw_all(&clients[3]),
        "0.1.0 plugin: {:?}",
        states_seen(&clients[3])
    );
    for (c, name) in clients.iter().zip(["0.0.1", "missing", "null"]) {
        let s = states_seen(c);
        assert!(s.contains(&SlotState::Live), "{name}: {s:?}");
        assert!(
            !s.iter().any(|x| matches!(x, Degraded | Down | Recovering)),
            "{name} plugin got an outage state: {s:?}"
        );
    }
}
