use super::*;
use protocol::{Role, SessionKeys, SlotState};

/// Phone budget 2 s (pending 3 s).
const BUDGET: Duration = Duration::from_secs(2);
const HOLD: Duration = Duration::from_millis(350);

fn dev(id: u64, keys: &[&str]) -> DevSession {
    DevSession {
        id: SessionId::new(id).unwrap(),
        keys: SessionKeys::derive(&[7; 32], id, Role::PluginServer),
        output_keys: keys.iter().map(|k| OutputKey::new(*k).unwrap()).collect(),
        latency_ms: None,
        client_build: crate::features::own_build(),
    }
}

fn frame(t: FrameType) -> Frame {
    Frame {
        pts_offset: 0,
        feed_id: 0,
        frame_seq: 0,
        capture_ts: 0,
        frame_type: t,
        priority: 0,
        data: vec![1],
    }
}

#[tokio::test]
async fn full_queue_drops_for_that_connection_only() {
    let (hub, mut setups) = PluginHub::new(vec![dev(1, &["out-1"]), dev(2, &["out-1"])], 2);
    let sub = [Subscription {
        slot: 0,
        key: OutputKey::new("out-1").unwrap(),
    }];
    hub.set_subscriptions(1, &sub);
    hub.set_subscriptions(2, &sub);
    let mut feed = hub
        .register_feed(SessionId::new(9).unwrap(), &["out-1".into()], BUDGET)
        .unwrap();
    let now = Instant::now();
    for _ in 0..5 {
        feed.on_frame(&frame(FrameType::Audio), now, now, None);
        // Connection 2 keeps up.
        while setups[1].media.try_recv().is_ok() {}
    }
    assert_eq!(setups[0].stats.snapshot().media_dropped, 3);
    assert!(setups[0].overflow.load(Ordering::Relaxed));
    assert_eq!(setups[1].stats.snapshot().media_dropped, 0);
    assert_eq!(hub.feed_state(1)[0].state, SlotState::Live);
    // Feed 1 is never forwarded.
    let mut other = frame(FrameType::Audio);
    other.feed_id = 1;
    feed.on_frame(&other, now, now, None);
    assert!(setups[1].media.try_recv().is_err());
    drop(feed);
    assert_eq!(hub.feed_state(1)[0].state, SlotState::Offline);
}

async fn notified_within(n: &Notify, ms: u64) -> bool {
    tokio::time::timeout(Duration::from_millis(ms), n.notified())
        .await
        .is_ok()
}

/// SWIRL-143: a re-check's keys. The same set changes nothing; a new
/// set cuts the removed key's slot (a gap, then no more frames), gives
/// the added key's slot the frames, and tells the connection.
#[tokio::test]
async fn set_keys_moves_slots_and_tells_the_connection() {
    let (hub, mut setups) = PluginHub::new(vec![dev(1, &["out-1", "out-2"])], 8);
    let sub = |slot, k: &str| Subscription {
        slot,
        key: OutputKey::new(k).unwrap(),
    };
    hub.set_subscriptions(1, &[sub(0, "out-1"), sub(1, "out-2")]);
    let mut feed = hub
        .register_feed(SessionId::new(9).unwrap(), &["out-1".into()], BUDGET)
        .unwrap();
    let s = &mut setups[0];
    let now = Instant::now();
    feed.on_frame(&frame(FrameType::VideoKey), now, now, None);
    assert!(matches!(
        s.media.try_recv(),
        Ok(MediaMsg::Frame { ref slots, .. }) if slots == &[0]
    ));
    assert!(notified_within(&s.state_changed, 100).await, "went live");

    let same = feed.set_keys(&["out-1".into(), "out-1".into(), "bad key".into()]);
    assert_eq!(same, FeedKeyChange::default());
    assert!(!notified_within(&s.state_changed, 20).await);
    assert!(s.media.try_recv().is_err());

    let change = feed.set_keys(&["out-2".into()]);
    assert_eq!(
        change,
        FeedKeyChange {
            added: 1,
            removed: 1,
            keyframe: true
        }
    );
    match s.media.try_recv() {
        Ok(MediaMsg::Gap { keys, slots }) => {
            assert_eq!(slots, [0]);
            assert!(keys.contains(&OutputKey::new("out-1").unwrap()));
            assert_eq!(keys.len(), 1);
        }
        _ => panic!("a gap for the cut slot"),
    }
    assert!(
        notified_within(&s.state_changed, 100).await,
        "state changed"
    );
    assert_eq!(
        hub.feed_state(1),
        [
            SlotStatus {
                slot: 0,
                state: SlotState::Offline
            },
            SlotStatus {
                slot: 1,
                state: SlotState::Live
            }
        ]
    );
    feed.on_frame(&frame(FrameType::Audio), now, now, None);
    match s.media.try_recv() {
        Ok(MediaMsg::Frame { keys, slots, .. }) => {
            assert_eq!(slots, [1]);
            assert!(!keys.contains(&OutputKey::new("out-1").unwrap()));
        }
        _ => panic!("a frame for the added key's slot"),
    }
    assert!(s.media.try_recv().is_err());
}

