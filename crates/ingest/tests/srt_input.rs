//! SWIRL-87: SRT senders stream MPEG-TS to the ingest's SRT input, a mock
//! rest-api authorizes them by stream key, and OBS-like SRT callers
//! pull the stream from the SRT output by output key. Real libsrt on
//! loopback: senders and pullers use `crates/srt`, plus ffmpeg as a real
//! sender when it is installed with SRT. The TS comes from the A/V fixture
//! through our own muxer, sent in real time unless a test says otherwise.
//!
//! These tests are about the relayed TS (SWIRL-87, SWIRL-164): they run
//! with `SWL_SRT_RELAY=passthrough`, which keeps the sender's bytes
//! unchanged. The remuxed output (SWIRL-186, the default) is tested in
//! `srt_remux.rs`.

mod common;

use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use common::*;
use ingest::ServerConfig;
use ingest::fake_phone::{self, MediaFrame};
use ingest::srt_in::RelayMode;
use ingest::srt_out::{VideoOutageConfig, VideoOutageMode};
use ingest::ts::demux::{Demuxed, demux};
use ingest::ts::{PID_AUDIO, PID_PMT, PID_VIDEO, TS_PACKET_LEN, TsMuxer};
use protocol::FrameType;
use srt::{ErrorKind, Options, SrtSocket};
use wiremock::matchers::{header, method, path_regex};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};
#[path = "srt_input/auth.rs"]
mod auth;
#[path = "srt_input/direct.rs"]
mod direct;
#[path = "srt_input/keyframe_outage.rs"]
mod keyframe_outage;
#[path = "srt_input/latency.rs"]
mod latency;
#[path = "srt_input/passphrase.rs"]
mod passphrase;
#[path = "srt_input/pending_source.rs"]
mod pending_source;
#[path = "srt_input/per_key.rs"]
mod per_key;
#[path = "srt_input/recheck.rs"]
mod recheck;
#[path = "srt_input/reconnect.rs"]
mod reconnect;
#[path = "srt_input/remembered.rs"]
mod remembered;
#[path = "srt_input/reorder.rs"]
mod reorder;
#[path = "srt_input/srtla_front.rs"]
mod srtla_front;
#[path = "srt_input/stats.rs"]
mod stats;

const USER: &str = "4b1d7c2e-0000-4000-8000-000000000087";
/// The account of [`KEY_OTHER`].
const USER_OTHER: &str = "4b1d7c2e-0000-4000-8000-000000000456";
/// Stream keys the mock knows, and their output keys.
const KEY: &str = "live_swirl87_streamkey_one";
const KEY2: &str = "live_swirl87_streamkey_two";
/// A key of another account ([`USER_OTHER`]); [`KEY`] and [`KEY2`] are [`USER`]'s.
const KEY_OTHER: &str = "live_swirl456_streamkey_other";
const OUT: &str = "out-swirl87-output-one";
const OUT2: &str = "out-swirl87-output-two";
const OUT_OTHER: &str = "out-swirl456-output-other";
/// As [`Control`]'s passphrase: rest-api answers without `srt_passphrase`.
const NO_FIELD: &str = "<no field>";
/// The ingest's ingress latency in these tests (4000 in production).
const IN_LATENCY: Duration = Duration::from_millis(120);
const MSG: usize = 7 * TS_PACKET_LEN;

// ---------------------------------------------------------------------------
// Mock control plane: rest-api's ingest-node routes and a ws-server
// socket (SWIRL-421). Calls are recorded under [`OPEN`], [`END`] (the
// session id from the URL added to the body), [`ROWS`] and, one per 1 s
// sample, [`FRAME`].

use common::control_plane::{Call, FRAME, FakeWs, OPEN, ROWS, TOKEN};

/// Pseudo path of a session end (`/api/ingest-nodes/sessions/:id/end`).
const END: &str = "end";

#[derive(Debug, Clone, Copy, PartialEq)]
enum Mode {
    Up,
    /// Every call answers 503.
    Down,
    /// A proxy answers in place of a rest-api that is not there: 404.
    NoRoute,
    /// rest-api refuses every stream key.
    RefuseAll,
    /// Authorize answers after this long.
    SlowAuthorize(Duration),
}

