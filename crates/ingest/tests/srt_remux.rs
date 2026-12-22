//! SWIRL-186: the SRT output of an SRT input session is remuxed from the
//! demuxed, released frames (`SWL_SRT_RELAY=remux`, the default) instead
//! of relaying the sender's bytes. Real libsrt on loopback: an SRT sender
//! sends an MPEG-TS built from the repo's fixtures (H.264 or HEVC, AAC-LC
//! 48 kHz stereo or 44.1 kHz mono), with PTS near the 33-bit wrap (not
//! near 0, as phone apps send them), through the ingest's SRT input to an
//! OBS-like caller on the SRT output. A mock rest-api authorizes.
//!
//! Every input frame carries an id the output keeps: video an SEI (user
//! data unregistered) before its first slice, audio the `global_gain` of
//! a silent AAC frame (any gain decodes to silence; the muxer's own silent
//! frames have gain 160). So each output frame is matched to its input
//! frame, and the A/V relation of the output (audio PTS − input audio
//! time against video PTS − input video time) is measured frame by frame.

mod common;

use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use common::*;
use ingest::ServerConfig;
use ingest::fake_phone::{self, MediaFrame};
use ingest::media::AudioSpecificConfig;
use ingest::srt_in::RelayMode;
use ingest::ts::demux::{Demuxed, demux};
use ingest::ts::{PID_AUDIO, PID_PMT, PID_VIDEO, TS_PACKET_LEN, TsMuxer, crc32_mpeg2};
use ingest::ts_demux::{DemuxEvent, TsDemuxer};
use protocol::FrameType;
use srt::{ErrorKind, Options, SrtSocket};
use wiremock::matchers::{header, method, path_regex};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};
#[path = "srt_remux/analysis.rs"]
mod analysis;
#[path = "srt_remux/close_tail.rs"]
mod close_tail;
#[path = "srt_remux/fallbacks.rs"]
mod fallbacks;
#[path = "srt_remux/ffmpeg_latency.rs"]
mod ffmpeg_latency;
#[path = "srt_remux/loss_jumps.rs"]
mod loss_jumps;
#[path = "srt_remux/steady_tests.rs"]
mod steady_tests;

const USER: &str = "4b1d7c2e-0000-4000-8000-000000000186";
const KEY: &str = "live_swirl186_streamkey_one";
const OUT: &str = "out-swirl186-output-one";
const IN_LATENCY: Duration = Duration::from_millis(120);
const MSG: usize = 7 * TS_PACKET_LEN;
/// The input's PTS start this far before the 33-bit wrap (it wraps 5 s in).
const PTS_SHIFT: u64 = (1 << 33) - 5 * 90_000;
/// `global_gain` of the muxer's own silent frames.
const FILL_GAIN: u8 = 160;
const SEI_UUID: [u8; 16] = *b"swirl186-frameid";

// ---------------------------------------------------------------------------
// Mock rest-api ingest-node routes: opens KEY with output key OUT.

#[derive(Clone, Default)]
struct Control {
    sessions: Arc<AtomicU64>,
}

impl Respond for Control {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        if request.url.path() != "/api/ingest-nodes/sessions" {
            return ResponseTemplate::new(202).set_body_json(serde_json::json!({"ok": true}));
        }
        let body: serde_json::Value = serde_json::from_slice(&request.body).unwrap_or_default();
        if body["stream_key"].as_str() != Some(KEY) {
            return ResponseTemplate::new(403).set_body_json(serde_json::json!({"error": "no"}));
        }
        let n = self.sessions.fetch_add(1, Ordering::SeqCst) + 1;
        ResponseTemplate::new(201).set_body_json(serde_json::json!({
            "user_id": USER,
            "session_id": format!("0d3f8a2e-0000-4000-8000-{n:012}"),
            "output_keys": [OUT],
        }))
    }
}

async fn control() -> MockServer {
    let mock = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path_regex(
            r"^/api/ingest-nodes/(sessions|sessions/[^/]+/end|session-stats)$",
        ))
        .and(header(
            "authorization",
            format!("Bearer {NODE_KEY}").as_str(),
        ))
        .respond_with(Control::default())
        .mount(&mock)
        .await;
    mock
}

