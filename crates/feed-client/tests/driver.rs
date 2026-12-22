// SPDX-License-Identifier: MIT
//! The driver over real localhost UDP against a minimal ingest end built
//! from the `protocol` crate.

use std::net::UdpSocket;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use feed_client::{
    Callbacks, Client, ClientConfig, Connection, OutputKey, RunState, SlotState, Stopped,
    SubscribeError, Subscription,
};
use protocol::{
    Body, CMD_FEED_STATE, CMD_KEYFRAME_REQUEST, CMD_SUBSCRIBE_SET, Control, FeedState,
    KeyframeRequest, MAX_DATAGRAM, Packet, Role, SessionKeys, SlotStatus, SubscribePart,
};
use zeroize::Zeroizing;

const SID: u64 = 0x5726_0000_0000_0d01;
const SECRET: [u8; 32] = [0x17; 32];

#[derive(Default)]
struct Log {
    connection: Vec<Connection>,
    states: Vec<(u8, SlotState)>,
    after_stop: bool,
    failed: usize,
    /// A callback after `on_failed`.
    after_failed: bool,
}

struct Record {
    log: Arc<Mutex<Log>>,
    stopped: Arc<AtomicBool>,
    /// Panic in `on_connection(Connected)`: the client thread fails.
    panic_on_connected: bool,
}

impl Record {
    fn check(&self) {
        let mut l = self.log.lock().unwrap();
        if self.stopped.load(Ordering::SeqCst) {
            l.after_stop = true;
        }
        if l.failed > 0 {
            l.after_failed = true;
        }
    }
}

impl Callbacks for Record {
    fn on_connection(&mut self, c: Connection) {
        self.check();
        self.log.lock().unwrap().connection.push(c);
        if self.panic_on_connected && c == Connection::Connected {
            panic!("test: a callback panics (expected)");
        }
    }
    fn on_feed_state(&mut self, slot: u8, state: SlotState) {
        self.check();
        self.log.lock().unwrap().states.push((slot, state));
    }
    fn on_failed(&mut self) {
        self.check();
        self.log.lock().unwrap().failed += 1;
    }
}

/// Receives until a `SUBSCRIBE_SET` part arrives; returns it and the
/// client's address.
fn recv_subscribe_part(
    server: &UdpSocket,
    opener: &mut protocol::Opener,
) -> (SubscribePart, std::net::SocketAddr) {
    let mut buf = [0u8; 2048];
    let end = Instant::now() + Duration::from_secs(3);
    while Instant::now() < end {
        let Ok((n, src)) = server.recv_from(&mut buf) else {
            continue;
        };
        let p = opener.open(&mut buf[..n]).unwrap();
        if let Body::Control(c) = &p.body
            && c.command == CMD_SUBSCRIBE_SET
        {
            return (SubscribePart::decode(c).unwrap(), src);
        }
    }
    panic!("no SUBSCRIBE_SET");
}

/// Sends a `FEED_STATE` for `version` like the ingest.
fn send_feed_state(
    server: &UdpSocket,
    sealer: &protocol::Sealer,
    to: std::net::SocketAddr,
    version: u32,
    slots: Vec<SlotStatus>,
) {
    let fs = FeedState { version, slots };
    let mut payload = [0u8; 64];
    let n = fs.encode(&mut payload).unwrap();
    let packet = Packet {
        link_id: 0,
        session_id: SID_FAIL,
        tx_counter: 0,
        body: Body::Control(Control {
            command: CMD_FEED_STATE,
            payload: &payload[..n],
        }),
    };
    let mut out = [0u8; MAX_DATAGRAM];
    let n = sealer.seal(&packet, &mut out).unwrap().len;
    server.send_to(&out[..n], to).unwrap();
}

fn sub(slot: u8, k: &str) -> Subscription {
    Subscription {
        slot,
        key: OutputKey::new(k).unwrap(),
    }
}

