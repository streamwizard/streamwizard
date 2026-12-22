//! SWIRL-165: an SRT sender's stream reaches the StreamWizard OBS plugin.
//! Real libsrt on loopback into the Rust ingest's SRT input (a mock
//! rest-api authorizes the key), the real plugin client
//! (`crates/feed-client`) subscribed to the output key, and an OBS-like SRT
//! caller on the SRT output next to it. The TS comes from the A/V fixture
//! through our own muxer, sent in real time.
//!
//! - The plugin sees the feed go live and gets the frames the TS carries
//!   (exactly what `ts_demux` makes of it), starting with configs and a
//!   keyframe, each with its original timestamp and a capture age.
//! - Loss on the video PID: a gap, video and audio resume at the next
//!   keyframe for the plugin.
//! - A 4 s video hole while audio goes on: the feed stays live, audio keeps
//!   flowing, video resumes at the next keyframe.
//! - The SRT output gets the sender's bytes unchanged next to the plugin
//!   feed, and with `SWL_SRT_PLUGIN_FEED` off there is no plugin feed.

mod common;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use common::*;
use feed_client::{
    CAP_PTS_OFFSET, Callbacks, Client, ClientConfig, Connection, Frame, FrameTiming, OutputKey,
    SlotState, Subscription,
};
use ingest::ServerConfig;
use ingest::fake_phone::{self, MediaFrame};
use ingest::session::SessionId;
use ingest::ts::{PID_VIDEO, TS_PACKET_LEN, TsMuxer};
use ingest::ts_demux::{DemuxEvent, TsDemuxer};
use protocol::FrameType;
use srt::{ErrorKind, Options, SrtSocket};
use wiremock::matchers::{header, method, path_regex};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};
use zeroize::Zeroizing;
#[path = "srt_plugin/ffmpeg_sender.rs"]
mod ffmpeg_sender;
#[path = "srt_plugin/relay.rs"]
mod relay;
#[path = "srt_plugin/rotation.rs"]
mod rotation;

const KEY: &str = "live_swirl165_streamkey_one";
const OUT: &str = "out-swirl165-output-one";
const IN_LATENCY: Duration = Duration::from_millis(120);

// ---------------------------------------------------------------------------
// Mock rest-api ingest-node routes: opens KEY with output key OUT.

#[derive(Clone)]
struct Control;

impl Respond for Control {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        if request.url.path() != "/api/ingest-nodes/sessions" {
            return ResponseTemplate::new(202).set_body_json(serde_json::json!({"ok": true}));
        }
        let body: serde_json::Value = serde_json::from_slice(&request.body).unwrap_or_default();
        if body["stream_key"] != KEY {
            return ResponseTemplate::new(403)
                .set_body_json(serde_json::json!({"error": "Invalid stream key"}));
        }
        ResponseTemplate::new(201).set_body_json(serde_json::json!({
            "user_id": "4b1d7c2e-0000-4000-8000-000000000165",
            "session_id": "0d3f8a2e-0000-4000-8000-000000000165",
            "output_keys": [OUT],
        }))
    }
}

async fn mount_control(rest: &MockServer) {
    Mock::given(method("POST"))
        .and(path_regex(
            r"^/api/ingest-nodes/(sessions|sessions/[^/]+/end|session-stats)$",
        ))
        .and(header(
            "authorization",
            format!("Bearer {NODE_KEY}").as_str(),
        ))
        .respond_with(Control)
        .mount(rest)
        .await;
}

fn plugin_id() -> SessionId {
    SessionId::new(0x5726_0000_0000_0165).unwrap()
}

