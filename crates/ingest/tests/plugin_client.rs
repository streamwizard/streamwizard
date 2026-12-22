//! SWIRL-26 end to end with the real plugin client (`crates/feed-client`,
//! what the OBS plugin runs through the C API): idle traffic, feed state
//! offline → live → offline, decodable media, unsubscribe. SWIRL-27:
//! keyframe requests from the plugin reach the phone, after a video frame
//! lost on the ingest → plugin link and on request. SWIRL-101: every frame
//! carries the phone's own capture timestamp and its capture age with a
//! skewed phone clock, also when the first `CLOCK_MAP`s are lost.

mod common;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use common::*;
use feed_client::{
    Callbacks, Client, ClientConfig, Connection, Frame, FrameTiming, FrameType, OutputKey,
    SlotState, Subscription,
};
use ingest::fake_phone;
use ingest::session::SessionId;
use protocol::{
    Body, CMD_CLOCK_MAP, ClockMap, ClockMapEntry, Opener, ReliabilityConfig, Role, SessionKeys,
};
use tokio::net::UdpSocket;
use wiremock::MockServer;
use zeroize::Zeroizing;
#[path = "plugin_client/basics.rs"]
mod basics;
#[path = "plugin_client/clock.rs"]
mod clock;
#[path = "plugin_client/keyframes.rs"]
mod keyframes;
#[path = "plugin_client/switch.rs"]
mod switch;

fn plugin_id(n: u64) -> SessionId {
    SessionId::new(0x5726_0000_0000_1000 | n).unwrap()
}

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

fn subs(entries: &[(u8, &str)]) -> Vec<Subscription> {
    entries
        .iter()
        .map(|&(slot, k)| Subscription {
            slot,
            key: OutputKey::new(k).unwrap(),
        })
        .collect()
}

#[derive(Default)]
struct Log {
    connection: Vec<Connection>,
    /// `(when, slot, state)`
    states: Vec<(Instant, u8, SlotState)>,
    /// `(when, slot, type, len)`
    frames: Vec<(Instant, u8, FrameType, usize)>,
    /// `(slot, type, timing)` per frame (SWIRL-101).
    timed: Vec<(u8, FrameType, FrameTiming)>,
}

impl Log {
    fn state(&self, slot: u8) -> Option<SlotState> {
        self.states
            .iter()
            .rev()
            .find(|(_, s, _)| *s == slot)
            .map(|(_, _, st)| *st)
    }

    fn types(&self, slot: u8) -> Vec<FrameType> {
        self.frames
            .iter()
            .filter(|f| f.1 == slot)
            .map(|f| f.2)
            .collect()
    }

    fn frames_after(&self, slot: u8, t: Instant) -> usize {
        self.frames
            .iter()
            .filter(|f| f.1 == slot && f.0 > t)
            .count()
    }
}

struct Record(Arc<Mutex<Log>>);

impl Callbacks for Record {
    fn on_connection(&mut self, c: Connection) {
        self.0.lock().unwrap().connection.push(c);
    }
    fn on_feed_state(&mut self, slot: u8, state: SlotState) {
        self.0
            .lock()
            .unwrap()
            .states
            .push((Instant::now(), slot, state));
    }
    fn on_frame(&mut self, f: &Frame, timing: &FrameTiming) {
        let mut l = self.0.lock().unwrap();
        l.frames
            .push((Instant::now(), f.feed_id, f.frame_type, f.data.len()));
        l.timed.push((f.feed_id, f.frame_type, *timing));
    }
}

fn start_client(ingest: &TestIngest, id: SessionId, secret: [u8; 32]) -> (Client, Arc<Mutex<Log>>) {
    start_client_to(ingest.plugin_addr.unwrap(), id, secret)
}

fn start_client_to(to: SocketAddr, id: SessionId, secret: [u8; 32]) -> (Client, Arc<Mutex<Log>>) {
    let log = Arc::new(Mutex::new(Log::default()));
    let mut config = ClientConfig::new(id.get(), Zeroizing::new(secret), to);
    config.bind = Some("127.0.0.1:0".parse().unwrap());
    let client = Client::start(config, Box::new(Record(log.clone()))).unwrap();
    (client, log)
}

// ---------- SWIRL-27: keyframe requests ----------