fn wait_for(timeout: Duration, mut f: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + timeout;
    while Instant::now() < end {
        if f() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    f()
}

#[test]
fn subscribes_gets_state_and_stops_cleanly() {
    let server = UdpSocket::bind("127.0.0.1:0").unwrap();
    server
        .set_read_timeout(Some(Duration::from_millis(200)))
        .unwrap();
    let keys = SessionKeys::derive(&SECRET, SID, Role::PluginServer);
    let (sealer, mut opener) = (keys.sealer, keys.opener);

    let log = Arc::new(Mutex::new(Log::default()));
    let stopped = Arc::new(AtomicBool::new(false));
    let client = Client::start(
        ClientConfig::new(SID, Zeroizing::new(SECRET), server.local_addr().unwrap()),
        Box::new(Record {
            log: log.clone(),
            stopped: stopped.clone(),
            panic_on_connected: false,
        }),
    )
    .unwrap();
    assert_eq!(
        client.set_subscriptions(vec![sub(3, "a"), sub(3, "b")]),
        Err(SubscribeError::Invalid(protocol::Invalid::SlotOrder))
    );
    client
        .set_subscriptions(vec![sub(3, "out-1"), sub(1, "bogus")])
        .unwrap();

    // Heartbeat and the set arrive; answer like the ingest.
    let mut buf = [0u8; 2048];
    let mut part = None;
    let mut heartbeat = false;
    let mut from = None;
    let end = Instant::now() + Duration::from_secs(3);
    while (part.is_none() || !heartbeat) && Instant::now() < end {
        let Ok((n, src)) = server.recv_from(&mut buf) else {
            continue;
        };
        from = Some(src);
        let p = opener.open(&mut buf[..n]).unwrap();
        match &p.body {
            Body::Probe(_) => heartbeat = true,
            Body::Control(c) if c.command == CMD_SUBSCRIBE_SET => {
                part = Some(SubscribePart::decode(c).unwrap())
            }
            other => panic!("unexpected {other:?}"),
        }
    }
    let part = part.expect("SUBSCRIBE_SET");
    assert!(heartbeat);
    assert_eq!(
        part.entries.iter().map(|e| e.slot).collect::<Vec<_>>(),
        [1, 3]
    );
    let fs = FeedState {
        version: part.version,
        slots: vec![
            SlotStatus {
                slot: 1,
                state: SlotState::UnknownKey,
            },
            SlotStatus {
                slot: 3,
                state: SlotState::Live,
            },
        ],
    };
    let mut payload = [0u8; 64];
    let n = fs.encode(&mut payload).unwrap();
    let packet = Packet {
        link_id: 0,
        session_id: SID,
        tx_counter: 0,
        body: Body::Control(Control {
            command: CMD_FEED_STATE,
            payload: &payload[..n],
        }),
    };
    let mut out = [0u8; MAX_DATAGRAM];
    let n = sealer.seal(&packet, &mut out).unwrap().len;
    server.send_to(&out[..n], from.unwrap()).unwrap();

    assert!(wait_for(Duration::from_secs(2), || log
        .lock()
        .unwrap()
        .states
        .len()
        == 2));
    {
        let l = log.lock().unwrap();
        assert_eq!(l.connection, [Connection::Connected]);
        assert_eq!(l.states, [(1, SlotState::UnknownKey), (3, SlotState::Live)]);
    }
    let s = client.stats();
    assert_eq!(s.run, RunState::Running);
    assert_eq!(s.connection, Connection::Connected);
    assert_eq!(s.downlink.feed_states, 1);

    // A keyframe request for the live slot goes out at once; the slot with
    // an unknown key is ignored.
    client.request_keyframe(1).unwrap();
    client.request_keyframe(3).unwrap();
    let asked = Instant::now();
    let mut requested = None;
    while requested.is_none() && asked.elapsed() < Duration::from_secs(2) {
        let Ok((n, _)) = server.recv_from(&mut buf) else {
            continue;
        };
        let p = opener.open(&mut buf[..n]).unwrap();
        if let Body::Control(c) = &p.body
            && c.command == CMD_KEYFRAME_REQUEST
        {
            requested = Some((KeyframeRequest::decode(c).unwrap().slots, asked.elapsed()));
        }
    }
    let (slots, after) = requested.expect("KEYFRAME_REQUEST");
    assert_eq!(slots, [3]);
    assert!(
        after < Duration::from_millis(200),
        "sent at once: {after:?}"
    );
    assert!(wait_for(Duration::from_secs(1), || client
        .stats()
        .downlink
        .keyframe_requests
        == 1));

    let s = client.stop();
    stopped.store(true, Ordering::SeqCst);
    assert_eq!(s.run, RunState::Stopped);
    assert!(!client.is_running());
    assert_eq!(
        client.set_subscriptions(vec![sub(0, "x")]),
        Err(SubscribeError::Stopped)
    );
    assert_eq!(client.request_keyframe(3), Err(Stopped));
    // Datagrams after the stop reach no callback.
    server.send_to(&out[..n], from.unwrap()).unwrap();
    std::thread::sleep(Duration::from_millis(200));
    assert!(!log.lock().unwrap().after_stop);
    assert_eq!(log.lock().unwrap().failed, 0, "a stop is not a failure");
    client.stop(); // idempotent
}

const SID_FAIL: u64 = 0x5726_0000_0000_0d02;
const SECRET_FAIL: [u8; 32] = [0x18; 32];

// SWIRL-130: a client thread that fails (here: a caught panic in a
// callback) publishes `Failed`, calls `on_failed` once as its last
// callback, and its receive thread ends by itself, so the stop that tears
// it down is quick. Before SWIRL-130 no callback came at all and the stats
// kept the last connection state (`Connected`), so a host that only
// listened to callbacks never noticed.
#[test]
fn a_failed_client_reports_once_and_ends_its_threads() {
    let server = UdpSocket::bind("127.0.0.1:0").unwrap();
    server
        .set_read_timeout(Some(Duration::from_millis(200)))
        .unwrap();
    let keys = SessionKeys::derive(&SECRET_FAIL, SID_FAIL, Role::PluginServer);
    let (sealer, mut opener) = (keys.sealer, keys.opener);
    let log = Arc::new(Mutex::new(Log::default()));
    let client = Client::start(
        ClientConfig::new(
            SID_FAIL,
            Zeroizing::new(SECRET_FAIL),
            server.local_addr().unwrap(),
        ),
        Box::new(Record {
            log: log.clone(),
            stopped: Arc::new(AtomicBool::new(false)),
            panic_on_connected: true,
        }),
    )
    .unwrap();
    client.set_subscriptions(vec![sub(2, "out-1")]).unwrap();
    let (part, from) = recv_subscribe_part(&server, &mut opener);
    let failed_at = Instant::now();
    send_feed_state(
        &server,
        &sealer,
        from,
        part.version,
        vec![SlotStatus {
            slot: 2,
            state: SlotState::Live,
        }],
    );

    assert!(
        wait_for(Duration::from_secs(2), || log.lock().unwrap().failed > 0),
        "on_failed within 2 s"
    );
    assert!(failed_at.elapsed() < Duration::from_secs(2));
    let s = client.stats();
    assert_eq!(s.run, RunState::Failed);
    assert!(!client.is_running());
    // The connection field keeps its last value; `run` decides.
    assert_eq!(s.connection, Connection::Connected);
    assert_eq!(
        client.set_subscriptions(vec![sub(0, "x")]),
        Err(SubscribeError::Stopped)
    );
    assert_eq!(client.request_keyframe(2), Err(Stopped));

    // More datagrams reach no callback.
    send_feed_state(&server, &sealer, from, part.version, vec![]);
    // The receive thread polls every 100 ms; by now it has ended.
    std::thread::sleep(Duration::from_millis(400));
    let t = Instant::now();
    let s = client.stop();
    assert!(
        t.elapsed() < Duration::from_millis(50),
        "both threads had ended: stop took {:?}",
        t.elapsed()
    );
    assert_eq!(s.run, RunState::Failed, "a stop keeps the failure");
    let l = log.lock().unwrap();
    assert_eq!(l.connection, [Connection::Connected]);
    assert_eq!(l.failed, 1, "exactly once");
    assert!(!l.after_failed, "on_failed is the last callback");
}

#[test]
fn unreachable_ingest_keeps_heartbeating_and_stops() {
    // A port nobody listens on.
    let closed = UdpSocket::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let client = Client::start(
        ClientConfig::new(SID, Zeroizing::new(SECRET), closed),
        Box::new(feed_client::NoCallbacks),
    )
    .unwrap();
    client.set_subscriptions(vec![sub(0, "out-1")]).unwrap();
    std::thread::sleep(Duration::from_millis(700));
    let s = client.stop();
    assert_eq!(s.run, RunState::Stopped);
    assert_eq!(s.connection, Connection::Connecting);
    assert_eq!(s.downlink.heartbeats, 1);
    // First send plus the 500 ms resend.
    assert_eq!(s.downlink.subscribe_parts_sent, 2);
}
