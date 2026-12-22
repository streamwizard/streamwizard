use super::*;

fn key(s: &str) -> OutputKey {
    OutputKey::new(s).unwrap()
}

fn sub(slot: u8, k: &str) -> Subscription {
    Subscription { slot, key: key(k) }
}

fn st(slot: u8, state: SlotState) -> SlotStatus {
    SlotStatus { slot, state }
}

const A: ConnId = 1;
const B: ConnId = 2;

fn registry() -> Registry {
    let mut r = Registry::default();
    r.add_conn(A, [key("out-1"), key("out-2")]);
    r.add_conn(B, [key("out-1")]);
    r
}

#[test]
fn states_unknown_offline_live() {
    let mut r = registry();
    r.set_subscriptions(A, &[sub(0, "out-1"), sub(1, "bogus"), sub(2, "out-2")]);
    assert_eq!(
        r.feed_state(A),
        [
            st(0, SlotState::Offline),
            st(1, SlotState::UnknownKey),
            st(2, SlotState::Offline)
        ]
    );
    let (f, changed) = r.register_feed(&[key("out-1")]);
    assert_eq!(changed, BTreeSet::from([A]));
    // Registered is not live yet.
    assert_eq!(r.feed_state(A)[0], st(0, SlotState::Offline));
    assert!(r.targets(f).is_empty());
    assert_eq!(r.set_live(f), BTreeSet::from([A]));
    assert_eq!(r.set_live(f), BTreeSet::new(), "only the first frame");
    assert_eq!(
        r.feed_state(A),
        [
            st(0, SlotState::Live),
            st(1, SlotState::UnknownKey),
            st(2, SlotState::Offline)
        ]
    );
    assert_eq!(r.targets(f), [(A, vec![0])]);
    assert_eq!(r.unregister_feed(f), BTreeSet::from([A]));
    assert_eq!(r.feed_state(A)[0], st(0, SlotState::Offline));
    assert!(r.targets(f).is_empty());
    // Unknown connection: nothing.
    assert!(r.feed_state(99).is_empty());
}

#[test]
fn key_outside_the_account_is_unknown_and_gets_nothing() {
    let mut r = registry();
    let (f, _) = r.register_feed(&[key("out-2")]);
    r.set_live(f);
    // B may not subscribe to out-2: unknown, even though it is live.
    r.set_subscriptions(B, &[sub(4, "out-2")]);
    assert_eq!(r.feed_state(B), [st(4, SlotState::UnknownKey)]);
    assert!(!r.routes(B, 4, f));
    assert!(r.targets(f).is_empty());
}

#[test]
fn same_key_in_two_slots_and_two_connections() {
    let mut r = registry();
    let (f, _) = r.register_feed(&[key("out-1"), key("out-2")]);
    r.set_live(f);
    r.set_subscriptions(A, &[sub(0, "out-1"), sub(3, "out-1"), sub(5, "out-2")]);
    r.set_subscriptions(B, &[sub(7, "out-1")]);
    assert_eq!(r.targets(f), [(A, vec![0, 3, 5]), (B, vec![7])]);
}

#[test]
fn keyframe_only_for_new_subscriptions_to_live_feeds() {
    let mut r = registry();
    let (offline, _) = r.register_feed(&[key("out-2")]);
    let (live, _) = r.register_feed(&[key("out-1")]);
    r.set_live(live);
    let out = r.set_subscriptions(A, &[sub(0, "out-1"), sub(1, "out-2"), sub(2, "nope")]);
    assert_eq!(out.keyframe, BTreeMap::from([(live, vec![key("out-1")])]));
    // The same set again: nothing new.
    let out = r.set_subscriptions(A, &[sub(0, "out-1"), sub(1, "out-2"), sub(2, "nope")]);
    assert!(out.keyframe.is_empty());
    // Another slot for the same key is a new subscriber.
    let out = r.set_subscriptions(A, &[sub(0, "out-1"), sub(9, "out-1")]);
    assert_eq!(out.keyframe, BTreeMap::from([(live, vec![key("out-1")])]));
    // Moving a slot to another key: new subscription.
    let out = r.set_subscriptions(A, &[sub(0, "out-2"), sub(9, "out-1")]);
    assert!(out.keyframe.is_empty(), "out-2 is not live");
    // Two new slots on one key: the key once.
    let out = r.set_subscriptions(A, &[sub(3, "out-1"), sub(4, "out-1")]);
    assert_eq!(out.keyframe, BTreeMap::from([(live, vec![key("out-1")])]));
    let _ = offline;
}

