// SPDX-License-Identifier: MIT
use super::*;
use protocol::ClockMapEntry;

// ---------- SWIRL-101: clock ----------

/// The server's connection clock runs this far ahead of the plugin's.
const K: u64 = 7 * S;

impl Server {
    /// A heartbeat reply stamped 1 ms after the request left (`sent_at`,
    /// local clock).
    fn heartbeat_reply(&self, hb: &Probe, sent_at: u64) -> Vec<u8> {
        self.seal(Body::Probe(Probe {
            probe_id: hb.probe_id,
            is_reply: true,
            send_ts: sent_at + MS + K,
            echo_ts: hb.send_ts,
        }))
    }

    fn clock_map(&self, entries: &[ClockMapEntry]) -> Vec<u8> {
        let mut payload = [0u8; MAX_CONTROL_PAYLOAD];
        let n = ClockMap {
            entries: entries.to_vec(),
        }
        .encode(&mut payload)
        .unwrap();
        self.seal(Body::Control(Control {
            command: CMD_CLOCK_MAP,
            payload: &payload[..n],
        }))
    }
}

/// Phone capture_ts = re-stamped + this.
const TS_OFFSET: i64 = 1 << 50;
/// The ingest released each frame 800 ms after its capture.
const C2R: i64 = 800_000;

fn entry(slot: u8, valid_from: u64, synced: bool) -> ClockMapEntry {
    ClockMapEntry {
        slot,
        valid_from,
        ts_offset: TS_OFFSET,
        clock_offset: synced.then_some(TS_OFFSET + C2R),
    }
}

/// Four heartbeats (5, 10, 15, 20 s; the one at 0 went unanswered), each
/// answered 2 ms later: synced with the server clock (offset K,
/// uncertainty 1 ms) before any media. Returns the local time after the
/// last one.
fn sync_by_heartbeats(d: &mut Downlink, srv: &mut Server) -> u64 {
    for i in 1..=4 {
        let t = i * 5 * S + 2 * MS;
        let got = srv.receive(poll(d, t), t);
        assert_eq!(got.heartbeats.len(), 1, "heartbeat at {t}");
        assert!(!d.stats().clock_synced);
        let reply = srv.heartbeat_reply(&got.heartbeats[0], t);
        deliver(d, vec![reply], t + 2 * MS);
    }
    20 * S + 10 * MS
}

/// Sends a frame per 33 ms on slot 0 from local `from` (server clock
/// re-stamp = local + K), calling `between(i, local)` before each, and
/// returns every released frame with its clock and the poll time.
fn run_frames(
    d: &mut Downlink,
    srv: &mut Server,
    from: u64,
    n: u64,
    mut between: impl FnMut(&mut Downlink, &Server, u64, u64),
) -> Vec<(u64, Frame, FrameClock)> {
    let mut out = Vec::new();
    let mut t = from;
    let mut sent = 0;
    while sent < n || t < from + n * 33 * MS + S {
        if sent < n && t >= from + sent * 33 * MS {
            between(d, srv, sent, t);
            let ft = if sent == 0 {
                FrameType::VideoKey
            } else {
                FrameType::VideoDelta
            };
            let dgs = srv.frame(0, ft, 40, t + K);
            deliver(d, dgs, t + MS);
            sent += 1;
        }
        srv.receive(poll(d, t), t);
        for e in events(d) {
            if let Event::Frame(f, c) = e {
                out.push((t, f, c));
            }
        }
        t += MS;
    }
    out
}

#[test]
fn heartbeat_replies_sync_the_ingest_clock_before_media() {
    let (mut d, mut srv) = echoed(&[(0, SlotState::Offline)]);
    let (mut dd, mut other) = (downlink(), Server::new());
    // A reply with the wrong echo is no sample.
    let got = other.receive(poll(&mut dd, 0), 0);
    let mut wrong = got.heartbeats[0];
    wrong.send_ts += 1;
    deliver(&mut dd, vec![other.heartbeat_reply(&wrong, 0)], 2 * MS);
    assert_eq!(dd.stats().heartbeat_clock_samples, 0);

    let now = sync_by_heartbeats(&mut d, &mut srv);
    let s = d.stats();
    assert!(s.clock_synced);
    assert_eq!(s.heartbeat_clock_samples, 4);
    assert_eq!(s.clock_uncertainty_us, MS, "half the 2 ms round trip");
    let est = d.clock_estimate(now).unwrap();
    assert_eq!(est.offset_us, K as i64);
    assert_eq!(s.data_packets, 0, "no media");
}

