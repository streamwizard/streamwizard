use super::srtla_front::FrontRun;
use super::*;

// ---------------------------------------------------------------------------
// Reordering of a bonded sender (SWIRL-193)

/// The two "links" of [`TwoLinkRelay`].
pub(super) const FAST_LINK: Duration = Duration::from_millis(20);
pub(super) const SLOW_LINK: Duration = Duration::from_millis(80);

/// A datagram waiting for its link delay.
pub(super) struct Due {
    at: Instant,
    n: u64,
    /// `Some(i)`: out on ingest-side socket `i`; `None`: to the caller.
    to: Option<usize>,
    bytes: Vec<u8>,
}

impl PartialEq for Due {
    fn eq(&self, o: &Self) -> bool {
        (self.at, self.n) == (o.at, o.n)
    }
}
impl Eq for Due {}
impl PartialOrd for Due {
    fn partial_cmp(&self, o: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Due {
    /// Earliest first out of a max-heap.
    fn cmp(&self, o: &Self) -> std::cmp::Ordering {
        (o.at, o.n).cmp(&(self.at, self.n))
    }
}

/// What [`TwoLinkRelay`] saw.
#[derive(Debug, Default)]
pub(super) struct RelayCounts {
    /// SRT data packets towards the ingest with the retransmitted flag.
    pub(super) retransmitted: AtomicU64,
    /// Loss reports (NAK) from the ingest.
    pub(super) naks: AtomicU64,
    /// SRT data packets towards the ingest dropped on purpose (loss).
    pub(super) lost: AtomicU64,
    /// SRTLA ACKs from the front.
    pub(super) srtla_acks: AtomicU64,
}

/// A stand-in for `srtla_send` → two links → `srtla_rec` in front of the
/// SRTLA listener: a UDP relay that sends the caller's SRT data packets
/// alternately over a 20 ms and an 80 ms link (deterministic: odd data
/// packets fast, even ones slow), so every packet on the slow link arrives
/// overtaken by up to 60 ms of the fast link's packets, as from two modems
/// of different delay. Control packets (handshake, ACKACK, keepalive) take
/// the fast link, and so does the way back (ACK, NAK). Nothing is lost:
/// every loss report the ingest sends is spurious.
pub(super) struct TwoLinkRelay {
    pub(super) addr: SocketAddr,
    pub(super) counts: Arc<RelayCounts>,
    pub(super) stop: Arc<AtomicBool>,
    pub(super) threads: Vec<JoinHandle<()>>,
}

pub(super) type DueQueue = Arc<(Mutex<std::collections::BinaryHeap<Due>>, std::sync::Condvar)>;

/// Puts a datagram on a link: `(delay, to, bytes)`, see [`Due::to`].
pub(super) type Push = Arc<dyn Fn(Duration, Option<usize>, &[u8]) + Send + Sync>;

pub(super) fn pusher(queue: &DueQueue) -> Push {
    let (queue, seq) = (queue.clone(), AtomicU64::new(0));
    Arc::new(move |delay, to, bytes| {
        let (heap, cv) = &*queue;
        heap.lock().unwrap().push(Due {
            at: Instant::now() + delay,
            n: seq.fetch_add(1, Ordering::SeqCst),
            to,
            bytes: bytes.to_vec(),
        });
        cv.notify_one();
    })
}

/// Caller → ingest: data packets alternate between the fast link (ingest
/// socket 0) and the slow one (socket `slow`); control takes the fast
/// one. With `loss` > 0 that share of data packets is dropped (fixed seed)
/// until the 1990th original: a lost last packet has no later packet to
/// reveal its gap, so SRT live never repairs it (a real stream goes on).
pub(super) fn spawn_caller_side(
    sock: Arc<UdpSocket>,
    caller: Arc<Mutex<Option<SocketAddr>>>,
    counts: Arc<RelayCounts>,
    stop: Arc<AtomicBool>,
    push: Push,
    slow: usize,
    loss: f64,
) -> JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buf = [0u8; 2048];
        let (mut data, mut originals) = (0u64, 0u64);
        let mut rng = 0x9E37_79B9_7F4A_7C15u64;
        while !stop.load(Ordering::SeqCst) {
            let Ok((n, from)) = sock.recv_from(&mut buf) else {
                continue;
            };
            *caller.lock().unwrap() = Some(from);
            let p = &buf[..n];
            let (delay, to) = if n >= 16 && p[0] & 0x80 == 0 {
                // Data packet; the R flag is bit 2 of byte 4.
                if p[4] & 0x04 != 0 {
                    counts.retransmitted.fetch_add(1, Ordering::SeqCst);
                } else {
                    originals += 1;
                }
                // xorshift64: the same losses every run.
                rng ^= rng << 13;
                rng ^= rng >> 7;
                rng ^= rng << 17;
                if originals <= 1990 && ((rng >> 11) as f64 / (1u64 << 53) as f64) < loss {
                    counts.lost.fetch_add(1, Ordering::SeqCst);
                    continue;
                }
                data += 1;
                if data.is_multiple_of(2) {
                    (SLOW_LINK, slow)
                } else {
                    (FAST_LINK, 0)
                }
            } else {
                (FAST_LINK, 0)
            };
            push(delay, Some(to), p);
        }
    })
}

