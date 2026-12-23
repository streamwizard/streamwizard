// SPDX-License-Identifier: MIT
use protocol::{
    Assembled, FrameInfo, KeyframeRequest, OutputKey, Sender, SlotStatus, SubscribeAssembler,
    SubscribePart, fragment,
};

use super::*;

mod ingest_clock;
mod key_change;
mod keyframe_requests;
mod lost_state;

const SID: u64 = 0x5726_0000_0000_00aa;
const SECRET: [u8; 32] = [0x42; 32];
const MS: u64 = 1_000;
const S: u64 = 1_000_000;

fn sub(slot: u8, k: &str) -> Subscription {
    Subscription {
        slot,
        key: OutputKey::new(k).unwrap(),
    }
}

/// The ingest's end, enough for the tests.
struct Server {
    sealer: Sealer,
    opener: Opener,
    assembler: SubscribeAssembler,
    sender: Sender,
    next_seq: u32,
    frame_seq: BTreeMap<u8, u32>,
}

/// What the server got in one batch.
#[derive(Debug, Default)]
struct Got {
    heartbeats: Vec<Probe>,
    parts: Vec<SubscribePart>,
    /// Slots of each `KEYFRAME_REQUEST`.
    keyframe_requests: Vec<Vec<u8>>,
    acks: usize,
    nacks: usize,
    probes: usize,
    other: usize,
}

impl Server {
    fn new() -> Self {
        let keys = SessionKeys::derive(&SECRET, SID, Role::PluginServer);
        Self {
            sealer: keys.sealer,
            opener: keys.opener,
            assembler: SubscribeAssembler::new(),
            sender: Sender::new(ReliabilityConfig::plugin()).unwrap(),
            next_seq: 0,
            frame_seq: BTreeMap::new(),
        }
    }

    fn seal(&self, body: Body<'_>) -> Vec<u8> {
        let packet = Packet {
            link_id: 0,
            session_id: SID,
            tx_counter: 0,
            body,
        };
        let mut buf = vec![0u8; MAX_DATAGRAM];
        let n = self.sealer.seal(&packet, &mut buf).unwrap().len;
        buf.truncate(n);
        buf
    }

    fn receive(&mut self, datagrams: Vec<Vec<u8>>, now_us: u64) -> Got {
        let mut got = Got::default();
        for mut d in datagrams {
            let p = self.opener.open(&mut d).unwrap();
            match &p.body {
                Body::Probe(pr) if pr.probe_id & HEARTBEAT_ID_BIT != 0 => got.heartbeats.push(*pr),
                Body::Probe(pr) => {
                    got.probes += 1;
                    self.sender.on_probe(pr, now_us);
                }
                Body::Control(c) if c.command == CMD_SUBSCRIBE_SET => {
                    got.parts.push(SubscribePart::decode(c).unwrap())
                }
                Body::Control(c) if c.command == CMD_KEYFRAME_REQUEST => got
                    .keyframe_requests
                    .push(KeyframeRequest::decode(c).unwrap().slots),
                Body::Ack(a) => {
                    got.acks += 1;
                    self.sender.on_ack(a);
                }
                Body::Nack(n) => {
                    got.nacks += 1;
                    self.sender.on_nack(n, now_us);
                }
                _ => got.other += 1,
            }
        }
        got
    }

    fn feed_state(&self, version: u32, slots: &[(u8, SlotState)]) -> Vec<u8> {
        let fs = FeedState {
            version,
            slots: slots
                .iter()
                .map(|&(slot, state)| SlotStatus { slot, state })
                .collect(),
        };
        let mut payload = [0u8; 256];
        let n = fs.encode(&mut payload).unwrap();
        self.seal(Body::Control(Control {
            command: CMD_FEED_STATE,
            payload: &payload[..n],
        }))
    }

    /// One frame on `slot` as `DATA` datagrams.
    fn frame(&mut self, slot: u8, t: FrameType, len: usize, now_us: u64) -> Vec<Vec<u8>> {
        self.frame_shown_later(slot, t, len, now_us, 0)
    }

