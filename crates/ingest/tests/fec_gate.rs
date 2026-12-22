//! SWIRL-327: the ingest turns FEC on (and so puts `fec_parity_pct` in
//! `FEEDBACK`) only for a phone whose `LINK_HELLO` announced a build that
//! has the field. A test phone (seals its own packets, never answers a
//! probe, so the ingest's RTT stays at a high initial value and NACK has
//! too few rounds) sends `DATA` every 5 ms with every 10th seq missing:
//! 10 % loss, which turns FEC on for a 0.1.0 phone within about a second.
//! Both cases get the same time; the 0.0.1 one also checks the session
//! read its build (`sessions_old_build`), not just left it unknown.
//!
//! SWIRL-391, the same gate for `FEEDBACK`'s `latency_ms`: only with
//! auto-grow on (`latency_max_ms`) and a build that has the field. And
//! the phone's `CMD_LATENCY_RESET` puts the start budget back, while an
//! unknown `CONTROL` command (what an ingest before SWIRL-391 sees in it)
//! is dropped and the session goes on. A reset for a delay above the
//! current one (a late copy after a newer grow) or without its `u16` is
//! ignored.

mod common;

use std::time::{Duration, Instant};

use common::*;
use ingest::StatsSnapshot;
use protocol::{
    Body, CMD_LATENCY_RESET, ClientVersion, Control, FrameInfo, FrameType, LinkHello, LinkKind,
    MAX_DATAGRAM, Opener, Packet, Role, Sealer, SessionKeys, fragment_with_size,
};
use tokio::net::UdpSocket;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

struct Phone {
    sealer: Sealer,
    opener: Opener,
    socket: UdpSocket,
    to: std::net::SocketAddr,
    sid: u64,
    epoch: Instant,
    feedbacks: usize,
    fec_fields: usize,
    /// `latency_ms` of each `FEEDBACK` that had it.
    latencies: Vec<u16>,
}

impl Phone {
    fn now_us(&self) -> u64 {
        1_000_000 + self.epoch.elapsed().as_micros() as u64
    }

    async fn send(&mut self, body: Body<'_>) {
        let packet = Packet {
            link_id: 0,
            session_id: self.sid,
            tx_counter: 0,
            body,
        };
        let mut buf = vec![0u8; MAX_DATAGRAM];
        let n = self.sealer.seal(&packet, &mut buf).unwrap().len;
        self.socket.send_to(&buf[..n], self.to).await.unwrap();
    }

    /// One single-fragment frame with seq `seq`.
    async fn frame(&mut self, frame_seq: u32, seq: u32) {
        let info = FrameInfo {
            pts_offset: 0,
            feed_id: 0,
            frame_seq,
            capture_ts: self.now_us(),
            frame_type: if frame_seq == 0 {
                FrameType::VideoKey
            } else {
                FrameType::VideoDelta
            },
            priority: 0,
        };
        let mut next = seq;
        let data = [7u8; 200];
        for p in fragment_with_size(info, &data, &mut next, 1000).unwrap() {
            self.send(Body::Data(p)).await;
        }
    }

    /// Reads what the ingest sent so far.
    fn drain(&mut self) {
        let mut buf = vec![0u8; MAX_DATAGRAM];
        while let Ok((n, _)) = self.socket.try_recv_from(&mut buf) {
            let Ok(p) = self.opener.open(&mut buf[..n]) else {
                continue;
            };
            if let Body::Feedback(f) = &p.body {
                self.feedbacks += 1;
                if f.fec_parity_pct.is_some() {
                    self.fec_fields += 1;
                }
                self.latencies.extend(f.latency_ms);
            }
        }
    }
}

/// Streams with 10 % loss for up to `secs` (stops at the first FEEDBACK
/// with the FEC field); returns the phone's counts.
async fn run(name: &str, n: u64, build: ClientVersion, secs: u64) -> (Phone, StatsSnapshot) {
    let mock = MockServer::start().await;
    let id = session_id(0x3270 + n);
    let key = secret(0x70 + n as u8);
    mock_session(&mock, id, &key, in_a_day()).await;
    let (mut phone, ingest) = connect(name, &mock, id, key, build).await;
    let end = Instant::now() + Duration::from_secs(secs);
    let mut seq = 0u32;
    while Instant::now() < end && phone.fec_fields == 0 {
        if seq % 10 != 9 {
            phone.frame(seq, seq).await;
        }
        seq += 1;
        tokio::time::sleep(Duration::from_millis(5)).await;
        phone.drain();
    }
    (phone, ingest.stop().await)
}

/// An ingest and a phone whose session the ingest has, with `build`.
async fn connect(
    name: &str,
    mock: &MockServer,
    id: ingest::session::SessionId,
    key: [u8; 32],
    build: ClientVersion,
) -> (Phone, TestIngest) {
    let ingest = TestIngest::start(name, mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.reliability.initial_rtt_us = 400_000;
    })
    .await;
    let keys = SessionKeys::derive(&key, id.get(), Role::Phone);
    let mut phone = Phone {
        sealer: keys.sealer,
        opener: keys.opener,
        socket: UdpSocket::bind("127.0.0.1:0").await.unwrap(),
        to: ingest.addr,
        sid: id.get(),
        epoch: Instant::now(),
        feedbacks: 0,
        fec_fields: 0,
        latencies: Vec::new(),
    };
    let hello = LinkHello {
        link_kind: LinkKind::Wifi,
        client_version: build,
        send_ts: phone.now_us(),
        first_seq: 0,
    };
    phone.send(Body::LinkHello(hello)).await;
    assert!(
        wait_for(Duration::from_secs(5), || ingest.snap().sessions_started
            == 1)
        .await,
        "session up"
    );
    // The first hello only started the lookup; a phone repeats it until
    // answered, so the session gets this one.
    let hello = LinkHello {
        send_ts: phone.now_us(),
        ..hello
    };
    phone.send(Body::LinkHello(hello)).await;
    (phone, ingest)
}

