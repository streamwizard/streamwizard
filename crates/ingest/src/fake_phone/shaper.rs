//! Shaped links of the fake phone (SWIRL-201): `--link <spec>`.
//!
//! Each link is a small userspace relay inside the fake phone: the
//! sender's link sends to the relay's socket, the relay forwards to the
//! ingest and the ingest's answers back to the link's socket (the ingest
//! sees the relay's address as the link's, as it would see a carrier NAT).
//! On the way to the ingest the relay drops (`loss`), caps the rate (a
//! FIFO bottleneck of `rate` kbit/s holding at most [`MAX_QUEUE`] of
//! data, tail drop beyond it) and delays (`delay` plus up to `jitter`,
//! never reordering). During an outage (`start+len` seconds from the
//! stream start) it drops everything both ways. Loss and jitter come from
//! a PRNG seeded per link, so the drops are the same for the same seed and
//! traffic.

use std::collections::VecDeque;
use std::fmt;
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, UdpSocket};
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use protocol::LinkKind;

use super::Rng;

/// Most data the rate cap queues before it drops.
pub const MAX_QUEUE: Duration = Duration::from_millis(250);

/// One shaped link (`--link kind[,delay=ms][,jitter=ms][,loss=%][,rate=kbit/s][,outage=s+len]...`).
#[derive(Debug, Clone, PartialEq)]
pub struct LinkShape {
    pub kind: LinkKind,
    /// One-way delay on the way to the ingest.
    pub delay: Duration,
    /// Up to this much more, uniform (no reordering).
    pub jitter: Duration,
    /// Chance to drop each datagram to the ingest, 0..=1.
    pub loss: f64,
    /// Rate cap to the ingest, kbit/s; `None`: none.
    pub rate_kbps: Option<u32>,
    /// `(start, length)` from the stream start: both ways dropped.
    pub outages: Vec<(Duration, Duration)>,
}

impl LinkShape {
    pub fn new(kind: LinkKind) -> Self {
        Self {
            kind,
            delay: Duration::ZERO,
            jitter: Duration::ZERO,
            loss: 0.0,
            rate_kbps: None,
            outages: Vec::new(),
        }
    }

    fn in_outage(&self, since_start: Duration) -> bool {
        self.outages
            .iter()
            .any(|&(s, l)| since_start >= s && since_start < s + l)
    }
}

fn secs(s: &str) -> Option<Duration> {
    let v: f64 = s.parse().ok()?;
    (v.is_finite() && v >= 0.0).then(|| Duration::from_secs_f64(v))
}

fn ms(s: &str) -> Option<Duration> {
    let v: f64 = s.parse().ok()?;
    (v.is_finite() && v >= 0.0).then(|| Duration::from_secs_f64(v / 1000.0))
}

impl FromStr for LinkShape {
    type Err = String;

    fn from_str(spec: &str) -> Result<Self, String> {
        let mut parts = spec.split(',');
        let kind = match parts.next().unwrap_or("") {
            "wifi" => LinkKind::Wifi,
            "cell" | "cellular" => LinkKind::Cellular,
            "eth" | "ethernet" => LinkKind::Ethernet,
            "relay" => LinkKind::Relay,
            "other" => LinkKind::Other,
            k => {
                return Err(format!(
                    "--link: unknown kind {k:?} (wifi, cell, eth, relay, other)"
                ));
            }
        };
        let mut l = Self::new(kind);
        for p in parts {
            let (k, v) = p
                .split_once('=')
                .ok_or_else(|| format!("--link: {p:?} is not key=value"))?;
            let bad = || format!("--link: bad value for {k}: {v:?}");
            match k {
                "delay" => l.delay = ms(v).ok_or_else(bad)?,
                "jitter" => l.jitter = ms(v).ok_or_else(bad)?,
                "loss" => {
                    let pct: f64 = v.parse().map_err(|_| bad())?;
                    if !(0.0..=100.0).contains(&pct) {
                        return Err(bad());
                    }
                    l.loss = pct / 100.0;
                }
                "rate" => {
                    let r: u32 = v.parse().map_err(|_| bad())?;
                    l.rate_kbps = (r > 0).then_some(r);
                }
                "outage" => {
                    let (s, len) = v.split_once('+').ok_or_else(bad)?;
                    l.outages
                        .push((secs(s).ok_or_else(bad)?, secs(len).ok_or_else(bad)?));
                }
                _ => return Err(format!("--link: unknown key {k:?}")),
            }
        }
        Ok(l)
    }
}