fn dev_sessions(dir: &str, secret: &[u8; 32]) -> PathBuf {
    let path = test_dir(dir).join("plugin-sessions.json");
    let json = serde_json::json!([{
        "session_id": plugin_id().to_string(),
        "secret": URL_SAFE_NO_PAD.encode(secret),
        "output_keys": [OUT],
        // SWIRL-172: dev plugin sessions follow the start rule.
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

/// An ingest with the SRT input and the plugin listener (one dev plugin
/// session for OUT); `tweak` changes the rest.
async fn ingest(
    name: &str,
    rest: &MockServer,
    plugin_secret: &[u8; 32],
    tweak: impl FnOnce(&mut ServerConfig),
) -> TestIngest {
    mount_control(rest).await;
    let file = dev_sessions(&format!("{name}-sessions"), plugin_secret);
    TestIngest::start(name, rest, move |c| {
        c.srt_input = Some("127.0.0.1:0".parse().unwrap());
        c.srt_input_settings.latency = IN_LATENCY;
        c.srt_latency = Duration::from_millis(120);
        c.record = false;
        c.trace_dir = None;
        c.plugin_dev_sessions = Some(file);
        tweak(c);
    })
    .await
}

// ---------------------------------------------------------------------------
// The plugin

#[derive(Default)]
struct Log {
    connection: Vec<Connection>,
    states: Vec<(Instant, u8, SlotState)>,
    frames: Vec<Got>,
}

#[derive(Debug, Clone)]
struct Got {
    at: Instant,
    slot: u8,
    frame_type: FrameType,
    capture_ts: u64,
    pts_offset: u32,
    data: Vec<u8>,
    timing: FrameTiming,
}

impl Log {
    fn state(&self, slot: u8) -> Option<SlotState> {
        self.states
            .iter()
            .rev()
            .find(|(_, s, _)| *s == slot)
            .map(|(_, _, st)| *st)
    }

    fn slot(&self, slot: u8) -> Vec<Got> {
        self.frames
            .iter()
            .filter(|f| f.slot == slot)
            .cloned()
            .collect()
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
        self.0.lock().unwrap().frames.push(Got {
            at: Instant::now(),
            slot: f.feed_id,
            frame_type: f.frame_type,
            capture_ts: f.capture_ts,
            pts_offset: f.pts_offset,
            data: f.data.clone(),
            timing: *timing,
        });
    }
}

fn subscribe(slots: &[u8]) -> Vec<Subscription> {
    slots
        .iter()
        .map(|&slot| Subscription {
            slot,
            key: OutputKey::new(OUT).unwrap(),
        })
        .collect()
}

async fn plugin(ingest: &TestIngest, secret: [u8; 32], slots: &[u8]) -> (Client, Arc<Mutex<Log>>) {
    plugin_with_caps(ingest, secret, slots, CAP_PTS_OFFSET).await
}

/// [`plugin`] announcing `caps` (0: a plugin before SWIRL-174).
async fn plugin_with_caps(
    ingest: &TestIngest,
    secret: [u8; 32],
    slots: &[u8],
    caps: u8,
) -> (Client, Arc<Mutex<Log>>) {
    let log = Arc::new(Mutex::new(Log::default()));
    let mut config = ClientConfig::new(
        plugin_id().get(),
        Zeroizing::new(secret),
        ingest.plugin_addr.unwrap(),
    );
    config.bind = Some("127.0.0.1:0".parse().unwrap());
    config.downlink.caps = caps;
    let client = Client::start(config, Box::new(Record(log.clone()))).unwrap();
    client.set_subscriptions(subscribe(slots)).unwrap();
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(3), || l.lock().unwrap().state(slots[0])
            == Some(SlotState::Offline))
        .await,
        "subscribed, feed offline"
    );
    (client, log)
}

// ---------------------------------------------------------------------------
// TS source and SRT ends

/// TS packets, each with the media time of the frame it belongs to (when a
/// real-time sender has it).
fn packets_of(frames: &[MediaFrame]) -> Vec<(Duration, Vec<u8>)> {
    let mut m = TsMuxer::new(0);
    let mut out = Vec::new();
    for (i, f) in frames.iter().enumerate() {
        let frame = protocol::Frame {
            pts_offset: 0,
            feed_id: 0,
            frame_seq: i as u32,
            capture_ts: 1_000_000 + f.ts_us,
            frame_type: f.frame_type,
            priority: 0,
            data: f.data.clone(),
        };
        if let Some(x) = m.push(&frame) {
            for p in x.bytes.chunks(TS_PACKET_LEN) {
                out.push((Duration::from_micros(f.ts_us), p.to_vec()));
            }
        }
    }
    out
}

struct Ts {
    bytes: Vec<u8>,
    /// (send time from the stream start, message).
    messages: Vec<(Duration, Vec<u8>)>,
}

/// 7 packets per message, sent when its last packet exists.
fn messages_of(packets: &[(Duration, Vec<u8>)]) -> Ts {
    let messages: Vec<(Duration, Vec<u8>)> = packets
        .chunks(7)
        .map(|c| {
            (
                c.last().unwrap().0,
                c.iter().flat_map(|p| p.1.clone()).collect(),
            )
        })
        .collect();
    Ts {
        bytes: messages.iter().flat_map(|m| m.1.clone()).collect(),
        messages,
    }
}

fn fixture_packets(loops: usize) -> Vec<(Duration, Vec<u8>)> {
    packets_of(&fake_phone::repeat_av(&fixture_frames(), 30.0, loops))
}

fn pid(p: &[u8]) -> u16 {
    (u16::from(p[1] & 0x1f) << 8) | u16::from(p[2])
}

/// What the ingest's demuxer makes of `ts` (cut like the sender's
/// messages): the frames in order, the index of each video gap among them.
/// Like the ingest, an open video PES is completed when a message without
/// video comes 100 ms (by send time here) after the last video packet, and
/// at the end.
fn demuxed(ts: &Ts) -> (Vec<protocol::Frame>, Vec<usize>) {
    let mut d = TsDemuxer::new();
    let mut events = Vec::new();
    let mut last_video = Duration::ZERO;
    for (at, m) in &ts.messages {
        d.push(m, 0, &mut events);
        if m.chunks(TS_PACKET_LEN).any(|p| pid(p) == PID_VIDEO) {
            last_video = *at;
        } else if d.video_pes_open() && *at >= last_video + Duration::from_millis(100) {
            d.flush_video(&mut events);
        }
    }
    d.end_video(&mut events);
    let (mut frames, mut gaps) = (Vec::new(), Vec::new());
    for e in events {
        match e {
            DemuxEvent::Frame { frame, .. } => frames.push(frame),
            DemuxEvent::VideoGap => gaps.push(frames.len()),
            _ => {}
        }
    }
    (frames, gaps)
}

fn sender_options() -> Options {
    Options {
        latency: Some(IN_LATENCY),
        stream_id: Some(KEY.to_owned()),
        connect_timeout: Some(Duration::from_secs(2)),
        send_timeout: Some(Duration::from_secs(1)),
        ..Options::default()
    }
}

fn connect(to: SocketAddr) -> SrtSocket {
    SrtSocket::connect(to, &sender_options()).expect("authorized sender connects")
}

/// Sends `ts` in real time on a new SRT connection, then closes it.
fn send(to: SocketAddr, ts: &Ts) -> JoinHandle<()> {
    send_on(connect(to), ts)
}

/// Sends `ts` in real time on `sock`, then closes it.
fn send_on(sock: SrtSocket, ts: &Ts) -> JoinHandle<()> {
    let messages = ts.messages.clone();
    std::thread::spawn(move || {
        let t0 = Instant::now();
        for (at, m) in &messages {
            if let Some(wait) = (t0 + *at).checked_duration_since(Instant::now()) {
                std::thread::sleep(wait);
            }
            sock.send(m).expect("send");
        }
        // Let the last messages leave before closing.
        std::thread::sleep(Duration::from_millis(300));
    })
}

/// An OBS-like caller on the SRT output: every byte until it is closed or
/// stopped.
struct Puller {
    stop: Arc<AtomicBool>,
    connected: Arc<AtomicBool>,
    handle: JoinHandle<Vec<u8>>,
}

impl Puller {
    fn start(addr: SocketAddr) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let connected = Arc::new(AtomicBool::new(false));
        let (s, c) = (stop.clone(), connected.clone());
        let handle = std::thread::spawn(move || {
            let opts = Options {
                latency: Some(Duration::from_millis(120)),
                stream_id: Some(OUT.to_owned()),
                connect_timeout: Some(Duration::from_secs(1)),
                recv_timeout: Some(Duration::from_millis(50)),
                ..Options::default()
            };
            let end = Instant::now() + Duration::from_secs(3);
            let sock = loop {
                match SrtSocket::connect(addr, &opts) {
                    Ok(sock) => break sock,
                    Err(e) if e.kind() == ErrorKind::Rejected && Instant::now() < end => {
                        std::thread::sleep(Duration::from_millis(20));
                    }
                    Err(e) => panic!("puller could not connect: {e}"),
                }
            };
            c.store(true, Ordering::SeqCst);
            let mut out = Vec::new();
            let mut buf = [0u8; 1500];
            while !s.load(Ordering::SeqCst) {
                match sock.recv(&mut buf) {
                    Ok(n) => out.extend_from_slice(&buf[..n]),
                    Err(e) if e.kind() == ErrorKind::Timeout => {}
                    Err(_) => break,
                }
            }
            out
        });
        Self {
            stop,
            connected,
            handle,
        }
    }

    async fn finish(self) -> Vec<u8> {
        self.stop.store(true, Ordering::SeqCst);
        tokio::task::spawn_blocking(move || self.handle.join().expect("puller"))
            .await
            .unwrap()
    }
}

async fn join(h: JoinHandle<()>) {
    tokio::task::spawn_blocking(move || h.join().expect("sender"))
        .await
        .unwrap();
}

async fn wait_snap(
    ingest: &TestIngest,
    timeout: Duration,
    f: impl Fn(&ingest::StatsSnapshot) -> bool,
) -> bool {
    let stats = ingest.stats.clone();
    wait_for(timeout, || f(&stats.snapshot())).await
}

/// Waits until the feed is offline and the plugin's frames stopped coming
/// (its jitter buffer holds them for its latency budget).
async fn wait_done(log: &Arc<Mutex<Log>>) {
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(3), || l.lock().unwrap().state(0)
            == Some(SlotState::Offline))
        .await,
        "offline when the sender is gone"
    );
    let mut n = log.lock().unwrap().frames.len();
    for _ in 0..30 {
        tokio::time::sleep(Duration::from_millis(200)).await;
        let m = log.lock().unwrap().frames.len();
        if m == n {
            return;
        }
        n = m;
    }
}