#[test]
fn frames_get_their_original_timestamp_and_age_from_valid_from_on() {
    let (mut d, mut srv) = echoed(&[(0, SlotState::Live)]);
    let start = sync_by_heartbeats(&mut d, &mut srv);
    // The first entry (no phone clock yet) from frame 2, a refined one
    // from frame 5, sent with frame 3: ~300 ms before frame 3 is released.
    let r = |i: u64| start + i * 33 * MS + K;
    let frames = run_frames(&mut d, &mut srv, start, 8, |d, srv, i, t| {
        let e = match i {
            2 => entry(0, r(2), false),
            3 => entry(0, r(5), true),
            _ => return,
        };
        deliver(d, vec![srv.clock_map(&[e])], t);
    });
    assert_eq!(frames.len(), 8);
    for (i, (polled, f, c)) in frames.iter().enumerate() {
        let i = i as u64;
        assert_eq!(f.capture_ts, r(i));
        let want_ts = (i >= 2).then(|| (r(i) as i64 + TS_OFFSET) as u64);
        assert_eq!(c.original_capture_ts, want_ts, "frame {i}");
        if i < 5 {
            assert_eq!(c.captured_local_us, None, "frame {i}: no phone clock");
            assert_eq!(c.capture_age_us(*polled), None);
            continue;
        }
        // Captured 800 ms before the ingest released it at r(i).
        let local_release = r(i) - K;
        assert_eq!(
            c.captured_local_us,
            Some(local_release as i64 - C2R),
            "frame {i}"
        );
        assert_eq!(
            c.capture_age_us(*polled),
            Some((*polled - local_release) as i64 + C2R)
        );
        // Released after the plugin's 300 ms (+1 ms path, +poll step).
        let age = c.capture_age_us(*polled).unwrap();
        assert!((C2R + 300_000..=C2R + 303_000).contains(&age), "{age}");
        assert_eq!(c.sync_uncertainty_us, Some(MS));
    }
    let s = d.stats();
    assert_eq!((s.clock_maps, s.clock_map_entries_ignored), (2, 0));
}

#[test]
fn a_lost_first_clock_map_is_repaired_by_the_repeat() {
    let (mut d, mut srv) = echoed(&[(0, SlotState::Live)]);
    let start = sync_by_heartbeats(&mut d, &mut srv);
    let r0 = start + K;
    // The entry for frame 0 is lost; the ingest repeats it (same
    // valid_from) with frame 30, about a second later.
    let frames = run_frames(&mut d, &mut srv, start, 45, |d, srv, i, t| {
        if i == 30 {
            deliver(d, vec![srv.clock_map(&[entry(0, r0, true)])], t);
        }
    });
    let mapped: Vec<bool> = frames
        .iter()
        .map(|(_, _, c)| c.original_capture_ts.is_some())
        .collect();
    let first = mapped.iter().position(|m| *m).expect("repaired");
    assert!(mapped[first..].iter().all(|m| *m), "mapped from then on");
    // Frames released after the repeat arrived (300 ms budget: frame ~21).
    assert!((18..=24).contains(&first), "first mapped frame {first}");
    for (_, f, c) in &frames[first..] {
        assert_eq!(
            c.original_capture_ts,
            Some((f.capture_ts as i64 + TS_OFFSET) as u64)
        );
    }
}

#[test]
fn entries_are_cleared_on_offline_unsubscribe_and_loss() {
    let (mut d, mut srv) = echoed(&[(0, SlotState::Live), (1, SlotState::Live)]);
    let check = |d: &mut Downlink, srv: &mut Server, t: u64, mapped: bool| {
        // A frame on slot 0 with a high re-stamp: any entry applies.
        let dgs = srv.frame(0, FrameType::Audio, 10, t);
        deliver(d, dgs, t);
        let mut got = None;
        let mut now = t;
        while got.is_none() && now < t + S {
            now += 10 * MS;
            poll(d, now);
            for e in events(d) {
                if let Event::Frame(_, c) = e {
                    got = Some(c);
                }
            }
        }
        assert_eq!(got.unwrap().original_capture_ts.is_some(), mapped, "at {t}");
    };
    let mk = |d: &mut Downlink, srv: &Server, t: u64| {
        deliver(d, vec![srv.clock_map(&[entry(0, 0, false)])], t);
    };
    // Offline clears.
    mk(&mut d, &srv, 10 * MS);
    check(&mut d, &mut srv, 20 * MS, true);
    deliver(
        &mut d,
        vec![srv.feed_state(1, &[(0, SlotState::Offline), (1, SlotState::Live)])],
        S,
    );
    check(&mut d, &mut srv, 2 * S, false);
    // Unsubscribe clears; entries for slots outside the set are ignored.
    deliver(
        &mut d,
        vec![srv.feed_state(1, &[(0, SlotState::Live), (1, SlotState::Live)])],
        3 * S,
    );
    mk(&mut d, &srv, 3 * S);
    d.set_subscriptions(vec![sub(1, "a")], 3 * S).unwrap();
    d.set_subscriptions(vec![sub(0, "a"), sub(1, "a")], 3 * S)
        .unwrap();
    check(&mut d, &mut srv, 4 * S, false);
    d.set_subscriptions(vec![sub(1, "a")], 5 * S).unwrap();
    mk(&mut d, &srv, 5 * S);
    assert_eq!(d.stats().clock_map_entries_ignored, 1);
    // A lost connection clears (SWIRL-172).
    d.set_subscriptions(vec![sub(0, "a"), sub(1, "a")], 6 * S)
        .unwrap();
    mk(&mut d, &srv, 6 * S);
    let mut t = 6 * S;
    while d.connection() != Connection::Lost && t < 20 * S {
        t += 100 * MS;
        poll(&mut d, t);
    }
    assert_eq!(d.connection(), Connection::Lost);
    check(&mut d, &mut srv, 23 * S, false);
}