#[test]
fn keyframe_requests_reach_only_live_subscribed_feeds() {
    let mut r = registry();
    let (offline, _) = r.register_feed(&[key("out-2")]);
    let (live, _) = r.register_feed(&[key("out-1")]);
    r.set_live(live);
    let (b_only, _) = r.register_feed(&[key("out-3")]);
    r.set_live(b_only);
    r.set_subscriptions(
        A,
        &[
            sub(0, "out-1"),
            sub(1, "out-2"),
            sub(2, "out-1"),
            sub(3, "out-3"),
        ],
    );
    // Slots 0 and 2 share one feed; 1 is offline; 3's key is outside
    // A's account; 9 is not subscribed.
    assert_eq!(
        r.keyframe_feeds(A, &[0, 1, 2, 3, 9]),
        BTreeSet::from([live])
    );
    assert!(r.keyframe_feeds(A, &[1, 3, 9]).is_empty());
    assert!(r.keyframe_feeds(B, &[0]).is_empty(), "B has no set");
    assert!(r.keyframe_feeds(99, &[0]).is_empty(), "unknown connection");
    r.clear_subscriptions(A);
    assert!(r.keyframe_feeds(A, &[0]).is_empty());
    let _ = (offline, b_only);
}

#[test]
fn unsubscribe_and_clear_stop_media() {
    let mut r = registry();
    let (f, _) = r.register_feed(&[key("out-1")]);
    r.set_live(f);
    r.set_subscriptions(A, &[sub(0, "out-1"), sub(1, "out-1")]);
    r.set_subscriptions(A, &[sub(0, "out-1")]);
    assert_eq!(r.targets(f), [(A, vec![0])]);
    assert_eq!(r.feed_state(A), [st(0, SlotState::Live)]);
    r.clear_subscriptions(A);
    assert!(r.targets(f).is_empty());
    assert!(r.feed_state(A).is_empty());
}

#[test]
fn newest_feed_of_a_key_wins_and_supersedes_the_older_once_live() {
    let mut r = registry();
    r.set_subscriptions(A, &[sub(0, "out-1")]);
    let (old, _) = r.register_feed(&[key("out-1")]);
    r.set_live(old);
    assert!(r.routes(A, 0, old));
    // A new session for the same key: current, not live yet. The slot
    // shows the old one's state until then (a session switch, no Offline
    // flicker, SWIRL-137); its media comes from the new one.
    let (new, changed) = r.register_feed(&[key("out-1")]);
    assert_eq!(changed, BTreeSet::from([A]));
    assert_eq!(r.feed_state(A), [st(0, SlotState::Live)]);
    assert!(!r.routes(A, 0, old));
    assert!(r.targets(new).is_empty());
    // It ends before its first frame: the old one is current again.
    r.unregister_feed(new);
    assert!(r.routes(A, 0, old));
    // Another one goes live: the old one is superseded for good, so when
    // the new one ends (the phone stopped) the slot goes offline instead
    // of falling back to the old session that idles out (SWIRL-137).
    let (new, _) = r.register_feed(&[key("out-1")]);
    r.set_live(new);
    assert!(r.routes(A, 0, new));
    r.unregister_feed(new);
    assert_eq!(r.feed_state(A), [st(0, SlotState::Offline)]);
    assert!(!r.routes(A, 0, old));
    r.unregister_feed(old);
    assert!(r.by_key.is_empty() && r.feeds.is_empty());
}

// ----- output keys changed by a re-check (SWIRL-143) -----

fn counts(c: &FeedKeysChange) -> (usize, usize) {
    (c.added.len(), c.removed.len())
}

/// A removed key's slot goes offline and gets no frames; an added key's
/// slot goes live with frames at once (and wants a keyframe); the kept
/// key's slot is untouched.
#[test]
fn feed_keys_remove_add_and_keep() {
    let mut r = registry();
    let (f, _) = r.register_feed(&[key("out-1"), key("out-3")]);
    r.set_live(f);
    r.add_conn(B, [key("out-1"), key("out-2"), key("out-3")]);
    r.set_subscriptions(A, &[sub(0, "out-1"), sub(1, "out-2")]);
    r.set_subscriptions(B, &[sub(4, "out-3")]);
    assert_eq!(r.targets(f), [(A, vec![0]), (B, vec![4])]);

    let c = r.set_feed_keys(f, &[key("out-3"), key("out-2")]);
    assert_eq!(counts(&c), (1, 1));
    assert_eq!(c.changed, BTreeSet::from([A]), "B's slot is on a kept key");
    assert_eq!(c.cut, [(A, vec![0])], "slot 0 took frames through out-1");
    assert!(c.keyframe, "slot 1 is a new subscriber of a live feed");
    assert_eq!(
        r.feed_state(A),
        [st(0, SlotState::Offline), st(1, SlotState::Live)]
    );
    assert_eq!(r.feed_state(B), [st(4, SlotState::Live)]);
    assert_eq!(r.targets(f), [(A, vec![1]), (B, vec![4])]);
    assert!(!r.by_key.contains_key(&key("out-1")), "nothing left behind");
    assert_eq!(r.feed_keys(f).len(), 2);
}

