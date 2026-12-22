//! Pacing (SWIRL-135, architecture §4.5 "Pacing") with the threaded
//! [`Sender`] over localhost UDP into a minimal ingest (a
//! `protocol::Receiver` with the server keys that answers like the real one).
//!
//! The stream is ~6 Mbit/s at 30 fps: a 171 kB keyframe (150 datagrams)
//! every second, 20 kB delta frames (18 datagrams) and 400 B audio frames
//! every 21.3 ms. The tests share the machine's timing, so they run one at a
//! time (`SERIAL`).
//!
//! Run with `--nocapture` to see the measured numbers.

use std::collections::BTreeMap;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use protocol::{
    Body, FrameType, MAX_DATAGRAM, MAX_FRAGMENT_PAYLOAD, Packet, PacketType, Probe, Receiver,
    ReliabilityConfig, Role, SessionKeys,
};
use sender::{
    DatagramInfo, NoCallbacks, Outcome, PacingConfig, Sender, SenderConfig, State, clock,
};
use zeroize::Zeroizing;

const LATENCY_US: u64 = 2_000_000;
const SID: u64 = 0x5713_5000_0000_0001;
const KEYFRAME_BYTES: usize = 150 * MAX_FRAGMENT_PAYLOAD;
const DELTA_BYTES: usize = 20_000;
const AUDIO_BYTES: usize = 400;
const FRAME_US: u64 = 33_333;
const AUDIO_US: u64 = 21_333;

static SERIAL: Mutex<()> = Mutex::new(());

fn serial() -> MutexGuard<'static, ()> {
    SERIAL.lock().unwrap_or_else(|e| e.into_inner())
}

fn secret() -> [u8; 32] {
    std::array::from_fn(|i| (i as u8).wrapping_mul(29) ^ 0x3c)
}

/// One authentic `DATA` datagram the ingest got.
#[derive(Debug, Clone, Copy)]
struct Arrival {
    at_us: u64,
    frame_seq: u32,
    frag_index: u16,
    frag_count: u16,
}

