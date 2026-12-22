//! The threaded [`Sender`] against a minimal ingest on localhost UDP: a
//! `protocol::Receiver` with the server keys that answers like the real
//! ingest (PROBE on the first authentic packet, then ACK/NACK/PROBE).

use std::collections::BTreeSet;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use protocol::{
    Body, Feedback, FrameType, MAX_DATAGRAM, Packet, Probe, Receiver, ReceiverEvent,
    ReliabilityConfig, Role, SessionKeys,
};
use sender::{
    Callbacks, DatagramInfo, FailReason, Outcome, Sender, SenderConfig, State, Stats, clock,
};
use zeroize::Zeroizing;
mod bitrate_fallback;
mod net_test;
mod stream;
mod trace;

const LATENCY_US: u64 = 800_000;
const SID: u64 = 0x5718_0000_0000_0001;

fn secret() -> [u8; 32] {
    std::array::from_fn(|i| (i as u8).wrapping_mul(13) ^ 0x5a)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Got {
    frame_type: FrameType,
    capture_ts: u64,
    data: Vec<u8>,
}

enum Cmd {
    Feedback(Feedback),
}

/// An authentic `CONTROL`: when, command, payload.
type Control = (Instant, u16, Vec<u8>);

/// A minimal ingest for one session.
struct TestIngest {
    addr: SocketAddr,
    frames: Arc<Mutex<Vec<Got>>>,
    /// Source ports of authentic datagrams.
    ports: Arc<Mutex<BTreeSet<u16>>>,
    /// While false, everything received is ignored (an outage).
    answer: Arc<AtomicBool>,
    hellos: Arc<AtomicUsize>,
    /// Bytes of authentic datagrams (UDP payload).
    rx_bytes: Arc<AtomicUsize>,
    first_seq: Arc<Mutex<Option<u32>>>,
    controls: Arc<Mutex<Vec<Control>>>,
    cmd: mpsc::Sender<Cmd>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl TestIngest {
    fn start(answer: bool) -> Self {
        let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
        socket
            .set_read_timeout(Some(Duration::from_millis(5)))
            .unwrap();
        let addr = socket.local_addr().unwrap();
        let frames = Arc::new(Mutex::new(Vec::new()));
        let ports = Arc::new(Mutex::new(BTreeSet::new()));
        let answer = Arc::new(AtomicBool::new(answer));
        let hellos = Arc::new(AtomicUsize::new(0));
        let rx_bytes = Arc::new(AtomicUsize::new(0));
        let first_seq = Arc::new(Mutex::new(None));
        let controls = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let (cmd, cmd_rx) = mpsc::channel();
        let t = {
            let (frames, ports, answer, hellos, rx_bytes, first_seq, controls, stop) = (
                frames.clone(),
                ports.clone(),
                answer.clone(),
                hellos.clone(),
                rx_bytes.clone(),
                first_seq.clone(),
                controls.clone(),
                stop.clone(),
            );
            thread::spawn(move || {
                let keys = SessionKeys::derive(&secret(), SID, Role::Server);
                let (sealer, mut opener) = (keys.sealer, keys.opener);
                let mut rx = Receiver::new(ReliabilityConfig::with_latency(LATENCY_US)).unwrap();
                let epoch = Instant::now();
                let now = || epoch.elapsed().as_micros() as u64 + 1;
                let mut peer: Option<SocketAddr> = None;
                let mut buf = [0u8; 2048];
                let send = |body: Body<'_>, to: SocketAddr| {
                    let packet = Packet {
                        link_id: 0,
                        session_id: SID,
                        tx_counter: 0,
                        body,
                    };
                    let mut out = [0u8; MAX_DATAGRAM];
                    let n = sealer.seal(&packet, &mut out).unwrap().len;
                    let _ = socket.send_to(&out[..n], to);
                };
                while !stop.load(Ordering::Relaxed) {
                    if let Ok((n, from)) = socket.recv_from(&mut buf)
                        && answer.load(Ordering::Relaxed)
                        && let Ok(p) = opener.open(&mut buf[..n])
                    {
                        ports.lock().unwrap().insert(from.port());
                        rx_bytes.fetch_add(n, Ordering::Relaxed);
                        if peer.is_none() {
                            // Like the ingest: a PROBE right away says "up".
                            send(
                                Body::Probe(Probe {
                                    probe_id: 0,
                                    is_reply: false,
                                    send_ts: now(),
                                    echo_ts: 0,
                                }),
                                from,
                            );
                        }
                        peer = Some(from);
                        let t = now();
                        match &p.body {
                            Body::LinkHello(h) => {
                                hellos.fetch_add(1, Ordering::Relaxed);
                                *first_seq.lock().unwrap() = Some(h.first_seq);
                                rx.on_link_hello(h, t);
                            }
                            Body::Data(m) => rx.on_data(m, p.tx_counter, t),
                            Body::Probe(pr) => rx.on_probe(pr, t),
                            Body::Control(c) => controls.lock().unwrap().push((
                                Instant::now(),
                                c.command,
                                c.payload.to_vec(),
                            )),
                            _ => {}
                        }
                    }
                    let t = now();
                    rx.poll(t);
                    if let Some(to) = peer.filter(|_| answer.load(Ordering::Relaxed)) {
                        while let Some(b) = rx.poll_transmit() {
                            send(b, to);
                        }
                        while let Ok(Cmd::Feedback(f)) = cmd_rx.try_recv() {
                            send(Body::Feedback(f), to);
                        }
                    }
                    while let Some(e) = rx.poll_event() {
                        if let ReceiverEvent::Frame(f) = e {
                            frames.lock().unwrap().push(Got {
                                frame_type: f.frame_type,
                                capture_ts: f.capture_ts,
                                data: f.data,
                            });
                        }
                    }
                }
            })
        };
        Self {
            addr,
            frames,
            ports,
            answer,
            hellos,
            rx_bytes,
            first_seq,
            controls,
            cmd,
            stop,
            thread: Some(t),
        }
    }

    fn frames(&self) -> Vec<Got> {
        self.frames.lock().unwrap().clone()
    }

    fn feedback(&self, keyframe_request: bool, target_bitrate_kbps: u32) {
        self.feedback_latency(keyframe_request, target_bitrate_kbps, None);
    }

    fn feedback_latency(&self, keyframe_request: bool, target: u32, latency_ms: Option<u16>) {
        self.cmd
            .send(Cmd::Feedback(Feedback {
                target_bitrate_kbps: target,
                keyframe_request,
                links: Vec::new(),
                fec_parity_pct: None,
                latency_ms,
            }))
            .unwrap();
    }
}

impl Drop for TestIngest {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Cb {
    State(State),
    Keyframe,
    Bitrate(u32),
    Stats,
}

struct Recorder(mpsc::Sender<Cb>);

impl Callbacks for Recorder {
    fn on_state(&mut self, state: State) {
        let _ = self.0.send(Cb::State(state));
    }
    fn on_keyframe_request(&mut self) {
        let _ = self.0.send(Cb::Keyframe);
    }
    fn on_bitrate_target(&mut self, kbps: u32) {
        let _ = self.0.send(Cb::Bitrate(kbps));
    }
    fn on_stats(&mut self, _stats: &Stats) {
        let _ = self.0.send(Cb::Stats);
    }
}

fn config(to: SocketAddr) -> SenderConfig {
    let mut c = SenderConfig::new(SID, Zeroizing::new(secret()), to);
    c.reliability = ReliabilityConfig::with_latency(LATENCY_US);
    c.bind = Some("127.0.0.1:0".parse().unwrap());
    c
}

fn start(c: SenderConfig) -> (Sender, mpsc::Receiver<Cb>) {
    let (tx, rx) = mpsc::channel();
    (Sender::start(c, Box::new(Recorder(tx))).unwrap(), rx)
}

/// Waits for a callback matching `want`, skipping others.
fn expect(rx: &mpsc::Receiver<Cb>, want: &Cb, timeout: Duration) {
    let end = Instant::now() + timeout;
    loop {
        let left = end.saturating_duration_since(Instant::now());
        match rx.recv_timeout(left) {
            Ok(cb) if &cb == want => return,
            Ok(_) => {}
            Err(_) => panic!("no {want:?} within {timeout:?}"),
        }
    }
}

/// Callbacks other than stats seen within `wait`.
fn drain(rx: &mpsc::Receiver<Cb>, wait: Duration) -> Vec<Cb> {
    let end = Instant::now() + wait;
    let mut out = Vec::new();
    while let Ok(cb) = rx.recv_timeout(end.saturating_duration_since(Instant::now())) {
        if cb != Cb::Stats {
            out.push(cb);
        }
    }
    out
}

fn wait_for(timeout: Duration, mut f: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + timeout;
    while Instant::now() < end {
        if f() {
            return true;
        }
        thread::sleep(Duration::from_millis(5));
    }
    f()
}

/// A deterministic test frame.
fn payload(i: usize, len: usize) -> Vec<u8> {
    (0..len).map(|j| (i * 31 + j * 7) as u8).collect()
}

fn frame_type(i: usize) -> FrameType {
    match i % 6 {
        0 => FrameType::VideoKey,
        1 | 3 => FrameType::Audio,
        _ => FrameType::VideoDelta,
    }
}

/// Streams `n` frames at ~5 ms intervals; returns what was sent.
fn stream(s: &Sender, n: usize) -> Vec<Got> {
    let mut sent = Vec::new();
    for i in 0..n {
        let ft = frame_type(i);
        let len = if ft == FrameType::VideoKey {
            6000
        } else {
            300 + i * 13
        };
        let g = Got {
            frame_type: ft,
            capture_ts: clock::now_us(),
            data: payload(i, len),
        };
        assert_eq!(
            s.send_frame(g.frame_type, g.capture_ts, &g.data),
            Ok(Outcome::Queued),
            "frame {i}"
        );
        sent.push(g);
        thread::sleep(Duration::from_millis(5));
    }
    sent
}

/// The lines of a frame trace as JSON objects.
fn trace_lines(path: &std::path::Path) -> Vec<serde_json::Value> {
    std::fs::read_to_string(path)
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap_or_else(|e| panic!("{e}: {l}")))
        .collect()
}

/// Hands an audio frame to the sender every 10 ms on its own thread (audio
/// is never gated), until dropped.
struct Streamer {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Streamer {
    fn start(s: Arc<Sender>) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let thread = thread::spawn(move || {
            while !flag.load(Ordering::Relaxed) {
                let _ = s.send_frame(FrameType::Audio, clock::now_us(), &[3; 600]);
                thread::sleep(Duration::from_millis(10));
            }
        });
        Self {
            stop,
            thread: Some(thread),
        }
    }
}

impl Drop for Streamer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// Waits until the sender took `n` bitrate fallback steps; the time it took.
fn wait_steps(s: &Sender, n: u64, timeout: Duration) -> Duration {
    let t0 = Instant::now();
    while s.stats().bitrate_fallback_steps < n {
        assert!(
            t0.elapsed() < timeout,
            "no fallback step {n} within {timeout:?}"
        );
        thread::sleep(Duration::from_millis(5));
    }
    t0.elapsed()
}

/// Waits for a bitrate callback of at most `max`; returns it.
fn expect_bitrate_at_most(rx: &mpsc::Receiver<Cb>, max: u32, timeout: Duration) -> u32 {
    let end = Instant::now() + timeout;
    loop {
        let left = end.saturating_duration_since(Instant::now());
        match rx.recv_timeout(left) {
            Ok(Cb::Bitrate(k)) if k <= max => return k,
            Ok(_) => {}
            Err(_) => panic!("no bitrate <= {max} within {timeout:?}"),
        }
    }
}

fn bitrates(cbs: &[Cb]) -> Vec<u32> {
    cbs.iter()
        .filter_map(|c| match c {
            Cb::Bitrate(k) => Some(*k),
            _ => None,
        })
        .collect()
}