/// What a relay did, since it started.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ShaperCounts {
    /// Datagrams from the phone.
    pub from_phone: u64,
    /// Forwarded to the ingest.
    pub to_ingest: u64,
    /// Dropped by `loss`.
    pub lost: u64,
    /// Dropped by the rate cap's queue.
    pub queue_dropped: u64,
    /// Dropped in an outage, to the ingest and back.
    pub outage_up: u64,
    pub outage_down: u64,
    /// Answers forwarded to the phone.
    pub to_phone: u64,
}

#[derive(Default)]
struct Counters([AtomicU64; 7]);

impl Counters {
    fn add(&self, i: usize) {
        self.0[i].fetch_add(1, Ordering::Relaxed);
    }
    fn get(&self) -> ShaperCounts {
        let g = |i: usize| self.0[i].load(Ordering::Relaxed);
        ShaperCounts {
            from_phone: g(0),
            to_ingest: g(1),
            lost: g(2),
            queue_dropped: g(3),
            outage_up: g(4),
            outage_down: g(5),
            to_phone: g(6),
        }
    }
}

/// A running relay; stops on drop.
pub(crate) struct Shaper {
    /// Where the phone's link sends.
    pub addr: SocketAddr,
    upstream: Arc<Mutex<SocketAddr>>,
    counters: Arc<Counters>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl fmt::Debug for Shaper {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Shaper").field("addr", &self.addr).finish()
    }
}

impl Shaper {
    /// A relay to `upstream` with `shape`; `epoch` is set at the stream
    /// start (outages count from it).
    pub fn start(
        shape: LinkShape,
        upstream: SocketAddr,
        seed: u64,
        epoch: Arc<OnceLock<Instant>>,
    ) -> io::Result<Self> {
        let (any, local) = if upstream.is_ipv4() {
            (
                IpAddr::V4(Ipv4Addr::UNSPECIFIED),
                IpAddr::V4(Ipv4Addr::LOCALHOST),
            )
        } else {
            (
                IpAddr::V6(Ipv6Addr::UNSPECIFIED),
                IpAddr::V6(Ipv6Addr::LOCALHOST),
            )
        };
        let socket = UdpSocket::bind(SocketAddr::new(any, 0))?;
        let addr = SocketAddr::new(local, socket.local_addr()?.port());
        let upstream = Arc::new(Mutex::new(upstream));
        let counters = Arc::new(Counters::default());
        let stop = Arc::new(AtomicBool::new(false));
        let handle = {
            let (upstream, counters, stop) = (upstream.clone(), counters.clone(), stop.clone());
            thread::Builder::new()
                .name("swl-fake-link".into())
                .spawn(move || relay(&socket, &upstream, &shape, seed, &epoch, &stop, &counters))?
        };
        Ok(Self {
            addr,
            upstream,
            counters,
            stop,
            handle: Some(handle),
        })
    }

    /// The ingest address (a recovered session may have another one).
    pub fn set_upstream(&self, to: SocketAddr) {
        *self.upstream.lock().unwrap_or_else(|e| e.into_inner()) = to;
    }

    pub fn counts(&self) -> ShaperCounts {
        self.counters.get()
    }
}