#[test]
fn a_malformed_clock_map_is_a_decode_error() {
    let (mut d, srv) = echoed(&[(0, SlotState::Live)]);
    for payload in [&[0u8][..], &[1, 0], &[1, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0]] {
        let dg = srv.seal(Body::Control(Control {
            command: CMD_CLOCK_MAP,
            payload,
        }));
        deliver(&mut d, vec![dg], 10 * MS);
    }
    let s = d.stats();
    assert_eq!((s.decode_errors, s.clock_maps), (3, 0));
}

#[test]
fn an_unknown_control_command_is_ignored() {
    // What a plugin from before SWIRL-101 does with CLOCK_MAP (§4.4): a
    // command it does not know changes nothing and is no error.
    let (mut d, srv) = echoed(&[(0, SlotState::Live)]);
    let before = d.stats();
    let dg = srv.seal(Body::Control(Control {
        command: 0x0105,
        payload: &[1, 2, 3],
    }));
    deliver(&mut d, vec![dg], 10 * MS);
    let s = d.stats();
    assert_eq!(s.decode_errors, before.decode_errors);
    assert_eq!(s.clock_maps, before.clock_maps);
    assert_eq!(s.feed_states, before.feed_states);
    assert!(events(&mut d).is_empty());
}

/// SWIRL-137: the feed ends (Offline) while the receiver still holds its
/// last ~300 ms of frames; they play out with their map, which goes once
/// the plugin latency has passed.
#[test]
fn frames_held_at_offline_keep_their_map() {
    let (mut d, mut srv) = echoed(&[(0, SlotState::Live)]);
    let start = sync_by_heartbeats(&mut d, &mut srv);
    let n = 31;
    let frames = run_frames(&mut d, &mut srv, start, n, |d, srv, i, t| {
        match i {
            0 => deliver(d, vec![srv.clock_map(&[entry(0, start + K, true)])], t),
            // After frame 29; frame 30 comes after the state (not expected
            // from the ingest) and is not checked.
            30 => deliver(d, vec![srv.feed_state(1, &[(0, SlotState::Offline)])], t),
            _ => {}
        }
    });
    assert_eq!(frames.len() as u64, n);
    assert!(
        frames[..30]
            .iter()
            .all(|(_, _, c)| c.original_capture_ts.is_some()),
        "every frame held at the Offline mapped"
    );
    assert!(d.ended_maps.is_empty(), "the map is dropped after the tail");
    assert!(d.clock_maps.lookup(0, u64::MAX).is_none());
}

/// SWIRL-174: every set announces CAP_PTS_OFFSET; a frame in decode order
/// keeps its pts_offset, and its timing is that of its presentation time.
#[test]
fn reordered_frames_keep_their_offset_and_time_their_presentation() {
    let (mut d, mut srv) = echoed(&[(0, SlotState::Live)]);
    let mut d2 = downlink();
    d2.set_subscriptions(vec![sub(0, "k")], 0).unwrap();
    let parts = Server::new().receive(poll(&mut d2, 0), 0).parts;
    assert!(!parts.is_empty());
    assert!(parts.iter().all(|p| p.caps == CAP_PTS_OFFSET));

    let start = sync_by_heartbeats(&mut d, &mut srv);
    let r = start + K;
    deliver(&mut d, vec![srv.clock_map(&[entry(0, r, true)])], start);
    // I (shown 66.7 ms after its decode time), then P (133.3 ms).
    let offsets = [66_667u32, 133_333];
    for (i, off) in offsets.into_iter().enumerate() {
        let t = if i == 0 {
            FrameType::VideoKey
        } else {
            FrameType::VideoDelta
        };
        let dgs = srv.frame_shown_later(0, t, 40, r + i as u64 * 33 * MS, off);
        deliver(&mut d, dgs, start + MS);
    }
    let mut got = Vec::new();
    for t in (start..start + S).step_by(MS as usize) {
        srv.receive(poll(&mut d, t), t);
        for e in events(&mut d) {
            if let Event::Frame(f, c) = e {
                got.push((f, c));
            }
        }
    }
    assert_eq!(got.len(), 2);
    for (i, (f, c)) in got.iter().enumerate() {
        let decode = r + i as u64 * 33 * MS;
        let shown = decode + u64::from(offsets[i]);
        assert_eq!((f.capture_ts, f.pts_offset), (decode, offsets[i]));
        assert_eq!(
            c.original_capture_ts,
            Some((shown as i64 + TS_OFFSET) as u64)
        );
        assert_eq!(c.captured_local_us, Some((shown - K) as i64 - C2R));
    }
}
