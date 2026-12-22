//! SWIRL-143: a live phone session takes over the output keys of every
//! re-check against rest-api. Rotating an output key during a live stream
//! stops the old key routing within a few re-check intervals (60 s in
//! production, 1 s here), for the SRT output and the plugin path; the new
//! key routes at once. A failed re-check keeps the keys. Real UDP and SRT on
//! 127.0.0.1 ephemeral ports, a wiremock stand-in for rest-api's lookup,
//! a fake phone and a minimal plugin client.
//!
//! The output keys here are fake (`out-1`, `out-2`) and never printed.

mod common;

use std::collections::HashSet;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use common::*;
use ingest::fake_phone;
use ingest::session::SessionId;
use protocol::{
    Body, CMD_FEED_STATE, CMD_SUBSCRIBE_SET, Control, FeedState, MAX_DATAGRAM, Opener, OutputKey,
    Packet, Probe, Receiver, ReliabilityConfig, Role, Sealer, SessionKeys, SlotState, SubscribeSet,
    Subscription,
};
use srt::{ErrorKind, Options, SrtSocket};
use tokio::net::UdpSocket;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};
#[path = "recheck_output_keys/cases.rs"]
mod cases;

const RECHECK: Duration = Duration::from_secs(1);
/// The bound here: three re-check intervals
/// (far below the 60 s of production).
const BOUND: Duration = Duration::from_secs(3);
const K1: &str = "out-1";
const K2: &str = "out-2";

// ----- rest-api stand-in -----

/// What the lookup answers: the session with these output keys, or 503.
#[derive(Clone)]
struct Lookup {
    state: Arc<Mutex<LookupState>>,
}

struct LookupState {
    id: SessionId,
    secret: [u8; 32],
    keys: Vec<&'static str>,
    fail: bool,
    lookups: usize,
}

