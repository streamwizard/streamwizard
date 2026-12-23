//! SWIRL-222: plugin sessions looked up at rest-api, re-checked and
//! revoked, against a real ingest on 127.0.0.1 ephemeral UDP ports, a
//! wiremock stand-in for `GET /api/ingest-nodes/plugin-sessions/:id`, a
//! minimal plugin client on the `protocol` crate and the fake phone.
//! Short intervals through `ServerConfig`: re-check 1 s, idle 3 s,
//! negative cache 2 s.
//!
//! The output keys here are fake (`out-1`, `out-2`) and never printed.

mod common;

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use common::*;
use ingest::ServerConfig;
use ingest::fake_phone;
use ingest::ratelimit::RateLimit;
use ingest::session::SessionId;
use protocol::{
    Body, CMD_FEED_STATE, CMD_SUBSCRIBE_SET, Control, FeedState, MAX_DATAGRAM, Opener, OutputKey,
    Packet, Probe, Receiver, ReliabilityConfig, Role, Sealer, SessionKeys, SlotState, SubscribeSet,
    Subscription,
};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tokio::net::UdpSocket;
use wiremock::matchers::{method, path_regex};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};
#[path = "plugin_lookup/build_gate.rs"]
mod build_gate;
#[path = "plugin_lookup/feeds.rs"]
mod feeds;
#[path = "plugin_lookup/idle_dev.rs"]
mod idle_dev;
#[path = "plugin_lookup/revocation.rs"]
mod revocation;
#[path = "plugin_lookup/tenant_caps.rs"]
mod tenant_caps;

const RECHECK: Duration = Duration::from_secs(1);
const IDLE: Duration = Duration::from_secs(3);
const TTL: Duration = Duration::from_secs(2);
/// Margin on top of every bound, for a loaded machine.
const MARGIN: Duration = Duration::from_secs(3);
const K1: &str = "out-1";
const K2: &str = "out-2";

fn plugin_id(n: u64) -> SessionId {
    SessionId::new(0x5722_0000_0000_0000 | n).unwrap()
}

// ----- rest-api stand-in for plugin sessions -----

#[derive(Clone, Copy, PartialEq, Eq)]
enum Answer {
    Ok,
    NotFound,
    /// A 404 that is not rest-api's own (a proxy, no such route).
    PlainNotFound,
    Fail,
}

struct Entry {
    secret: [u8; 32],
    keys: Vec<&'static str>,
    /// `(feed id, output key)`; none: no `feeds` field (rest-api before
    /// SWIRL-227).
    feeds: Vec<(&'static str, &'static str)>,
    created_at: OffsetDateTime,
    expires_at: OffsetDateTime,
    answer: Answer,
    /// `client_build` (SWIRL-327); none: no such key.
    client_build: Option<serde_json::Value>,
    /// `user_id`, `instance_id`; by default one user, and an instance of
    /// its own per session (SWIRL-459: a newer session of an instance
    /// replaces the connection of the older one).
    user_id: String,
    instance_id: String,
}

#[derive(Default)]
struct ApiState {
    sessions: HashMap<String, Entry>,
    requests: HashMap<String, usize>,
    delay: Duration,
}

#[derive(Clone, Default)]
struct PluginApi(Arc<Mutex<ApiState>>);

impl PluginApi {
    async fn mount(mock: &MockServer) -> Self {
        let api = Self::default();
        Mock::given(method("GET"))
            .and(path_regex(
                r"^/api/ingest-nodes/plugin-sessions/[0-9a-f]{16}$",
            ))
            .respond_with(api.clone())
            .mount(mock)
            .await;
        api
    }

