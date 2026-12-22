//! A UDP link emulator between a phone and the ingest on loopback
//! (SWIRL-38), for tests with real sockets: the phone sends to
//! [`Throttle::addr`], the throttle forwards to the ingest from an
//! ephemeral port of its own per phone address and sends the ingest's
//! answers back to that address. So several links of one phone are one
//! bottleneck (one queue) and still separate links at the ingest
//! (SWIRL-492: Wi-Fi and LTE behind one shaped uplink).
//!
//! Uplink (phone → ingest): a serial server at a changeable rate behind a
//! drop-tail queue (as `Bottleneck` in the protocol simulation): a datagram
//! starts service when the previous one is done and takes `size × 8 /
//! rate` (UDP payload bytes plus `overhead`; 0 by default, 28 for IPv4 and
//! UDP headers as `tc` counts them); one that
//! finds more than `queue` of backlog at the current rate is dropped.
//! Random loss applies after the queue, then the fixed delay. The downlink
//! only gets the fixed delay. Delivery runs on tokio timers (1 ms
//! resolution).

#![allow(dead_code)]

use std::collections::{HashMap, VecDeque};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::net::UdpSocket;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::Instant;

#[derive(Debug, Clone, Copy)]
pub struct ThrottleConfig {
    /// Uplink rate, bit/s; 0: unlimited.
    pub rate_bps: u64,
    /// Drop-tail limit: this much queueing at the rate in force when a
    /// datagram arrives.
    pub queue: Duration,
    /// Fixed one-way delay, both directions.
    pub delay: Duration,
    /// Random uplink loss after the queue.
    pub loss: f64,
    pub seed: u64,
    /// Bytes counted per datagram on top of its payload (queue and rate).
    pub overhead: u64,
}

impl Default for ThrottleConfig {
    fn default() -> Self {
        Self {
            rate_bps: 0,
            queue: Duration::from_millis(500),
            delay: Duration::from_millis(15),
            loss: 0.0,
            seed: 1,
            overhead: 0,
        }
    }
}

/// Counters of a [`Throttle`].
#[derive(Debug, Default)]
pub struct ThrottleStats {
    pub up_in: AtomicU64,
    /// Bytes that arrived (with `overhead`), dropped or not.
    pub up_in_bytes: AtomicU64,
    pub up_queue_drops: AtomicU64,
    pub up_lost: AtomicU64,
    pub up_out: AtomicU64,
    pub up_bytes_out: AtomicU64,
    /// Largest queueing delay (wait + service) a datagram got, µs.
    pub up_peak_queue_us: AtomicU64,
    pub down: AtomicU64,
    /// `up_in_bytes` by packet type (the clear header's byte 1; index 0
    /// for anything else).
    pub up_bytes_by_type: [AtomicU64; 11],
}

pub struct Throttle {
    /// Where the phone sends.
    pub addr: SocketAddr,
    rate: Arc<AtomicU64>,
    pub stats: Arc<ThrottleStats>,
    tasks: Arc<Mutex<Vec<JoinHandle<()>>>>,
}

impl Drop for Throttle {
    fn drop(&mut self) {
        for t in self.tasks.lock().unwrap().iter() {
            t.abort();
        }
    }
}

/// Downlink of one phone address: delay only.
fn downlink(
    back: Arc<UdpSocket>,
    front: Arc<UdpSocket>,
    phone: SocketAddr,
    stats: &Arc<ThrottleStats>,
    delay: Duration,
) -> JoinHandle<()> {
    let stats = stats.clone();
    let (tx, mut rx) = mpsc::unbounded_channel::<(Instant, Vec<u8>)>();
    let send = tokio::spawn(async move {
        while let Some((at, d)) = rx.recv().await {
            tokio::time::sleep_until(at).await;
            if front.send_to(&d, phone).await.is_ok() {
                stats.down.fetch_add(1, Ordering::Relaxed);
            }
        }
    });
    tokio::spawn(async move {
        let mut buf = vec![0u8; 65_536];
        loop {
            let Ok(n) = back.recv(&mut buf).await else {
                // ICMP errors (ingest gone) end nothing; keep going.
                tokio::time::sleep(Duration::from_millis(1)).await;
                continue;
            };
            if tx
                .send((Instant::now() + delay, buf[..n].to_vec()))
                .is_err()
            {
                break;
            }
        }
        send.abort();
    })
}

/// Uplink queue state.
struct Queue {
    busy_until: Instant,
    /// `(departure, bytes)` of datagrams waiting or in service.
    backlog: VecDeque<(Instant, u64)>,
    backlog_bytes: u64,
    rng: u64,
}

impl Queue {
    fn unit(&mut self) -> f64 {
        // SplitMix64.
        self.rng = self.rng.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.rng;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^= z >> 31;
        (z >> 11) as f64 / (1u64 << 53) as f64
    }

