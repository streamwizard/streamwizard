//! SWIRL-128: a phone session that idles out keeps its key state (transmit
//! counter, replay window) for the life of the process, and parked keys are
//! bounded (expiry, revocation, caps). Real localhost UDP against a
//! wiremock rest-api, as in `receiver.rs`.

mod common;

use std::collections::BTreeSet;
use std::net::SocketAddr;
use std::time::{Duration, Instant};

use common::*;
use ingest::session::SessionId;
use protocol::{
    Body, ClearHeader, ClientVersion, LinkHello, LinkKind, MAX_DATAGRAM, Packet, Probe, Role,
    SessionKeys,
};
use time::OffsetDateTime;
use tokio::net::UdpSocket;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// A phone on raw session keys: sends `LINK_HELLO` and `PROBE` requests
/// (each one answered by a `PROBE` reply) and records every datagram it
/// sends and every server counter it sees.
struct ProbePhone {
    keys: SessionKeys,
    socket: UdpSocket,
    to: SocketAddr,
    epoch: Instant,
    next_probe: u32,
    /// Every datagram sent, as on the wire.
    sent: Vec<Vec<u8>>,
    /// Clear-header `tx_counter` of every server datagram, authentic or not.
    counters: Vec<u64>,
    authentic: u64,
    rejected: u64,
}

impl ProbePhone {
    async fn new(to: SocketAddr, id: SessionId, secret: [u8; 32]) -> Self {
        Self {
            keys: SessionKeys::derive(&secret, id.get(), Role::Phone),
            socket: UdpSocket::bind("127.0.0.1:0").await.unwrap(),
            to,
            epoch: Instant::now(),
            next_probe: 0,
            sent: Vec::new(),
            counters: Vec::new(),
            authentic: 0,
            rejected: 0,
        }
    }

    fn now_us(&self) -> u64 {
        self.epoch.elapsed().as_micros() as u64
    }

    async fn send(&mut self, body: Body<'_>) {
        let packet = Packet {
            link_id: 0,
            session_id: self.keys.sealer.session_id(),
            tx_counter: 0,
            body,
        };
        let mut buf = vec![0u8; MAX_DATAGRAM];
        let sealed = self.keys.sealer.seal(&packet, &mut buf).unwrap();
        buf.truncate(sealed.len);
        self.socket.send_to(&buf, self.to).await.unwrap();
        self.sent.push(buf);
    }

    async fn hello(&mut self) {
        let send_ts = self.now_us();
        self.send(Body::LinkHello(LinkHello {
            link_kind: LinkKind::Wifi,
            client_version: ClientVersion {
                major: 0,
                minor: 1,
                patch: 0,
            },
            send_ts,
            first_seq: 0,
        }))
        .await;
    }

    async fn probe(&mut self) {
        let send_ts = self.now_us();
        let probe_id = self.next_probe;
        self.next_probe += 1;
        self.send(Body::Probe(Probe {
            probe_id,
            is_reply: false,
            send_ts,
            echo_ts: 0,
        }))
        .await;
    }

    /// Receives until `want` authentic datagrams arrived or nothing came
    /// for `quiet`. Returns the authentic ones.
    async fn recv(&mut self, want: u64, quiet: Duration) -> u64 {
        let mut buf = vec![0u8; 2048];
        let mut n = 0;
        while n < want {
            match tokio::time::timeout(quiet, self.socket.recv_from(&mut buf)).await {
                Ok(Ok((len, _))) => {
                    let d = &mut buf[..len];
                    if let Ok(h) = ClearHeader::decode(d) {
                        self.counters.push(h.tx_counter);
                    }
                    if self.keys.opener.open(d).is_ok() {
                        self.authentic += 1;
                        n += 1;
                    } else {
                        self.rejected += 1;
                    }
                }
                _ => break,
            }
        }
        n
    }

    /// Sends a probe every 50 ms until an authentic answer arrives.
    async fn resume(&mut self, timeout: Duration) -> Option<Duration> {
        let start = Instant::now();
        while start.elapsed() < timeout {
            self.probe().await;
            if self.recv(1, Duration::from_millis(50)).await > 0 {
                return Some(start.elapsed());
            }
        }
        None
    }
}