    fn insert(&self, id: SessionId, secret: [u8; 32], keys: &[&'static str]) {
        self.insert_with(
            id,
            secret,
            keys,
            OffsetDateTime::now_utc(),
            OffsetDateTime::now_utc() + Duration::from_secs(3600),
        );
    }

    fn insert_with(
        &self,
        id: SessionId,
        secret: [u8; 32],
        keys: &[&'static str],
        created_at: OffsetDateTime,
        expires_at: OffsetDateTime,
    ) {
        self.0.lock().unwrap().sessions.insert(
            id.to_string(),
            Entry {
                secret,
                keys: keys.to_vec(),
                feeds: Vec::new(),
                created_at,
                expires_at,
                answer: Answer::Ok,
                client_build: None,
                user_id: "4b1d7c2e-0000-4000-8000-000000000001".into(),
                instance_id: format!("instance-{id}"),
            },
        );
    }

    fn with(&self, id: SessionId, f: impl FnOnce(&mut Entry)) {
        f(self
            .0
            .lock()
            .unwrap()
            .sessions
            .get_mut(&id.to_string())
            .unwrap());
    }

    fn set_answer(&self, id: SessionId, a: Answer) {
        self.with(id, |e| e.answer = a);
    }

    fn set_keys(&self, id: SessionId, keys: &[&'static str]) {
        self.with(id, |e| e.keys = keys.to_vec());
    }

    fn set_feeds(&self, id: SessionId, feeds: &[(&'static str, &'static str)]) {
        self.with(id, |e| e.feeds = feeds.to_vec());
    }

    fn set_client_build(&self, id: SessionId, build: Option<serde_json::Value>) {
        self.with(id, |e| e.client_build = build);
    }

    fn set_owner(&self, id: SessionId, user_id: &str, instance_id: &str) {
        self.with(id, |e| {
            e.user_id = user_id.into();
            e.instance_id = instance_id.into();
        });
    }

    fn set_expires(&self, id: SessionId, at: OffsetDateTime) {
        self.with(id, |e| e.expires_at = at);
    }

    fn set_delay(&self, d: Duration) {
        self.0.lock().unwrap().delay = d;
    }

    fn requests(&self, id: SessionId) -> usize {
        self.0
            .lock()
            .unwrap()
            .requests
            .get(&id.to_string())
            .copied()
            .unwrap_or(0)
    }

    fn all_requests(&self) -> usize {
        self.0.lock().unwrap().requests.values().sum()
    }
}

impl Respond for PluginApi {
    fn respond(&self, req: &Request) -> ResponseTemplate {
        let mut st = self.0.lock().unwrap();
        let id = req.url.path().rsplit('/').next().unwrap_or("").to_owned();
        *st.requests.entry(id.clone()).or_default() += 1;
        let delay = st.delay;
        let resp = match st.sessions.get(&id) {
            None => revoked(),
            Some(e) => match e.answer {
                Answer::NotFound => revoked(),
                Answer::PlainNotFound => {
                    ResponseTemplate::new(404).set_body_string("404 page not found")
                }
                Answer::Fail => ResponseTemplate::new(503),
                Answer::Ok => {
                    let mut body = serde_json::json!({
                        "session_id": id,
                        "session_secret": URL_SAFE_NO_PAD.encode(e.secret),
                        "protocol_version": 1,
                        "user_id": e.user_id,
                        "instance_id": e.instance_id,
                        "output_keys": e.keys,
                        "created_at": e.created_at.format(&Rfc3339).unwrap(),
                        "expires_at": e.expires_at.format(&Rfc3339).unwrap(),
                        "latency_ms": 300,
                    });
                    if !e.feeds.is_empty() {
                        body["feeds"] = e
                            .feeds
                            .iter()
                            .map(|(id, key)| serde_json::json!({ "id": id, "output_key": key }))
                            .collect();
                    }
                    if let Some(b) = &e.client_build {
                        body["client_build"] = b.clone();
                    }
                    ResponseTemplate::new(200).set_body_json(body)
                }
            },
        };
        resp.set_delay(delay)
    }
}

// ----- the plugin client -----

#[derive(Debug, Default)]
struct Seen {
    probe_replies: Vec<Instant>,
    feed_states: Vec<(Instant, FeedState)>,
    /// `(arrival, feed_id, seq)` of every `DATA`.
    data: Vec<(Instant, u8, u32)>,
}

/// A minimal OBS plugin (`Role::PluginClient`): a heartbeat `PROBE` every
/// `heartbeat` (none while `None`), the subscription set, and a
/// reliability `Receiver` for the media (ACK/NACK).
struct Client {
    socket: UdpSocket,
    to: SocketAddr,
    id: u64,
    sealer: Sealer,
    opener: Opener,
    receiver: Receiver,
    epoch: Instant,
    heartbeat: Option<Duration>,
    next_heartbeat: Instant,
    probe_id: u32,
    seen: Seen,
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
            heartbeat: Some(Duration::from_millis(500)),
            next_heartbeat: now,
            probe_id: 0,
            seen: Seen::default(),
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

    async fn pump_until(&mut self, until: Instant, mut done: impl FnMut(&Seen) -> bool) -> bool {
        let mut buf = vec![0u8; 2048];
        loop {
            if done(&self.seen) {
                return true;
            }
            let now = Instant::now();
            if now >= until {
                return false;
            }
            if let Some(hb) = self.heartbeat
                && now >= self.next_heartbeat
            {
                self.next_heartbeat = now + hb;
                self.probe().await;
            }
            let wait = until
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
            Body::Probe(pr) if pr.is_reply => self.seen.probe_replies.push(now),
            Body::Probe(pr) => self.receiver.on_probe(pr, now_us),
            Body::Control(c) if c.command == CMD_FEED_STATE => {
                self.seen
                    .feed_states
                    .push((now, FeedState::decode(c).expect("FEED_STATE decodes")));
            }
            Body::Data(m) => {
                self.seen.data.push((now, m.header.feed_id, m.header.seq));
                self.receiver.on_data(m, p.tx_counter, now_us);
            }
            _ => {}
        }
    }

    /// Sends `set` every 200 ms until a `FEED_STATE` echoes its version.
    async fn apply(&mut self, s: &SubscribeSet) -> FeedState {
        let end = Instant::now() + Duration::from_secs(10);
        loop {
            self.subscribe(s).await;
            let v = s.version;
            let got = self
                .pump_until(
                    (Instant::now() + Duration::from_millis(200)).min(end),
                    |seen| {
                        seen.feed_states
                            .last()
                            .is_some_and(|(_, st)| st.version == v)
                    },
                )
                .await;
            if got {
                return self.seen.feed_states.last().unwrap().1.clone();
            }
            assert!(Instant::now() < end, "set {v} never echoed");
        }
    }

    /// Whether a probe reply arrives within `wait` (heartbeats on).
    async fn answered_within(&mut self, wait: Duration) -> bool {
        let n = self.seen.probe_replies.len();
        self.next_heartbeat = Instant::now();
        self.pump_until(Instant::now() + wait, |s| s.probe_replies.len() > n)
            .await
    }

    fn replies_after(&self, t: Instant) -> usize {
        self.seen.probe_replies.iter().filter(|r| **r > t).count()
    }

    fn data_for(&self, feed: u8, after: Instant) -> usize {
        self.seen
            .data
            .iter()
            .filter(|(t, f, _)| *f == feed && *t > after)
            .count()
    }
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

fn states(fs: &FeedState) -> Vec<(u8, SlotState)> {
    fs.slots.iter().map(|s| (s.slot, s.state)).collect()
}

async fn ingest(
    name: &str,
    mock: &MockServer,
    tweak: impl FnOnce(&mut ServerConfig),
) -> TestIngest {
    TestIngest::start(name, mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_recheck_interval = RECHECK;
        c.plugin_idle_timeout = IDLE;
        c.negative_ttl = TTL;
        tweak(c);
    })
    .await
}

/// A phone session with `keys` streaming `loops` × 5 s in real time.
async fn phone(
    mock: &MockServer,
    ingest: &TestIngest,
    n: u64,
    keys: &[&str],
    loops: usize,
) -> tokio::task::JoinHandle<Result<fake_phone::FakePhoneReport, fake_phone::FakePhoneError>> {
    let id = session_id(0x2220_0000 | n);
    let key = secret(n as u8);
    mock_session_keys(mock, id, &key, in_a_day(), keys).await;
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, loops);
    let mut c = phone_config(ingest.addr, id, key, frames);
    c.speed = 1.0;
    tokio::spawn(fake_phone::run(c))
}

// ----- tests -----