/// Both cases stream this long; the 0.1.0 one stops early once the field
/// arrives (well within it).
const SECS: u64 = 6;

/// The first build with the FEC field, and one before it.
const NEW: ClientVersion = ClientVersion {
    major: 0,
    minor: 1,
    patch: 0,
};
const OLD: ClientVersion = ClientVersion {
    major: 0,
    minor: 0,
    patch: 1,
};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fec_field_for_a_phone_that_has_it() {
    let (p, s) = run("fec-gate-new", 1, NEW, SECS).await;
    assert_eq!(s.sessions_old_build, 1, "0.1.0 is below the latency field");
    assert!(
        p.fec_fields > 0,
        "0.1.0: FEC on, field sent ({} FEEDBACK)",
        p.feedbacks
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_fec_field_for_an_older_phone() {
    let (p, s) = run("fec-gate-old", 2, OLD, SECS).await;
    assert_eq!(s.sessions_old_build, 1, "the session kept 0.0.1");
    assert!(p.feedbacks > 0, "FEEDBACK arrived");
    assert_eq!(p.fec_fields, 0, "0.0.1: never the FEC field");
}

/// The first build with `latency_ms` (SWIRL-391).
const LATENCY_NEW: ClientVersion = ClientVersion {
    major: 0,
    minor: 1,
    patch: 1,
};

/// A 0.8 s session (`grow`: max 5 s): 1 s of frames, 2 s of silence (the
/// budget grows to 3 s or more), 1 s of frames; with `reset` then an
/// unknown `CONTROL` command, resets that must be ignored, 1 s of frames,
/// the reset for the delay last seen and 1 s of frames.
async fn run_latency(
    name: &str,
    n: u64,
    build: ClientVersion,
    grow: bool,
    reset: bool,
) -> (Phone, StatsSnapshot) {
    let mock = MockServer::start().await;
    let id = session_id(0x3910 + n);
    let key = secret(0x91 + n as u8);
    let mut body = session_json(id, &key, in_a_day());
    body["latency_ms"] = 800.into();
    if grow {
        body["latency_max_ms"] = 5000.into();
    }
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(&mock)
        .await;
    let (mut phone, ingest) = connect(name, &mock, id, key, build).await;
    let mut seq = 0u32;
    for pause in [false, true, false] {
        stream(&mut phone, &mut seq, if pause { 2 } else { 1 }, !pause).await;
    }
    if reset {
        let seen = *phone.latencies.last().expect("a delay from the ingest");
        let (stale, ok) = ((seen + 500).to_be_bytes(), seen.to_be_bytes());
        let ignored: [(u16, &[u8]); 4] = [
            (0x7FFF, &[]),
            (CMD_LATENCY_RESET, &[]),
            (CMD_LATENCY_RESET, &ok[..1]),
            (CMD_LATENCY_RESET, &stale),
        ];
        for (command, payload) in ignored {
            phone
                .send(Body::Control(Control { command, payload }))
                .await;
        }
        stream(&mut phone, &mut seq, 1, true).await;
        let l = &phone.latencies;
        assert_eq!(l.last(), Some(&seen), "stale, malformed: no reset: {l:?}");
        let (command, payload) = (CMD_LATENCY_RESET, &ok[..]);
        phone
            .send(Body::Control(Control { command, payload }))
            .await;
        stream(&mut phone, &mut seq, 1, true).await;
    }
    (phone, ingest.stop().await)
}

/// `secs` of a frame every 5 ms (`send`) or silence, reading what comes.
async fn stream(phone: &mut Phone, seq: &mut u32, secs: u64, send: bool) {
    let end = Instant::now() + Duration::from_secs(secs);
    while Instant::now() < end {
        if send {
            phone.frame(*seq, *seq).await;
            *seq += 1;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
        phone.drain();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn latency_field_follows_a_grow() {
    let (p, s) = run_latency("latency-gate-new", 1, LATENCY_NEW, true, false).await;
    assert_eq!(s.sessions_old_build, 0);
    let l = &p.latencies;
    assert_eq!(l.first(), Some(&800), "start budget: {l:?}");
    // 2 s silence + 1 s, rounded up to 0.5 s: 3 s, or 3.5 s with jitter.
    assert!(l.last() >= Some(&3000), "grew: {l:?}");
    assert!(l.windows(2).all(|w| w[0] <= w[1]), "never shrinks: {l:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_latency_field_for_an_older_phone_or_without_auto_grow() {
    for (name, n, build, grow) in [
        ("latency-gate-old", 2, NEW, true),
        ("latency-gate-off", 3, LATENCY_NEW, false),
    ] {
        let (p, _) = run_latency(name, n, build, grow, false).await;
        assert!(p.feedbacks > 0, "{name}: FEEDBACK arrived");
        assert!(p.latencies.is_empty(), "{name}: never the latency field");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn phone_reset_puts_the_start_delay_back() {
    let (p, s) = run_latency("latency-reset", 4, LATENCY_NEW, true, true).await;
    let l = &p.latencies;
    assert!(l.iter().any(|&ms| ms >= 3000), "grew first: {l:?}");
    assert_eq!(l.last(), Some(&800), "back to the start: {l:?}");
    assert_eq!(s.sessions_stopped, 0, "nothing ended the session");
    assert!(s.ignored >= 1, "the unknown command was dropped: {s:?}");
}