/// Records every call; opens [`KEY`], [`KEY2`] and [`KEY_OTHER`], refuses others with
/// 403, as rest-api does for an unknown key.
#[derive(Clone)]
struct Control {
    calls: Arc<Mutex<Vec<Call>>>,
    mode: Arc<Mutex<Mode>>,
    sessions: Arc<AtomicU64>,
    ws: FakeWs,
    /// The `srt_passphrase` of [`KEY`] (SWIRL-502); `null` for the others.
    /// [`NO_FIELD`]: left out, as an older rest-api does.
    pass: Arc<Mutex<Option<&'static str>>>,
}

impl Respond for Control {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let mut path = request.url.path().to_owned();
        let mut body: serde_json::Value = serde_json::from_slice(&request.body).unwrap_or_default();
        if let Some(id) = path
            .strip_prefix("/api/ingest-nodes/sessions/")
            .and_then(|p| p.strip_suffix("/end"))
        {
            body["session_id"] = id.into();
            path = END.into();
        }
        self.calls.lock().unwrap().push(Call {
            path: path.clone(),
            at: Instant::now(),
            body: body.clone(),
        });
        let mode = *self.mode.lock().unwrap();
        if mode == Mode::Down {
            return ResponseTemplate::new(503).set_body_json(serde_json::json!({"error": "down"}));
        }
        if mode == Mode::NoRoute {
            return ResponseTemplate::new(404).set_body_string("404 page not found");
        }
        match path.as_str() {
            OPEN => {}
            TOKEN => return self.ws.token(),
            ROWS => return ResponseTemplate::new(202),
            _ => return ResponseTemplate::new(200).set_body_json(serde_json::json!({"ok": true})),
        }
        let keys = match body["stream_key"]
            .as_str()
            .filter(|_| mode != Mode::RefuseAll)
        {
            Some(KEY) => vec![OUT],
            Some(KEY2) => vec![OUT2],
            Some(KEY_OTHER) => vec![OUT_OTHER],
            _ => {
                return ResponseTemplate::new(403)
                    .set_body_json(serde_json::json!({"error": "Invalid stream key"}));
            }
        };
        let n = self.sessions.fetch_add(1, Ordering::SeqCst) + 1;
        let mut answer = serde_json::json!({
            "user_id": if keys == [OUT_OTHER] { USER_OTHER } else { USER },
            "session_id": format!("0d3f8a2e-0000-4000-8000-{n:012}"),
            "output_keys": keys,
        });
        let pass = if keys == [OUT] {
            *self.pass.lock().unwrap()
        } else {
            None
        };
        if pass != Some(NO_FIELD) {
            answer["srt_passphrase"] = pass.into();
        }
        let r = ResponseTemplate::new(201).set_body_json(answer);
        match mode {
            Mode::SlowAuthorize(d) => r.set_delay(d),
            _ => r,
        }
    }
}

impl Control {
    async fn start() -> (MockServer, Self) {
        Self::start_on(MockServer::start().await).await
    }

    async fn start_on(mock: MockServer) -> (MockServer, Self) {
        let calls = Arc::<Mutex<Vec<Call>>>::default();
        let c = Self {
            ws: FakeWs::start(calls.clone(), false).await,
            calls,
            mode: Arc::new(Mutex::new(Mode::Up)),
            sessions: Arc::default(),
            pass: Arc::default(),
        };
        Mock::given(method("POST"))
            .and(path_regex(
                r"^/api/ingest-nodes/(sessions|sessions/[^/]+/end|session-stats|me/ws-token)$",
            ))
            .and(header(
                "authorization",
                format!("Bearer {NODE_KEY}").as_str(),
            ))
            .respond_with(c.clone())
            .mount(&mock)
            .await;
        (mock, c)
    }

    fn set(&self, mode: Mode) {
        *self.mode.lock().unwrap() = mode;
    }

    fn calls(&self, p: &str) -> Vec<Call> {
        self.calls
            .lock()
            .unwrap()
            .iter()
            .filter(|c| c.path == p)
            .cloned()
            .collect()
    }

    fn count(&self, p: &str) -> usize {
        self.calls(p).len()
    }
}

/// An ingest with both SRT inputs on ephemeral loopback ports, reporting
/// to the control plane on `rest`; `tweak` changes the rest.
async fn ingest(
    name: &str,
    rest: &MockServer,
    tweak: impl FnOnce(&mut ServerConfig),
) -> TestIngest {
    TestIngest::start(name, rest, move |c| {
        c.srt_input = Some("127.0.0.1:0".parse().unwrap());
        c.srtla_input = Some("127.0.0.1:0".parse().unwrap());
        c.srt_input_settings.latency = IN_LATENCY;
        c.srt_latency = Duration::from_millis(120);
        c.record = false;
        c.trace_dir = None;
        c.plugin_listen = None;
        c.srt_input_settings.relay = RelayMode::Passthrough;
        tweak(c);
    })
    .await
}