fn stats_tweak(c: &mut ingest::ServerConfig) {
    c.trace_dir = None;
    c.record = false;
    c.srt_output = None;
    c.idle_timeout = Duration::from_millis(500);
    // The replays below come from the phone's own address (127.0.0.1).
    c.invalid_limit = ingest::ratelimit::RateLimit {
        burst: 10_000,
        per_second: 1000.0,
    };
}

/// (a) more than 10,000 server → phone packets, idle end, the phone resumes
/// and gets an authentic answer within 1 s; (b) 100 recorded phone
/// datagrams replayed after the idle end are all rejected; (c) the
/// server's transmit counter never repeats across the idle end.
///
/// Before SWIRL-128 the ingest derived the keys again: the server counter
/// restarted at 0 (nonce reuse), the phone's window rejected every answer
/// as too old (no repair for about as long as the stream had run), and the
/// fresh server window accepted every replay.
///
/// The session must idle out exactly once. After the resume the phone is
/// quiet while the replays are checked; with a short idle timeout a busy
/// machine stretched that gap past it, the session idled out a second
/// time and the last probes went to a fresh lookup (SWIRL-218). Hence the
/// longer idle timeout, the keep-alive before the replays and the
/// `sessions_idle` check.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn idle_end_keeps_counter_and_replay_window() {
    let mock = MockServer::start().await;
    let id = session_id(128);
    let key = secret(128);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("idle-keys", &mock, |c| {
        stats_tweak(c);
        c.idle_timeout = Duration::from_secs(2);
    })
    .await;

    let mut phone = ProbePhone::new(ingest.addr, id, key).await;
    let started = Instant::now();
    loop {
        phone.hello().await;
        if phone.recv(1, Duration::from_millis(100)).await > 0 {
            break;
        }
        assert!(started.elapsed() < Duration::from_secs(2), "session up");
    }
    // Probe in batches; every request gets a reply (plus the odd server
    // probe).
    const BATCH: u64 = 128;
    // Past the replay window, so the oldest datagrams fall below it.
    const PUMP: u64 = protocol::REPLAY_WINDOW + 2_000;
    while phone.keys.opener.highest_counter().unwrap_or(0) < PUMP {
        for _ in 0..BATCH {
            phone.probe().await;
        }
        phone.recv(BATCH, Duration::from_millis(200)).await;
        assert!(started.elapsed() < Duration::from_secs(30), "pump stalls");
    }
    let pumped = phone.authentic;
    eprintln!(
        "{pumped} authentic server datagrams in {:?}",
        started.elapsed()
    );
    assert!(pumped >= PUMP);

    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(6), || stats.snapshot().sessions_parked
            == 1)
        .await,
        "idle end parks the keys: {:?}",
        stats.snapshot()
    );
    // Whatever the server still sent before the idle end.
    phone.recv(u64::MAX, Duration::from_millis(100)).await;
    let before: Vec<u64> = phone.counters.clone();
    let highest_before = *before.iter().max().unwrap();
    let first_run = phone.sent.len();

    // (a) The phone resumes: looked up again, same keys.
    let took = phone
        .resume(Duration::from_secs(1))
        .await
        .expect("an authentic server answer within 1 s of resuming");
    eprintln!("resumed after {took:?}");
    // The answer came from the resumed session, not a late one of the first
    // run.
    assert!(
        wait_for(Duration::from_secs(2), || stats.snapshot().sessions_resumed
            == 1)
        .await,
        "the session resumed: {:?}",
        stats.snapshot()
    );

    // (b) 100 recorded phone datagrams of the first run, replayed by
    // someone else: the 50 oldest (below the window) and the 50 newest
    // (inside it).
    let replays: Vec<Vec<u8>> = phone.sent[..50]
        .iter()
        .chain(&phone.sent[first_run - 50..first_run])
        .cloned()
        .collect();
    assert_eq!(replays.len(), 100);
    // Let the resume exchange settle first, and keep the session live: one
    // probe whose answer shows the server has opened it before the mark.
    phone.probe().await;
    assert_eq!(phone.recv(1, Duration::from_secs(2)).await, 1, "keep-alive");
    phone.recv(u64::MAX, Duration::from_millis(100)).await;
    let mark = ingest.snap();
    let other = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    for r in &replays {
        other.send_to(r, ingest.addr).await.unwrap();
    }
    assert!(
        wait_for(Duration::from_secs(2), || {
            let s = stats.snapshot();
            s.open_attempts - mark.open_attempts >= 100
        })
        .await,
        "replays reached the session: {:?}",
        stats.snapshot()
    );
    let s = ingest.snap();
    assert_eq!(s.opened, mark.opened, "no replay opened");
    assert_eq!(
        (s.replayed - mark.replayed) + (s.too_old - mark.too_old),
        100,
        "every replay rejected by the kept window: {s:?}"
    );
    assert!(s.too_old - mark.too_old >= 50 && s.replayed - mark.replayed >= 50);
    let mut buf = [0u8; 2048];
    assert!(
        tokio::time::timeout(Duration::from_millis(100), other.recv_from(&mut buf))
            .await
            .is_err(),
        "nothing answers a replay"
    );

    // The session works on: more probes, more answers.
    for _ in 0..10 {
        phone.probe().await;
    }
    phone.recv(10, Duration::from_secs(2)).await;
    let s = ingest.snap();
    assert_eq!(
        (s.sessions_idle, s.lookups),
        (1, 2),
        "the resumed session idled out again before the last probes: {s:?}"
    );

    // (c) Counters after the idle end continue above the ones before, and
    // no counter ever repeats.
    let after = &phone.counters[before.len()..];
    assert!(
        after.len() >= 10,
        "{} answers after the resume",
        after.len()
    );
    assert!(
        after.iter().all(|&c| c > highest_before),
        "server counter continues: highest before {highest_before}, after starts {:?}",
        &after[..after.len().min(5)]
    );
    let unique: BTreeSet<u64> = phone.counters.iter().copied().collect();
    assert_eq!(unique.len(), phone.counters.len(), "no counter repeats");
    assert_eq!(phone.rejected, 0, "the phone opened every server datagram");

    let s = ingest.stop().await;
    assert_eq!((s.lookups, s.sessions_started), (2, 2));
    assert_eq!((s.sessions_parked, s.sessions_resumed), (1, 1));
    assert_eq!(s.parked_dropped, 0);
}

