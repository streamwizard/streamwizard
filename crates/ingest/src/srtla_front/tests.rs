use super::state::handshake_isn;
use super::*;

#[test]
fn handshake_isn_is_cif_offset_8() {
    let mut p = [0u8; 64];
    p[0] = 0x80; // control, type 0: handshake
    p[24..28].copy_from_slice(&0xF234_5678u32.to_be_bytes());
    assert_eq!(
        handshake_isn(&p),
        Some(0x7234_5678),
        "31-bit sequence number"
    );
    assert_eq!(handshake_isn(&p[..27]), None, "too short");
}

/// Claim and release without a real sender (the registry is fed directly,
/// the internal listener is a plain UDP socket): the creator address, the
/// pending rate cap and when it lifts, what a session's end does to its
/// group (§4.3), and no new group after stop.
#[tokio::test]
async fn claim_and_release() {
    use srtla::packet::{GroupId, ID_LEN, Message};
    use srtla::registry::Outcome;

    let stats = Arc::new(ServerStats::default());
    let any: SocketAddr = "127.0.0.1:0".parse().unwrap();
    let settings = SrtInputSettings::default();
    let front = SrtlaFront::bind(any, &settings, stats.clone(), &Handle::current()).unwrap();
    let listener = std::net::UdpSocket::bind(any).unwrap();
    let mut st = lock(&front.state);
    st.set_target(listener.local_addr().unwrap());
    let creator: SocketAddr = "127.0.0.5:4000".parse().unwrap();
    let link: SocketAddr = "127.0.0.6:4001".parse().unwrap();
    let now = Instant::now();
    let reg1 = Message::Reg1(GroupId([7; ID_LEN])).encode();
    let Outcome::Reply { reply, .. } = st.registry.on_datagram(now, creator, &reg1) else {
        panic!("REG1 answered");
    };
    assert!(matches!(
        st.registry.on_datagram(now, link, reply.as_bytes()),
        Outcome::Reply { .. }
    ));
    let mut seq = 0u32;
    let mut send = |st: &mut State, n: u32| {
        for _ in 0..n {
            seq += 1;
            let mut data = [0u8; 100];
            data[..4].copy_from_slice(&seq.to_be_bytes());
            st.on_public(now, link, &data);
        }
    };
    let capped = || stats.snapshot().srtla_pending_capped;

    // Pending and unclaimed: 200 a second.
    send(&mut st, 250);
    assert_eq!(capped(), 50);
    let port = *st.ports.keys().next().expect("the group's local socket");
    let peer = SocketAddr::from(([127, 0, 0, 1], port));
    assert!(
        st.claim(now, SocketAddr::from(([127, 0, 0, 1], port ^ 1)))
            .is_none(),
        "no group's port"
    );
    assert!(
        st.claim(now, SocketAddr::from(([10, 0, 0, 1], port)))
            .is_none(),
        "not loopback"
    );
    let (g, addr, c1) = st.claim(now, peer).expect("the group");
    assert_eq!(addr, Some(creator), "REG1's address, not the link's");
    // Claimed: libsrt checked the handshake, the cap is lifted.
    send(&mut st, 300);
    assert_eq!(capped(), 50);
    assert!(st.authorize(g));
    assert_eq!(stats.snapshot().srtla_groups_pending, 0);

    // The session ends: pending again, capped again, links kept.
    st.release(now, g, c1, true);
    assert_eq!(st.registry.group_count(), 1);
    assert_eq!(st.registry.links(g).len(), 1);
    assert_eq!(stats.snapshot().srtla_groups_pending, 1);
    send(&mut st, 250);
    assert_eq!(capped(), 100);

    // A reconnect claims it again; a stale release changes nothing; this
    // session is never authorized (refused): the group goes.
    let (_, _, c2) = st.claim(now, peer).expect("still there");
    st.release(now, g, c1, false);
    assert_eq!(st.registry.group_count(), 1);
    st.release(now, g, c2, false);
    assert_eq!(st.registry.group_count(), 0);
    assert!(st.groups.is_empty() && st.ports.is_empty());
    assert!(!st.authorize(g), "gone: the session must close");
    assert_eq!(stats.snapshot().srtla_groups, 0);

    // Stopped: nothing is read any more.
    st.clear();
    let before = stats.snapshot().srtla_datagrams_in;
    assert!(!st.on_public(now, creator, &reg1));
    assert_eq!(stats.snapshot().srtla_datagrams_in, before);
    assert_eq!(st.registry.group_count(), 0);
}

/// A group of `creator` with one link, its local socket opened by one SRT
/// packet at `now`; returns the group's socket as the listener sees it.
fn open(st: &mut State, now: Instant, creator: SocketAddr, link: SocketAddr) -> SocketAddr {
    use srtla::packet::{GroupId, ID_LEN, Message};
    use srtla::registry::Outcome;

    let reg1 = Message::Reg1(GroupId([9; ID_LEN])).encode();
    let Outcome::Reply { reply, .. } = st.registry.on_datagram(now, creator, &reg1) else {
        panic!("REG1 answered");
    };
    st.registry.on_datagram(now, link, reply.as_bytes());
    st.on_public(now, link, &[0u8; 100]);
    let (g, _) = st.registry.link_of(link).expect("registered");
    let port = st.ports.iter().find(|(_, n)| **n == g).expect("socket").0;
    SocketAddr::from(([127, 0, 0, 1], *port))
}

/// A reconnect whose session is refused while the old one still streams
/// leaves the group authorized and uncapped; the old one's end makes it
/// pending. A claim gives a pending group a fresh pending window.
#[tokio::test]
async fn refused_reconnect_keeps_the_live_session() {
    let stats = Arc::new(ServerStats::default());
    let any: SocketAddr = "127.0.0.1:0".parse().unwrap();
    let front = SrtlaFront::bind(
        any,
        &SrtInputSettings::default(),
        stats.clone(),
        &Handle::current(),
    )
    .unwrap();
    let listener = std::net::UdpSocket::bind(any).unwrap();
    let mut st = lock(&front.state);
    st.set_target(listener.local_addr().unwrap());
    let link: SocketAddr = "127.0.0.6:4001".parse().unwrap();
    let t0 = Instant::now();
    let at = |ms| t0 + Duration::from_millis(ms);
    let peer = open(&mut st, t0, "127.0.0.5:4000".parse().unwrap(), link);
    let flood = |st: &mut State| {
        for _ in 0..250 {
            st.on_public(t0, link, &[0u8; 100]);
        }
        stats.snapshot().srtla_pending_capped
    };

    // Claimed at 3.5 s: the authorize gets 5 s from then, not from 0.
    let (g, _, c1) = st.claim(at(3500), peer).expect("the group");
    assert!(
        st.registry.poll(at(8499)).is_empty(),
        "pending clock restarted"
    );
    assert!(st.authorize(g));
    let (_, _, c2) = st.claim(at(9000), peer).expect("still there");
    st.release(at(9000), g, c2, false);
    assert_eq!(stats.snapshot().srtla_groups_pending, 0, "still authorized");
    assert_eq!(flood(&mut st), 0, "not capped");
    assert!(st.registry.poll(at(9000)).is_empty());

    st.release(at(9000), g, c1, true);
    assert_eq!(stats.snapshot().srtla_groups_pending, 1, "pending");
    assert_eq!(flood(&mut st), 50, "capped again");
    assert_eq!(st.registry.group_count(), 1, "kept for a reconnect");
}
