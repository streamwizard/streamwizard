//! A link whose socket takes nothing (its send buffer is full).

use super::*;

const T0: u64 = 1_000_000;

/// Two alive links, 3 (20 ms) and 9 (30 ms), no pacing; and the time.
fn two_links() -> (Uplink, u64) {
    let server = SessionKeys::derive(&[7u8; 32], 0x1122_3344_5566_7788, Role::Server);
    let (sealer, mut opener) = (server.sealer, server.opener);
    let mut up = unpaced(StallConfig::default());
    up.add_link(9, LinkKind::Cellular).unwrap();
    let mut out = Vec::new();
    up.poll(T0, &mut out).unwrap();
    for o in &mut out {
        let (link, _, _, _, probe) = peek(&mut opener, o);
        let Some(p) = probe.filter(|p| p.probe_id & LINK_PROBE_BIT != 0) else {
            continue;
        };
        let rtt = if link == 3 { 20_000 } else { 30_000 };
        let reply = protocol::reliability::probe_reply(&p, 5).unwrap();
        let mut d = server_datagram(&sealer, 0x1122_3344_5566_7788, Body::Probe(reply));
        up.on_datagram_on(Some(link), &mut d, T0 + rtt).unwrap();
    }
    let now = T0 + 30_000;
    assert!(up.link_alive(3, now) && up.link_alive(9, now));
    (up, now)
}

fn queue(up: &mut Uplink, frame_type: FrameType, len: usize, now: u64) {
    up.queue_frame(0, frame_type, now, vec![1; len], now)
        .unwrap();
}

/// What the link refused goes on the other one at once, without a `NACK`,
/// and nothing more is routed to it until its socket takes datagrams again.
#[test]
fn a_blocked_links_data_goes_on_the_other_link() {
    let (mut up, now) = two_links();
    up.set_link_shares(&[(3, 100), (9, 1)]);
    queue(&mut up, FrameType::VideoKey, 5 * 1141, now);
    let first = drain_now(&mut up, now);
    assert_eq!(first.len(), 5);
    assert!(first.iter().all(|o| o.link_id == 3));
    for o in &first {
        up.on_refused(o, now);
    }
    assert!(up.link_blocked(3) && !up.link_blocked(9));
    assert_eq!(up.next_send_us(), Some(now), "the refused ones go now");
    let again = drain_now(&mut up, now);
    let seqs = |o: &[Outgoing]| o.iter().filter_map(|o| o.seq).collect::<Vec<_>>();
    assert_eq!(seqs(&again), seqs(&first));
    assert!(again.iter().all(|o| o.link_id == 9 && o.retransmit));
    // Not on the link: neither in flight nor delivered there.
    let mut ls = Vec::new();
    up.link_stats(now, &mut ls);
    assert_eq!(ls[0].inflight_packets, 0);
    assert!(ls[0].alive, "blocked is not dead");

    for ft in [
        FrameType::VideoDelta,
        FrameType::Audio,
        FrameType::VideoConfig,
    ] {
        queue(&mut up, ft, 100, now);
        let out = drain_now(&mut up, now);
        assert_eq!(out.iter().map(|o| o.link_id).collect::<Vec<_>>(), [9]);
    }
    up.link_writable(3);
    queue(&mut up, FrameType::VideoDelta, 100, now);
    assert_eq!(drain_now(&mut up, now)[0].link_id, 3, "used again");
}

/// With every usable link blocked the data waits, no timer spins, and the
/// frames come out in order once a link takes datagrams again.
#[test]
fn with_no_other_link_the_data_waits() {
    let mut up = unpaced(StallConfig::default());
    queue(&mut up, FrameType::VideoKey, 100, T0);
    let refused = drain_now(&mut up, T0);
    up.on_refused(&refused[0], T0);
    queue(&mut up, FrameType::VideoDelta, 100, T0);
    assert!(drain_now(&mut up, T0).is_empty());
    assert_eq!(up.next_send_us(), None);
    let mut control = Vec::new();
    up.poll(T0, &mut control).unwrap();
    assert!(
        up.next_timeout().is_none_or(|t| t > T0),
        "{:?}",
        up.next_timeout()
    );
    up.link_writable(3);
    let out = drain_now(&mut up, T0 + 10_000);
    let seqs: Vec<_> = out.iter().map(|o| o.seq.unwrap()).collect();
    assert_eq!(seqs, [0, 1]);
    // A frame that waits too long is dropped as behind any slow network.
    up.on_refused(&out[1], T0 + 10_000);
    queue(&mut up, FrameType::VideoDelta, 100, T0 + 10_000);
    assert!(drain_now(&mut up, T0 + 2_000_000).is_empty());
    assert_eq!(dropped(&mut up).len(), 1);
}

/// A blocked link that is the only alive one still holds the data: the dead
/// one would lose it.
#[test]
fn a_dead_link_does_not_replace_a_blocked_one() {
    let mut up = unpaced(StallConfig::default());
    up.add_link(9, LinkKind::Cellular).unwrap();
    // Link 9 never answered; 3 did.
    let server = SessionKeys::derive(&[7u8; 32], 0x1122_3344_5566_7788, Role::Server);
    let (sealer, mut opener) = (server.sealer, server.opener);
    let mut out = Vec::new();
    up.poll(T0, &mut out).unwrap();
    for o in &mut out {
        if let (3, _, _, _, Some(p)) = peek(&mut opener, o)
            && p.probe_id & LINK_PROBE_BIT != 0
        {
            let reply = protocol::reliability::probe_reply(&p, 5).unwrap();
            let mut d = server_datagram(&sealer, 0x1122_3344_5566_7788, Body::Probe(reply));
            up.on_datagram_on(Some(3), &mut d, T0 + 20_000).unwrap();
        }
    }
    let now = T0 + 20_000;
    queue(&mut up, FrameType::VideoKey, 100, now);
    let first = drain_now(&mut up, now);
    assert_eq!(first[0].link_id, 3);
    up.on_refused(&first[0], now);
    assert!(drain_now(&mut up, now).is_empty());
}