/// The same set in another order, or with duplicates, is no change.
#[test]
fn feed_keys_same_set_is_no_change() {
    let mut r = registry();
    let (f, _) = r.register_feed(&[key("out-1"), key("out-2")]);
    r.set_live(f);
    r.set_subscriptions(A, &[sub(0, "out-1")]);
    let c = r.set_feed_keys(f, &[key("out-2"), key("out-1"), key("out-2")]);
    assert!(c.is_empty());
    assert_eq!(c, FeedKeysChange::default(), "nobody told, nothing cut");
    assert_eq!(r.targets(f), [(A, vec![0])]);
    // An unknown feed: nothing.
    assert!(r.set_feed_keys(99, &[key("out-1")]).is_empty());
}

/// An added key goes into its stack in registration order (the newest
/// wins): an older feed adding a newer one's key goes below it, so the
/// newer stays current and routed (SWIRL-137). Removing it again changes
/// nothing for the newer one. A kept key stays where it is.
#[test]
fn feed_keys_stack_places() {
    let mut r = registry();
    r.set_subscriptions(A, &[sub(0, "out-1"), sub(1, "out-2")]);
    let (old, _) = r.register_feed(&[key("out-1")]);
    r.set_live(old);
    let (new, _) = r.register_feed(&[key("out-1"), key("out-2")]);
    r.set_live(new);
    assert!(r.routes(A, 0, new));

    // The old feed takes out-2 and keeps out-1, where `new` going live
    // superseded it (off that key's stack). out-2 stays `new`'s.
    let c = r.set_feed_keys(old, &[key("out-1"), key("out-2")]);
    assert_eq!(counts(&c), (1, 0));
    assert!(!c.keyframe, "old gets no slot of out-2");
    assert!(c.cut.is_empty());
    assert_eq!(r.by_key[&key("out-1")], [new]);
    assert_eq!(r.by_key[&key("out-2")], [old, new]);
    assert!(r.routes(A, 0, new) && r.routes(A, 1, new));
    assert!(!r.routes(A, 1, old));

    // It drops out-2 again: nothing changes for `new`.
    let c = r.set_feed_keys(old, &[key("out-1")]);
    assert_eq!(counts(&c), (0, 1));
    assert!(c.cut.is_empty());
    assert!(r.routes(A, 1, new));
    assert_eq!(r.feed_state(A)[1], st(1, SlotState::Live));
}

/// A feed registered without keys gets some, then loses all of them.
/// Not live yet: no keyframe, nothing cut.
#[test]
fn feed_keys_from_empty_and_to_empty() {
    let mut r = registry();
    r.set_subscriptions(A, &[sub(0, "out-1")]);
    let (f, changed) = r.register_feed(&[]);
    assert!(changed.is_empty());
    let c = r.set_feed_keys(f, &[key("out-1")]);
    assert_eq!(counts(&c), (1, 0));
    assert_eq!(c.changed, BTreeSet::from([A]));
    assert!(!c.keyframe, "not live yet");
    r.set_live(f);
    assert!(r.routes(A, 0, f));
    let c = r.set_feed_keys(f, &[]);
    assert_eq!(counts(&c), (0, 1));
    assert_eq!(c.cut, [(A, vec![0])]);
    assert!(!c.keyframe);
    assert_eq!(r.feed_state(A), [st(0, SlotState::Offline)]);
    assert!(r.targets(f).is_empty());
    assert!(r.by_key.is_empty());
    r.unregister_feed(f);
    assert!(r.feeds.is_empty());
}

// ----- a connection's account keys changed by a re-check (SWIRL-222) -----

