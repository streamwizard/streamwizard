//! SWIRL-26: OBS plugin connections against a real ingest on localhost UDP,
//! with a minimal hand-written client on the `protocol` crate that sees
//! every datagram: first-frame latency (in-process instants), late joins,
//! unsubscribe, the idle reset with replays, key separation and malformed
//! keyframe requests. The idle
//! traffic and the feed-state cycle with the real client are in
//! `plugin_client.rs`.

mod common;

use std::collections::BTreeSet;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use common::*;
use ingest::fake_phone;
use ingest::plugin::ConnStats;
use ingest::session::SessionId;
use protocol::{
    Body, CMD_CLOCK_MAP, CMD_FEED_STATE, CMD_KEYFRAME_REQUEST, CMD_SUBSCRIBE_SET, ClockMap,
    ClockMapEntry, Control, FeedState, Frame, FrameType, MAX_DATAGRAM, Opener, OutputKey, Packet,
    Probe, Receiver, ReceiverEvent, ReliabilityConfig, Role, Sealer, SessionKeys, SlotState,
    SubscribeSet, Subscription,
};
use tokio::net::UdpSocket;
use wiremock::MockServer;
#[path = "plugin/feed.rs"]
mod feed;
#[path = "plugin/lost_audio.rs"]
mod lost_audio;
#[path = "plugin/path_check.rs"]
mod path_check;
#[path = "plugin/phone_offset.rs"]
mod phone_offset;

fn plugin_id(n: u64) -> SessionId {
    SessionId::new(0x5726_0000_0000_0000 | n).unwrap()
}

/// Writes a dev sessions file (mode 600) for one plugin session.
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

fn key(s: &str) -> OutputKey {
    OutputKey::new(s).unwrap()
}

fn set(version: u32, entries: &[(u8, &str)]) -> SubscribeSet {
    SubscribeSet {
        caps: 0,
        version,
        entries: entries
            .iter()
            .map(|&(slot, k)| Subscription { slot, key: key(k) })
            .collect(),
    }
}

/// What the client saw.
#[derive(Debug, Default)]
struct Seen {
    datagrams_in: u64,
    datagrams_out: u64,
    probes_out: u64,
    probe_replies: u64,
    /// `PROBE` requests from the server.
    server_probes: u64,
    feed_states: Vec<(Instant, FeedState)>,
    /// `(arrival, feed_id, seq)` of every `DATA`.
    data: Vec<(Instant, u8, u32)>,
    /// Frames the client's receiver released.
    frames: Vec<(Instant, Frame)>,
    /// `(datagram number, arrival, map)` of every `CLOCK_MAP`.
    clock_maps: Vec<(u64, Instant, ClockMap)>,
    /// `(datagram number, feed_id, capture_ts)` of every first fragment.
    frame_starts: Vec<(u64, u8, u64)>,
    other: u64,
    open_errors: u64,
}

/// A minimal OBS plugin: `Role::PluginClient`, a heartbeat `PROBE`, the
/// subscription set, and a reliability `Receiver` for the media (which
/// sends ACK/NACK and, while media flows, its own probes).
struct Client {
    socket: UdpSocket,
    to: SocketAddr,
    id: u64,
    sealer: Sealer,
    opener: Opener,
    receiver: Receiver,
    epoch: Instant,
    heartbeat: Duration,
    next_heartbeat: Instant,
    probe_id: u32,
    seen: Seen,
    /// Every sealed datagram sent, for replay tests.
    sent: Vec<Vec<u8>>,
}