    /// [`Self::frame`] presented `pts_offset` µs after `now_us` (SWIRL-174).
    fn frame_shown_later(
        &mut self,
        slot: u8,
        t: FrameType,
        len: usize,
        now_us: u64,
        pts_offset: u32,
    ) -> Vec<Vec<u8>> {
        let seq = self.frame_seq.entry(slot).or_insert(0);
        let info = FrameInfo {
            feed_id: slot,
            frame_seq: *seq,
            capture_ts: now_us,
            frame_type: t,
            priority: 0,
            pts_offset,
        };
        *seq += 1;
        let data = vec![slot; len];
        let mut out = Vec::new();
        for p in fragment(info, &data, &mut self.next_seq).unwrap() {
            out.push(self.seal(Body::Data(p)));
            self.sender.on_data_sent(&p, now_us);
        }
        out
    }
}

fn downlink() -> Downlink {
    Downlink::new(SID, &SECRET, DownlinkConfig::default()).unwrap()
}

fn poll(d: &mut Downlink, now: u64) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    d.poll(now, &mut out).unwrap();
    out
}

fn deliver(d: &mut Downlink, datagrams: Vec<Vec<u8>>, now: u64) {
    for mut dg in datagrams {
        d.on_datagram(&mut dg, now).unwrap();
    }
}

fn events(d: &mut Downlink) -> Vec<Event> {
    std::iter::from_fn(|| d.poll_event()).collect()
}

fn states(evs: &[Event]) -> Vec<(u8, SlotState)> {
    evs.iter()
        .filter_map(|e| match e {
            Event::State { slot, state } => Some((*slot, *state)),
            _ => None,
        })
        .collect()
}

#[test]
fn first_poll_sends_heartbeat_and_set() {
    let mut d = downlink();
    let mut srv = Server::new();
    assert_eq!(
        d.set_subscriptions(vec![sub(2, "b"), sub(0, "a")], 0),
        Ok(1)
    );
    let got = srv.receive(poll(&mut d, 0), 0);
    assert_eq!(got.heartbeats.len(), 1);
    assert_eq!(got.parts.len(), 1);
    let Assembled::Complete(set) = srv.assembler.push(got.parts[0].clone()).unwrap() else {
        panic!("one part");
    };
    assert_eq!(set.entries, [sub(0, "a"), sub(2, "b")], "sorted by slot");
    assert_eq!(d.subscription_version(), Some((1, false)));
    // Invalid sets are refused and change nothing.
    assert_eq!(
        d.set_subscriptions(vec![sub(1, "a"), sub(1, "b")], 0),
        Err(Invalid::SlotOrder)
    );
    assert_eq!(
        d.set_subscriptions((0..65).map(|i| sub(i, "k")).collect(), 0),
        Err(Invalid::TooManySubscriptions { count: 65, max: 64 })
    );
    assert_eq!(d.subscription_version(), Some((1, false)));
    // The same set again is no new version.
    assert_eq!(
        d.set_subscriptions(vec![sub(0, "a"), sub(2, "b")], 0),
        Ok(1)
    );
}

#[test]
fn set_is_resent_with_backoff_until_echoed() {
    let mut d = downlink();
    let mut srv = Server::new();
    d.set_subscriptions(vec![sub(0, "a")], 0).unwrap();
    let mut sent_at = Vec::new();
    let mut t = 0;
    while t <= 9 * S {
        let got = srv.receive(poll(&mut d, t), t);
        if !got.parts.is_empty() {
            sent_at.push(t / MS);
        }
        if t == 8 * S {
            deliver(
                &mut d,
                vec![srv.feed_state(1, &[(0, SlotState::Offline)])],
                t,
            );
        }
        t += 10 * MS;
    }
    // 0, +0.5 s, +1 s, +2 s, +4 s; echoed at 8 s: nothing after.
    assert_eq!(sent_at, [0, 500, 1500, 3500, 7500]);
    assert_eq!(d.subscription_version(), Some((1, true)));
    assert_eq!(
        states(&events(&mut d)),
        [(0, SlotState::Offline)],
        "first state of the slot"
    );
    // The backoff is capped at the heartbeat interval.
    let mut d = downlink();
    let mut srv = Server::new();
    d.set_subscriptions(vec![sub(0, "a")], 0).unwrap();
    let mut sent_at = Vec::new();
    let mut t = 0;
    while t <= 30 * S {
        let got = srv.receive(poll(&mut d, t), t);
        if !got.parts.is_empty() {
            sent_at.push(t / MS);
        }
        t += 10 * MS;
    }
    assert_eq!(
        sent_at,
        [0, 500, 1500, 3500, 7500, 12_500, 17_500, 22_500, 27_500]
    );
}

