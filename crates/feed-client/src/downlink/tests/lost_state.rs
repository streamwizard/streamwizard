// SPDX-License-Identifier: MIT
use super::*;

// ---------- SWIRL-172: fast probing and the lost state ----------

/// What [`sim`] saw.
#[derive(Debug, Default)]
struct Sim {
    /// Heartbeat send times (µs).
    probes: Vec<u64>,
    /// Connection events with their time.
    connection: Vec<(u64, Connection)>,
}

/// Polls `d` every 10 ms in `from..to`. `alive(t)` decides whether the
/// server answers a heartbeat sent at `t` (at once, with a reply and a
/// `FEED_STATE` of version 1); `media(t)` whether it sends a frame on
/// slot 0 at `t` (every 30 ms).
fn sim(
    d: &mut Downlink,
    srv: &mut Server,
    from: u64,
    to: u64,
    alive: impl Fn(u64) -> bool,
    media: impl Fn(u64) -> bool,
) -> Sim {
    let mut out = Sim::default();
    let mut t = from;
    while t < to {
        if media(t) && (t / (10 * MS)).is_multiple_of(3) {
            let dgs = srv.frame(0, FrameType::Audio, 50, t);
            deliver(d, dgs, t);
        }
        let got = srv.receive(poll(d, t), t);
        for hb in &got.heartbeats {
            out.probes.push(t);
            if alive(t) {
                let reply = protocol::reliability::probe_reply(hb, t).unwrap();
                let answer = vec![
                    srv.seal(Body::Probe(reply)),
                    srv.feed_state(1, &[(0, SlotState::Live)]),
                ];
                deliver(d, answer, t);
            }
        }
        for e in events(d) {
            if let Event::Connection(c) = e {
                out.connection.push((t, c));
            }
        }
        t += 10 * MS;
    }
    out
}

/// Times in `v` that are in `from..to`.
fn within(v: &[u64], from: u64, to: u64) -> Vec<u64> {
    v.iter().copied().filter(|&t| t >= from && t < to).collect()
}

#[test]
fn a_healthy_idle_link_gets_only_the_heartbeat() {
    let (mut d, mut srv) = echoed(&[(0, SlotState::Live)]);
    let r = sim(&mut d, &mut srv, 10 * MS, 60 * S, |_| true, |_| false);
    // The first heartbeat went out at 0 (in `echoed`), answered by the
    // FEED_STATE there; then every 5 s.
    let want: Vec<u64> = (1..12).map(|i| i * 5 * S).collect();
    assert_eq!(r.probes, want);
    assert!(r.connection.is_empty(), "{:?}", r.connection);
    assert_eq!(d.stats().fast_probes, 0);
    assert_eq!(d.connection(), Connection::Connected);
}

#[test]
fn an_unanswered_probe_is_repeated_every_second_until_an_answer() {
    let (mut d, mut srv) = echoed(&[(0, SlotState::Live)]);
    // The ingest is silent from 9 s to 12.5 s: it misses the heartbeat at
    // 10 s and the fast probes at 11 and 12 s.
    let r = sim(
        &mut d,
        &mut srv,
        10 * MS,
        30 * S,
        |t| !(9 * S..12 * S + 500 * MS).contains(&t),
        |_| false,
    );
    // 5 s answered; 10, 11, 12 s unanswered; 13 s answered; then 18, 23,
    // 28 s.
    assert_eq!(
        r.probes,
        [
            5 * S,
            10 * S,
            11 * S,
            12 * S,
            13 * S,
            18 * S,
            23 * S,
            28 * S
        ]
    );
    assert_eq!(d.stats().fast_probes, 3);
    assert!(
        r.connection.is_empty(),
        "3 s without an answer is not lost: {:?}",
        r.connection
    );
}

