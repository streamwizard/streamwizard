use super::*;
use crate::token::Signer;

/// RFC 8032 test 1: a public throwaway key pair, never a real one.
const JWK: &str = r#"{"kty":"OKP","crv":"Ed25519","d":"nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A","x":"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo","kid":"k","svc":"obs-auto-switcher"}"#;
const U: &str = "00000000-0000-4000-8000-000000000001";

/// A dry-run runner whose rest-api is nowhere (reads fail at once).
fn runner() -> (Runner, mpsc::Sender<Msg>) {
    let (tx, rx) = mpsc::channel(1024);
    let signer = Arc::new(Signer::from_jwk(JWK).unwrap());
    let rest = Rest::new(
        "http://127.0.0.1:1/".parse().unwrap(),
        signer,
        true,
        Duration::from_secs(1),
    );
    let parts = CtxParts {
        clock: Clock::default(),
        rest,
        out: Arc::default(),
        health: Arc::default(),
        dry_run: true,
        give_up: Duration::from_secs(600),
        warning: WarningBudget::default(),
        hook: TestHook::None,
    };
    (Runner::new(parts, &tx, rx), tx)
}

fn config() -> UserConfig {
    let v = serde_json::json!({
        "user_id": U,
        "live_scenes": [{"uuid": "10000000-0000-4000-8000-000000000001", "name": "Live"}],
        "low_scene": null,
        "offline_scene": {"uuid": "10000000-0000-4000-8000-000000000004", "name": "BRB"},
        "settings": {"low_bitrate_kbps": 500, "min_fps": 10, "max_drop_pct": 5, "rtt_limit_ms": 0,
            "fallback_after_s": 1, "offline_grace_s": 0, "recover_after_s": 2,
            "startup_after_s": 1, "min_scene_time_s": 0, "flap_backoff_max": 1},
        "pinned_stream_key_id": null, "hold": null, "warning_source": null, "auto_stop_minutes": null,
    });
    crate::configs::parse(v).unwrap().1
}

fn sample() -> Msg {
    Msg::Feed {
        user: U.into(),
        input: Input::Sample(Box::new(switcher_core::Sample {
            session_id: "s1".into(),
            kbps: Some(2500.0),
            ..Default::default()
        })),
        at: None,
    }
}

#[tokio::test(start_paused = true)]
async fn a_disabled_user_who_keeps_streaming_is_dropped_after_15_minutes() {
    let (mut r, _tx) = runner();
    let all = |c: Option<UserConfig>| Msg::Configs {
        configs: c
            .map(|c| HashMap::from([(U.to_owned(), c)]))
            .unwrap_or_default(),
        bad: Vec::new(),
    };
    r.on_msg(all(Some(config())));
    r.on_msg(Msg::Config(U.into(), None));
    for _ in 0..14 {
        tokio::time::advance(Duration::from_secs(60)).await;
        r.on_msg(sample());
    }
    r.on_msg(all(None));
    assert!(r.slots.contains_key(U), "kept for 15 minutes");
    for _ in 0..2 {
        tokio::time::advance(Duration::from_secs(60)).await;
        r.on_msg(sample());
    }
    r.on_msg(all(None));
    assert!(
        !r.slots.contains_key(U),
        "dropped although it kept streaming"
    );
}