async fn ingest(name: &str, tweak: impl FnOnce(&mut ServerConfig)) -> (TestIngest, MockServer) {
    let control = control().await;
    let ingest = TestIngest::start(name, &control, move |c| {
        c.srt_input = Some("127.0.0.1:0".parse().unwrap());
        c.srt_input_settings.latency = IN_LATENCY;
        c.srt_latency = Duration::from_millis(120);
        c.record = false;
        c.trace_dir = None;
        c.plugin_listen = None;
        tweak(c);
    })
    .await;
    (ingest, control)
}

// ---------------------------------------------------------------------------
// The sender's media, with ids

#[derive(Debug, Clone, Copy, PartialEq)]
enum Codec {
    H264,
    Hevc,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Audio {
    Stereo48,
    Mono44,
}

impl Audio {
    fn asc(self) -> AudioSpecificConfig {
        match self {
            Audio::Stereo48 => AudioSpecificConfig {
                object_type: 2,
                sampling_index: 3,
                channel_config: 2,
            },
            Audio::Mono44 => AudioSpecificConfig {
                object_type: 2,
                sampling_index: 4,
                channel_config: 1,
            },
        }
    }

    fn rate(self) -> u64 {
        u64::from(self.asc().sample_rate())
    }

    /// One AAC frame in µs (not rounded: 21333.3 or 23219.9).
    fn frame_us(self) -> f64 {
        1024.0 * 1e6 / self.rate() as f64
    }

    /// The silent frame with `gain` (decodes to silence at any gain).
    fn frame(self, gain: u8) -> Vec<u8> {
        let (mut f, at) = match self {
            Audio::Stereo48 => (ingest::silence::SILENT_LC_STEREO.to_vec(), 21),
            Audio::Mono44 => (ingest::silence::SILENT_LC_MONO.to_vec(), 7),
        };
        set_bits(&mut f, at, 8, gain);
        f
    }