/// A key that leaves the account: its slot is unknown and gets no
/// frames; a key that comes in: its slot is live (a join) or offline.
#[test]
fn conn_keys_remove_and_add() {
    let mut r = registry();
    let (f, _) = r.register_feed(&[key("out-1"), key("out-3")]);
    r.set_live(f);
    r.set_subscriptions(A, &[sub(0, "out-1"), sub(1, "out-3"), sub(2, "out-4")]);
    assert_eq!(
        r.feed_state(A),
        [
            st(0, SlotState::Live),
            st(1, SlotState::UnknownKey),
            st(2, SlotState::UnknownKey)
        ]
    );
    assert_eq!(r.targets(f), [(A, vec![0])]);

    // out-1 leaves, out-3 and out-4 come in; out-2 (unsubscribed) leaves.
    let c = r.set_conn_keys(A, &[key("out-3"), key("out-4")]);
    assert_eq!((c.added, c.removed), (2, 2));
    assert_eq!(c.lost_slots, [0]);
    assert_eq!(c.gained_slots, [1, 2]);
    assert_eq!(c.slots(), [0, 1, 2]);
    assert_eq!(c.keyframe, BTreeMap::from([(f, vec![key("out-3")])]));
    assert_eq!(
        r.feed_state(A),
        [
            st(0, SlotState::UnknownKey),
            st(1, SlotState::Live),
            st(2, SlotState::Offline)
        ]
    );
    assert_eq!(r.targets(f), [(A, vec![1])], "slot 0's media stops");
    assert!(r.keyframe_feeds(A, &[0]).is_empty());
    // B is not touched.
    assert!(r.set_conn_keys(B, &[key("out-1")]).is_empty());
    // An unknown connection: nothing.
    assert!(r.set_conn_keys(99, &[key("out-1")]).is_empty());
}

/// The same set in another order, or with duplicates, is no change.
#[test]
fn conn_keys_same_set_is_no_change() {
    let mut r = registry();
    let (f, _) = r.register_feed(&[key("out-1")]);
    r.set_live(f);
    r.set_subscriptions(A, &[sub(0, "out-1")]);
    let c = r.set_conn_keys(A, &[key("out-2"), key("out-1"), key("out-2")]);
    assert_eq!(c, ConnKeysChange::default());
    assert!(c.is_empty());
    assert_eq!(r.targets(f), [(A, vec![0])]);
}

/// One key in two slots: both lose it, both gain it back, the feed is
/// asked for a keyframe once.
#[test]
fn conn_keys_one_key_in_two_slots() {
    let mut r = registry();
    let (f, _) = r.register_feed(&[key("out-1")]);
    r.set_live(f);
    r.set_subscriptions(A, &[sub(3, "out-1"), sub(5, "out-1"), sub(6, "out-2")]);
    let c = r.set_conn_keys(A, &[key("out-2")]);
    assert_eq!(c.lost_slots, [3, 5]);
    assert!(c.gained_slots.is_empty() && c.keyframe.is_empty());
    assert!(r.targets(f).is_empty());
    let c = r.set_conn_keys(A, &[key("out-1"), key("out-2")]);
    assert_eq!(c.gained_slots, [3, 5]);
    assert_eq!(c.keyframe, BTreeMap::from([(f, vec![key("out-1")])]));
    assert_eq!(r.targets(f), [(A, vec![3, 5])]);
    // Not live: gained, but no keyframe.
    let (g, _) = r.register_feed(&[key("out-1")]);
    r.set_conn_keys(A, &[key("out-2")]);
    let c = r.set_conn_keys(A, &[key("out-1"), key("out-2")]);
    assert_eq!(c.gained_slots, [3, 5]);
    assert!(c.keyframe.is_empty(), "{g} is current and not live");
}

#[test]
fn removed_conn_is_gone() {
    let mut r = registry();
    let (f, _) = r.register_feed(&[key("out-1")]);
    r.set_live(f);
    r.set_subscriptions(A, &[sub(0, "out-1")]);
    r.set_subscriptions(B, &[sub(1, "out-1")]);
    r.remove_conn(A);
    assert_eq!(r.targets(f), [(B, vec![1])]);
    assert!(r.feed_state(A).is_empty());
    assert_eq!(r.unregister_feed(f), BTreeSet::from([B]));
}

#[test]
fn duplicate_keys_in_a_session_count_once() {
    let mut r = registry();
    let (f, _) = r.register_feed(&[key("out-1"), key("out-1")]);
    assert_eq!(r.by_key[&key("out-1")], [f]);
    r.unregister_feed(f);
    assert!(r.by_key.is_empty());
}