// ---------------------------------------------------------------------------
// TS source

/// The fixture as MPEG-TS from our muxer, cut into 1316-byte messages as
/// an SRT sender sends them, each with the media time at which its last
/// byte exists (when a real-time sender can send it).
struct Ts {
    bytes: Vec<u8>,
    /// (send time from the stream start, message).
    messages: Vec<(Duration, Vec<u8>)>,
}

fn fixture_ts(loops: usize) -> Ts {
    ts_of(&fake_phone::repeat_av(&fixture_frames(), 30.0, loops))
}

/// The fixture without video in `[from_us, to_us)` of media time: the
/// sender's camera stops while audio goes on.
fn fixture_ts_without_video(loops: usize, from_us: u64, to_us: u64) -> Ts {
    let video = [
        FrameType::VideoConfig,
        FrameType::VideoKey,
        FrameType::VideoDelta,
    ];
    let frames: Vec<MediaFrame> = fake_phone::repeat_av(&fixture_frames(), 30.0, loops)
        .into_iter()
        .filter(|f| !(video.contains(&f.frame_type) && (from_us..to_us).contains(&f.ts_us)))
        .collect();
    ts_of(&frames)
}

fn ts_of(frames: &[MediaFrame]) -> Ts {
    let mut m = TsMuxer::new(0);
    let mut bytes = Vec::new();
    // (end offset, media time) per muxed frame.
    let mut ends = Vec::new();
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
            bytes.extend_from_slice(x.bytes);
            ends.push((bytes.len(), f.ts_us));
        }
    }
    let mut messages = Vec::new();
    let mut frame = 0;
    for (n, chunk) in bytes.chunks(MSG).enumerate() {
        let end = n * MSG + chunk.len();
        while ends[frame].0 < end {
            frame += 1;
        }
        messages.push((Duration::from_micros(ends[frame].1), chunk.to_vec()));
    }
    Ts { bytes, messages }
}

/// The same TS without any `random_access_indicator` (a sender that does
/// not set it).
fn without_rai(ts: &Ts) -> Ts {
    let strip = |b: &[u8]| {
        let mut b = b.to_vec();
        for p in b.chunks_mut(TS_PACKET_LEN) {
            if p[3] & 0x20 != 0 && p[4] > 0 {
                p[5] &= !0x40;
            }
        }
        b
    };
    Ts {
        bytes: strip(&ts.bytes),
        messages: ts.messages.iter().map(|(t, m)| (*t, strip(m))).collect(),
    }
}

fn sender_options(stream_id: &str) -> Options {
    Options {
        latency: Some(IN_LATENCY),
        stream_id: Some(stream_id.to_owned()),
        connect_timeout: Some(Duration::from_secs(2)),
        send_timeout: Some(Duration::from_secs(1)),
        ..Options::default()
    }
}

/// An SRT sender like IRL Pro on a connected socket: sends `messages` at
/// `speed` × real time (0: as fast as possible).
struct Sender {
    stop: Arc<AtomicBool>,
    started: Arc<Mutex<Option<Instant>>>,
    handle: JoinHandle<Option<SrtSocket>>,
}

impl Sender {
    fn connect(to: SocketAddr, stream_id: &str) -> srt::Result<SrtSocket> {
        SrtSocket::connect(to, &sender_options(stream_id))
    }

    /// `keep`: the socket is returned open when the messages are sent
    /// (else closed, the sender stops cleanly).
    fn start(
        sock: SrtSocket,
        messages: Arc<Vec<(Duration, Vec<u8>)>>,
        speed: f64,
        keep: bool,
    ) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let started = Arc::new(Mutex::new(None));
        let (s, st) = (stop.clone(), started.clone());
        let handle = std::thread::spawn(move || {
            let t0 = Instant::now();
            *st.lock().unwrap() = Some(t0);
            for (at, m) in messages.iter() {
                if s.load(Ordering::SeqCst) {
                    break;
                }
                if speed > 0.0 {
                    let due = t0 + at.div_f64(speed);
                    if let Some(wait) = due.checked_duration_since(Instant::now()) {
                        std::thread::sleep(wait);
                    }
                }
                if sock.send(m).is_err() {
                    break;
                }
            }
            keep.then_some(sock)
        });
        Self {
            stop,
            started,
            handle,
        }
    }

    fn started_at(&self) -> Option<Instant> {
        *self.started.lock().unwrap()
    }

    async fn join(self) -> Option<SrtSocket> {
        tokio::task::spawn_blocking(move || self.handle.join().expect("sender thread"))
            .await
            .unwrap()
    }

    async fn stop(self) -> Option<SrtSocket> {
        self.stop.store(true, Ordering::SeqCst);
        self.join().await
    }
}