/// A minimal ingest for one session that records every `DATA` arrival.
struct TestIngest {
    addr: SocketAddr,
    arrivals: Arc<Mutex<Vec<Arrival>>>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl TestIngest {
    fn start() -> Self {
        let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
        socket
            .set_read_timeout(Some(Duration::from_millis(2)))
            .unwrap();
        let addr = socket.local_addr().unwrap();
        let arrivals = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let t = {
            let (arrivals, stop) = (arrivals.clone(), stop.clone());
            thread::spawn(move || {
                let keys = SessionKeys::derive(&secret(), SID, Role::Server);
                let (sealer, mut opener) = (keys.sealer, keys.opener);
                let mut rx = Receiver::new(ReliabilityConfig::with_latency(LATENCY_US)).unwrap();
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
                    if let Ok((n, from)) = socket.recv_from(&mut buf) {
                        let t = clock::now_us();
                        if let Ok(p) = opener.open(&mut buf[..n]) {
                            if peer.is_none() {
                                send(
                                    Body::Probe(Probe {
                                        probe_id: 0,
                                        is_reply: false,
                                        send_ts: t,
                                        echo_ts: 0,
                                    }),
                                    from,
                                );
                            }
                            peer = Some(from);
                            match &p.body {
                                Body::LinkHello(h) => rx.on_link_hello(h, t),
                                Body::Data(m) => {
                                    arrivals.lock().unwrap().push(Arrival {
                                        at_us: t,
                                        frame_seq: m.header.frame_seq,
                                        frag_index: m.header.frag_index,
                                        frag_count: m.header.frag_count,
                                    });
                                    rx.on_data(m, p.tx_counter, t);
                                }
                                Body::Probe(pr) => rx.on_probe(pr, t),
                                _ => {}
                            }
                        }
                    }
                    rx.poll(clock::now_us());
                    if let Some(to) = peer {
                        while let Some(b) = rx.poll_transmit() {
                            send(b, to);
                        }
                    }
                    while rx.poll_event().is_some() {}
                }
            })
        };
        Self {
            addr,
            arrivals,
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

/// The test stream: `(offset_us, type, bytes)` in capture order.
fn stream(seconds: u64) -> Vec<(u64, FrameType, usize)> {
    let mut out = Vec::new();
    let end = seconds * 1_000_000;
    let (mut v, mut a) = (0u64, 0u64);
    let mut i = 0;
    while v < end || a < end {
        if v <= a && v < end {
            let key = i % 30 == 0;
            out.push(if key {
                (v, FrameType::VideoKey, KEYFRAME_BYTES)
            } else {
                (v, FrameType::VideoDelta, DELTA_BYTES)
            });
            i += 1;
            v += FRAME_US;
        } else if a < end {
            out.push((a, FrameType::Audio, AUDIO_BYTES));
            a += AUDIO_US;
        } else {
            break;
        }
    }
    out
}

/// The `DATA` datagrams a run handed to the socket (send filter).
#[derive(Debug, Clone, Copy)]
struct Sent {
    at_us: u64,
    retransmit: bool,
}

struct Run {
    /// Per frame (index = `frame_seq`, all one feed): when `send_frame` took
    /// it and its type.
    frames: Vec<(u64, FrameType)>,
    arrivals: Vec<Arrival>,
    sent: Vec<Sent>,
    /// Datagrams the link model dropped.
    lost: u64,
    /// Datagrams dropped by the link's outage.
    dark: u64,
    /// Delta frames the sender gated (dropped before sending).
    gated: u64,
    /// Voluntary context switches (sleeps, so wakes) of `swl-sender` over
    /// the run (Linux only).
    sender_wakes: Option<u64>,
    stats: sender::Stats,
}

/// A link of `kbps` with a queue of `queue_bytes` (a leaky bucket on the
/// sender clock): a datagram that does not fit the queue is lost. `kbps` 0:
/// no limit.
struct Link {
    bytes_per_s: u64,
    queue_bytes: u64,
    /// Backlog in bytes × 1e6 (exact integer drain per microsecond).
    backlog: u64,
    last_us: u64,
    /// `(start, len)` from the first datagram: every datagram to the ingest
    /// is lost.
    outage: Option<(u64, u64)>,
    first_us: Option<u64>,
}

impl Link {
    fn new(kbps: u64, queue_bytes: u64) -> Self {
        Self {
            bytes_per_s: kbps * 1000 / 8,
            queue_bytes,
            backlog: 0,
            last_us: 0,
            outage: None,
            first_us: None,
        }
    }

    fn with_outage(mut self, start_us: u64, len_us: u64) -> Self {
        self.outage = Some((start_us, len_us));
        self
    }

    fn dark(&mut self, now_us: u64) -> bool {
        let first = *self.first_us.get_or_insert(now_us);
        self.outage
            .is_some_and(|(s, l)| (first + s..first + s + l).contains(&now_us))
    }

    fn pass(&mut self, size: usize, now_us: u64) -> bool {
        if self.bytes_per_s == 0 {
            return true;
        }
        let dt = now_us.saturating_sub(self.last_us);
        self.last_us = self.last_us.max(now_us);
        self.backlog = self.backlog.saturating_sub(dt * self.bytes_per_s);
        let size = size as u64 * 1_000_000;
        if self.backlog + size > self.queue_bytes * 1_000_000 {
            return false;
        }
        self.backlog += size;
        true
    }
}

/// Streams `seconds` of the test stream in real time and waits until
/// everything is ACKed.
fn run(pacing: PacingConfig, rate_kbps: u32, link: Option<Link>, seconds: u64) -> Run {
    let ingest = TestIngest::start();
    let mut c = SenderConfig::new(SID, Zeroizing::new(secret()), ingest.addr);
    c.reliability = ReliabilityConfig::with_latency(LATENCY_US);
    c.bind = Some("127.0.0.1:0".parse().unwrap());
    c.pacing = pacing;
    let sent = Arc::new(Mutex::new(Vec::new()));
    let lost = Arc::new(Mutex::new(0u64));
    let dark = Arc::new(Mutex::new(0u64));
    {
        let (sent, lost, dark) = (sent.clone(), lost.clone(), dark.clone());
        let mut link = link;
        c.filter = Some(Box::new(move |d: &DatagramInfo| {
            let now = clock::now_us();
            if let Some(l) = &mut link {
                if l.dark(now) {
                    *dark.lock().unwrap() += 1;
                    return false;
                }
                if !l.pass(d.size, now) {
                    *lost.lock().unwrap() += 1;
                    return false;
                }
            }
            if d.packet_type == PacketType::Data {
                sent.lock().unwrap().push(Sent {
                    at_us: now,
                    retransmit: d.retransmit,
                });
            }
            true
        }));
    }
    let s = Sender::start(c, Box::new(NoCallbacks)).unwrap();
    if rate_kbps > 0 {
        s.set_pacing_rate(rate_kbps);
    }
    let end = clock::now_us() + 2_000_000;
    while s.stats().state != State::Connected {
        assert!(clock::now_us() < end, "no answer");
        thread::sleep(Duration::from_millis(2));
    }
    let wakes0 = sender_ctxt_switches();
    let start = clock::now_us() + 20_000;
    let mut frames = Vec::new();
    let mut gated = 0;
    for (off, ft, len) in stream(seconds) {
        let at = start + off;
        let now = clock::now_us();
        if at > now {
            thread::sleep(Duration::from_micros(at - now));
        }
        let ts = clock::now_us();
        let data = vec![(frames.len() % 251) as u8; len];
        // Only queued frames get a `frame_seq`, so the index into `frames`
        // is the `frame_seq`. Gated deltas (after an outage broke the
        // chain, SWIRL-182) are counted apart.
        match s.send_frame(ft, ts, &data) {
            Ok(Outcome::Queued) => frames.push((ts, ft)),
            Ok(Outcome::DroppedGated) => gated += 1,
            o => panic!("send_frame: {o:?}"),
        }
    }
    // Wait until everything is ACKed (or given up).
    let end = clock::now_us() + LATENCY_US + 500_000;
    while clock::now_us() < end {
        let st = s.stats();
        if st.unacked == 0 && st.queued_frames == 0 && st.pacer_queued_packets == 0 {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    let sender_wakes = sender_ctxt_switches().map(|n| n - wakes0.unwrap_or(0));
    let stats = s.stop();
    drop(s);
    let arrivals = std::mem::take(&mut *ingest.arrivals.lock().unwrap());
    drop(ingest);
    let sent = std::mem::take(&mut *sent.lock().unwrap());
    let lost = *lost.lock().unwrap();
    let dark = *dark.lock().unwrap();
    Run {
        frames,
        arrivals,
        sent,
        lost,
        dark,
        gated,
        sender_wakes,
        stats,
    }
}

/// `voluntary_ctxt_switches` of this process's `swl-sender` thread (one
/// sender at a time: the tests are serial).
fn sender_ctxt_switches() -> Option<u64> {
    for t in std::fs::read_dir("/proc/self/task").ok()?.flatten() {
        let comm = std::fs::read_to_string(t.path().join("comm")).unwrap_or_default();
        if comm.trim() == "swl-sender" {
            let status = std::fs::read_to_string(t.path().join("status")).ok()?;
            return status
                .lines()
                .find_map(|l| l.strip_prefix("voluntary_ctxt_switches:"))
                .and_then(|v| v.trim().parse().ok());
        }
    }
    None
}

/// Not a check: wakes of the sender thread per 1000 `DATA` datagrams at
/// ~6 Mbit/s, the SWIRL-373 heat measure (`cargo test --release -p sender
/// --test pacing wakes -- --ignored --nocapture`).
#[test]
#[ignore]
fn sender_wakes_per_1000_datagrams() {
    let _g = serial();
    let r = run(PacingConfig::default(), 0, None, 5);
    let n = r.sent.len() as u64;
    let w = r.sender_wakes.expect("Linux /proc");
    eprintln!(
        "swl-sender: {w} wakes for {n} DATA, {} per 1000",
        w * 1000 / n
    );
}

/// Most `DATA` datagrams in any closed window of `window_us`.
fn max_in_window(times: &[u64], window_us: u64) -> usize {
    let mut best = 0;
    let mut j = 0;
    for i in 0..times.len() {
        while times[j] + window_us < times[i] {
            j += 1;
        }
        best = best.max(i - j + 1);
    }
    best
}

/// Per frame: when its last fragment arrived first (all fragments in),
/// minus when it was handed over; `None` if it never completed.
fn completion_delays(r: &Run) -> Vec<Option<u64>> {
    let mut first: BTreeMap<(u32, u16), u64> = BTreeMap::new();
    let mut count: BTreeMap<u32, u16> = BTreeMap::new();
    for a in &r.arrivals {
        first.entry((a.frame_seq, a.frag_index)).or_insert(a.at_us);
        count.insert(a.frame_seq, a.frag_count);
    }
    r.frames
        .iter()
        .enumerate()
        .map(|(i, &(queued, _))| {
            let fs = i as u32;
            let n = *count.get(&fs)?;
            let mut done = 0;
            for k in 0..n {
                done = done.max(*first.get(&(fs, k))?);
            }
            Some(done.saturating_sub(queued))
        })
        .collect()
}

fn pct(sorted: &[i64], p: f64) -> i64 {
    if sorted.is_empty() {
        return 0;
    }
    sorted[((sorted.len() - 1) as f64 * p / 100.0).round() as usize]
}

/// The hard check of the 8-per-ms rule: on the send side (the filter sees
/// every `DATA` datagram right before `send_to`), new and retransmits
/// together. Pacing off shows the bursts the rule removes.
#[test]
fn paced_data_never_exceeds_eight_per_ms() {
    let _g = serial();
    let paced = run(PacingConfig::default(), 0, None, 3);
    let times: Vec<u64> = paced.sent.iter().map(|s| s.at_us).collect();
    let max = max_in_window(&times, 1_000);
    let max_10ms = max_in_window(&times, 10_000);
    let unpaced = run(PacingConfig::off(), 0, None, 3);
    let times_off: Vec<u64> = unpaced.sent.iter().map(|s| s.at_us).collect();
    let (max_off, max_off_10ms) = (
        max_in_window(&times_off, 1_000),
        max_in_window(&times_off, 10_000),
    );
    eprintln!(
        "max DATA in 1 ms / 10 ms: paced {max} / {max_10ms} ({} datagrams, {} retransmits), \
         unpaced {max_off} / {max_off_10ms}",
        paced.sent.len(),
        paced.sent.iter().filter(|s| s.retransmit).count()
    );
    assert!(max <= 8, "paced: {max} DATA datagrams in 1 ms");
    assert!(max_10ms <= 4 + 4 * 10, "paced: {max_10ms} in 10 ms");
    // Unpaced, a keyframe goes back to back. In a debug build sealing
    // alone limits that to ~9 per ms (the AEAD is monomorphized in the
    // unoptimized `protocol` crate), so check the burst over 10 ms, where
    // it is well above what pacing allows (44).
    assert!(max_off_10ms > 44, "unpaced bursts: {max_off_10ms} in 10 ms");
    assert_eq!(paced.stats.frames_dropped_pacer, 0, "{:?}", paced.stats);
    assert_eq!(paced.stats.frames_sent, paced.frames.len() as u64);
    assert_eq!(
        (paced.stats.queued_frames, paced.stats.queued_bytes),
        (0, 0)
    );
    assert_eq!(paced.stats.pacer_queued_packets, 0);
    assert!(paced.stats.pacing_rate_kbps > 0);
    assert_eq!(unpaced.stats.pacing_rate_kbps, 0);
}

/// Added delay: when each frame's last fragment arrived, paced minus
/// unpaced (per frame of the same stream).
#[test]
fn pacing_adds_little_delay() {
    let _g = serial();
    let paced = run(PacingConfig::default(), 0, None, 3);
    let unpaced = run(PacingConfig::off(), 0, None, 3);
    let (dp, du) = (completion_delays(&paced), completion_delays(&unpaced));
    assert_eq!(dp.len(), du.len());
    let mut added = Vec::new();
    let mut added_key = Vec::new();
    let mut paced_abs = Vec::new();
    let mut unpaced_abs = Vec::new();
    for (i, (p, u)) in dp.iter().zip(&du).enumerate() {
        let (p, u) = (
            p.expect("paced frame complete"),
            u.expect("unpaced frame complete"),
        );
        let d = p as i64 - u as i64;
        added.push(d);
        paced_abs.push(p as i64);
        unpaced_abs.push(u as i64);
        if paced.frames[i].1 == FrameType::VideoKey {
            added_key.push(d);
        }
    }
    for v in [&mut added, &mut added_key, &mut paced_abs, &mut unpaced_abs] {
        v.sort_unstable();
    }
    let ms = |us: i64| us as f64 / 1000.0;
    eprintln!(
        "frame completion delay (ms): paced median {:.2} p95 {:.2}; unpaced median {:.2} p95 {:.2}",
        ms(pct(&paced_abs, 50.0)),
        ms(pct(&paced_abs, 95.0)),
        ms(pct(&unpaced_abs, 50.0)),
        ms(pct(&unpaced_abs, 95.0)),
    );
    eprintln!(
        "added by pacing (ms): median {:.2} p95 {:.2} max {:.2}; keyframes median {:.2} max {:.2} (n={})",
        ms(pct(&added, 50.0)),
        ms(pct(&added, 95.0)),
        ms(*added.last().unwrap()),
        ms(pct(&added_key, 50.0)),
        ms(*added_key.last().unwrap()),
        added_key.len(),
    );
    assert!(
        pct(&added, 50.0) < 10_000,
        "median added {} us",
        pct(&added, 50.0)
    );
}

/// A ~10 Mbit/s link with a small queue (20 kB): the same stream loses
/// fewer datagrams with pacing, and next to none with a pacing rate under
/// the link rate.
#[test]
fn rate_limited_link_loses_less_with_pacing() {
    let _g = serial();
    let link = || Some(Link::new(10_000, 20_000));
    let off = run(PacingConfig::off(), 0, link(), 3);
    let on = run(PacingConfig::default(), 0, link(), 3);
    let rate = run(PacingConfig::default(), 9_000, link(), 3);
    eprintln!(
        "lost on a 10 Mbit/s link with a 20 kB queue: off {} (of {} DATA sent), on {} (of {}), on + 9000 kbit/s {} (of {})",
        off.lost,
        off.stats.data_sent + off.stats.retransmits,
        on.lost,
        on.stats.data_sent + on.stats.retransmits,
        rate.lost,
        rate.stats.data_sent + rate.stats.retransmits,
    );
    assert!(off.lost > on.lost, "off {} on {}", off.lost, on.lost);
    assert!(on.lost > rate.lost, "on {} rate {}", on.lost, rate.lost);
    assert!(rate.lost <= 2, "rate: {} lost", rate.lost);
    assert_eq!(rate.stats.frames_dropped_pacer, 0, "{:?}", rate.stats);
}

/// Not a check: the repair burst after an outage longer than the budget
/// (SWIRL-182), with the real pacer and a bottleneck. 2.5 s outage from
/// 2 s on the way to the ingest (under the 3 s idle timeout), 2 s budget,
/// 8 s stream (keyframe every second). Burst: from the first retransmit
/// after the outage to the last one. Frames captured after the outage
/// start that never complete, or complete later than the budget, count as
/// lost (`cargo test -p sender --test pacing burst -- --ignored --nocapture`).
#[test]
#[ignore]
fn repair_burst_after_an_outage() {
    let _g = serial();
    let (out_start, out_len) = (2_000_000, 2_500_000);
    let on = PacingConfig::default();
    let cases: [(&str, PacingConfig, u32, u64, u64); 6] = [
        ("no bottleneck, paced", on, 0, 0, 0),
        ("no bottleneck, unpaced", PacingConfig::off(), 0, 0, 0),
        ("20 Mbit/s 100 kB queue, paced", on, 0, 20_000, 100_000),
        (
            "20 Mbit/s 100 kB queue, paced at 18 Mbit/s",
            on,
            18_000,
            20_000,
            100_000,
        ),
        ("10 Mbit/s 20 kB queue, paced", on, 0, 10_000, 20_000),
        (
            "10 Mbit/s 20 kB queue, paced at 9 Mbit/s",
            on,
            9_000,
            10_000,
            20_000,
        ),
    ];
    for (name, pacing, rate, kbps, queue) in cases {
        let link = Link::new(kbps, queue).with_outage(out_start, out_len);
        let r = run(pacing, rate, Some(link), 8);
        let t0 = r.sent[0].at_us;
        let end = t0 + out_start + out_len;
        let rtx: Vec<u64> = r
            .sent
            .iter()
            .filter(|s| s.retransmit && s.at_us >= end)
            .map(|s| s.at_us)
            .collect();
        let burst_ms = match (rtx.first(), rtx.last()) {
            (Some(a), Some(b)) => (b - a) as f64 / 1000.0,
            _ => 0.0,
        };
        let delays = completion_delays(&r);
        let (mut lost_v, mut lost_a, mut after) = (0, 0, 0);
        for (d, &(at, ft)) in delays.iter().zip(&r.frames) {
            if at < t0 + out_start {
                continue;
            }
            after += 1;
            if d.is_none_or(|d| d > LATENCY_US) {
                if ft == FrameType::Audio {
                    lost_a += 1;
                } else {
                    lost_v += 1;
                }
            }
        }
        eprintln!(
            "[{name}] retransmits after the outage {} in {burst_ms:.0} ms (max {} in 10 ms), \
             {} deltas gated, link drops {} (outage {}), frames from the \
             outage start {after}: lost video {lost_v}, audio {lost_a}",
            rtx.len(),
            max_in_window(&rtx, 10_000),
            r.gated,
            r.lost,
            r.dark,
        );
    }
}