    fn gain(self, raw: &[u8]) -> Option<u8> {
        let at = match self {
            Audio::Stereo48 => 21,
            Audio::Mono44 => 7,
        };
        (raw.len() * 8 >= at + 8).then(|| get_bits(raw, at, 8))
    }
}

fn set_bits(b: &mut [u8], at: usize, n: usize, v: u8) {
    for i in 0..n {
        let bit = (v >> (n - 1 - i)) & 1;
        let (byte, shift) = ((at + i) / 8, 7 - (at + i) % 8);
        b[byte] = (b[byte] & !(1 << shift)) | (bit << shift);
    }
}

fn get_bits(b: &[u8], at: usize, n: usize) -> u8 {
    (0..n).fold(0, |v, i| {
        let (byte, shift) = ((at + i) / 8, 7 - (at + i) % 8);
        (v << 1) | ((b[byte] >> shift) & 1)
    })
}

/// The fixture's video of `codec`, `seconds` long, 30 fps, keyframe every
/// second (HEVC) or as the fixture has it (H.264, 1 s GOP).
fn video(codec: Codec, seconds: u64) -> Vec<MediaFrame> {
    let (one, period) = match codec {
        Codec::H264 => (
            fixture_frames()
                .into_iter()
                .filter(|f| {
                    f.frame_type != FrameType::Audio && f.frame_type != FrameType::AudioConfig
                })
                .collect::<Vec<_>>(),
            5,
        ),
        Codec::Hevc => {
            let ts = fixture("hevc-nobf.ts");
            let mut d = TsDemuxer::new();
            let mut events = Vec::new();
            d.push(&ts, 0, &mut events);
            d.flush(&mut events);
            let frames: Vec<protocol::Frame> = events
                .into_iter()
                .filter_map(|e| match e {
                    DemuxEvent::Frame { frame, .. } => Some(frame),
                    _ => None,
                })
                .filter(|f| {
                    matches!(
                        f.frame_type,
                        FrameType::VideoConfig | FrameType::VideoKey | FrameType::VideoDelta
                    )
                })
                .collect();
            let t0 = frames.iter().map(|f| f.capture_ts).min().unwrap();
            let mut m: Vec<MediaFrame> = frames
                .into_iter()
                .map(|f| MediaFrame {
                    frame_type: f.frame_type,
                    ts_us: f.capture_ts - t0,
                    data: f.data,
                })
                .collect();
            m.sort_by_key(|f| f.ts_us);
            (m, 2)
        }
    };
    fake_phone::repeat_av(&one, 30.0, seconds.div_ceil(period) as usize)
        .into_iter()
        .filter(|f| f.ts_us < seconds * 1_000_000)
        .collect()
}

/// `au` with an SEI carrying `id` before its first slice.
fn with_id(codec: Codec, au: &[u8], id: u32) -> Vec<u8> {
    // The id in 4 bytes of 7 bits, never 0: no start code emulation.
    let idb = [
        0x80 | (id >> 21) as u8 & 0x7f,
        0x80 | (id >> 14) as u8 & 0x7f,
        0x80 | (id >> 7) as u8 & 0x7f,
        0x80 | id as u8 & 0x7f,
    ];
    let mut sei = vec![0, 0, 0, 1];
    match codec {
        Codec::H264 => sei.push(0x06),
        Codec::Hevc => sei.extend_from_slice(&[0x4e, 0x01]),
    }
    sei.extend_from_slice(&[0x05, 20]);
    sei.extend_from_slice(&SEI_UUID);
    sei.extend_from_slice(&idb);
    sei.push(0x80);
    // The first VCL NAL unit.
    let mut i = 0;
    let at = loop {
        if i + 4 > au.len() {
            break au.len();
        }
        if au[i..i + 3] == [0, 0, 1] {
            let start = if i > 0 && au[i - 1] == 0 { i - 1 } else { i };
            let b = au[i + 3];
            let vcl = match codec {
                Codec::H264 => matches!(b & 0x1f, 1 | 5),
                Codec::Hevc => (b >> 1) & 0x3f < 32,
            };
            if vcl {
                break start;
            }
            i += 3;
        } else {
            i += 1;
        }
    };
    let mut out = au[..at].to_vec();
    out.extend_from_slice(&sei);
    out.extend_from_slice(&au[at..]);
    out
}

fn read_id(pes: &[u8]) -> Option<u32> {
    let at = pes.windows(16).position(|w| w == SEI_UUID)? + 16;
    let b = pes.get(at..at + 4)?;
    Some(b.iter().fold(0u32, |v, x| (v << 7) | u32::from(x & 0x7f)))
}

/// What a sender sends: its media (input times in µs), as TS messages.
#[derive(Clone)]
struct Stream {
    audio: Audio,
    /// Video id → input time (µs).
    video_at: Vec<u64>,
    /// Audio frames: input time (µs) of frame k is `k × frame`.
    audio_frames: u64,
    /// Audio ids are `base + k % cycle`.
    id_base: u8,
    id_cycle: u8,
    /// Video ids start here (a second sender gets other ones).
    vid_base: u32,
    /// (send time from the start, message).
    messages: Vec<(Duration, Vec<u8>)>,
}

impl Stream {
    fn new(codec: Codec, audio: Audio, seconds: u64) -> Self {
        Self::with_ids(codec, audio, seconds, 0, 160, 0)
    }

    fn with_ids(
        codec: Codec,
        audio: Audio,
        seconds: u64,
        id_base: u8,
        id_cycle: u8,
        vid_base: u32,
    ) -> Self {
        let mut frames = Vec::new();
        let mut video_at = Vec::new();
        for f in video(codec, seconds) {
            let data = if matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta) {
                let id = vid_base + video_at.len() as u32;
                video_at.push(f.ts_us);
                with_id(codec, &f.data, id)
            } else {
                f.data
            };
            frames.push(MediaFrame { data, ..f });
        }
        frames.push(MediaFrame {
            frame_type: FrameType::AudioConfig,
            ts_us: 0,
            data: audio.asc().to_bytes().to_vec(),
        });
        let mut k = 0u64;
        loop {
            let ts = (k as f64 * audio.frame_us()).round() as u64;
            if ts >= seconds * 1_000_000 {
                break;
            }
            frames.push(MediaFrame {
                frame_type: FrameType::Audio,
                ts_us: ts,
                data: audio.frame(id_base + (k % u64::from(id_cycle)) as u8),
            });
            k += 1;
        }
        // Configs first at equal times.
        frames.sort_by_key(|f| {
            (
                f.ts_us,
                match f.frame_type {
                    FrameType::VideoConfig => 0,
                    FrameType::AudioConfig => 1,
                    FrameType::VideoKey => 2,
                    _ => 3,
                },
            )
        });
        let mut m = TsMuxer::new(0);
        let mut bytes = Vec::new();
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
        shift_timestamps(&mut bytes, PTS_SHIFT);
        let mut messages = Vec::new();
        let mut frame = 0;
        for (n, chunk) in bytes.chunks(MSG).enumerate() {
            let end = n * MSG + chunk.len();
            while ends[frame].0 < end {
                frame += 1;
            }
            messages.push((Duration::from_micros(ends[frame].1), chunk.to_vec()));
        }
        Self {
            audio,
            video_at,
            audio_frames: k,
            id_base,
            id_cycle,
            vid_base,
            messages,
        }
    }