#[test]
fn state_events_only_for_changes_and_the_current_version() {
    let mut d = downlink();
    let srv = Server::new();
    d.set_subscriptions(vec![sub(0, "a"), sub(1, "b")], 0)
        .unwrap();
    poll(&mut d, 0);
    deliver(
        &mut d,
        vec![srv.feed_state(1, &[(0, SlotState::Offline), (1, SlotState::UnknownKey)])],
        10,
    );
    let evs = events(&mut d);
    assert_eq!(evs[0], Event::Connection(Connection::Connected));
    assert_eq!(
        states(&evs),
        [(0, SlotState::Offline), (1, SlotState::UnknownKey)]
    );
    // The same state (heartbeat reply): no events.
    deliver(
        &mut d,
        vec![srv.feed_state(1, &[(0, SlotState::Offline), (1, SlotState::UnknownKey)])],
        20,
    );
    assert!(events(&mut d).is_empty());
    deliver(
        &mut d,
        vec![srv.feed_state(1, &[(0, SlotState::Live), (1, SlotState::UnknownKey)])],
        30,
    );
    assert_eq!(states(&events(&mut d)), [(0, SlotState::Live)]);

    // A new set: states of an older version are ignored.
    d.set_subscriptions(vec![sub(0, "a")], 40).unwrap();
    assert_eq!(d.slot_states().len(), 1, "slot 1 is gone");
    deliver(
        &mut d,
        vec![srv.feed_state(1, &[(0, SlotState::Offline), (1, SlotState::UnknownKey)])],
        50,
    );
    assert!(states(&events(&mut d)).is_empty());
    assert_eq!(d.subscription_version(), Some((2, false)));
    deliver(
        &mut d,
        vec![srv.feed_state(2, &[(0, SlotState::Offline)])],
        60,
    );
    assert_eq!(states(&events(&mut d)), [(0, SlotState::Offline)]);
}

#[test]
fn version_zero_after_an_ingest_reset_resends_the_set() {
    let mut d = downlink();
    let mut srv = Server::new();
    d.set_subscriptions(vec![sub(0, "a")], 0).unwrap();
    poll(&mut d, 0);
    deliver(
        &mut d,
        vec![srv.feed_state(1, &[(0, SlotState::Live)])],
        10 * MS,
    );
    events(&mut d);
    // Echoed: the next polls send nothing (the heartbeat is due at 5 s).
    assert!(srv.receive(poll(&mut d, 3 * S), 3 * S).parts.is_empty());
    // The ingest forgot the connection: version 0, no slots.
    deliver(&mut d, vec![srv.feed_state(0, &[])], 5 * S);
    assert_eq!(d.subscription_version(), Some((1, false)));
    let got = srv.receive(poll(&mut d, 5 * S), 5 * S);
    assert_eq!(got.parts.len(), 1, "resent at once");
    assert_eq!(got.parts[0].version, 1);
    assert!(
        states(&events(&mut d)).is_empty(),
        "the state of version 0 is not used"
    );
}

#[test]
fn idle_connection_sends_only_heartbeats() {
    let mut d = downlink();
    let mut srv = Server::new();
    d.set_subscriptions(vec![sub(0, "a"), sub(1, "x"), sub(2, "y")], 0)
        .unwrap();
    let mut t = 0;
    let mut heartbeats = 0;
    let mut other = 0;
    // The server answers every heartbeat with a reply and FEED_STATE.
    while t <= 60 * S {
        let got = srv.receive(poll(&mut d, t), t);
        other += got.parts.len() + got.acks + got.nacks + got.probes + got.other;
        for hb in &got.heartbeats {
            heartbeats += 1;
            let reply = protocol::reliability::probe_reply(hb, t).unwrap();
            let mut answer = vec![srv.seal(Body::Probe(reply))];
            if !got.parts.is_empty() || heartbeats > 0 {
                answer.push(srv.feed_state(
                    1,
                    &[
                        (0, SlotState::Offline),
                        (1, SlotState::UnknownKey),
                        (2, SlotState::UnknownKey),
                    ],
                ));
            }
            deliver(&mut d, answer, t + MS);
        }
        t = d.next_timeout().max(t + MS);
    }
    assert_eq!(other, 1, "the set, once");
    assert_eq!(heartbeats, 13, "every 5 s for 60 s");
    let s = d.stats();
    assert_eq!(s.datagrams_out, 13 + 1);
    assert_eq!((s.acks_sent, s.nacks_sent, s.probes_sent), (0, 0, 0));
    assert_eq!(s.heartbeat_replies, 13);
    assert_eq!(d.connection(), Connection::Connected);
}

