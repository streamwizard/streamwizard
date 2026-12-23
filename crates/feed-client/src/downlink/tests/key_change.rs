// SPDX-License-Identifier: MIT
//! A slot that gets another key starts over: nothing of the old feed is
//! left on it.
use super::*;

/// Answers the heartbeats at 5, 10, 15 and 20 s: the clocks are synced
/// (offset 0, 2 ms round trip). Returns a time after the last one.
fn synced(d: &mut Downlink, srv: &mut Server) -> u64 {
    for i in 1..=4 {
        let t = i * 5 * S + 2 * MS;
        let got = srv.receive(poll(d, t), t);
        let reply = srv.seal(Body::Probe(Probe {
            probe_id: got.heartbeats[0].probe_id,
            is_reply: true,
            send_ts: t + MS,
            echo_ts: got.heartbeats[0].send_ts,
        }));
        deliver(d, vec![reply], t + 2 * MS);
    }
    assert!(d.stats().clock_synced);
    events(d);
    20 * S + 10 * MS
}

/// Polls every 10 ms for a second and returns the length of each released
/// frame (the tests give each feed its own).
fn released(d: &mut Downlink, from: u64) -> Vec<usize> {
    let mut out = Vec::new();
    for i in 0..100 {
        poll(d, from + i * 10 * MS);
        out.extend(events(d).into_iter().filter_map(|e| match e {
            Event::Frame(f, _) => Some(f.data.len()),
            _ => None,
        }));
    }
    out
}

#[test]
fn the_same_state_on_another_feed_is_an_event() {
    for state in [SlotState::Live, SlotState::Offline] {
        let (mut d, srv) = echoed(&[(0, state), (1, state)]);
        d.set_subscriptions(vec![sub(0, "b"), sub(1, "a")], 10 * MS)
            .unwrap();
        assert_eq!(d.slot_states().get(&0), None, "not known yet");
        assert_eq!(d.slot_states().get(&1), Some(&state), "same key");
        deliver(
            &mut d,
            vec![srv.feed_state(2, &[(0, state), (1, state)])],
            20 * MS,
        );
        assert_eq!(states(&events(&mut d)), [(0, state)]);
    }
}

#[test]
fn a_wanted_keyframe_is_not_asked_of_the_next_feed() {
    let (mut d, _) = echoed(&[(0, SlotState::Live), (1, SlotState::Live)]);
    assert!(d.request_keyframe(0, 2 * MS));
    assert!(d.request_keyframe(1, 2 * MS));
    d.set_subscriptions(vec![sub(0, "b"), sub(1, "a")], 3 * MS)
        .unwrap();
    assert_eq!(d.keyframe_wanted().collect::<Vec<_>>(), [1]);
}

#[test]
fn held_frames_of_the_old_feed_are_dropped() {
    for state in [SlotState::Live, SlotState::Offline, SlotState::UnknownKey] {
        let (mut d, mut srv) = echoed(&[(0, SlotState::Live), (1, SlotState::Live)]);
        let t = synced(&mut d, &mut srv);
        // Both slots hold a keyframe when slot 0 gets another feed. One more
        // of the old feed is on its way.
        for (slot, len) in [(0, 10), (1, 11)] {
            let dgs = srv.frame(slot, FrameType::VideoKey, len, t);
            deliver(&mut d, dgs, t + MS);
        }
        d.set_subscriptions(vec![sub(0, "b"), sub(1, "a")], t + 20 * MS)
            .unwrap();
        let late = srv.frame(0, FrameType::VideoDelta, 12, t + 15 * MS);
        deliver(&mut d, late, t + 21 * MS);
        deliver(
            &mut d,
            vec![srv.feed_state(2, &[(0, state), (1, SlotState::Live)])],
            t + 30 * MS,
        );
        assert_eq!(released(&mut d, t + 30 * MS), [11], "{state:?}");
    }
}

#[test]
fn a_feed_that_is_not_live_shows_nothing_of_the_old_one() {
    let (mut d, mut srv) = echoed(&[(0, SlotState::Live)]);
    let t = synced(&mut d, &mut srv);
    d.set_subscriptions(vec![sub(0, "b")], t).unwrap();
    // The ingest still sent this one before the new set reached it.
    let old = srv.frame(0, FrameType::VideoKey, 10, t + 5 * MS);
    deliver(&mut d, old, t + 15 * MS);
    deliver(
        &mut d,
        vec![srv.feed_state(2, &[(0, SlotState::Offline)])],
        t + 20 * MS,
    );
    // The new feed goes live right after.
    let new = srv.frame(0, FrameType::VideoKey, 20, t + 40 * MS);
    deliver(&mut d, new, t + 41 * MS);
    assert_eq!(released(&mut d, t + 50 * MS), [20]);
}

#[test]
fn the_first_frames_of_the_new_feed_are_kept() {
    let (mut d, mut srv) = echoed(&[(0, SlotState::Live)]);
    let t = synced(&mut d, &mut srv);
    d.set_subscriptions(vec![sub(0, "b")], t).unwrap();
    // They overtake the FEED_STATE.
    let new = srv.frame(0, FrameType::VideoKey, 20, t + 5 * MS);
    deliver(&mut d, new, t + 6 * MS);
    deliver(
        &mut d,
        vec![srv.feed_state(2, &[(0, SlotState::Live)])],
        t + 7 * MS,
    );
    assert_eq!(released(&mut d, t + 10 * MS), [20]);
}

#[test]
fn frames_of_a_slot_that_left_are_dropped() {
    let (mut d, mut srv) = echoed(&[(0, SlotState::Live)]);
    let dgs = srv.frame(0, FrameType::VideoKey, 10, 10 * MS);
    deliver(&mut d, dgs, 11 * MS);
    d.set_subscriptions(vec![], 20 * MS).unwrap();
    assert_eq!(released(&mut d, 20 * MS), [0usize; 0]);
}