    fn bytes(&self) -> Vec<u8> {
        self.messages
            .iter()
            .flat_map(|(_, m)| m.iter().copied())
            .collect()
    }

    /// Drops whole messages sent in `[from, to)` ms (SRT loss of everything).
    fn lose(&mut self, from_ms: u64, to_ms: u64) {
        let r = Duration::from_millis(from_ms)..Duration::from_millis(to_ms);
        self.messages.retain(|(t, _)| !r.contains(t));
    }

    /// Drops the packets for which `drop(pid, payload_start, n)` holds in
    /// messages sent in `[from, to)` ms (`n` counts the packets of that PID
    /// in the range).
    fn drop_packets(&mut self, from_ms: u64, to_ms: u64, drop: impl Fn(u16, bool, usize) -> bool) {
        let r = Duration::from_millis(from_ms)..Duration::from_millis(to_ms);
        let mut n = std::collections::HashMap::<u16, usize>::new();
        for (t, m) in &mut self.messages {
            if !r.contains(t) {
                continue;
            }
            let kept: Vec<u8> = m
                .chunks(TS_PACKET_LEN)
                .filter(|p| {
                    let pid = pid(p);
                    let c = n.entry(pid).or_default();
                    *c += 1;
                    !drop(pid, p[1] & 0x40 != 0, *c)
                })
                .flatten()
                .copied()
                .collect();
            *m = kept;
        }
        self.messages.retain(|(_, m)| !m.is_empty());
    }

    /// The sender's timestamps (PTS, DTS, PCR) jump by `delta_us` from the
    /// message sent at `at_ms` on.
    fn jump(&mut self, at_ms: u64, delta_us: i64) {
        let delta = (delta_us * 9 / 100).rem_euclid(1 << 33) as u64;
        for (t, m) in &mut self.messages {
            if *t >= Duration::from_millis(at_ms) {
                shift_timestamps(m, delta);
            }
        }
    }
}

fn pid(p: &[u8]) -> u16 {
    (u16::from(p[1] & 0x1f) << 8) | u16::from(p[2])
}

fn read_ts5(b: &[u8]) -> u64 {
    (u64::from(b[0] >> 1) & 0x07) << 30
        | u64::from(b[1]) << 22
        | u64::from(b[2] >> 1) << 15
        | u64::from(b[3]) << 7
        | u64::from(b[4] >> 1)
}

fn write_ts5(b: &mut [u8], ts: u64) {
    let prefix = b[0] & 0xf0;
    b[0] = prefix | (((ts >> 30) as u8 & 0x07) << 1) | 1;
    b[1] = (ts >> 22) as u8;
    b[2] = (((ts >> 15) as u8 & 0x7f) << 1) | 1;
    b[3] = (ts >> 7) as u8;
    b[4] = (((ts & 0x7f) as u8) << 1) | 1;
}