#[test]
fn feed_health_sets_the_slot_state() {
    let mut r = registry();
    r.set_subscriptions(A, &[sub(0, "out-1")]);
    r.set_subscriptions(B, &[sub(3, "out-1")]);
    let (f, _) = r.register_feed(&[key("out-1")]);
    // Not live yet: the health is kept but nobody is told.
    assert_eq!(r.set_health(f, FeedHealth::Down), BTreeSet::new());
    assert_eq!(r.feed_state(A), [st(0, SlotState::Offline)]);
    r.set_live(f);
    assert_eq!(r.feed_state(A), [st(0, SlotState::Down)]);
    for (h, want) in [
        (FeedHealth::Recovering, SlotState::Recovering),
        (FeedHealth::Live, SlotState::Live),
        (FeedHealth::Degraded, SlotState::Degraded),
    ] {
        assert_eq!(r.set_health(f, h), BTreeSet::from([A, B]));
        assert_eq!(r.feed_state(A), [st(0, want)]);
        assert_eq!(r.feed_state(B), [st(3, want)]);
    }
    assert_eq!(
        r.set_health(f, FeedHealth::Degraded),
        BTreeSet::new(),
        "no change"
    );
    // Frames still go to the slots in every outage state.
    assert_eq!(r.targets(f), [(A, vec![0]), (B, vec![3])]);
    r.unregister_feed(f);
    assert_eq!(r.feed_state(A), [st(0, SlotState::Offline)]);
    assert_eq!(r.set_health(f, FeedHealth::Live), BTreeSet::new());
}

/// SWIRL-137: a key a live feed adds by a re-check supersedes the older
/// feeds of that key too; a superseded feed is reported as such.
#[test]
fn a_key_added_while_live_supersedes_the_older_feeds() {
    let mut r = registry();
    r.set_subscriptions(A, &[sub(0, "out-1"), sub(1, "out-2")]);
    let (old, _) = r.register_feed(&[key("out-1"), key("out-2")]);
    r.set_live(old);
    let (new, _) = r.register_feed(&[key("out-1")]);
    r.set_live(new);
    assert!(r.is_superseded(old));
    assert_eq!(r.by_key[&key("out-2")], [old], "not shared yet");
    r.set_feed_keys(new, &[key("out-1"), key("out-2")]);
    assert_eq!(r.by_key[&key("out-2")], [new]);
    r.unregister_feed(new);
    assert_eq!(
        r.feed_state(A),
        [st(0, SlotState::Offline), st(1, SlotState::Offline)]
    );
    assert!(!r.is_superseded(new));
}

/// A key the account loses: every feed still carrying it re-checks
/// (SWIRL-474), subscribed or not, live or not; feeds of kept or added
/// keys do not. The same set flags nothing.
#[test]
fn conn_keys_lost_key_flags_the_feeds_that_carry_it() {
    let mut r = registry();
    let (f1, _) = r.register_feed(&[key("out-1")]);
    let (f2, _) = r.register_feed(&[key("out-2"), key("out-9")]);
    let (f3, _) = r.register_feed(&[key("out-3")]);
    r.set_live(f1);
    let c = r.set_conn_keys(A, &[key("out-2"), key("out-3")]);
    assert_eq!(c.recheck_feeds, BTreeSet::from([f1]));
    let c = r.set_conn_keys(A, &[key("out-3")]);
    assert_eq!(c.recheck_feeds, BTreeSet::from([f2]));
    assert!(r.set_conn_keys(A, &[key("out-3")]).recheck_feeds.is_empty());
    // out-3 is kept throughout: f3 never flagged.
    let c = r.set_conn_keys(A, &[key("out-3"), key("out-1")]);
    assert!(!c.recheck_feeds.contains(&f3) && c.recheck_feeds.is_empty());
}

/// A key the feed loses: every connection whose account has it re-checks
/// (SWIRL-474), subscribed or not; an added key flags nobody, and once
/// the account dropped the key too there is no ping-pong.
#[test]
fn feed_keys_lost_key_flags_the_conns_that_allow_it() {
    let mut r = registry();
    let (f, _) = r.register_feed(&[key("out-1"), key("out-2")]);
    // A has out-1 and out-2, B only out-1.
    let c = r.set_feed_keys(f, &[key("out-1"), key("out-3")]);
    assert_eq!(c.recheck_conns, BTreeSet::from([A]));
    let c = r.set_feed_keys(f, &[key("out-3")]);
    assert_eq!(c.recheck_conns, BTreeSet::from([A, B]));
    // The rotation's other half: the accounts now hold out-4.
    r.set_conn_keys(A, &[key("out-4")]);
    r.set_conn_keys(B, &[key("out-4")]);
    let c = r.set_feed_keys(f, &[key("out-4")]);
    assert!(c.recheck_conns.is_empty(), "nobody has out-3 any more");
}