#[test]
fn frames_are_released_in_order_per_slot() {
    let mut d = downlink();
    let mut srv = Server::new();
    d.set_subscriptions(vec![sub(0, "a"), sub(5, "a")], 0)
        .unwrap();
    srv.receive(poll(&mut d, 0), 0);
    let types = [
        FrameType::VideoConfig,
        FrameType::VideoKey,
        FrameType::Audio,
        FrameType::VideoDelta,
        FrameType::Audio,
        FrameType::VideoDelta,
    ];
    let mut t = 10 * MS;
    let mut acks = 0;
    for (i, ft) in types.iter().enumerate() {
        for slot in [0, 5] {
            let dgs = srv.frame(slot, *ft, 100 + i * 1000, t);
            deliver(&mut d, dgs, t + MS);
        }
        acks += srv.receive(poll(&mut d, t + 2 * MS), t + 2 * MS).acks;
        t += 33 * MS;
    }
    // Released after the 300 ms budget.
    let mut frames = Vec::new();
    while t < 2 * S {
        acks += srv.receive(poll(&mut d, t), t).acks;
        frames.extend(events(&mut d).into_iter().filter_map(|e| match e {
            Event::Frame(f, _) => Some(f),
            _ => None,
        }));
        t += 10 * MS;
    }
    for slot in [0, 5] {
        let got: Vec<_> = frames
            .iter()
            .filter(|f| f.feed_id == slot)
            .map(|f| (f.frame_type, f.data.len()))
            .collect();
        let want: Vec<_> = types
            .iter()
            .enumerate()
            .map(|(i, t)| (*t, 100 + i * 1000))
            .collect();
        assert_eq!(got, want, "slot {slot}");
    }
    assert!(acks > 0, "the receiver ACKs");
    assert_eq!(d.stats().frames, 12);
    assert_eq!(srv.sender.buffered_packets(), 0, "everything ACKed");
}

#[test]
fn lost_video_gates_deltas_until_the_next_keyframe() {
    let mut d = downlink();
    let mut srv = Server::new();
    d.set_subscriptions(vec![sub(0, "a")], 0).unwrap();
    srv.receive(poll(&mut d, 0), 0);
    let mut t = 10 * MS;
    let plan = [
        (FrameType::VideoConfig, true),
        (FrameType::VideoKey, true),
        (FrameType::VideoDelta, false), // lost, never retransmitted
        (FrameType::VideoDelta, true),
        (FrameType::Audio, true),
        (FrameType::VideoKey, true),
        (FrameType::VideoDelta, true),
    ];
    for (ft, deliver_it) in plan {
        let dgs = srv.frame(0, ft, 50, t);
        if deliver_it {
            deliver(&mut d, dgs, t + MS);
        }
        // NACKs are ignored: the server never resends.
        let mut out = Vec::new();
        d.poll(t + 2 * MS, &mut out).unwrap();
        t += 33 * MS;
    }
    let mut got = Vec::new();
    while t < 3 * S {
        let mut out = Vec::new();
        d.poll(t, &mut out).unwrap();
        for e in events(&mut d) {
            if let Event::Frame(f, _) = e {
                got.push(f.frame_type);
            }
        }
        t += 10 * MS;
    }
    use FrameType::*;
    assert_eq!(got, [VideoConfig, VideoKey, Audio, VideoKey, VideoDelta]);
    assert_eq!(d.stats().frames_gated, 1);
    assert!(d.stats().frames_lost >= 1);
    assert!(d.stats().nacks_sent >= 1, "the loss was NACKed");
}

/// A downlink whose set (slots on key "a") is echoed with these states.
fn echoed(states: &[(u8, SlotState)]) -> (Downlink, Server) {
    let mut d = downlink();
    let mut srv = Server::new();
    d.set_subscriptions(states.iter().map(|&(s, _)| sub(s, "a")).collect(), 0)
        .unwrap();
    srv.receive(poll(&mut d, 0), 0);
    deliver(&mut d, vec![srv.feed_state(1, states)], MS);
    events(&mut d);
    assert_eq!(d.subscription_version(), Some((1, true)));
    (d, srv)
}
