use super::reorder::{
    DueQueue, RelayCounts, TwoLinkRelay, pusher, reorder_run, spawn_caller_side, spawn_links,
    spawn_return,
};
use super::*;

// ---------------------------------------------------------------------------
// The built-in SRTLA front (SWIRL-469)

/// How [`reorder_run`] goes through the front.
#[derive(Debug, Clone, Copy)]
pub(super) struct FrontRun {
    /// `SWL_SRTLA_REORDER`.
    pub(super) reorder: bool,
    /// Share of data packets the links drop.
    pub(super) loss: f64,
}

/// The two links' source addresses and the address that sends REG1 (no
/// link itself): other loopback addresses than the ingest's, so
/// `remote_ip` shows which one the front reported.
const LINK_IPS: [&str; 2] = ["127.0.0.2:0", "127.0.0.3:0"];
const CREATOR_IP: &str = "127.0.0.5";

impl TwoLinkRelay {
    /// A bonded sender's SRTLA side, written from the wire notes (B1 to
    /// B4): REG1 from a third address, REG2 on each link, then the caller's SRT
    /// over the two links as [`TwoLinkRelay::start`] does (20 and 80 ms,
    /// data alternating, control on the fast link, `loss` of the data
    /// dropped). Whatever the front sends back on either link that is SRT
    /// goes to the caller over 20 ms; its SRTLA ACKs are counted, nothing
    /// else is answered (no keepalives: a run is shorter than the link
    /// timeout).
    pub(super) fn start_srtla(front: SocketAddr, loss: f64) -> Self {
        let caller_side = Arc::new(UdpSocket::bind("127.0.0.1:0").unwrap());
        caller_side
            .set_read_timeout(Some(Duration::from_millis(50)))
            .unwrap();
        let links: Vec<Arc<UdpSocket>> = LINK_IPS
            .iter()
            .map(|a| {
                let s = UdpSocket::bind(a).unwrap();
                s.connect(front).unwrap();
                s.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
                Arc::new(s)
            })
            .collect();
        let creator = UdpSocket::bind(format!("{CREATOR_IP}:0")).unwrap();
        creator.connect(front).unwrap();
        creator
            .set_read_timeout(Some(Duration::from_millis(50)))
            .unwrap();
        register(&creator, &links);
        let addr = caller_side.local_addr().unwrap();
        let counts = Arc::new(RelayCounts::default());
        let stop = Arc::new(AtomicBool::new(false));
        let queue: DueQueue = Arc::default();
        let caller = Arc::new(Mutex::new(None::<SocketAddr>));
        let push = pusher(&queue);
        let mut threads = vec![spawn_caller_side(
            caller_side.clone(),
            caller.clone(),
            counts.clone(),
            stop.clone(),
            push.clone(),
            1,
            loss,
        )];
        for l in &links {
            threads.push(spawn_return(
                l.clone(),
                counts.clone(),
                stop.clone(),
                push.clone(),
            ));
        }
        threads.push(spawn_links(queue, stop.clone(), links, caller_side, caller));
        Self {
            addr,
            counts,
            stop,
            threads,
        }
    }
}

/// SRTLA registration (wire notes B1): REG1 with the sender's half of the
/// id from `creator`, the receiver answers REG2 with the full id; REG2
/// with it on every link, each answered by REG3.
fn register(creator: &UdpSocket, links: &[Arc<UdpSocket>]) {
    let mut reg1 = vec![0x92, 0x00];
    reg1.extend((0..256u32).map(|i| if i < 128 { (i * 7 + 3) as u8 } else { 0 }));
    creator.send(&reg1).unwrap();
    let reg2 = recv_srtla(creator, [0x92, 0x01]);
    assert_eq!(reg2.len(), 258, "REG2 carries the 256-byte id");
    assert_eq!(reg2[2..130], reg1[2..130], "the sender's half comes back");
    for l in links {
        l.send(&reg2).unwrap();
        assert_eq!(recv_srtla(l, [0x92, 0x02]), [0x92, 0x02], "REG3");
    }
}

/// The next datagram of type `t` on `s`, within 2 s.
fn recv_srtla(s: &UdpSocket, t: [u8; 2]) -> Vec<u8> {
    let end = Instant::now() + Duration::from_secs(2);
    let mut buf = [0u8; 2048];
    while Instant::now() < end {
        if let Ok(n) = s.recv(&mut buf)
            && buf[..2] == t
        {
            return buf[..n].to_vec();
        }
    }
    panic!("no SRTLA {t:02x?} from the front");
}