fn puller_options(stream_id: &str) -> Options {
    Options {
        latency: Some(Duration::from_millis(120)),
        stream_id: Some(stream_id.to_owned()),
        connect_timeout: Some(Duration::from_secs(1)),
        recv_timeout: Some(Duration::from_millis(50)),
        ..Options::default()
    }
}

/// An OBS-like SRT caller: connects (retrying while rejected, up to
/// `give_up`), records every message with its arrival time until the
/// ingest closes the connection or `stop`. `read: false` never reads (a
/// stalled OBS).
struct Puller {
    connected: Arc<AtomicBool>,
    messages: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
    handle: JoinHandle<Vec<(Instant, Vec<u8>)>>,
}

impl Puller {
    fn start(addr: SocketAddr, key: &str, give_up: Duration, read: bool) -> Self {
        let connected = Arc::new(AtomicBool::new(false));
        let messages = Arc::new(AtomicU64::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let (c, m, s) = (connected.clone(), messages.clone(), stop.clone());
        let key = key.to_owned();
        let handle = std::thread::spawn(move || {
            let end = Instant::now() + give_up;
            let sock = loop {
                match SrtSocket::connect(addr, &puller_options(&key)) {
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
                if !read {
                    std::thread::sleep(Duration::from_millis(20));
                    continue;
                }
                match sock.recv(&mut buf) {
                    Ok(n) => {
                        out.push((Instant::now(), buf[..n].to_vec()));
                        m.fetch_add(1, Ordering::SeqCst);
                    }
                    Err(e) if e.kind() == ErrorKind::Timeout => {}
                    Err(_) => break,
                }
            }
            out
        });
        Self {
            connected,
            messages,
            stop,
            handle,
        }
    }

    async fn wait_connected(&self, timeout: Duration) -> bool {
        let c = self.connected.clone();
        wait_for(timeout, || c.load(Ordering::SeqCst)).await
    }

    fn messages(&self) -> u64 {
        self.messages.load(Ordering::SeqCst)
    }

    fn closed(&self) -> bool {
        self.handle.is_finished()
    }

    async fn finish(self) -> Vec<(Instant, Vec<u8>)> {
        self.stop.store(true, Ordering::SeqCst);
        tokio::task::spawn_blocking(move || self.handle.join().expect("puller thread"))
            .await
            .unwrap()
    }
}

fn concat(msgs: &[(Instant, Vec<u8>)]) -> Vec<u8> {
    msgs.iter().flat_map(|(_, m)| m.iter().copied()).collect()
}

fn pid(p: &[u8]) -> u16 {
    (u16::from(p[1] & 0x1f) << 8) | u16::from(p[2])
}

/// The program's packets from the first PAT on, for the test demuxer
/// (which reads only PAT, PMT and PES): drops ffmpeg's SDT and whatever a
/// caller got before it could know the program.
fn program(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut pat = false;
    for p in bytes.chunks(TS_PACKET_LEN) {
        let pid = pid(p);
        pat |= pid == 0;
        if pat && matches!(pid, 0 | PID_PMT | PID_VIDEO | PID_AUDIO) {
            out.extend_from_slice(p);
        }
    }
    out
}

/// Join offset in ms (delay map 5d): how much earlier than the first
/// keyframe the first audio frame a caller got is. OBS starts its clock at
/// that audio frame and shows video from the keyframe, so this stays as
/// delay. `None` without both.
fn join_offset_ms(d: &Demuxed) -> Option<f64> {
    let key = d.stream_pes(PID_VIDEO).find(|p| p.random_access)?.pts?;
    let audio = d.stream_pes(PID_AUDIO).next()?.pts?;
    Some((key as f64 - audio as f64) / 90.0)
}

async fn wait_snap(
    ingest: &TestIngest,
    timeout: Duration,
    f: impl Fn(&ingest::StatsSnapshot) -> bool,
) -> bool {
    let stats = ingest.stats.clone();
    wait_for(timeout, || f(&stats.snapshot())).await
}

// ---------------------------------------------------------------------------
// Tests