/// Ingest → caller over the fast link; SRTLA's own messages (type
/// 0x9xxx) stay on the link, ACKs counted.
pub(super) fn spawn_return(
    sock: Arc<UdpSocket>,
    counts: Arc<RelayCounts>,
    stop: Arc<AtomicBool>,
    push: Push,
) -> JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buf = [0u8; 2048];
        while !stop.load(Ordering::SeqCst) {
            let Ok(n) = sock.recv(&mut buf) else {
                continue;
            };
            let p = &buf[..n];
            if n >= 2 && p[0] & 0xF0 == 0x90 {
                if p[..2] == [0x91, 0x00] {
                    counts.srtla_acks.fetch_add(1, Ordering::SeqCst);
                }
                continue;
            }
            // Control packet type 3: loss report.
            if n >= 16 && p[0] == 0x80 && p[1] == 0x03 {
                counts.naks.fetch_add(1, Ordering::SeqCst);
            }
            push(FAST_LINK, None, p);
        }
    })
}

/// The links: each datagram goes out at its due time.
pub(super) fn spawn_links(
    queue: DueQueue,
    stop: Arc<AtomicBool>,
    ingest: Vec<Arc<UdpSocket>>,
    caller_side: Arc<UdpSocket>,
    caller: Arc<Mutex<Option<SocketAddr>>>,
) -> JoinHandle<()> {
    std::thread::spawn(move || {
        let (heap, cv) = &*queue;
        let mut h = heap.lock().unwrap();
        while !stop.load(Ordering::SeqCst) {
            let now = Instant::now();
            match h.peek().map(|d| d.at) {
                Some(at) if at <= now => {
                    let d = h.pop().unwrap();
                    drop(h);
                    match d.to {
                        Some(i) => drop(ingest[i].send(&d.bytes)),
                        None => {
                            if let Some(to) = *caller.lock().unwrap() {
                                let _ = caller_side.send_to(&d.bytes, to);
                            }
                        }
                    }
                    h = heap.lock().unwrap();
                }
                Some(at) => h = cv.wait_timeout(h, at - now).unwrap().0,
                None => h = cv.wait_timeout(h, Duration::from_millis(50)).unwrap().0,
            }
        }
    })
}

impl TwoLinkRelay {
    fn start(ingest: SocketAddr) -> Self {
        let caller_side = Arc::new(UdpSocket::bind("127.0.0.1:0").unwrap());
        let ingest_side = Arc::new(UdpSocket::bind("127.0.0.1:0").unwrap());
        ingest_side.connect(ingest).unwrap();
        for s in [&caller_side, &ingest_side] {
            s.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
        }
        let addr = caller_side.local_addr().unwrap();
        let counts = Arc::new(RelayCounts::default());
        let stop = Arc::new(AtomicBool::new(false));
        let queue: DueQueue = Arc::default();
        let caller = Arc::new(Mutex::new(None::<SocketAddr>));
        let push = pusher(&queue);
        let threads = vec![
            spawn_caller_side(
                caller_side.clone(),
                caller.clone(),
                counts.clone(),
                stop.clone(),
                push.clone(),
                0,
                0.0,
            ),
            spawn_return(ingest_side.clone(), counts.clone(), stop.clone(), push),
            spawn_links(queue, stop.clone(), vec![ingest_side], caller_side, caller),
        ];
        Self {
            addr,
            counts,
            stop,
            threads,
        }
    }

    pub(super) fn stop(self) -> Arc<RelayCounts> {
        self.stop.store(true, Ordering::SeqCst);
        for t in self.threads {
            t.join().expect("relay thread");
        }
        self.counts
    }
}

