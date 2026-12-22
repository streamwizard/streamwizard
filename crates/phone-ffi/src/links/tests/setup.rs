use super::*;

static BOUND: Mutex<Vec<u64>> = Mutex::new(Vec::new());
static CALLS: AtomicUsize = AtomicUsize::new(0);

fn record(net: u64, _s: &UdpSocket) -> io::Result<()> {
    CALLS.fetch_add(1, Ordering::SeqCst);
    BOUND.lock().unwrap().push(net);
    if net == 99 {
        Err(io::Error::other("network gone"))
    } else {
        Ok(())
    }
}

/// The setup binds every new socket to the handle stored at that time,
/// so a rebind after `set` lands on the new network.
#[test]
fn socket_setup_follows_the_stored_handle() {
    let nets = LinkNets::default();
    let cfg = link_config(&nets, 1, LinkKind::Cellular, 7, None, record);
    assert_eq!(cfg.link_id, 1);
    assert_eq!(cfg.kind, LinkKind::Cellular);
    let setup = cfg.socket_setup.clone().unwrap();
    let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
    setup(&sock).unwrap();
    assert!(nets.set(1, 8));
    setup(&sock).unwrap();
    assert!(!nets.set(2, 8), "no such link");
    assert_eq!(nets.get(1), Some(8));
    assert!(nets.set(1, 99));
    assert!(setup(&sock).is_err(), "a failed bind is reported");
    assert_eq!(*BOUND.lock().unwrap(), vec![7, 8, 99]);
    nets.remove(1);
    assert_eq!(nets.get(1), None);
    assert!(!nets.set(1, 8));
}

static FIRST_WARNINGS: AtomicUsize = AtomicUsize::new(0);

fn count_warning(_msg: &str) {
    FIRST_WARNINGS.fetch_add(1, Ordering::SeqCst);
}

fn fail_on_42(net: u64, _s: &UdpSocket) -> io::Result<()> {
    if net == 42 {
        Err(io::Error::other("network gone"))
    } else {
        Ok(())
    }
}

fn always_fail(_net: u64, _s: &UdpSocket) -> io::Result<()> {
    Err(io::Error::other("no socket"))
}

/// Only the first socket of a first link falls back to unbound; later
/// ones (rebinds) report the failure, and an unbound failure is never
/// hidden.
#[test]
fn first_link_setup_falls_back_to_unbound_once() {
    let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
    let b: NetBinding = Arc::new(AtomicU64::new(42));
    let setup = first_link_setup(Arc::clone(&b), fail_on_42, count_warning);
    setup(&sock).expect("first socket: unbound instead of an error");
    assert_eq!(b.load(Ordering::SeqCst), 0);
    assert_eq!(FIRST_WARNINGS.load(Ordering::SeqCst), 1);
    b.store(42, Ordering::SeqCst);
    assert!(setup(&sock).is_err(), "a rebind fails as usual");
    assert_eq!(b.load(Ordering::SeqCst), 42);
    b.store(7, Ordering::SeqCst);
    setup(&sock).unwrap();

    let unbound = first_link_setup(Arc::new(AtomicU64::new(0)), always_fail, count_warning);
    assert!(unbound(&sock).is_err(), "nothing to fall back to");
    assert_eq!(FIRST_WARNINGS.load(Ordering::SeqCst), 1);
}

#[test]
fn unbound_handle_is_a_no_op() {
    let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
    bind_to_network(0, &sock).unwrap();
    // Off Android every handle is a no-op.
    bind_to_network(5, &sock).unwrap();
}

#[test]
fn link_stats_values_follow_the_field_order() {
    let a = LinkStats {
        link_id: 1,
        kind: LinkKind::Cellular,
        alive: true,
        primary: false,
        srtt_us: 41_000,
        rtt_samples: 3,
        last_rx_age_us: u64::MAX,
        data_sent: 10,
        video_sent: 9,
        retransmits: 2,
        nacked: 1,
        loss_permille: 12,
        video_share_permille: 250,
        received: 5,
        ingest_rtt_us: 40_000,
        ingest_loss_permyriad: 7,
        ingest_recv_kbps: 900,
        datagrams_sent: 30,
        bytes_sent: 30_000,
        send_errors: 4,
        rebinds: 6,
        rttvar_us: 3_000,
        inflight_packets: 12,
        inflight_bytes: 14_400,
        delivered_kbps: 2_500,
        ingest_age_us: u64::MAX,
        limit_percent: 10,
        limit_state: sender::LimitState::Capped,
        probes_sent: 21,
        keepalives_sent: 22,
        audio_copies: 23,
        fec_repairs: 24,
        send_syscalls: 25,
        rx_wakes: 26,
        rx_datagrams: 27,
    };
    let b = LinkStats {
        link_id: 0,
        kind: LinkKind::Wifi,
        primary: true,
        ..a
    };
    let v = link_stats_values(&[a, b]);
    assert_eq!(v.len(), 2 * LINK_STATS_LEN);
    let at = |n: &str| LINK_STATS_FIELDS.iter().position(|&x| x == n).unwrap();
    assert_eq!(v[at("link_id")], 1);
    assert_eq!(v[at("kind")], 2);
    assert_eq!(v[at("alive")], 1);
    assert_eq!(v[at("primary")], 0);
    assert_eq!(v[at("srtt_us")], 41_000);
    assert_eq!(v[at("last_rx_age_us")], jlong::MAX, "saturates");
    assert_eq!(v[at("video_share_permille")], 250);
    assert_eq!(v[at("rebinds")], 6);
    assert_eq!(v[at("rttvar_us")], 3_000);
    assert_eq!(v[at("inflight_packets")], 12);
    assert_eq!(v[at("inflight_bytes")], 14_400);
    assert_eq!(v[at("delivered_kbps")], 2_500);
    assert_eq!(v[at("ingest_age_us")], jlong::MAX, "saturates");
    assert_eq!(v[at("limit_percent")], 10);
    assert_eq!(v[at("limit_state")], 3);
    for (i, n) in LINK_STATS_FIELDS[28..].iter().enumerate() {
        assert_eq!(v[at(n)], 21 + i as jlong, "{n}");
    }
    assert_eq!(v[LINK_STATS_LEN + at("link_id")], 0);
    assert_eq!(v[LINK_STATS_LEN + at("kind")], 1);
    assert_eq!(v[LINK_STATS_LEN + at("primary")], 1);
    assert!(link_stats_values(&[]).is_empty());
}
