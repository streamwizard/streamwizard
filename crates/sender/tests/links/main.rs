//! SWIRL-201: one session over two links against a minimal ingest on
//! localhost UDP (a `protocol::Receiver` that answers on the address of
//! the newest authentic packet, like the ingest before SWIRL-202). One link
//! is killed mid-stream (everything on it dropped both ways), then the
//! other: no frame is lost, and no `tx_counter` is ever used twice.

use std::collections::{BTreeMap, BTreeSet};
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use protocol::{
    Body, FrameType, LinkKind, MAX_DATAGRAM, Packet, Probe, Receiver, ReceiverEvent,
    ReliabilityConfig, Role, SessionKeys,
};
use sender::{LinkConfig, NoCallbacks, Outcome, Sender, SenderConfig, SocketSetup, State, clock};
use zeroize::Zeroizing;
mod blocked;
mod link_changes;
mod power;
mod scheduling;

const LATENCY_US: u64 = 800_000;
const SID: u64 = 0x5718_0000_0000_0201;

fn secret() -> [u8; 32] {
    std::array::from_fn(|i| (i as u8).wrapping_mul(29) ^ 0xa5)
}

type Got = (FrameType, u64, Vec<u8>);

struct TestIngest {
    addr: SocketAddr,
    frames: Arc<Mutex<Vec<Got>>>,
    /// `tx_counter` of every datagram that arrived (clear header, before
    /// opening), in order.
    counters: Arc<Mutex<Vec<u64>>>,
    /// Link ids seen in authentic `DATA`.
    data_links: Arc<Mutex<BTreeSet<u8>>>,
    /// Datagrams of this link id are dropped (-1: none).
    killed: Arc<AtomicI32>,
    /// Like SWIRL-202's ingest: a probe request every 50 ms to the last
    /// address of every link, also of a killed one (its downlink works).
    probe_links: Arc<AtomicBool>,
    stop: Arc<std::sync::atomic::AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl TestIngest {
    fn start() -> Self {
        let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
        socket
            .set_read_timeout(Some(Duration::from_millis(2)))
            .unwrap();
        let addr = socket.local_addr().unwrap();
        let frames = Arc::new(Mutex::new(Vec::new()));
        let counters = Arc::new(Mutex::new(Vec::new()));
        let data_links = Arc::new(Mutex::new(BTreeSet::new()));
        let killed = Arc::new(AtomicI32::new(-1));
        let probe_links = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let t = {
            let (frames, counters, data_links, killed, probe_links, stop) = (
                frames.clone(),
                counters.clone(),
                data_links.clone(),
                killed.clone(),
                probe_links.clone(),
                stop.clone(),
            );
            thread::spawn(move || {
                let keys = SessionKeys::derive(&secret(), SID, Role::Server);
                let (sealer, mut opener) = (keys.sealer, keys.opener);
                let mut rx = Receiver::new(ReliabilityConfig::with_latency(LATENCY_US)).unwrap();
                let epoch = Instant::now();
                let now = || epoch.elapsed().as_micros() as u64 + 1;
                let mut peer: Option<SocketAddr> = None;
                let mut addrs: BTreeMap<u8, SocketAddr> = BTreeMap::new();
                let mut next_link_probe = 0;
                let mut link_probe_id = 1_000_000u32;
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
                        && n >= 20
                        && i32::from(buf[2]) != killed.load(Ordering::Relaxed)
                    {
                        let counter = u64::from_be_bytes(buf[12..20].try_into().unwrap());
                        counters.lock().unwrap().push(counter);
                        if let Ok(p) = opener.open(&mut buf[..n]) {
                            if peer.is_none() {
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
                            addrs.insert(p.link_id, from);
                            let t = now();
                            match &p.body {
                                Body::LinkHello(h) => rx.on_link_hello(h, t),
                                Body::Data(m) => {
                                    data_links.lock().unwrap().insert(p.link_id);
                                    rx.on_data(m, p.tx_counter, t);
                                }
                                Body::Probe(pr) => rx.on_probe(pr, t),
                                _ => {}
                            }
                        }
                    }
                    rx.poll(now());
                    if probe_links.load(Ordering::Relaxed) && now() >= next_link_probe {
                        next_link_probe = now() + 50_000;
                        for &to in addrs.values() {
                            link_probe_id += 1;
                            send(
                                Body::Probe(Probe {
                                    probe_id: link_probe_id,
                                    is_reply: false,
                                    send_ts: now(),
                                    echo_ts: 0,
                                }),
                                to,
                            );
                        }
                    }
                    if let Some(to) = peer {
                        while let Some(b) = rx.poll_transmit() {
                            send(b, to);
                        }
                    }
                    while let Some(e) = rx.poll_event() {
                        if let ReceiverEvent::Frame(f) = e {
                            frames
                                .lock()
                                .unwrap()
                                .push((f.frame_type, f.capture_ts, f.data));
                        }
                    }
                }
            })
        };
        Self {
            addr,
            frames,
            counters,
            data_links,
            killed,
            probe_links,
            stop,
            thread: Some(t),
        }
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

/// Streams for `dur` at ~5 ms per frame (a keyframe every 30 frames);
/// appends what was sent.
fn stream(s: &Sender, dur: Duration, i: &mut usize, sent: &mut Vec<Got>) {
    let end = Instant::now() + dur;
    while Instant::now() < end {
        let ft = match *i % 30 {
            0 => FrameType::VideoKey,
            n if n % 3 == 1 => FrameType::Audio,
            _ => FrameType::VideoDelta,
        };
        let len = if ft == FrameType::VideoKey {
            8000
        } else {
            300 + (*i % 50) * 17
        };
        let data: Vec<u8> = (0..len).map(|j| (*i * 31 + j * 7) as u8).collect();
        let ts = clock::now_us();
        assert_eq!(
            s.send_frame(ft, ts, &data),
            Ok(Outcome::Queued),
            "frame {i}"
        );
        sent.push((ft, ts, data));
        *i += 1;
        thread::sleep(Duration::from_millis(5));
    }
}