impl Client {
    async fn new(to: SocketAddr, id: SessionId, secret: &[u8; 32], role: Role) -> Self {
        let keys = SessionKeys::derive(secret, id.get(), role);
        let now = Instant::now();
        Self {
            socket: UdpSocket::bind("127.0.0.1:0").await.unwrap(),
            to,
            id: id.get(),
            sealer: keys.sealer,
            opener: keys.opener,
            receiver: Receiver::new(ReliabilityConfig::plugin()).unwrap(),
            epoch: now,
            heartbeat: Duration::from_secs(5),
            next_heartbeat: now,
            probe_id: 0,
            seen: Seen::default(),
            sent: Vec::new(),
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
        self.raw(&buf[..sealed.len]).await;
        self.sent.push(buf[..sealed.len].to_vec());
    }

    async fn raw(&mut self, datagram: &[u8]) {
        self.socket.send_to(datagram, self.to).await.unwrap();
        self.seen.datagrams_out += 1;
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
        self.seen.probes_out += 1;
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

    fn latest_state(&self) -> Option<&FeedState> {
        self.seen.feed_states.last().map(|(_, s)| s)
    }

    /// Receives, answers and heartbeats until `until` or `done`.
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
            if now >= self.next_heartbeat {
                self.next_heartbeat = now + self.heartbeat;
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
            while let Some(ev) = self.receiver.poll_event() {
                if let ReceiverEvent::Frame(f) = ev {
                    self.seen.frames.push((Instant::now(), f));
                }
            }
        }
    }

    async fn pump(&mut self, d: Duration) {
        self.pump_until(Instant::now() + d, |_| false).await;
    }

    fn on_datagram(&mut self, buf: &mut [u8]) {
        let now = Instant::now();
        let now_us = self.now_us();
        self.seen.datagrams_in += 1;
        let Ok(p) = self.opener.open(buf) else {
            self.seen.open_errors += 1;
            return;
        };
        match &p.body {
            Body::Probe(pr) if pr.is_reply => self.seen.probe_replies += 1,
            Body::Probe(pr) => {
                self.seen.server_probes += 1;
                self.receiver.on_probe(pr, now_us);
            }
            Body::Control(c) if c.command == CMD_CLOCK_MAP => {
                let n = self.seen.datagrams_in;
                self.seen.clock_maps.push((
                    n,
                    now,
                    ClockMap::decode(c).expect("CLOCK_MAP decodes"),
                ));
            }
            Body::Control(c) if c.command == CMD_FEED_STATE => {
                self.seen
                    .feed_states
                    .push((now, FeedState::decode(c).expect("FEED_STATE decodes")));
            }
            Body::Data(m) => {
                self.seen.data.push((now, m.header.feed_id, m.header.seq));
                if m.header.frag_index == 0 {
                    let n = self.seen.datagrams_in;
                    self.seen
                        .frame_starts
                        .push((n, m.header.feed_id, m.header.capture_ts));
                }
                self.receiver.on_data(m, p.tx_counter, now_us);
            }
            _ => self.seen.other += 1,
        }
    }

    /// Sends `set` and resends it every 200 ms until a `FEED_STATE` echoes
    /// its version (as the plugin does).
    async fn apply(&mut self, s: &SubscribeSet) -> FeedState {
        let end = Instant::now() + Duration::from_secs(5);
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
                return self.latest_state().unwrap().clone();
            }
            assert!(Instant::now() < end, "set {v} never echoed");
        }
    }

    fn data_for(&self, feed: u8, after: Instant) -> usize {
        self.seen
            .data
            .iter()
            .filter(|(t, f, _)| *f == feed && *t > after)
            .count()
    }

    /// Every `CLOCK_MAP` entry for `slot`: `(datagram number, arrival,
    /// entry)`.
    fn clock_entries(&self, slot: u8) -> Vec<(u64, Instant, ClockMapEntry)> {
        self.seen
            .clock_maps
            .iter()
            .flat_map(|(n, t, m)| {
                m.entries
                    .iter()
                    .filter(move |e| e.slot == slot)
                    .map(move |e| (*n, *t, *e))
            })
            .collect()
    }

    /// The slot's first `CLOCK_MAP` entry came before its first `DATA`
    /// and starts at that frame.
    fn assert_mapped_before_media(&self, slot: u8) {
        let (first_n, _, first_ts) = *self
            .seen
            .frame_starts
            .iter()
            .find(|f| f.1 == slot)
            .expect("DATA for the slot");
        let (n, _, e) = *self.clock_entries(slot).first().expect("a CLOCK_MAP");
        assert!(
            n < first_n,
            "CLOCK_MAP #{n} before the first DATA #{first_n}"
        );
        assert_eq!(e.valid_from, first_ts, "from the first frame on");
    }

    fn frame_types(&self, feed: u8) -> Vec<FrameType> {
        self.seen
            .frames
            .iter()
            .filter(|(_, f)| f.feed_id == feed)
            .map(|(_, f)| f.frame_type)
            .collect()
    }
}

fn states(fs: &FeedState) -> Vec<(u8, SlotState)> {
    fs.slots.iter().map(|s| (s.slot, s.state)).collect()
}

fn conn(ingest: &TestIngest, id: SessionId) -> Arc<ConnStats> {
    ingest.plugin.as_ref().unwrap().conn_stats(id).unwrap()
}