impl Drop for Shaper {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn relay(
    socket: &UdpSocket,
    upstream: &Mutex<SocketAddr>,
    shape: &LinkShape,
    seed: u64,
    epoch: &OnceLock<Instant>,
    stop: &AtomicBool,
    c: &Counters,
) {
    let mut rng = Rng(seed);
    let mut phone: Option<SocketAddr> = None;
    let mut queue: VecDeque<(Instant, Vec<u8>)> = VecDeque::new();
    let mut free_at = Instant::now();
    let mut last_release = Instant::now();
    let mut buf = [0u8; 2048];
    let outage = |now: Instant| epoch.get().is_some_and(|e| shape.in_outage(now - *e));
    while !stop.load(Ordering::Relaxed) {
        let now = Instant::now();
        let wait = queue.front().map_or(Duration::from_millis(5), |(t, _)| {
            t.saturating_duration_since(now)
        });
        let _ = socket.set_read_timeout(Some(
            wait.clamp(Duration::from_micros(200), Duration::from_millis(5)),
        ));
        if let Ok((n, from)) = socket.recv_from(&mut buf) {
            let now = Instant::now();
            let up = *upstream.lock().unwrap_or_else(|e| e.into_inner());
            if from == up {
                if outage(now) {
                    c.add(5);
                } else if let Some(p) = phone {
                    let _ = socket.send_to(&buf[..n], p);
                    c.add(6);
                }
            } else {
                phone = Some(from);
                c.add(0);
                if outage(now) {
                    c.add(4);
                } else if shape.loss > 0.0 && rng.unit() < shape.loss {
                    c.add(2);
                } else {
                    let depart = match shape.rate_kbps {
                        Some(r) => {
                            let tx = Duration::from_micros(n as u64 * 8 * 1000 / u64::from(r));
                            free_at.max(now) + tx
                        }
                        None => now,
                    };
                    if depart.saturating_duration_since(now) > MAX_QUEUE {
                        c.add(3);
                    } else {
                        free_at = depart;
                        let jitter = shape.jitter.mul_f64(if shape.jitter.is_zero() {
                            0.0
                        } else {
                            rng.unit()
                        });
                        let release = (depart + shape.delay + jitter).max(last_release);
                        last_release = release;
                        queue.push_back((release, buf[..n].to_vec()));
                    }
                }
            }
        }
        let now = Instant::now();
        let up = *upstream.lock().unwrap_or_else(|e| e.into_inner());
        while queue.front().is_some_and(|(t, _)| *t <= now) {
            if let Some((_, d)) = queue.pop_front() {
                let _ = socket.send_to(&d, up);
                c.add(1);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_specs_parse() {
        let l: LinkShape = "wifi,delay=20,jitter=5,loss=1,rate=8000".parse().unwrap();
        assert_eq!(l.kind, LinkKind::Wifi);
        assert_eq!(l.delay, Duration::from_millis(20));
        assert_eq!(l.jitter, Duration::from_millis(5));
        assert!((l.loss - 0.01).abs() < 1e-12);
        assert_eq!(l.rate_kbps, Some(8000));
        let l: LinkShape = "cell,delay=80,loss=2,outage=30+15,outage=60.5+1"
            .parse()
            .unwrap();
        assert_eq!(l.kind, LinkKind::Cellular);
        assert_eq!(
            l.outages,
            [
                (Duration::from_secs(30), Duration::from_secs(15)),
                (Duration::from_millis(60_500), Duration::from_secs(1))
            ]
        );
        assert!(l.in_outage(Duration::from_secs(44)) && !l.in_outage(Duration::from_secs(45)));
        assert_eq!(
            "eth".parse::<LinkShape>().unwrap(),
            LinkShape::new(LinkKind::Ethernet)
        );
        for bad in [
            "",
            "tv",
            "wifi,delay",
            "wifi,loss=101",
            "wifi,outage=3",
            "wifi,x=1",
        ] {
            assert!(bad.parse::<LinkShape>().is_err(), "{bad}");
        }
    }

    #[test]
    fn relay_delays_drops_and_answers() {
        let ingest = UdpSocket::bind("127.0.0.1:0").unwrap();
        ingest
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let mut shape: LinkShape = "wifi,delay=30".parse().unwrap();
        shape.outages = vec![(Duration::from_secs(3600), Duration::from_secs(1))];
        let epoch = Arc::new(OnceLock::new());
        let _ = epoch.set(Instant::now());
        let s = Shaper::start(shape, ingest.local_addr().unwrap(), 1, epoch).unwrap();
        let phone = UdpSocket::bind("127.0.0.1:0").unwrap();
        phone
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let t = Instant::now();
        phone.send_to(b"up", s.addr).unwrap();
        let mut b = [0u8; 16];
        let (n, from) = ingest.recv_from(&mut b).unwrap();
        assert_eq!(&b[..n], b"up");
        assert!(
            t.elapsed() >= Duration::from_millis(30),
            "{:?}",
            t.elapsed()
        );
        ingest.send_to(b"down", from).unwrap();
        let (n, _) = phone.recv_from(&mut b).unwrap();
        assert_eq!(&b[..n], b"down");
        // The relay counts a datagram after its `send_to`, so the phone can
        // have it before the count is up (seen under a parallel test run,
        // SWIRL-264): wait for the counts, then check them.
        let want = (1, 1, 1);
        let end = Instant::now() + Duration::from_secs(2);
        let mut c = s.counts();
        while (c.from_phone, c.to_ingest, c.to_phone) != want && Instant::now() < end {
            thread::sleep(Duration::from_millis(1));
            c = s.counts();
        }
        assert_eq!((c.from_phone, c.to_ingest, c.to_phone), want);
    }
}