#[tokio::test]
async fn frames_carry_their_capture_time() {
    let (hub, mut setups) = PluginHub::new(vec![dev(1, &["out-1"])], 4);
    hub.set_subscriptions(
        1,
        &[Subscription {
            slot: 0,
            key: OutputKey::new("out-1").unwrap(),
        }],
    );
    let mut feed = hub
        .register_feed(SessionId::new(9).unwrap(), &["out-1".into()], BUDGET)
        .unwrap();
    let now = Instant::now();
    let captured = CaptureTime {
        at: now - Duration::from_millis(800),
        uncertainty: Duration::from_micros(150),
    };
    feed.on_frame(&frame(FrameType::Audio), now, now, Some(captured));
    match setups[0].media.try_recv() {
        Ok(MediaMsg::Frame {
            captured: got,
            frame,
            ..
        }) => {
            assert_eq!(got, Some(captured));
            assert_eq!(frame.capture_ts, 0);
        }
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn subscribing_to_a_live_feed_wants_a_keyframe() {
    let (hub, _setups) = PluginHub::new(vec![dev(1, &["out-1"])], 4);
    let mut feed = hub
        .register_feed(
            SessionId::new(9).unwrap(),
            &["out-1".into(), "bad key".into()],
            BUDGET,
        )
        .unwrap();
    let wanted = feed.keyframe_wanted();
    let now = Instant::now();
    feed.on_frame(&frame(FrameType::Audio), now, now, None);
    hub.set_subscriptions(
        1,
        &[Subscription {
            slot: 3,
            key: OutputKey::new("out-1").unwrap(),
        }],
    );
    tokio::time::timeout(std::time::Duration::from_secs(1), wanted.notified())
        .await
        .expect("keyframe request");
    // A join on its key (SWIRL-144), taken once.
    assert_eq!(
        feed.take_keyframe_wishes(),
        KeyframeWishes {
            joins: vec![OutputKey::new("out-1").unwrap()],
            repair: false
        }
    );
    assert_eq!(feed.take_keyframe_wishes(), KeyframeWishes::default());
    assert!(
        hub.register_feed(SessionId::new(10).unwrap(), &["bad key".into()], BUDGET)
            .is_none()
    );
}

#[tokio::test]
async fn a_plugin_keyframe_request_reaches_the_live_feed() {
    let (hub, _setups) = PluginHub::new(vec![dev(1, &["out-1"])], 4);
    let mut feed = hub
        .register_feed(SessionId::new(9).unwrap(), &["out-1".into()], BUDGET)
        .unwrap();
    let wanted = feed.keyframe_wanted();
    let sub = |slot| Subscription {
        slot,
        key: OutputKey::new("out-1").unwrap(),
    };
    // Subscribed before the feed is live: no join request.
    hub.set_subscriptions(1, &[sub(2), sub(4)]);
    let now = Instant::now();
    assert_eq!(
        hub.request_keyframes(1, &[2], now, HOLD),
        (0, 0),
        "not live yet"
    );
    feed.on_frame(&frame(FrameType::Audio), now, now, None);
    assert_eq!(
        hub.request_keyframes(1, &[7], now, HOLD),
        (0, 0),
        "not subscribed"
    );
    assert_eq!(
        hub.request_keyframes(1, &[2, 4], now, HOLD),
        (1, 0),
        "one feed"
    );
    tokio::time::timeout(Duration::from_secs(1), wanted.notified())
        .await
        .expect("keyframe request");
    // A repair, no join (subscribed before the feed was live).
    assert_eq!(
        feed.take_keyframe_wishes(),
        KeyframeWishes {
            joins: Vec::new(),
            repair: true
        }
    );
    // Pending: the repeat does not wake the session.
    let t = now + Duration::from_secs(1);
    assert_eq!(hub.request_keyframes(1, &[2], t, HOLD), (0, 1));
    assert!(
        tokio::time::timeout(Duration::from_millis(50), wanted.notified())
            .await
            .is_err()
    );
    // The keyframe is released to plugins; after the hold a request is
    // new again (the plugin lost it).
    let released = now + Duration::from_millis(1100);
    feed.on_frame(&frame(FrameType::VideoKey), released, released, None);
    assert_eq!(
        hub.request_keyframes(1, &[2], released + Duration::from_millis(300), HOLD),
        (0, 1)
    );
    assert_eq!(
        hub.request_keyframes(1, &[2], released + HOLD, HOLD),
        (1, 0)
    );
    drop(feed);
    assert_eq!(
        hub.request_keyframes(1, &[2], released + HOLD, HOLD),
        (0, 0),
        "session ended"
    );
}

/// SWIRL-394: after the budget grows, a repeat within the new timeout is
/// still deduped; after it shrinks, the old timeout is back. A request
/// already pending keeps its deadline.
#[tokio::test]
async fn keyframe_pending_follows_the_budget() {
    let (hub, _setups) = PluginHub::new(vec![dev(1, &["out-1"])], 4);
    let mut feed = hub
        .register_feed(SessionId::new(9).unwrap(), &["out-1".into()], BUDGET)
        .unwrap();
    hub.set_subscriptions(
        1,
        &[Subscription {
            slot: 2,
            key: OutputKey::new("out-1").unwrap(),
        }],
    );
    let now = Instant::now();
    feed.on_frame(&frame(FrameType::Audio), now, now, None);
    let at = |ms| now + Duration::from_millis(ms);
    // Pending 3 s (2 s + 1 s); growing to 6 s extends this one to 7 s.
    assert_eq!(hub.request_keyframes(1, &[2], at(0), HOLD), (1, 0));
    feed.set_latency(Duration::from_secs(6));
    assert_eq!(hub.request_keyframes(1, &[2], at(3_000), HOLD), (0, 1));
    assert_eq!(hub.request_keyframes(1, &[2], at(6_999), HOLD), (0, 1));
    assert_eq!(hub.request_keyframes(1, &[2], at(7_000), HOLD), (1, 0));
    // The new request is pending 7 s.
    assert_eq!(hub.request_keyframes(1, &[2], at(13_999), HOLD), (0, 1));
    assert_eq!(hub.request_keyframes(1, &[2], at(14_000), HOLD), (1, 0));
    // Back to 2 s: the pending one keeps 21 s, the next is pending 3 s.
    feed.set_latency(BUDGET);
    assert_eq!(hub.request_keyframes(1, &[2], at(20_999), HOLD), (0, 1));
    assert_eq!(hub.request_keyframes(1, &[2], at(21_000), HOLD), (1, 0));
    assert_eq!(hub.request_keyframes(1, &[2], at(23_999), HOLD), (0, 1));
    assert_eq!(hub.request_keyframes(1, &[2], at(24_000), HOLD), (1, 0));
}

/// SWIRL-228: a feed id of the account resolves to its output key; any
/// other string stays as it is (an output key, or an unknown one). Pairs
/// with an invalid id or key are left out.
#[test]
fn feed_ids_resolve_to_their_output_keys() {
    let k = |s: &str| OutputKey::new(s).unwrap();
    let feed = |id: &str, key: &str| crate::session::FeedRef {
        id: id.into(),
        output_key: key.into(),
    };
    let feeds = feed_keys(&[
        feed("feed-a", "out-1"),
        feed("bad id", "out-2"),
        feed("feed-c", "bad key"),
    ]);
    assert_eq!(feeds.len(), 1);
    let sub = |slot, key: &str| Subscription { slot, key: k(key) };
    assert_eq!(
        resolve(
            &feeds,
            &[sub(0, "feed-a"), sub(1, "out-2"), sub(2, "feed-b")]
        ),
        [sub(0, "out-1"), sub(1, "out-2"), sub(2, "feed-b")]
    );
}

/// SWIRL-474: a rotation seen first by one side makes the other side
/// re-check now. A connection's account losing a key flags the feeds
/// that carry it; a feed losing a key flags (and wakes) the connections
/// whose account has it. Others stay unflagged.
#[tokio::test]
async fn a_dropped_key_flags_the_other_side_for_a_recheck() {
    let key = |k: &str| OutputKey::new(k).unwrap();
    let (hub, setups) = PluginHub::new(vec![dev(1, &["old"]), dev(2, &["other"])], 8);
    let mut feed = hub
        .register_feed(SessionId::new(9).unwrap(), &["old".into()], BUDGET)
        .unwrap();
    let bystander = hub
        .register_feed(SessionId::new(10).unwrap(), &["other".into()], BUDGET)
        .unwrap();
    let (flag, other) = (feed.recheck_wanted(), bystander.recheck_wanted());

    // Plugin side first: conn 1's account rotates old → new.
    hub.set_conn_keys(1, &[key("new")]);
    assert!(flag.swap(false, Ordering::Relaxed), "the feed re-checks");
    assert!(!other.load(Ordering::Relaxed));
    // Its re-check moves the feed too: conn 1 no longer has old, no echo.
    feed.set_keys(&["new".into()]);
    assert!(!setups[0].recheck.load(Ordering::Relaxed));

    // Feed side first: the feed rotates new → newer while conn 1 has new.
    feed.set_keys(&["newer".into()]);
    assert!(
        setups[0].recheck.load(Ordering::Relaxed),
        "conn 1 re-checks"
    );
    assert!(
        notified_within(&setups[0].state_changed, 100).await,
        "woken"
    );
    assert!(!setups[1].recheck.load(Ordering::Relaxed));
    // Its re-check moves conn 1 too: the feed no longer has new, no echo.
    hub.set_conn_keys(1, &[key("newer")]);
    assert!(!flag.load(Ordering::Relaxed));
}