/// (d) Parked keys are dropped when the session's `expires_at` passes; the
/// id is never derived again (no lookup, no answer).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn parked_keys_are_dropped_at_expiry() {
    let mock = MockServer::start().await;
    let id = session_id(129);
    let key = secret(129);
    let expires_at = OffsetDateTime::now_utc() + Duration::from_millis(2000);
    mock_session(&mock, id, &key, expires_at).await;
    let ingest = TestIngest::start("idle-keys-expiry", &mock, |c| {
        stats_tweak(c);
        c.idle_timeout = Duration::from_millis(300);
    })
    .await;

    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone.handshake(Duration::from_secs(1)).await);
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(2), || stats.snapshot().sessions_parked
            == 1)
        .await
    );
    assert_eq!(stats.snapshot().parked_dropped, 0, "kept until expiry");
    assert!(
        wait_for(Duration::from_secs(3), || stats.snapshot().parked_dropped
            == 1)
        .await,
        "dropped at expires_at: {:?}",
        stats.snapshot()
    );
    phone.recv_authentic(Duration::from_millis(50)).await;
    assert!(!phone.handshake(Duration::from_millis(500)).await);
    let s = ingest.stop().await;
    assert!(s.keys_spent_dropped >= 3, "{s:?}");
    assert_eq!(s.sessions_resumed, 0);
    assert_eq!(
        lookups_for(&mock, id).await,
        1,
        "a spent id is not looked up"
    );
}