    /// Departure of `bytes` arriving at `now` at `rate` bit/s (0:
    /// unlimited), or `None` when the queue is full.
    fn enqueue(&mut self, now: Instant, bytes: u64, rate: u64, limit: Duration) -> Option<Instant> {
        while self.backlog.front().is_some_and(|&(d, _)| d <= now) {
            let (_, n) = self.backlog.pop_front().expect("front");
            self.backlog_bytes -= n;
        }
        let start = self.busy_until.max(now);
        if rate == 0 {
            // Unlimited: no service time, but no overtaking either.
            return Some(start);
        }
        let limit_bytes = rate * limit.as_micros() as u64 / 8_000_000;
        if !self.backlog.is_empty() && self.backlog_bytes + bytes > limit_bytes {
            return None;
        }
        let done = start + Duration::from_micros((bytes * 8 * 1_000_000).div_ceil(rate));
        self.busy_until = done;
        self.backlog.push_back((done, bytes));
        self.backlog_bytes += bytes;
        Some(done)
    }
}

impl Throttle {
    /// Starts forwarding to `ingest` on 127.0.0.1 ephemeral ports.
    pub async fn start(ingest: SocketAddr, config: ThrottleConfig) -> Self {
        let front = Arc::new(UdpSocket::bind("127.0.0.1:0").await.expect("bind front"));
        let addr = front.local_addr().expect("front addr");
        let rate = Arc::new(AtomicU64::new(config.rate_bps));
        let stats = Arc::new(ThrottleStats::default());
        let tasks: Arc<Mutex<Vec<JoinHandle<()>>>> = Arc::default();
        let (up_tx, mut up_rx) = mpsc::unbounded_channel::<(Instant, Vec<u8>, Arc<UdpSocket>)>();

        // Uplink: queue, loss, delay; a back socket per phone address.
        {
            let (front, rate, stats, spawned) =
                (front.clone(), rate.clone(), stats.clone(), tasks.clone());
            let task = tokio::spawn(async move {
                let mut q = Queue {
                    busy_until: Instant::now(),
                    backlog: VecDeque::new(),
                    backlog_bytes: 0,
                    rng: config.seed,
                };
                let mut backs: HashMap<SocketAddr, Arc<UdpSocket>> = HashMap::new();
                let mut buf = vec![0u8; 65_536];
                loop {
                    let Ok((n, from)) = front.recv_from(&mut buf).await else {
                        return;
                    };
                    let back = match backs.get(&from) {
                        Some(b) => b.clone(),
                        None => {
                            let b =
                                Arc::new(UdpSocket::bind("127.0.0.1:0").await.expect("bind back"));
                            b.connect(ingest).await.expect("connect back");
                            let down =
                                downlink(b.clone(), front.clone(), from, &stats, config.delay);
                            spawned.lock().unwrap().push(down);
                            backs.insert(from, b.clone());
                            b
                        }
                    };
                    stats.up_in.fetch_add(1, Ordering::Relaxed);
                    stats
                        .up_in_bytes
                        .fetch_add(n as u64 + config.overhead, Ordering::Relaxed);
                    stats.up_bytes_by_type[usize::from(buf[1]).min(10)]
                        .fetch_add(n as u64 + config.overhead, Ordering::Relaxed);
                    let now = Instant::now();
                    let r = rate.load(Ordering::Relaxed);
                    let Some(depart) = q.enqueue(now, n as u64 + config.overhead, r, config.queue)
                    else {
                        stats.up_queue_drops.fetch_add(1, Ordering::Relaxed);
                        continue;
                    };
                    let waited = depart.saturating_duration_since(now).as_micros() as u64;
                    stats.up_peak_queue_us.fetch_max(waited, Ordering::Relaxed);
                    if config.loss > 0.0 && q.unit() < config.loss {
                        stats.up_lost.fetch_add(1, Ordering::Relaxed);
                        continue;
                    }
                    if up_tx
                        .send((depart + config.delay, buf[..n].to_vec(), back))
                        .is_err()
                    {
                        return;
                    }
                }
            });
            tasks.lock().unwrap().push(task);
        }
        {
            let stats = stats.clone();
            tasks.lock().unwrap().push(tokio::spawn(async move {
                while let Some((at, d, back)) = up_rx.recv().await {
                    tokio::time::sleep_until(at).await;
                    if back.send(&d).await.is_ok() {
                        stats.up_out.fetch_add(1, Ordering::Relaxed);
                        stats
                            .up_bytes_out
                            .fetch_add(d.len() as u64, Ordering::Relaxed);
                    }
                }
            }));
        }
        Self {
            addr,
            rate,
            stats,
            tasks,
        }
    }

    /// Changes the uplink rate (bit/s, 0: unlimited) for datagrams that
    /// arrive from now on.
    pub fn set_rate(&self, bps: u64) {
        self.rate.store(bps, Ordering::Relaxed);
    }

    pub fn rate(&self) -> u64 {
        self.rate.load(Ordering::Relaxed)
    }
}