/// SWIRL-469: a bonded sender over 20 and 80 ms links through the built-in
/// front, against the `srtla_rec`-style relay of
/// `srtla_default_reorder_tolerance_holds_back_loss_reports` (tolerance
/// 40: about 1200 of 2000 packets retransmitted, all spurious). The
/// front's reorder buffer hands libsrt an in-order stream, so with both of
/// libsrt's loss reports on, only real gaps are asked for:
/// - no loss: retransmissions near 0;
/// - 2 % loss on the links: every lost packet recovered (the TS arrives
///   whole and in order, nothing dropped as too late), retransmissions
///   close to the number lost;
/// - `SWL_SRTLA_REORDER=0` (arrival order, tolerance 40): still delivers.
///
/// Also: the session's `remote_ip` is the REG1 creator, not 127.0.0.1 and
/// not the link that carried the handshake; its stats carry the group;
/// the group is pending again after the session ([`reorder_run`]).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn srtla_front_orders_two_links_for_libsrt() {
    let front = |reorder, loss| Some(FrontRun { reorder, loss });
    let clean = reorder_run("srtla-front-clean", None, front(true, 0.0)).await;
    eprintln!("front, reorder on, no loss:  {clean:?}");
    let lossy = reorder_run("srtla-front-loss", None, front(true, 0.02)).await;
    eprintln!("front, reorder on, 2 % loss: {lossy:?}");
    let off = reorder_run("srtla-front-off", None, front(false, 0.0)).await;
    eprintln!("front, reorder off:          {off:?}");

    assert!(
        clean.sender_retrans <= 5,
        "retransmissions near 0 of {}: {clean:?}",
        clean.packets
    );
    assert_eq!(clean.send_failed, 0, "{clean:?}");
    assert_eq!(
        clean.remote_ip, CREATOR_IP,
        "REG1's address, not the handshake's link (127.0.0.2)"
    );
    let srtla = clean.srtla.as_ref().expect("stats carry the group");
    assert_eq!(srtla["gaps_given_up_total"], 0, "{srtla}");
    assert_eq!(srtla["links_total"], 2, "{srtla}");
    assert!(srtla["hold_ms"].as_f64().is_some(), "{srtla}");
    assert!(clean.srtla_acks >= clean.packets / 10 - 2, "{clean:?}");

    assert!(lossy.lost >= 20, "{lossy:?}");
    assert!(
        // Lost retransmissions are lost again; libsrt's periodic report
        // may ask twice before a retransmission over the slow link lands.
        lossy.sender_retrans as u64 <= lossy.lost * 2 + 10,
        "retransmissions close to the packets lost: {lossy:?}"
    );

    assert!(
        off.srtla
            .as_ref()
            .is_some_and(|s| s.get("hold_ms").is_none())
    );
}

/// Datagrams from an address that registered no link are dropped without
/// an answer (wire notes B9), and past the per-source budget (burst 20)
/// not even read into the registry. Nothing reaches libsrt.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn srtla_front_drops_unknown_addresses() {
    let (control_mock, _control) = Control::start().await;
    let ingest = ingest("srtla-front-unknown", &control_mock, |c| {
        c.srtla_listen = Some("127.0.0.1:0".parse().unwrap());
    })
    .await;
    let s = UdpSocket::bind("127.0.0.4:0").unwrap();
    s.connect(ingest.srtla_front_addr.unwrap()).unwrap();
    s.set_read_timeout(Some(Duration::from_millis(200)))
        .unwrap();
    // An SRT data packet (bit 0 clear), 16-byte header and a payload.
    let mut data = vec![0u8; 100];
    data[3] = 7;
    for _ in 0..30 {
        s.send(&data).unwrap();
    }
    assert!(
        wait_snap(&ingest, Duration::from_secs(2), |s| s.srtla_datagrams_in
            == 30)
        .await,
        "{:?}",
        ingest.snap()
    );
    let snap = ingest.snap();
    assert_eq!(snap.srtla_unknown_address, 20, "the burst");
    assert_eq!(snap.srtla_rate_limited, 10, "then the budget");
    assert_eq!(snap.srtla_forwarded, 0);
    let mut buf = [0u8; 64];
    assert!(s.recv(&mut buf).is_err(), "no answer");
    ingest.stop().await;
}