/// Adds `delta` (90 kHz, mod 2^33) to every PCR and PES timestamp.
fn shift_timestamps(ts: &mut [u8], delta: u64) {
    const M: u64 = (1 << 33) - 1;
    for p in ts.chunks_mut(TS_PACKET_LEN) {
        let mut pos = 4;
        if p[3] & 0x20 != 0 {
            let len = usize::from(p[4]);
            if len >= 7 && p[5] & 0x10 != 0 {
                let base = u64::from(p[6]) << 25
                    | u64::from(p[7]) << 17
                    | u64::from(p[8]) << 9
                    | u64::from(p[9]) << 1
                    | u64::from(p[10] >> 7);
                let b = (base + delta) & M;
                p[6] = (b >> 25) as u8;
                p[7] = (b >> 17) as u8;
                p[8] = (b >> 9) as u8;
                p[9] = (b >> 1) as u8;
                p[10] = (p[10] & 0x7f) | (((b & 1) as u8) << 7);
            }
            pos = 5 + len;
        }
        let pid = pid(p);
        if p[1] & 0x40 == 0 || !(pid == PID_VIDEO || pid == PID_AUDIO) || pos + 19 > TS_PACKET_LEN {
            continue;
        }
        let h = &mut p[pos..];
        if h[..3] != [0, 0, 1] {
            continue;
        }
        let flags = h[7] >> 6;
        if flags & 0b10 != 0 {
            let t = (read_ts5(&h[9..14]) + delta) & M;
            write_ts5(&mut h[9..14], t);
        }
        if flags == 0b11 {
            let t = (read_ts5(&h[14..19]) + delta) & M;
            write_ts5(&mut h[14..19], t);
        }
    }
}

/// Rewrites every PMT of `ts`: `f` gets the elementary stream entries
/// (stream type, PID) and returns the new ones.
fn rewrite_pmt(ts: &mut [u8], f: impl Fn(&mut Vec<(u8, u16)>)) {
    for p in ts.chunks_mut(TS_PACKET_LEN) {
        if pid(p) != PID_PMT || p[1] & 0x40 == 0 || p[3] & 0x20 != 0 {
            continue;
        }
        let s = &p[5..];
        let len = (usize::from(s[1] & 0x0f) << 8) | usize::from(s[2]);
        let head = s[..12].to_vec();
        let info = (usize::from(s[10] & 0x0f) << 8) | usize::from(s[11]);
        let mut es = Vec::new();
        let mut i = 12 + info;
        while i + 5 <= 3 + len - 4 {
            es.push((
                s[i],
                (u16::from(s[i + 1] & 0x1f) << 8) | u16::from(s[i + 2]),
            ));
            i += 5 + ((usize::from(s[i + 3] & 0x0f) << 8) | usize::from(s[i + 4]));
        }
        f(&mut es);
        let mut sec = head;
        sec.truncate(12);
        sec[10] = 0xf0;
        sec[11] = 0;
        for (t, pid) in es {
            sec.push(t);
            sec.extend_from_slice(&(0xe000 | pid).to_be_bytes());
            sec.extend_from_slice(&[0xf0, 0x00]);
        }
        let l = sec.len() - 3 + 4;
        sec[1] = 0xb0 | ((l >> 8) as u8 & 0x0f);
        sec[2] = (l & 0xff) as u8;
        let crc = crc32_mpeg2(&sec);
        sec.extend_from_slice(&crc.to_be_bytes());
        let body = &mut p[5..];
        body.fill(0xff);
        body[..sec.len()].copy_from_slice(&sec);
    }
}

// ---------------------------------------------------------------------------
// Sender and puller

fn connect(to: SocketAddr) -> SrtSocket {
    let opts = Options {
        latency: Some(IN_LATENCY),
        stream_id: Some(KEY.to_owned()),
        connect_timeout: Some(Duration::from_secs(2)),
        send_timeout: Some(Duration::from_secs(1)),
        ..Options::default()
    };
    SrtSocket::connect(to, &opts).expect("sender connects")
}

/// Sends `messages` in real time on `sock`; `close`: closes it at the end
/// (else it is returned open, the sender stalls).
fn send(
    sock: SrtSocket,
    messages: Vec<(Duration, Vec<u8>)>,
    close: bool,
) -> JoinHandle<Option<SrtSocket>> {
    std::thread::spawn(move || {
        let t0 = Instant::now();
        for (at, m) in &messages {
            if let Some(w) = (t0 + *at).checked_duration_since(Instant::now()) {
                std::thread::sleep(w);
            }
            if sock.send(m).is_err() {
                break;
            }
        }
        if close {
            std::thread::sleep(Duration::from_millis(300));
            None
        } else {
            Some(sock)
        }
    })
}