/// Retransmission figures of one [`reorder_run`].
#[derive(Debug)]
#[allow(dead_code)] // read through Debug
pub(super) struct ReorderRun {
    pub(super) loss_max_ttl: u32,
    pub(super) packets: u64,
    /// The caller's (`srt_bstats`): packets it retransmitted, loss reports
    /// it got.
    pub(super) sender_retrans: i64,
    pub(super) sender_naks: i64,
    /// The relay's count of the same, on the wire.
    pub(super) wire_retrans: u64,
    pub(super) wire_naks: u64,
    /// Data packets the relay dropped on purpose, SRTLA ACKs it got.
    pub(super) lost: u64,
    pub(super) srtla_acks: u64,
    /// The ingest's receiver (its 1 s `session-stats`, so without the last
    /// partial second): retransmitted packets received, largest reorder
    /// distance.
    ingest_retrans: i64,
    ingest_reorder_distance: i64,
    /// `remote_ip` of the authorize.
    pub(super) remote_ip: String,
    /// The last 1 s sample's `srtla` object (built-in front only).
    pub(super) srtla: Option<serde_json::Value>,
    /// The front's failed sends (`srtla_send_failed`).
    pub(super) send_failed: u64,
}

/// Messages of a reorder run: the fixture's TS at a fixed 2.5 ms per
/// 1316-byte packet (400 packets/s, 4.2 Mbit/s). The slow link's packets
/// are overtaken by about 60 ms / 2.5 ms = 24 sequence numbers, under the
/// default tolerance of 40 (at 8 Mbit/s it would be about 46).
const REORDER_PACKETS: usize = 2000;
const REORDER_INTERVAL: Duration = Duration::from_micros(2500);

/// A sender through [`TwoLinkRelay`] to the SRTLA listener with
/// `loss_max_ttl` (`None`: the default), or with `front` through two
/// registered links to the built-in SRTLA front, relayed to an OBS-like
/// caller. Checks that every byte arrives unchanged and in order, and
/// behind the front that the group is pending again after the session
/// (kept for a reconnect, design §4.3).
pub(super) async fn reorder_run(
    name: &str,
    loss_max_ttl: Option<u32>,
    front: Option<FrontRun>,
) -> ReorderRun {
    // Room for the slow link and a few retransmission rounds.
    let latency = Duration::from_millis(1000);
    let (control_mock, control) = Control::start().await;
    let ingest = ingest(name, &control_mock, |c| {
        c.srt_input_settings.latency = latency;
        if let Some(t) = loss_max_ttl {
            c.srt_input_settings.srtla_loss_max_ttl = t;
        }
        if let Some(f) = front {
            c.srtla_listen = Some("127.0.0.1:0".parse().unwrap());
            c.srt_input_settings.srtla_reorder = f.reorder;
        }
    })
    .await;
    let relay = match front {
        Some(f) => TwoLinkRelay::start_srtla(ingest.srtla_front_addr.unwrap(), f.loss),
        None => TwoLinkRelay::start(ingest.srtla_in_addr.unwrap()),
    };
    let options = Options {
        latency: Some(latency),
        connect_timeout: Some(Duration::from_secs(3)),
        ..sender_options(KEY)
    };
    let sock = SrtSocket::connect(relay.addr, &options).expect("sender connects through the relay");
    assert!(
        wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions == 1).await,
        "session started"
    );
    let puller = Puller::start(ingest.srt_addr.unwrap(), OUT, Duration::from_secs(3), true);
    assert!(puller.wait_connected(Duration::from_secs(3)).await);
    tokio::time::sleep(Duration::from_millis(300)).await;

    // About 234 messages per loop of the fixture.
    let ts = fixture_ts(9);
    assert!(
        ts.messages.len() >= REORDER_PACKETS,
        "{}",
        ts.messages.len()
    );
    let messages: Vec<(Duration, Vec<u8>)> = ts.messages[..REORDER_PACKETS]
        .iter()
        .enumerate()
        .map(|(i, (_, m))| (REORDER_INTERVAL * i as u32, m.clone()))
        .collect();
    let want: Vec<u8> = messages.iter().flat_map(|(_, m)| m.clone()).collect();
    let n = messages.len() as u64;
    let sock = Sender::start(sock, Arc::new(messages), 1.0, true)
        .join()
        .await
        .expect("socket kept");
    assert!(
        wait_for(Duration::from_secs(5), || puller.messages() >= n).await,
        "every message arrives: {} of {n}",
        puller.messages()
    );
    // The last packets' ACKs (and any late loss report) come back.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let sent = sock.bstats(false).expect("sender stats");
    assert!(wait_for(Duration::from_secs(3), || control.count(FRAME) >= 3).await);
    drop(sock);
    assert!(wait_for(Duration::from_secs(3), || control.count(END) == 1).await);
    if front.is_some() {
        assert!(
            wait_snap(&ingest, Duration::from_secs(3), |s| s.srtla_groups == 1
                && s.srtla_groups_pending == 1)
            .await,
            "the group stays, pending, for a reconnect: {:?}",
            ingest.snap()
        );
    }
    let got = puller.finish().await;
    let counts = relay.stop();
    let bytes = concat(&got);
    assert_eq!(bytes.len(), want.len(), "every byte arrives");
    assert!(bytes == want, "the TS arrives unchanged and in order");
    let stats = control.calls(FRAME);
    let field = |c: &Call, f: &str| c.body["stats"][f].as_i64().unwrap_or(0);
    for c in &stats {
        assert_eq!(field(c, "pkt_recv_drop"), 0, "nothing dropped: {}", c.body);
    }
    let snap = ingest.stop().await;
    assert_eq!(snap.srt_in_messages, n);
    let open = control.calls(OPEN);
    ReorderRun {
        loss_max_ttl: loss_max_ttl.unwrap_or(ingest::srt_in::DEFAULT_SRTLA_LOSS_MAX_TTL),
        packets: n,
        sender_retrans: sent.pkt_retrans_total,
        sender_naks: sent.pkt_recv_nak_total,
        wire_retrans: counts.retransmitted.load(Ordering::SeqCst),
        wire_naks: counts.naks.load(Ordering::SeqCst),
        lost: counts.lost.load(Ordering::SeqCst),
        srtla_acks: counts.srtla_acks.load(Ordering::SeqCst),
        ingest_retrans: stats.iter().map(|c| field(c, "pkt_recv_retrans")).sum(),
        ingest_reorder_distance: stats
            .iter()
            .map(|c| field(c, "pkt_reorder_distance"))
            .max()
            .unwrap_or(0),
        remote_ip: open[0].body["remote_ip"]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
        srtla: stats
            .iter()
            .rev()
            .find_map(|c| c.body["stats"].get("srtla").cloned()),
        send_failed: snap.srtla_send_failed,
    }
}