#[test]
fn node_events_are_ordered_by_their_own_clock_only() {
    let s = |n: &str| SceneRef {
        uuid: n.into(),
        name: n.into(),
    };
    let mut slot = Slot::default();
    let ev =
        |slot: &mut Slot, n: &str, at: i64| node_event(slot, Input::SceneChanged(s(n)), Some(at));
    assert_eq!(ev(&mut slot, "a", 1_000), Some(Input::SceneChanged(s("a"))));
    assert_eq!(ev(&mut slot, "a", 1_000), None, "a repeat");
    assert_eq!(ev(&mut slot, "b", 900), None, "older");
    // Our own read since the last event shows "a": an event naming "c" may
    // be late or new: read OBS.
    answer(
        &mut slot,
        Input::SceneRead {
            id: 1,
            result: Ok(s("a")),
        },
        false,
    );
    assert_eq!(ev(&mut slot, "c", 2_000), Some(Input::ReadObs));
    // The read that follows says "c". A repeat stays dropped; a newer event
    // naming another scene than that read is again ambiguous; after that,
    // events go on by their own order.
    answer(
        &mut slot,
        Input::SceneRead {
            id: 2,
            result: Ok(s("c")),
        },
        false,
    );
    assert_eq!(
        ev(&mut slot, "c", 2_000),
        None,
        "a repeat of the last event"
    );
    assert_eq!(ev(&mut slot, "d", 3_000), Some(Input::ReadObs));
    assert_eq!(ev(&mut slot, "g", 3_100), Some(Input::SceneChanged(s("g"))));
    // The node's clock steps back an hour: not blocked for good.
    assert_eq!(ev(&mut slot, "e", 3_100 - 3_600_000), Some(Input::ReadObs));
    assert_eq!(
        ev(&mut slot, "f", 3_100 - 3_590_000),
        Some(Input::SceneChanged(s("f")))
    );
    // A scene event from before "stopped" that comes after it is dropped.
    let stop = node_event(&mut slot, Input::ObsStopped, Some(4_000 - 3_590_000));
    assert_eq!(stop, Some(Input::ObsStopped));
    assert_eq!(ev(&mut slot, "f", 3_500 - 3_590_000), None);
}

/// Dry run answers reads with the engine's own scene, so an event after a
/// read must reach it as it is: the user's move would be lost otherwise.
#[test]
fn in_dry_run_a_scene_event_after_a_read_is_passed_on() {
    let s = |n: &str| SceneRef {
        uuid: n.into(),
        name: n.into(),
    };
    let mut slot = Slot::default();
    answer(
        &mut slot,
        Input::SceneRead {
            id: 1,
            result: Ok(s("live")),
        },
        true,
    );
    let moved = Input::SceneChanged(s("mine"));
    assert_eq!(node_event(&mut slot, moved.clone(), Some(1)), Some(moved));
}

const NODE: &str = "20000000-0000-4000-8000-000000000001";

fn sample_of(user: &str, node: &str) -> Msg {
    Msg::Feed {
        user: user.into(),
        input: Input::Sample(Box::new(switcher_core::Sample {
            session_id: format!("s-{user}"),
            kbps: Some(2500.0),
            node_id: Some(node.into()),
            ..Default::default()
        })),
        at: None,
    }
}

/// Feeds 10 good seconds, then `after` for 40 s; what the engine says then
/// at 20 s and at 40 s without a sample of its own.
async fn quiet_after_10s(after: impl Fn(&mut Runner)) -> [Option<switcher_core::Verdict>; 2] {
    let (mut r, _tx) = runner();
    r.on_msg(Msg::FeedUp);
    r.on_msg(Msg::Config(U.into(), Some(Box::new(config()))));
    let verdict = |r: &Runner| {
        let now = r.ctx.clock.now();
        r.slots[U].engine.as_ref().unwrap().status(now).verdict
    };
    let second = async |r: &mut Runner| {
        tokio::time::advance(Duration::from_secs(1)).await;
        r.due();
    };
    for _ in 0..10 {
        second(&mut r).await;
        r.on_msg(sample_of(U, NODE));
    }
    let mut seen = [None, None];
    for s in seen.iter_mut() {
        for _ in 0..20 {
            second(&mut r).await;
            after(&mut r);
        }
        *s = verdict(&r);
    }
    seen
}

#[tokio::test(start_paused = true)]
async fn a_quiet_stream_is_judged_by_what_its_node_still_sends() {
    use switcher_core::Verdict::{Blind, Gone};
    // Another user of the node, without a switcher, still has samples.
    let others = quiet_after_10s(|r| r.on_msg(sample_of("someone else", NODE))).await;
    assert_eq!(others, [Some(Gone), Some(Gone)]);
    // The whole node is quiet: its way here is gone, not this stream.
    assert_eq!(quiet_after_10s(|_| {}).await, [Some(Blind), Some(Blind)]);
    // What another node sends says nothing about this one.
    let elsewhere = quiet_after_10s(|r| r.on_msg(sample_of("someone else", "node-2"))).await;
    assert_eq!(elsewhere, [Some(Blind), Some(Blind)]);
}