async fn join<T: Send + 'static>(h: JoinHandle<T>) -> T {
    tokio::task::spawn_blocking(move || h.join().expect("thread"))
        .await
        .unwrap()
}

/// An OBS-like caller: every message with its arrival time until closed.
struct Puller {
    connected: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    handle: JoinHandle<Vec<(Instant, Vec<u8>)>>,
}

impl Puller {
    fn start(addr: SocketAddr) -> Self {
        let connected = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let (c, s) = (connected.clone(), stop.clone());
        let handle = std::thread::spawn(move || {
            let opts = Options {
                latency: Some(Duration::from_millis(120)),
                stream_id: Some(OUT.to_owned()),
                connect_timeout: Some(Duration::from_secs(1)),
                recv_timeout: Some(Duration::from_millis(50)),
                ..Options::default()
            };
            let end = Instant::now() + Duration::from_secs(5);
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
                    Ok(n) => out.push((Instant::now(), buf[..n].to_vec())),
                    Err(e) if e.kind() == ErrorKind::Timeout => {}
                    Err(_) => break,
                }
            }
            out
        });
        Self {
            connected,
            stop,
            handle,
        }
    }

    async fn wait_connected(&self) {
        let c = self.connected.clone();
        assert!(wait_for(Duration::from_secs(5), || c.load(Ordering::SeqCst)).await);
    }

    async fn finish(self) -> Vec<(Instant, Vec<u8>)> {
        self.stop.store(true, Ordering::SeqCst);
        join(self.handle).await
    }
}

fn concat(msgs: &[(Instant, Vec<u8>)]) -> Vec<u8> {
    msgs.iter().flat_map(|(_, m)| m.iter().copied()).collect()
}

/// One run: `streams` sent one after the other on one connection each
/// (`gap` between them; `abrupt`: the earlier sender stalls instead of
/// closing), a caller attached before the first. Returns the caller's
/// messages and the ingest's counters at the end.
async fn run(
    name: &str,
    streams: &[Stream],
    gap: Duration,
    abrupt: bool,
    tweak: impl FnOnce(&mut ServerConfig),
) -> (Vec<(Instant, Vec<u8>)>, ingest::StatsSnapshot) {
    let (ingest, _control) = ingest(name, tweak).await;
    let input = ingest.srt_in_addr.unwrap();
    let puller = Puller::start(ingest.srt_addr.unwrap());
    let mut first = Some(connect(input));
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(3), || stats.snapshot().srt_in_sessions
            == 1)
        .await
    );
    puller.wait_connected().await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let mut stalled = Vec::new();
    for (i, s) in streams.iter().enumerate() {
        let sock = first.take().unwrap_or_else(|| connect(input));
        let last = i + 1 == streams.len();
        let open = join(send(sock, s.messages.clone(), last || !abrupt)).await;
        stalled.extend(open);
        if !last {
            tokio::time::sleep(gap).await;
        }
    }
    let n = streams.len() as u64;
    assert!(
        wait_for(Duration::from_secs(15), || stats
            .snapshot()
            .srt_in_sessions_ended
            == n
            || (abrupt && stats.snapshot().srt_in_sessions_ended + 1 >= n))
        .await,
        "sessions end"
    );
    tokio::time::sleep(Duration::from_secs(1)).await;
    drop(stalled);
    let got = puller.finish().await;
    let snap = ingest.stop().await;
    (got, snap)
}

/// Video pictures ffmpeg decodes from `file` (`-xerror`), and its errors.
fn decode(file: &std::path::Path) -> (usize, String) {
    let out = std::process::Command::new("ffmpeg")
        .args(["-hide_banner", "-v", "error", "-xerror", "-i"])
        .arg(file)
        .args(["-map", "0:v", "-f", "framemd5", "-"])
        .output()
        .expect("ffmpeg runs");
    let pictures = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter(|l| !l.starts_with('#'))
        .count();
    let audio = std::process::Command::new("ffmpeg")
        .args(["-hide_banner", "-v", "error", "-xerror", "-i"])
        .arg(file)
        .args(["-map", "0:a", "-f", "null", "-"])
        .output()
        .expect("ffmpeg runs");
    let err = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stderr),
        String::from_utf8_lossy(&audio.stderr)
    );
    (pictures, err.trim().to_owned())
}