/// Design §4.3: after its session ends the group stays, pending, and the
/// sender's SRT reconnects through the same registered links: a new
/// session, data flows, no new registration. The authorize is slow
/// (1.2 s) while the sender already streams 400 packets/s: once libsrt
/// accepted the connection the pending rate cap (200/s) no longer applies.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn srtla_front_keeps_the_group_for_a_reconnect() {
    let latency = Duration::from_millis(2000);
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srtla-front-reconnect", &control_mock, |c| {
        c.srt_input_settings.latency = latency;
        c.srtla_listen = Some("127.0.0.1:0".parse().unwrap());
    })
    .await;
    control.set(Mode::SlowAuthorize(Duration::from_millis(1200)));
    let relay = TwoLinkRelay::start_srtla(ingest.srtla_front_addr.unwrap(), 0.0);
    let messages: Arc<Vec<(Duration, Vec<u8>)>> = Arc::new(
        fixture_ts(6).messages[..1200]
            .iter()
            .enumerate()
            .map(|(i, (_, m))| (Duration::from_micros(2500) * i as u32, m.clone()))
            .collect(),
    );
    let options = Options {
        latency: Some(latency),
        connect_timeout: Some(Duration::from_secs(3)),
        ..sender_options(KEY)
    };
    for round in 1..=2u64 {
        let sock = SrtSocket::connect(relay.addr, &options).expect("connects through the front");
        let sender = Sender::start(sock, messages.clone(), 1.0, true);
        assert!(
            wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_sessions
                == round)
            .await,
            "session {round}: {:?}",
            ingest.snap()
        );
        let puller = Puller::start(ingest.srt_addr.unwrap(), OUT, Duration::from_secs(3), true);
        assert!(puller.wait_connected(Duration::from_secs(3)).await);
        let sock = sender.join().await.expect("socket kept");
        assert!(
            wait_for(Duration::from_secs(3), || puller.messages() >= 200).await,
            "data flows in session {round}: {} messages",
            puller.messages()
        );
        drop(sock);
        assert!(
            wait_for(Duration::from_secs(3), || control.count(END)
                == round as usize)
            .await
        );
        assert!(
            wait_snap(&ingest, Duration::from_secs(3), |s| s.srtla_groups == 1
                && s.srtla_groups_pending == 1)
            .await,
            "pending again after session {round}: {:?}",
            ingest.snap()
        );
        puller.finish().await;
    }
    let snap = ingest.snap();
    assert_eq!(snap.srtla_pending_capped, 0, "nothing capped once claimed");
    assert_eq!(snap.srtla_send_failed, 0);
    let open = control.calls(OPEN);
    assert_eq!(open.len(), 2);
    for c in &open {
        assert_eq!(c.body["remote_ip"], CREATOR_IP, "{}", c.body);
    }
    relay.stop();
    ingest.stop().await;
}

/// Design §4.7 rule 6: a refused key through the front removes the group
/// (the sender registers again) and charges the REG1 creator's address in
/// the refused-key budget, not 127.0.0.1 (the front's local leg). Over
/// the budget, the next handshake from that creator is rejected with
/// 1402 without an authorize.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn srtla_front_refused_key_removes_the_group_and_charges_the_creator() {
    let (control_mock, control) = Control::start().await;
    let ingest = ingest("srtla-front-refused", &control_mock, |c| {
        c.srtla_listen = Some("127.0.0.1:0".parse().unwrap());
        c.srt_input_settings.refused_limit.burst = 2;
        c.srt_input_settings.refused_limit.per_second = 0.1;
    })
    .await;
    let bad = "live_unknown_streamkey_403_y";
    let options = Options {
        connect_timeout: Some(Duration::from_secs(3)),
        ..sender_options(bad)
    };
    let mut codes = Vec::new();
    for i in 0..3u64 {
        let relay = TwoLinkRelay::start_srtla(ingest.srtla_front_addr.unwrap(), 0.0);
        match SrtSocket::connect(relay.addr, &options) {
            Ok(sock) => {
                assert!(
                    wait_snap(&ingest, Duration::from_secs(3), |s| s.srt_in_auth_refused
                        == i + 1
                        && s.srtla_groups == 0)
                    .await,
                    "refused, group removed: {:?}",
                    ingest.snap()
                );
                drop(sock);
                codes.push(0);
            }
            Err(e) => codes.push(e.reject_reason().unwrap_or(-1)),
        }
        relay.stop();
    }
    assert_eq!(codes, [0, 0, 1402], "two refusals, then limited");
    let open = control.calls(OPEN);
    assert_eq!(open.len(), 2);
    for c in &open {
        assert_eq!(c.body["remote_ip"], CREATOR_IP, "{}", c.body);
    }
    // 127.0.0.1 was not charged: a plain SRT sender from it still gets
    // its authorize.
    let sock = Sender::connect(ingest.srt_in_addr.unwrap(), bad).expect("not limited");
    assert!(wait_for(Duration::from_secs(3), || control.count(OPEN) == 3).await);
    drop(sock);
    let snap = ingest.stop().await;
    assert_eq!(snap.srt_in_rejected_rate_limited, 1);
}