/// A phone with an endless GOP: configs and one keyframe at the start, then
/// only delta frames at 30 fps, except that every keyframe request from the
/// ingest (`FEEDBACK`) is answered with configs and a keyframe at the next
/// frame, as the app's encoder does. Video only; real H.264 from the
/// fixture (the deltas repeat the first GOP's). With `gop` (frames) also a
/// regular keyframe every `gop` frames, which a requested one does not
/// move (SWIRL-144).
struct LongGopPhone {
    requests: Arc<AtomicU64>,
    keyframes_sent: Arc<AtomicU64>,
    /// When each keyframe went out, and whether it answered a request.
    keyframe_times: Arc<Mutex<Vec<(Instant, bool)>>>,
    thread: std::thread::JoinHandle<sender::Stats>,
}

struct CountRequests(Arc<AtomicU64>);

impl sender::Callbacks for CountRequests {
    fn on_keyframe_request(&mut self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

impl LongGopPhone {
    fn start(to: SocketAddr, id: SessionId, secret: [u8; 32], duration: Duration) -> Self {
        Self::start_with_gop(to, id, secret, duration, None)
    }

    fn start_with_gop(
        to: SocketAddr,
        id: SessionId,
        secret: [u8; 32],
        duration: Duration,
        gop: Option<u32>,
    ) -> Self {
        let frames = fixture_frames();
        let first = |t| {
            frames
                .iter()
                .find(|f| f.frame_type == t)
                .unwrap()
                .data
                .clone()
        };
        let (config, key) = (first(FrameType::VideoConfig), first(FrameType::VideoKey));
        let deltas: Vec<Vec<u8>> = frames
            .iter()
            .skip_while(|f| f.frame_type != FrameType::VideoKey)
            .skip(1)
            .take_while(|f| f.frame_type != FrameType::VideoConfig)
            .filter(|f| f.frame_type == FrameType::VideoDelta)
            .map(|f| f.data.clone())
            .collect();
        assert!(deltas.len() > 20, "the fixture's first GOP");
        let requests = Arc::new(AtomicU64::new(0));
        let keyframes_sent = Arc::new(AtomicU64::new(0));
        let keyframe_times = Arc::new(Mutex::new(Vec::new()));
        let mut sc = sender::SenderConfig::new(id.get(), Zeroizing::new(secret), to);
        sc.bind = Some("127.0.0.1:0".parse().unwrap());
        sc.reliability = ReliabilityConfig::with_latency(LATENCY_US);
        sc.handshake_timeout = Some(Duration::from_secs(10));
        let phone = sender::Sender::start(sc, Box::new(CountRequests(requests.clone()))).unwrap();
        let (req, sent, times) = (
            requests.clone(),
            keyframes_sent.clone(),
            keyframe_times.clone(),
        );
        let thread = std::thread::spawn(move || {
            let end = Instant::now() + Duration::from_secs(10);
            while phone.stats().state == sender::State::Connecting && Instant::now() < end {
                std::thread::sleep(Duration::from_millis(2));
            }
            assert_eq!(phone.stats().state, sender::State::Connected);
            let start = Instant::now();
            let interval = Duration::from_micros(33_333);
            let mut answered = 0;
            let mut d = 0;
            let mut i = 0u32;
            while start.elapsed() < duration {
                let due = start + interval * i;
                std::thread::sleep(due.saturating_duration_since(Instant::now()));
                let ts = sender::clock::now_us();
                let asked = req.load(Ordering::SeqCst);
                let forced = asked > answered;
                answered = asked;
                let regular = i == 0 || gop.is_some_and(|g| i.is_multiple_of(g));
                if regular || forced {
                    phone
                        .send_frame(FrameType::VideoConfig, ts, &config)
                        .unwrap();
                    phone.send_frame(FrameType::VideoKey, ts, &key).unwrap();
                    sent.fetch_add(1, Ordering::SeqCst);
                    times.lock().unwrap().push((Instant::now(), !regular));
                } else {
                    phone
                        .send_frame(FrameType::VideoDelta, ts, &deltas[d % deltas.len()])
                        .unwrap();
                    d += 1;
                }
                i += 1;
            }
            // Let the last frames be ACKed.
            std::thread::sleep(Duration::from_millis(300));
            phone.stop()
        });
        Self {
            requests,
            keyframes_sent,
            keyframe_times,
            thread,
        }
    }

    /// When the regular keyframes went out.
    fn regular_keyframes(&self) -> Vec<Instant> {
        let t = self.keyframe_times.lock().unwrap();
        t.iter().filter(|k| !k.1).map(|k| k.0).collect()
    }

    async fn finish(self) -> sender::Stats {
        tokio::task::spawn_blocking(move || self.thread.join().expect("phone thread"))
            .await
            .unwrap()
    }
}

/// What the lossy link drops.
#[derive(Debug, Default)]
struct DropCtl {
    /// Drop the next frame of this slot and type (all its packets, first
    /// sends and retransmits), one entry per frame, in order. Only frames
    /// after the newest one seen when armed.
    armed: Vec<(u8, FrameType, u32)>,
    /// Newest `frame_seq` seen per slot.
    latest: std::collections::HashMap<u8, u32>,
    /// `(slot, frame_seq, type)` dropped, with when the first packet was.
    targets: Vec<(u8, u32, FrameType, Instant)>,
    packets_dropped: u64,
    /// Drop this many `CLOCK_MAP`s (the first ones).
    drop_clock_maps: u64,
    /// `CLOCK_MAP` entries dropped and forwarded.
    clock_maps_dropped: Vec<ClockMapEntry>,
    clock_maps_forwarded: Vec<ClockMapEntry>,
}

impl DropCtl {
    fn arm(&mut self, slot: u8, t: FrameType) {
        let after = self.latest.get(&slot).map_or(0, |s| s + 1);
        self.armed.push((slot, t, after));
    }
}

/// A UDP relay between the plugin client and the ingest's plugin port that
/// can lose video frames for good. It opens the ingest's datagrams with
/// its own copy of the plugin keys (to see `feed_id` and `frame_seq`) and
/// forwards the original bytes.
async fn lossy_link(
    ingest: SocketAddr,
    id: SessionId,
    secret: &[u8; 32],
    ctl: Arc<Mutex<DropCtl>>,
) -> SocketAddr {
    let front = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let back = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let addr = front.local_addr().unwrap();
    let mut opener: Opener = SessionKeys::derive(secret, id.get(), Role::PluginClient).opener;
    tokio::spawn(async move {
        let mut client = None;
        let (mut a, mut b) = (vec![0u8; 2048], vec![0u8; 2048]);
        loop {
            tokio::select! {
                r = front.recv_from(&mut a) => {
                    let Ok((n, src)) = r else { return };
                    client = Some(src);
                    let _ = back.send_to(&a[..n], ingest).await;
                }
                r = back.recv_from(&mut b) => {
                    let Ok((n, _)) = r else { return };
                    let Some(to) = client else { continue };
                    let mut copy = b[..n].to_vec();
                    let mut drop_it = false;
                    let opened = opener.open(&mut copy);
                    if let Ok(p) = &opened
                        && let Body::Control(c) = &p.body
                        && c.command == CMD_CLOCK_MAP
                    {
                        let map = ClockMap::decode(c).expect("CLOCK_MAP decodes");
                        let mut c = ctl.lock().unwrap();
                        if c.drop_clock_maps > 0 {
                            c.drop_clock_maps -= 1;
                            c.clock_maps_dropped.extend(map.entries);
                            drop_it = true;
                        } else {
                            c.clock_maps_forwarded.extend(map.entries);
                        }
                    }
                    if let Ok(p) = &opened
                        && let Body::Data(m) = &p.body
                    {
                        let h = m.header;
                        let mut c = ctl.lock().unwrap();
                        let newest = c.latest.entry(h.feed_id).or_insert(h.frame_seq);
                        *newest = (*newest).max(h.frame_seq);
                        if let Some(&(slot, t, after)) = c.armed.first()
                            && slot == h.feed_id
                            && t == h.frame_type
                            && h.frame_seq >= after
                            && h.frag_index == 0
                        {
                            c.armed.remove(0);
                            c.targets.push((slot, h.frame_seq, t, Instant::now()));
                        }
                        if c
                            .targets
                            .iter()
                            .any(|&(s, f, _, _)| (s, f) == (h.feed_id, h.frame_seq))
                        {
                            c.packets_dropped += 1;
                            drop_it = true;
                        }
                    }
                    if !drop_it {
                        let _ = front.send_to(&b[..n], to).await;
                    }
                }
            }
        }
    });
    addr
}

fn keyframes_at(log: &Log, slot: u8) -> Vec<Instant> {
    log.frames
        .iter()
        .filter(|f| f.1 == slot && f.2 == FrameType::VideoKey)
        .map(|f| f.0)
        .collect()
}