/// Release timing under whatever else runs on the machine (other test
/// binaries, other sessions): late frames are released anyway (never
/// dropped; the frame checks hold), so allow a few, and a descheduled
/// release thread now and then. The fake-clock unit tests in `srt_feed`
/// stay exact.
fn assert_timing(snap: &ingest::StatsSnapshot) {
    let (late, released) = (snap.srt_in_plugin_late_frames, snap.srt_in_plugin_frames);
    assert!(
        late * 50 <= released,
        "late frames {late} of {released} released (at most 2 %)"
    );
    // One stall of the release thread sets the maximum (SWIRL-326: thread
    // stalls up to ~60 ms under parallel builds); 100 ms still fails a
    // release loop that oversleeps by a tenth of a second.
    let jitter = snap.srt_in_plugin_release_jitter_max_us;
    assert!(
        jitter <= 100_000,
        "release jitter max {jitter} µs (at most 100 ms)"
    );
}

/// What the plugin should get of the demuxed frames `want` (video gaps
/// at `gaps`): the ingest releases in PTS order per stretch between gaps,
/// skips what was already due when its start window closed, and the
/// plugin connection's gate opens at a keyframe with its configs. So per
/// stretch: video from the configs of its first passing keyframe on, audio
/// from that keyframe's PTS on. The first stretch starts at `start_pts`,
/// the PTS of the plugin's first frame.
fn gated(want: &[protocol::Frame], gaps: &[usize], start_pts: u64) -> Vec<protocol::Frame> {
    let mut bounds = vec![0];
    bounds.extend_from_slice(gaps);
    bounds.push(want.len());
    let mut out = Vec::new();
    for (n, w) in bounds.windows(2).enumerate() {
        let seg = &want[w[0]..w[1]];
        let key = seg
            .iter()
            .find(|f| f.frame_type == FrameType::VideoKey && (n > 0 || f.capture_ts >= start_pts));
        let Some(key) = key else {
            continue;
        };
        let k = key.capture_ts;
        let from = seg
            .iter()
            .position(|f| f.frame_type == FrameType::VideoConfig && f.capture_ts == k)
            .unwrap();
        out.extend(
            seg.iter()
                .enumerate()
                .filter(|(i, f)| {
                    if f.frame_type.is_video() {
                        *i >= from
                    } else {
                        f.frame_type == FrameType::Audio && f.capture_ts >= k
                    }
                })
                .map(|(_, f)| f.clone()),
        );
    }
    out
}

/// The PTS of the plugin's first frame (from its `CLOCK_MAP`).
fn start_pts(got: &[Got]) -> u64 {
    got.iter()
        .find_map(|f| f.timing.original_capture_ts)
        .expect("timestamps mapped")
}

// ---------------------------------------------------------------------------
// Tests