#[test]
fn an_idle_link_is_lost_at_most_10_s_after_the_last_answer() {
    let (mut d, mut srv) = echoed(&[(0, SlotState::Live)]);
    // The last answer is to the heartbeat at 5 s; the ingest is gone
    // after 6 s.
    let r = sim(&mut d, &mut srv, 10 * MS, 30 * S, |t| t < 6 * S, |_| false);
    // Lost 5 s after the first unanswered probe (10 s): 10 s after the
    // last answer.
    assert_eq!(r.connection, [(15 * S, Connection::Lost)], "one event");
    assert_eq!(d.connection(), Connection::Lost);
    // Probing goes on every second while lost.
    let want: Vec<u64> = (10..30).map(|i| i * S).collect();
    assert_eq!(within(&r.probes, 6 * S, 30 * S), want);
    assert_eq!(d.stats().losses, 1);

    // The ingest answers again: Connected, then the 5 s heartbeat.
    let r = sim(&mut d, &mut srv, 30 * S, 50 * S, |_| true, |_| false);
    assert_eq!(r.connection, [(30 * S, Connection::Connected)]);
    assert_eq!(r.probes, [30 * S, 35 * S, 40 * S, 45 * S]);
}

#[test]
fn live_media_that_stops_is_lost_after_5_s() {
    let (mut d, mut srv) = echoed(&[(0, SlotState::Live)]);
    // Media and answers until 7 s, then nothing (the ingest is gone).
    let r = sim(
        &mut d,
        &mut srv,
        10 * MS,
        20 * S,
        |t| t < 7 * S,
        |t| t < 7 * S,
    );
    let last_data = 6 * S + 990 * MS; // the last 30 ms frame before 7 s
    assert_eq!(
        r.connection,
        [(last_data + 5 * S, Connection::Lost)],
        "5 s after the last DATA"
    );
    // A probe 1 s after the media stopped, then every second.
    assert_eq!(
        within(&r.probes, 7 * S, 20 * S),
        (0..13)
            .map(|i| last_data + S + i * S)
            .filter(|&t| t < 20 * S)
            .collect::<Vec<_>>()
    );
}

#[test]
fn media_that_stops_on_a_live_ingest_is_not_lost() {
    let (mut d, mut srv) = echoed(&[(0, SlotState::Live)]);
    // The phone stops at 7 s; the ingest stays and answers.
    let r = sim(&mut d, &mut srv, 10 * MS, 30 * S, |_| true, |t| t < 7 * S);
    assert!(r.connection.is_empty(), "{:?}", r.connection);
    let last_data = 6 * S + 990 * MS;
    // One probe 1 s after the media, answered; then the 5 s heartbeat
    // from there.
    let p = last_data + S;
    assert_eq!(
        within(&r.probes, 7 * S, 30 * S),
        [p, p + 5 * S, p + 10 * S, p + 15 * S, p + 20 * S]
    );
    assert_eq!(d.stats().fast_probes, 1);
}

#[test]
fn a_session_never_answered_is_lost_from_the_start() {
    let mut d = downlink();
    let mut srv = Server::new();
    d.set_subscriptions(vec![sub(0, "a")], 0).unwrap();
    let r = sim(&mut d, &mut srv, 0, 8 * S, |_| false, |_| false);
    assert_eq!(r.connection, [(5 * S, Connection::Lost)]);
    let want: Vec<u64> = (0..8).map(|i| i * S).collect();
    assert_eq!(r.probes, want);
}

#[test]
fn lost_timeout_is_configurable() {
    let config = DownlinkConfig {
        lost_timeout_us: 2 * S,
        ..DownlinkConfig::default()
    };
    let mut d = Downlink::new(SID, &SECRET, config).unwrap();
    let mut srv = Server::new();
    d.set_subscriptions(vec![sub(0, "a")], 0).unwrap();
    let r = sim(&mut d, &mut srv, 0, 4 * S, |_| false, |_| false);
    assert_eq!(r.connection, [(2 * S, Connection::Lost)]);
}

#[test]
fn foreign_keys_do_not_open() {
    let mut d = downlink();
    // A phone-role server key with the same secret and session.
    let keys = SessionKeys::derive(&SECRET, SID, Role::Server);
    let packet = Packet {
        link_id: 0,
        session_id: SID,
        tx_counter: 0,
        body: Body::Probe(Probe {
            probe_id: 1,
            is_reply: false,
            send_ts: 0,
            echo_ts: 0,
        }),
    };
    let mut buf = vec![0u8; MAX_DATAGRAM];
    let n = keys.sealer.seal(&packet, &mut buf).unwrap().len;
    assert_eq!(d.on_datagram(&mut buf[..n], 0), Err(OpenError::AuthFailed));
    assert_eq!(d.stats().open_errors, 1);
    assert_eq!(d.connection(), Connection::Connecting);
    assert!(events(&mut d).is_empty());
}