impl Lookup {
    async fn mount(
        mock: &MockServer,
        id: SessionId,
        secret: [u8; 32],
        keys: &[&'static str],
    ) -> Self {
        let l = Self {
            state: Arc::new(Mutex::new(LookupState {
                id,
                secret,
                keys: keys.to_vec(),
                fail: false,
                lookups: 0,
            })),
        };
        Mock::given(method("GET"))
            .and(path(lookup_path(id)))
            .respond_with(l.clone())
            .mount(mock)
            .await;
        l
    }

    fn set_keys(&self, keys: &[&'static str]) {
        self.state.lock().unwrap().keys = keys.to_vec();
    }

    fn set_fail(&self, fail: bool) {
        self.state.lock().unwrap().fail = fail;
    }

    fn lookups(&self) -> usize {
        self.state.lock().unwrap().lookups
    }
}

impl Respond for Lookup {
    fn respond(&self, _: &Request) -> ResponseTemplate {
        let mut st = self.state.lock().unwrap();
        st.lookups += 1;
        if st.fail {
            return ResponseTemplate::new(503);
        }
        let mut body = session_json(st.id, &st.secret, in_a_day());
        body["output_keys"] = serde_json::json!(st.keys);
        ResponseTemplate::new(200).set_body_json(body)
    }
}

// ----- SRT callers -----

fn caller_options(stream_id: &str) -> Options {
    Options {
        latency: Some(Duration::from_millis(120)),
        stream_id: Some(stream_id.to_owned()),
        connect_timeout: Some(Duration::from_secs(1)),
        recv_timeout: Some(Duration::from_millis(100)),
        ..Options::default()
    }
}

/// An SRT caller like OBS: connects (retrying while rejected) and counts
/// the messages until the ingest closes the connection or `stop`.
struct Caller {
    messages: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
    handle: JoinHandle<()>,
}

impl Caller {
    fn start(addr: SocketAddr, stream_id: &'static str, give_up: Duration) -> Self {
        let messages = Arc::new(AtomicU64::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let (m, s) = (messages.clone(), stop.clone());
        let handle = std::thread::spawn(move || {
            let end = Instant::now() + give_up;
            let sock = loop {
                match SrtSocket::connect(addr, &caller_options(stream_id)) {
                    Ok(sock) => break sock,
                    Err(e) if e.kind() == ErrorKind::Rejected && Instant::now() < end => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => panic!("SRT caller could not connect"),
                }
            };
            let mut buf = [0u8; 1500];
            while !s.load(Ordering::SeqCst) {
                match sock.recv(&mut buf) {
                    Ok(_) => {
                        m.fetch_add(1, Ordering::SeqCst);
                    }
                    Err(e) if e.kind() == ErrorKind::Timeout => {}
                    Err(_) => break, // closed by the ingest
                }
            }
        });
        Self {
            messages,
            stop,
            handle,
        }
    }

    fn messages(&self) -> u64 {
        self.messages.load(Ordering::SeqCst)
    }

    /// The ingest closed the connection.
    fn closed(&self) -> bool {
        self.handle.is_finished()
    }

    fn stop(self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = self.handle.join();
    }
}

/// The reject code a new caller with `stream_id` gets (`None`: accepted).
async fn reject_code(addr: SocketAddr, stream_id: &'static str) -> Option<i32> {
    tokio::task::spawn_blocking(move || {
        SrtSocket::connect(addr, &caller_options(stream_id))
            .err()
            .and_then(|e| e.reject_reason())
    })
    .await
    .unwrap()
}

// ----- plugin client -----

fn plugin_id(n: u64) -> SessionId {
    SessionId::new(0x5143_0000_0000_0000 | n).unwrap()
}

/// A dev sessions file (mode 600) for one plugin session.
fn dev_sessions(dir: &str, id: SessionId, secret: &[u8; 32], keys: &[&str]) -> PathBuf {
    let path = test_dir(dir).join("plugin-sessions.json");
    let json = serde_json::json!([{
        "session_id": id.to_string(),
        "secret": URL_SAFE_NO_PAD.encode(secret),
        "output_keys": keys,
        "created_at": created_now(),
    }]);
    std::fs::write(&path, json.to_string()).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    path
}

fn set(version: u32, entries: &[(u8, &str)]) -> SubscribeSet {
    SubscribeSet {
        caps: 0,
        version,
        entries: entries
            .iter()
            .map(|&(slot, k)| Subscription {
                slot,
                key: OutputKey::new(k).unwrap(),
            })
            .collect(),
    }
}

/// A minimal OBS plugin (as in `plugin.rs`): heartbeat probes, the
/// subscription set, `FEED_STATE`s and the `DATA` per slot, with a
/// reliability `Receiver` that acknowledges the media.
struct Client {
    socket: UdpSocket,
    to: SocketAddr,
    id: u64,
    sealer: Sealer,
    opener: Opener,
    receiver: Receiver,
    epoch: Instant,
    next_heartbeat: Instant,
    probe_id: u32,
    feed_states: Vec<(Instant, FeedState)>,
    /// `(arrival, slot, seq)` of every `DATA`.
    data: Vec<(Instant, u8, u32)>,
}

impl Client {
    async fn new(to: SocketAddr, id: SessionId, secret: &[u8; 32]) -> Self {
        let keys = SessionKeys::derive(secret, id.get(), Role::PluginClient);
        let now = Instant::now();
        Self {
            socket: UdpSocket::bind("127.0.0.1:0").await.unwrap(),
            to,
            id: id.get(),
            sealer: keys.sealer,
            opener: keys.opener,
            receiver: Receiver::new(ReliabilityConfig::plugin()).unwrap(),
            epoch: now,
            next_heartbeat: now,
            probe_id: 0,
            feed_states: Vec::new(),
            data: Vec::new(),
        }
    }

    fn now_us(&self) -> u64 {
        self.epoch.elapsed().as_micros() as u64
    }

    async fn send(&mut self, body: Body<'_>) {
        let packet = Packet {
            link_id: 0,
            session_id: self.id,
            tx_counter: 0,
            body,
        };
        let mut buf = [0u8; MAX_DATAGRAM];
        let sealed = self.sealer.seal(&packet, &mut buf).unwrap();
        self.socket
            .send_to(&buf[..sealed.len], self.to)
            .await
            .unwrap();
    }

    async fn probe(&mut self) {
        self.probe_id += 1;
        let p = Probe {
            probe_id: 0x8000_0000 | self.probe_id,
            is_reply: false,
            send_ts: self.now_us(),
            echo_ts: 0,
        };
        self.send(Body::Probe(p)).await;
    }

    async fn subscribe(&mut self, set: &SubscribeSet) {
        for payload in set.encode_parts().unwrap() {
            self.send(Body::Control(Control {
                command: CMD_SUBSCRIBE_SET,
                payload: &payload,
            }))
            .await;
        }
    }

    /// The latest state of `slot`.
    fn state(&self, slot: u8) -> Option<SlotState> {
        let (_, s) = self.feed_states.last()?;
        s.slots.iter().find(|s| s.slot == slot).map(|s| s.state)
    }

    /// When `slot` was first seen in `state` after `after`.
    fn state_since(&self, slot: u8, state: SlotState, after: Instant) -> Option<Instant> {
        self.feed_states
            .iter()
            .filter(|(t, _)| *t > after)
            .find(|(_, s)| s.slots.iter().any(|x| x.slot == slot && x.state == state))
            .map(|(t, _)| *t)
    }

    /// `DATA` of `slot` that first arrived after `after` (a resend of an
    /// older packet does not count).
    fn new_data(&self, slot: u8, after: Instant) -> usize {
        let mut seen = HashSet::new();
        self.data
            .iter()
            .filter(|(_, _, seq)| seen.insert(*seq))
            .filter(|(t, s, _)| *s == slot && *t > after)
            .count()
    }

    /// Receives, acknowledges and heartbeats until `until` or `done`.
    async fn pump_until(&mut self, until: Instant, mut done: impl FnMut(&Self) -> bool) -> bool {
        let mut buf = vec![0u8; 2048];
        loop {
            if done(self) {
                return true;
            }
            let now = Instant::now();
            if now >= until {
                return false;
            }
            if now >= self.next_heartbeat {
                self.next_heartbeat = now + Duration::from_secs(2);
                self.probe().await;
            }
            let wait = until
                .min(self.next_heartbeat)
                .min(now + Duration::from_millis(10))
                .saturating_duration_since(now);
            if let Ok(Ok((n, _))) =
                tokio::time::timeout(wait, self.socket.recv_from(&mut buf)).await
            {
                self.on_datagram(&mut buf[..n]);
            }
            let now_us = self.now_us();
            self.receiver.poll(now_us);
            while let Some(b) = self.receiver.poll_transmit() {
                self.send(b).await;
            }
            while self.receiver.poll_event().is_some() {}
        }
    }

    async fn pump(&mut self, d: Duration) {
        self.pump_until(Instant::now() + d, |_| false).await;
    }

    fn on_datagram(&mut self, buf: &mut [u8]) {
        let now = Instant::now();
        let now_us = self.now_us();
        let Ok(p) = self.opener.open(buf) else {
            return;
        };
        match &p.body {
            Body::Probe(pr) if !pr.is_reply => self.receiver.on_probe(pr, now_us),
            Body::Control(c) if c.command == CMD_FEED_STATE => {
                self.feed_states
                    .push((now, FeedState::decode(c).expect("FEED_STATE decodes")));
            }
            Body::Data(m) => {
                self.data.push((now, m.header.feed_id, m.header.seq));
                self.receiver.on_data(m, p.tx_counter, now_us);
            }
            _ => {}
        }
    }

    /// Sends `s` until a `FEED_STATE` echoes its version.
    async fn apply(&mut self, s: &SubscribeSet) {
        let end = Instant::now() + Duration::from_secs(5);
        let v = s.version;
        loop {
            self.subscribe(s).await;
            let until = (Instant::now() + Duration::from_millis(200)).min(end);
            if self
                .pump_until(until, |c| {
                    c.feed_states.last().is_some_and(|(_, st)| st.version == v)
                })
                .await
            {
                return;
            }
            assert!(Instant::now() < end, "set {v} never echoed");
        }
    }
}

// ----- the tests -----

struct Setup {
    ingest: TestIngest,
    lookup: Lookup,
    client: Client,
    phone: tokio::task::JoinHandle<()>,
    srt_addr: SocketAddr,
    _mock: MockServer,
}

/// An ingest re-checking every second, a phone session whose lookup
/// answers `keys`, a plugin allowed `out-1` and `out-2` with slot 0 on
/// `out-1` and slot 1 on `out-2`, and the phone streaming in real time.
async fn setup(name: &str, n: u64, keys: &[&'static str]) -> Setup {
    if std::env::var_os("RUST_LOG").is_some() {
        let _ = tracing_subscriber::fmt()
            .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
            .with_test_writer()
            .try_init();
    }
    let mock = MockServer::start().await;
    let (id, key) = (session_id(1430 + n), secret(143 + n as u8));
    let lookup = Lookup::mount(&mock, id, key, keys).await;
    let (pid, psecret) = (plugin_id(n), secret(43 + n as u8));
    let file = dev_sessions(&format!("{name}-sessions"), pid, &psecret, &[K1, K2]);
    let ingest = TestIngest::start(name, &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
        c.recheck_interval = RECHECK;
        // Media at a caller's first keyframe, without the hold.
        c.srt_caller_lead = Duration::ZERO;
    })
    .await;
    let mut client = Client::new(ingest.plugin_addr.unwrap(), pid, &psecret).await;
    client.apply(&set(1, &[(0, K1), (1, K2)])).await;
    // 20 s of media in real time (keyframes every second); the test ends
    // it sooner.
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 4);
    let mut config = phone_config(ingest.addr, id, key, frames);
    config.speed = 1.0;
    let phone = tokio::spawn(async move {
        let _ = fake_phone::run(config).await;
    });
    let srt_addr = ingest.srt_addr.unwrap();
    Setup {
        ingest,
        lookup,
        client,
        phone,
        srt_addr,
        _mock: mock,
    }
}