/// (d) A parked session whose return lookup says it is no longer valid
/// loses its parked keys; later packets get no lookup and no answer.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn parked_keys_are_dropped_on_revocation() {
    let mock = MockServer::start().await;
    let id = session_id(130);
    let key = secret(130);
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .respond_with(ResponseTemplate::new(200).set_body_json(session_json(id, &key, in_a_day())))
        .up_to_n_times(1)
        .mount(&mock)
        .await;
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .respond_with(
            ResponseTemplate::new(404)
                .set_body_json(serde_json::json!({"error": "Session not found"})),
        )
        .mount(&mock)
        .await;
    let ingest = TestIngest::start("idle-keys-revoked", &mock, |c| {
        stats_tweak(c);
        c.idle_timeout = Duration::from_millis(300);
        c.negative_ttl = Duration::from_millis(200);
    })
    .await;

    let mut phone = RawPhone::new(ingest.addr, id, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(phone.handshake(Duration::from_secs(1)).await);
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(2), || stats.snapshot().sessions_parked
            == 1)
        .await
    );
    phone.recv_authentic(Duration::from_millis(50)).await;
    // Returns: the lookup answers 404, the parked keys go.
    assert!(!phone.handshake(Duration::from_millis(600)).await);
    assert_eq!(stats.snapshot().parked_dropped, 1);
    // After the negative cache entry ran out: still no lookup, no answer.
    tokio::time::sleep(Duration::from_millis(250)).await;
    let before = ingest.snap();
    assert!(!phone.handshake(Duration::from_millis(400)).await);
    let s = ingest.stop().await;
    assert!(s.keys_spent_dropped > before.keys_spent_dropped, "{s:?}");
    assert_eq!(s.sessions_resumed, 0);
    assert_eq!(s.sessions_started, 1);
    assert_eq!(lookups_for(&mock, id).await, 2, "lookup + return lookup");
}

/// (d) Caps: with room for one parked session, the second idle session
/// evicts the first, which is then refused (not derived again); the second
/// resumes. With `max_known_sessions` reached, a new id gets no lookup.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn park_and_known_session_caps_are_enforced() {
    let mock = MockServer::start().await;
    let (a, b, c) = (session_id(131), session_id(132), session_id(133));
    let key = secret(131);
    for id in [a, b, c] {
        mock_session(&mock, id, &key, in_a_day()).await;
    }
    let ingest = TestIngest::start("idle-keys-caps", &mock, |c| {
        stats_tweak(c);
        c.idle_timeout = Duration::from_millis(300);
        c.max_parked_sessions = 1;
        c.max_known_sessions = 2;
        // Must stay below max_known_sessions (SWIRL-459).
        c.max_spent_per_user = 1;
    })
    .await;
    let stats = ingest.stats.clone();

    let mut pa = RawPhone::new(ingest.addr, a, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(pa.handshake(Duration::from_secs(1)).await);
    assert!(
        wait_for(Duration::from_secs(2), || stats.snapshot().sessions_parked
            == 1)
        .await
    );
    let mut pb = RawPhone::new(ingest.addr, b, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(pb.handshake(Duration::from_secs(1)).await);
    assert!(
        wait_for(Duration::from_secs(2), || stats.snapshot().sessions_parked
            == 2)
        .await
    );
    assert!(
        wait_for(Duration::from_secs(1), || stats.snapshot().parked_dropped
            == 1)
        .await,
        "a evicted for b"
    );
    pa.recv_authentic(Duration::from_millis(50)).await;
    pb.recv_authentic(Duration::from_millis(50)).await;

    // a is spent: refused without a lookup.
    assert!(!pa.handshake(Duration::from_millis(400)).await);
    assert_eq!(lookups_for(&mock, a).await, 1);
    // b resumes with its keys.
    let highest_b = *pb.counters.iter().max().unwrap();
    assert!(pb.handshake(Duration::from_secs(1)).await);
    assert!(pb.counters.iter().rev().take(1).all(|&n| n > highest_b));
    // A third id: the key ring is full (a spent, b live).
    let mut pc = RawPhone::new(ingest.addr, c, key, "127.0.0.1:0")
        .await
        .unwrap();
    assert!(!pc.handshake(Duration::from_millis(400)).await);

    let s = ingest.stop().await;
    assert_eq!(lookups_for(&mock, c).await, 0, "no lookup without room");
    assert!(s.lookups_refused >= 1, "{s:?}");
    assert!(s.keys_spent_dropped >= 1);
    assert_eq!(s.sessions_resumed, 1);
    assert_eq!(s.sessions_started, 3, "a, b, b again");
}
