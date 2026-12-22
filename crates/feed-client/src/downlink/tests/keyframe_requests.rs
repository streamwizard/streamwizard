// SPDX-License-Identifier: MIT
use super::*;

// ---------- keyframe requests ----------

/// Polls every 10 ms in `from..to` and returns `(ms, slots)` per request.
fn requests_between(d: &mut Downlink, srv: &mut Server, from: u64, to: u64) -> Vec<(u64, Vec<u8>)> {
    let mut out = Vec::new();
    let mut t = from;
    while t < to {
        for r in srv.receive(poll(d, t), t).keyframe_requests {
            out.push((t / MS, r));
        }
        events(d);
        t += 10 * MS;
    }
    out
}

#[test]
fn lost_video_requests_a_keyframe_until_one_arrives() {
    use FrameType::*;
    let (mut d, mut srv) = echoed(&[(0, SlotState::Live)]);
    let mut requests = Vec::new();
    let mut keys_released = Vec::new();
    let mut t = 10 * MS;
    // ~4 s at 30 fps: frame 3 lost for good, the next keyframe at frame 100.
    for i in 0..120 {
        let ft = match i {
            0 => VideoConfig,
            1 | 100 => VideoKey,
            _ => VideoDelta,
        };
        let dgs = srv.frame(0, ft, 50, t);
        if i != 3 {
            deliver(&mut d, dgs, t + MS);
        }
        for k in 0..3 {
            let now = t + 2 * MS + k * 11 * MS;
            for r in srv.receive(poll(&mut d, now), now).keyframe_requests {
                requests.push((now / MS, r));
            }
            for e in events(&mut d) {
                if let Event::Frame(f, _) = e
                    && f.frame_type == VideoKey
                {
                    keys_released.push(now / MS);
                }
            }
        }
        t += 33 * MS;
    }
    requests.extend(requests_between(&mut d, &mut srv, t, 8 * S));
    eprintln!("requests {requests:?}, keyframes released at {keys_released:?}");
    assert_eq!(keys_released.len(), 2);
    let lost_ms = (10 + 3 * 33) as u64;
    assert!(!requests.is_empty(), "the gate asks for a keyframe");
    assert!(requests.iter().all(|(_, slots)| slots == &[0]));
    // Detected when the next frame is released (budget 300 ms).
    let first = requests[0].0;
    assert!(
        first > lost_ms && first < lost_ms + 33 + 300 + 50,
        "first request at {first} ms"
    );
    // Repeated every second while waiting, never after the keyframe.
    for w in requests.windows(2) {
        let gap = w[1].0 - w[0].0;
        assert!((1000..1050).contains(&gap), "gap {gap} ms: {requests:?}");
    }
    assert!(requests.last().unwrap().0 <= keys_released[1]);
    assert_eq!(requests.len(), 4, "about 0.45, 1.45, 2.45 and 3.45 s");
    assert_eq!(d.stats().keyframe_requests, 4);
    assert_eq!(d.keyframe_wanted().count(), 0);
    assert!(d.stats().frames_gated > 90);
}

#[test]
fn explicit_request_goes_out_at_once_and_repeats_every_second() {
    let (mut d, mut srv) = echoed(&[
        (0, SlotState::Live),
        (1, SlotState::Live),
        (2, SlotState::Offline),
    ]);
    assert!(
        srv.receive(poll(&mut d, 50 * MS), 50 * MS)
            .keyframe_requests
            .is_empty()
    );
    assert!(d.request_keyframe(0, 100 * MS));
    assert!(!d.request_keyframe(2, 100 * MS), "offline: ignored");
    assert!(!d.request_keyframe(7, 100 * MS), "not subscribed: ignored");
    assert_eq!(d.next_timeout(), 100 * MS, "due now");
    let mut got = requests_between(&mut d, &mut srv, 100 * MS, 500 * MS);
    // Asking again keeps the schedule (at most once per second).
    assert!(d.request_keyframe(0, 500 * MS));
    got.extend(requests_between(&mut d, &mut srv, 500 * MS, 1500 * MS));
    // Slot 1 joins later: its own schedule, not batched with slot 0's.
    assert!(d.request_keyframe(1, 1500 * MS));
    got.extend(requests_between(&mut d, &mut srv, 1500 * MS, 3050 * MS));
    assert_eq!(
        got,
        [
            (100, vec![0]),
            (1100, vec![0]),
            (1500, vec![1]),
            (2100, vec![0]),
            (2500, vec![1]),
        ]
    );
    // Slot 0 goes offline: it stops wanting; slot 1 leaves the set.
    deliver(
        &mut d,
        vec![srv.feed_state(
            1,
            &[
                (0, SlotState::Offline),
                (1, SlotState::Live),
                (2, SlotState::Offline),
            ],
        )],
        3050 * MS,
    );
    d.set_subscriptions(vec![sub(0, "a"), sub(2, "a")], 3060 * MS)
        .unwrap();
    assert_eq!(d.keyframe_wanted().count(), 0);
    assert!(requests_between(&mut d, &mut srv, 3060 * MS, 6 * S).is_empty());
    assert_eq!(d.stats().keyframe_requests, 5);
}

#[test]
fn due_slots_share_one_request() {
    let (mut d, mut srv) = echoed(&[
        (0, SlotState::Live),
        (3, SlotState::Live),
        (9, SlotState::Live),
    ]);
    assert!(d.request_keyframe(9, 100 * MS));
    assert!(d.request_keyframe(0, 100 * MS));
    let got = requests_between(&mut d, &mut srv, 100 * MS, 1150 * MS);
    assert_eq!(got, [(100, vec![0, 9]), (1100, vec![0, 9])]);
    assert_eq!(d.stats().keyframe_requests, 2);
}

#[test]
fn a_released_keyframe_ends_the_request() {
    use FrameType::*;
    let (mut d, mut srv) = echoed(&[(4, SlotState::Live)]);
    assert!(d.request_keyframe(4, 100 * MS));
    assert_eq!(
        requests_between(&mut d, &mut srv, 100 * MS, 110 * MS),
        [(100, vec![4])]
    );
    // The ingest answers with a keyframe; released 300 ms later.
    let mut t = 200 * MS;
    for ft in [VideoConfig, VideoKey, VideoDelta] {
        let dgs = srv.frame(4, ft, 80, t);
        deliver(&mut d, dgs, t + MS);
        t += 33 * MS;
    }
    let mut got = Vec::new();
    let mut key_at = None;
    while t < 4 * S {
        got.extend(srv.receive(poll(&mut d, t), t).keyframe_requests);
        for e in events(&mut d) {
            if let Event::Frame(f, _) = e
                && f.frame_type == VideoKey
            {
                key_at = Some(t);
            }
        }
        t += 10 * MS;
    }
    let key_at = key_at.expect("keyframe released");
    assert!(key_at < 1100 * MS, "before the repeat was due");
    assert!(got.is_empty(), "no repeat after the keyframe: {got:?}");
    assert_eq!(d.keyframe_wanted().count(), 0);
    assert_eq!(d.stats().keyframe_requests, 1);
}