/// SWIRL-193: a bonded sender's packets arrive reordered across its links
/// (here 20 ms and 80 ms, alternating). With `SRTO_LOSSMAXTTL` 0 the
/// ingest sends a loss report for every overtaken packet at once; with
/// the SRTLA listener's default (40) that immediate report waits until 40
/// more packets came, so the reordered packet is in first. In both runs
/// the TS arrives unchanged.
///
/// What 40 does not stop, with upstream libsrt (1.5.3 here): the periodic
/// NAK report (`SRTO_NAKREPORT`, on in live mode) re-reports every gap
/// still open, those inside the tolerance too, every
/// max((SRTT + 4·RTTVar)/2, 20 ms); here about every 20-25 ms against
/// 60 ms of reordering, so the slow link's packets are still asked for
/// and retransmitted. Measured (2026-11-25): NAKs 949 → 269, retransmitted
/// packets 1373 → 1224 of 2000; with `SRTO_NAKREPORT` off as well
/// (experiment, not in the code) 1364 → 16 with no NAK at all. This
/// test pins the part 40 does fix.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn srtla_default_reorder_tolerance_holds_back_loss_reports() {
    assert_eq!(
        ServerConfig::default()
            .srt_input_settings
            .srtla_loss_max_ttl,
        40,
        "the default under test"
    );
    let zero = reorder_run("srtla-reorder-0", Some(0), None).await;
    let default = reorder_run("srtla-reorder-default", None, None).await;
    eprintln!("reorder 20/80 ms, tolerance 0: {zero:?}");
    eprintln!("reorder 20/80 ms, default:     {default:?}");
    // Every second packet takes the slow link: with 0 about every one of
    // them is reported and retransmitted.
    assert!(
        zero.sender_naks as u64 > zero.packets / 4 && zero.sender_retrans as u64 > zero.packets / 4,
        "tolerance 0 asks for overtaken packets: {zero:?}"
    );
    assert!(
        default.sender_naks * 2 <= zero.sender_naks,
        "the default sends far fewer loss reports than 0: {} vs {}",
        default.sender_naks,
        zero.sender_naks
    );
    assert!(
        default.sender_retrans as u64 <= zero.sender_retrans as u64 + zero.packets / 20,
        "and does not retransmit more: {} vs {}",
        default.sender_retrans,
        zero.sender_retrans
    );
    // The relay saw them on the wire too (it stops later than the
    // sender's sample, so it may have seen a few more).
    for r in [&zero, &default] {
        assert!(r.wire_retrans >= r.sender_retrans as u64, "{r:?}");
        assert!(r.wire_naks >= r.sender_naks as u64, "{r:?}");
    }
}
