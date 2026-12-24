use super::*;
use std::net::Ipv4Addr;

use crate::packet::{GroupId, ID_LEN, REG_LEN};

const NGP: [u8; 2] = [0x92, 0x11];
const ERR: [u8; 2] = [0x92, 0x10];
const REG3: [u8; 2] = [0x92, 0x02];

fn t(ms: u64) -> Instant {
    thread_local!(static T0: Instant = Instant::now());
    T0.with(|t0| *t0 + Duration::from_millis(ms))
}

fn addr(host: u8, port: u16) -> SocketAddr {
    SocketAddr::from(([10, 0, 0, host], port))
}

/// Random source for tests: each call fills with the next byte value.
fn reg() -> Registry {
    reg_with(Config::default())
}

fn reg_with(config: Config) -> Registry {
    let mut n = 0u8;
    Registry::new(config, move |b: &mut [u8]| {
        n = n.wrapping_add(1);
        b.fill(0xA0 | (n & 0x0F));
    })
}

fn reg1(id: &GroupId) -> Vec<u8> {
    Message::Reg1(id.clone()).encode()
}

fn reg2(id: &GroupId) -> Vec<u8> {
    Message::Reg2(id.clone()).encode()
}

fn sender_id(b: u8) -> GroupId {
    GroupId([b; ID_LEN])
}

fn data(seq: u32) -> Vec<u8> {
    let mut v = seq.to_be_bytes().to_vec();
    v.extend([0; 28]);
    v
}

fn reply_bytes(o: &Outcome) -> &[u8] {
    match o {
        Outcome::Reply { reply, .. } => reply.as_bytes(),
        other => panic!("expected a reply, got {other:?}"),
    }
}

/// REG1 from `from`; returns the full id (no group yet).
fn cookie(r: &mut Registry, now: Instant, from: SocketAddr, b: u8) -> GroupId {
    let o = r.on_datagram(now, from, &reg1(&sender_id(b)));
    match Message::parse(reply_bytes(&o)) {
        Some(Message::Reg2(full)) => full,
        _ => panic!("no REG2: {o:?}"),
    }
}

/// REG1 and REG2 from `from`: the group, with `from` as its first link.
fn create(r: &mut Registry, now: Instant, from: SocketAddr, b: u8) -> (GroupNum, GroupId) {
    let full = cookie(r, now, from, b);
    join(r, now, from, &full);
    let (g, _) = r.link_of(from).unwrap();
    assert_eq!(r.creator(g), Some(from));
    (g, full)
}

/// REG1 and REG2 from `from`: REG_ERR, no group made.
fn refused(r: &mut Registry, now: Instant, from: SocketAddr, b: u8) {
    let full = cookie(r, now, from, b);
    let groups = r.group_count();
    assert_eq!(reply_bytes(&r.on_datagram(now, from, &reg2(&full))), ERR);
    assert_eq!(r.group_count(), groups);
}

/// REG2 that adds `from` as a link (making the group if it is new).
fn join(r: &mut Registry, now: Instant, from: SocketAddr, id: &GroupId) -> LinkId {
    match r.on_datagram(now, from, &reg2(id)) {
        Outcome::Reply {
            reply,
            event: Some(Event::LinkAdded { link, .. } | Event::GroupCreated { link, .. }),
        } => {
            assert_eq!(reply.as_bytes(), REG3);
            link
        }
        o => panic!("not added: {o:?}"),
    }
}

#[test]
fn b1_flow_probe_reg1_reg2_reg3() {
    let mut r = reg();
    let (a, b) = (addr(1, 5000), addr(2, 5000));
    // 1. Probe REG2 with a fresh id on both links: REG_NGP.
    let probe = reg2(&sender_id(7));
    assert_eq!(reply_bytes(&r.on_datagram(t(0), a, &probe)), NGP);
    assert_eq!(reply_bytes(&r.on_datagram(t(0), b, &probe)), NGP);
    // 2./3. REG1 with the same bytes: REG2 with our second half.
    let out = r.on_datagram(t(1), a, &reg1(&sender_id(7)));
    let bytes = reply_bytes(&out);
    assert_eq!(bytes.len(), REG_LEN);
    assert_eq!(bytes[..2], [0x92, 0x01]);
    assert_eq!(bytes[2..130], [7; 128]);
    // Our half is a cookie: creator address, port, time step, nonce, tag.
    assert_eq!(
        bytes[130..146],
        Ipv4Addr::new(10, 0, 0, 1).to_ipv6_mapped().octets()
    );
    assert_eq!(bytes[146..148], 5000u16.to_be_bytes());
    assert_eq!(bytes[148..152], [0; 4]);
    assert_eq!(r.group_count(), 0, "REG1 keeps no state");
    let Some(Message::Reg2(full)) = Message::parse(bytes) else {
        panic!()
    };
    // 4./5. REG2 with the full id on every link: REG3.
    let la = join(&mut r, t(2), a, &full);
    let lb = join(&mut r, t(2), b, &full);
    assert_ne!(la, lb);
    let g = r.link_of(a).unwrap().0;
    assert_eq!(r.link_of(b), Some((g, lb)));
    assert_eq!(r.links(g).len(), 2);
    // REG2 again on a registered link: REG3 again, no event.
    let again = r.on_datagram(t(3), a, &reg2(&full));
    assert_eq!(again, reply(REG3.to_vec(), None));
    assert_eq!(r.links(g)[0].packets, 2);
}

#[test]
fn reg2_from_second_address_before_creator() {
    let mut r = reg();
    let full = cookie(&mut r, t(0), addr(1, 1), 1);
    let first = r.on_datagram(t(1), addr(2, 2), &reg2(&full));
    assert!(matches!(
        first,
        Outcome::Reply {
            event: Some(Event::GroupCreated { .. }),
            ..
        }
    ));
    join(&mut r, t(2), addr(1, 1), &full);
    let (g, _) = r.link_of(addr(2, 2)).unwrap();
    assert_eq!(r.links(g).len(), 2);
    assert_eq!(r.creator(g), Some(addr(1, 1)));
}

#[test]
fn eight_links_then_reg_err() {
    let mut r = reg();
    let full = cookie(&mut r, t(0), addr(1, 1), 1);
    for port in 0..8 {
        join(&mut r, t(1), addr(1, 100 + port), &full);
    }
    let (g, _) = r.link_of(addr(1, 100)).unwrap();
    assert_eq!(r.links(g).len(), 8);
    let ninth = addr(1, 200);
    assert_eq!(reply_bytes(&r.on_datagram(t(2), ninth, &reg2(&full))), ERR);
    assert_eq!(r.link_of(ninth), None);
}

#[test]
fn stale_link_is_replaced_at_cap() {
    let mut r = reg();
    let full = cookie(&mut r, t(0), addr(1, 1), 1);
    for port in 0..8 {
        join(&mut r, t(0), addr(1, 100 + port), &full);
    }
    let (g, _) = r.link_of(addr(1, 100)).unwrap();
    // All but port 103 keep talking.
    for port in (0..8).filter(|p| *p != 3) {
        r.on_datagram(t(2000), addr(1, 100 + port), &data(1));
    }
    let new = addr(1, 300);
    assert_eq!(reply_bytes(&r.on_datagram(t(2499), new, &reg2(&full))), ERR);
    match r.on_datagram(t(2500), new, &reg2(&full)) {
        Outcome::Reply {
            event:
                Some(Event::LinkAdded {
                    replaced: Some(old),
                    ..
                }),
            ..
        } => {
            assert_eq!(old.addr, addr(1, 103));
        }
        o => panic!("{o:?}"),
    }
    assert_eq!(r.link_of(addr(1, 103)), None);
    assert_eq!(r.links(g).len(), 8);
}

#[test]
fn reg1_from_creator_or_link_is_reg_err() {
    let mut r = reg();
    let full = cookie(&mut r, t(0), addr(1, 1), 1);
    join(&mut r, t(0), addr(5, 5), &full); // the creator is no link
    assert_eq!(
        reply_bytes(&r.on_datagram(t(1), addr(1, 1), &reg1(&sender_id(2)))),
        ERR
    );
    join(&mut r, t(1), addr(2, 2), &full);
    assert_eq!(
        reply_bytes(&r.on_datagram(t(1), addr(2, 2), &reg1(&sender_id(3)))),
        ERR
    );
}

#[test]
fn reg2_for_other_group_from_a_link_is_reg_err() {
    let mut r = reg();
    let (_, x) = create(&mut r, t(0), addr(1, 1), 1);
    let (_, y) = create(&mut r, t(0), addr(2, 1), 2);
    join(&mut r, t(1), addr(3, 3), &x);
    assert_eq!(
        reply_bytes(&r.on_datagram(t(1), addr(3, 3), &reg2(&y))),
        ERR
    );
    // Nor can a link make a new group.
    let z = cookie(&mut r, t(1), addr(4, 1), 3);
    assert_eq!(
        reply_bytes(&r.on_datagram(t(1), addr(3, 3), &reg2(&z))),
        ERR
    );
    assert_eq!(r.group_count(), 2);
}

#[test]
fn keepalive_echo_byte_for_byte() {
    let mut r = reg();
    create(&mut r, t(0), addr(1, 1), 1);
    for len in [2usize, 10, 102] {
        let mut k = vec![0x90, 0x00];
        k.extend((0..len - 2).map(|i| i as u8));
        assert_eq!(reply_bytes(&r.on_datagram(t(1), addr(1, 1), &k)), k);
        // Unknown address: no answer.
        let o = r.on_datagram(t(1), addr(9, 9), &k);
        assert_eq!(o, Outcome::Drop(DropReason::UnknownAddress));
    }
}

#[test]
fn data_forwarded_and_counted_unknown_dropped() {
    let mut r = reg();
    let (g, _) = create(&mut r, t(0), addr(1, 1), 1);
    let l = r.link_of(addr(1, 1)).unwrap().1;
    let p = data(42);
    assert_eq!(
        r.on_datagram(t(5), addr(1, 1), &p),
        Outcome::Forward { group: g, link: l }
    );
    let mut ctrl = [0u8; 16];
    ctrl[0] = 0x80;
    assert_eq!(
        r.on_datagram(t(6), addr(1, 1), &ctrl),
        Outcome::Forward { group: g, link: l }
    );
    let link = &r.links(g)[0];
    assert_eq!(
        (link.packets, link.bytes),
        (3, (REG_LEN + p.len() + 16) as u64)
    );
    assert_eq!(link.last_seen, t(6));
    assert_eq!(
        r.on_datagram(t(6), addr(1, 2), &p),
        Outcome::Drop(DropReason::UnknownAddress)
    );
    assert_eq!(
        r.on_datagram(t(6), addr(9, 9), &ctrl),
        Outcome::Drop(DropReason::UnknownAddress)
    );
}

#[test]
fn bad_lengths_and_sender_only_types_get_no_answer() {
    let mut r = reg();
    let (_, full) = create(&mut r, t(0), addr(1, 1), 1);
    let bad = [
        &reg1(&full)[..257],
        &reg2(&full)[..257],
        &[0x92, 0x00, 0][..],
        &[0x92, 0x01][..],
    ];
    for b in bad {
        assert_eq!(
            r.on_datagram(t(1), addr(1, 1), b),
            Outcome::Drop(DropReason::Malformed)
        );
    }
    let mut long = reg2(&full);
    long.push(0);
    assert_eq!(
        r.on_datagram(t(1), addr(1, 1), &long),
        Outcome::Drop(DropReason::Malformed)
    );
    let ack = crate::packet::encode_ack(&[1; 10]);
    for b in [&ack[..], &[0x92, 0x02][..], &[0x92, 0x11][..]] {
        assert_eq!(
            r.on_datagram(t(1), addr(1, 1), b),
            Outcome::Drop(DropReason::Unexpected)
        );
    }
}

#[test]
fn link_removed_after_10_s_silence() {
    let mut r = reg();
    let (g, full) = create(&mut r, t(0), addr(1, 1), 1);
    r.authorize(g);
    let a = r.link_of(addr(1, 1)).unwrap().1;
    join(&mut r, t(0), addr(1, 2), &full);
    r.on_datagram(t(5000), addr(1, 2), &data(1));
    assert!(r.poll(t(9999)).is_empty());
    let removed = r.poll(t(10_000));
    assert_eq!(removed.len(), 1);
    assert!(matches!(&removed[0], Removed::Link { group, link } if *group == g && link.id == a));
    assert_eq!(
        r.on_datagram(t(10_001), addr(1, 1), &data(2)),
        Outcome::Drop(DropReason::UnknownAddress)
    );
    // The sender registers the link again (B5): a new link id.
    let again = join(&mut r, t(10_002), addr(1, 1), &full);
    assert_ne!(again, a);
}

#[test]
fn b7_address_change() {
    let mut r = reg();
    let (g, full) = create(&mut r, t(0), addr(1, 1), 1);
    r.authorize(g);
    let old = r.link_of(addr(1, 1)).unwrap().1;
    let other = join(&mut r, t(0), addr(2, 1), &full);
    // NAT rebind: same host, new port. Its data is dropped without answer.
    let moved = addr(1, 2);
    assert_eq!(
        r.on_datagram(t(100), moved, &data(1)),
        Outcome::Drop(DropReason::UnknownAddress)
    );
    // ~5 s later the sender registers again from the new address.
    let new = join(&mut r, t(5000), moved, &full);
    assert_eq!(
        r.on_datagram(t(5001), moved, &data(2)),
        Outcome::Forward {
            group: g,
            link: new
        }
    );
    r.on_datagram(t(9000), addr(2, 1), &data(3));
    let removed = r.poll(t(10_000));
    assert!(matches!(&removed[..], [Removed::Link { link, .. }] if link.id == old));
    let ids: Vec<_> = r.links(g).iter().map(|l| l.id).collect();
    assert_eq!(ids, [other, new]);
}

#[test]
fn group_timeouts() {
    let mut r = reg();
    // Never authorized: gone 5 s after its first SRT packet, links and all.
    let (p, pid) = create(&mut r, t(0), addr(1, 1), 1);
    // Authorized: stays while a link talks, goes after 10 s of silence.
    let (a, _) = create(&mut r, t(0), addr(2, 1), 2);
    assert!(r.authorize(a));
    r.on_datagram(t(4000), addr(1, 1), &data(1));
    r.on_datagram(t(8000), addr(1, 1), &data(2));
    assert!(r.poll(t(8999)).is_empty());
    let out = r.poll(t(9000));
    assert!(
        matches!(out.last(), Some(Removed::Group { group, reason: GroupEnd::PendingTimeout }) if *group == p)
    );
    assert_eq!(out.len(), 2);
    assert_eq!(r.link_of(addr(1, 1)), None);
    let out = r.poll(t(10_000));
    assert!(
        matches!(out.last(), Some(Removed::Group { group, reason: GroupEnd::Idle }) if *group == a)
    );
    assert_eq!(r.group_count(), 0);
    assert!(!r.authorize(a));
    // The id is forgotten and its cookie expired: REG2 gets REG_NGP.
    assert_eq!(
        reply_bytes(&r.on_datagram(t(30_000), addr(1, 1), &reg2(&pid))),
        NGP
    );
}

/// After its session ends the group is pending again (§4.3): the pending
/// clock restarts then, the links stay, the creator is still known.
#[test]
fn deauthorize_restarts_the_pending_clock() {
    let mut r = reg();
    let full = cookie(&mut r, t(0), addr(1, 1), 1);
    join(&mut r, t(0), addr(2, 1), &full);
    let (g, _) = r.link_of(addr(2, 1)).unwrap();
    assert_eq!(
        r.creator(g),
        Some(addr(1, 1)),
        "REG1's address, not the link's"
    );
    r.on_datagram(t(0), addr(2, 1), &data(1));
    assert!(r.authorize(g));
    r.on_datagram(t(9000), addr(2, 1), &data(2));
    assert!(r.deauthorize(g, t(9000)));
    r.on_datagram(t(13_000), addr(2, 1), &data(3));
    assert!(
        r.poll(t(13_999)).is_empty(),
        "5 s from the deauthorize, not the first packet"
    );
    let out = r.poll(t(14_000));
    assert!(
        matches!(out.last(), Some(Removed::Group { group, reason: GroupEnd::PendingTimeout }) if *group == g)
    );
    assert!(!r.deauthorize(g, t(14_000)));
    assert_eq!(r.creator(g), None);
}

/// A reconnect claims the pending group late in its window: its authorize
/// gets a full window; an authorized group's clock is left alone.
#[test]
fn restart_pending_gives_a_reconnect_a_full_window() {
    let mut r = reg();
    let (g, _) = create(&mut r, t(0), addr(1, 1), 1);
    r.on_datagram(t(0), addr(1, 1), &data(1));
    r.restart_pending(g, t(3500));
    r.on_datagram(t(8000), addr(1, 1), &data(2));
    assert!(r.poll(t(8499)).is_empty(), "5 s from the restart");
    assert_eq!(r.poll(t(8500)).len(), 2, "link and group");

    let (a, _) = create(&mut r, t(9000), addr(2, 1), 2);
    r.on_datagram(t(9000), addr(2, 1), &data(1));
    assert!(r.authorize(a));
    r.restart_pending(a, t(12_000));
    assert_eq!(r.groups[&a].first_srt, Some(t(9000)));
}

#[test]
fn remove_group_on_refused_authorize() {
    let mut r = reg();
    let (g, _) = create(&mut r, t(0), addr(1, 1), 1);
    let out = r.remove_group(g);
    assert!(matches!(
        &out[..],
        [
            Removed::Link { .. },
            Removed::Group {
                reason: GroupEnd::Closed,
                ..
            }
        ]
    ));
    assert!(r.links(g).is_empty());
    assert!(r.remove_group(g).is_empty());
    assert_eq!(
        r.on_datagram(t(1), addr(1, 1), &data(1)),
        Outcome::Drop(DropReason::UnknownAddress)
    );
}

#[test]
fn group_cap() {
    let mut r = reg_with(Config {
        max_groups: 2,
        ..Config::default()
    });
    for host in [1, 2] {
        create(&mut r, t(0), addr(host, 1), host);
        r.on_datagram(t(0), addr(host, 1), &data(1));
    }
    refused(&mut r, t(0), addr(3, 1), 3);
}

#[test]
fn pending_cap_per_source() {
    let mut r = reg();
    create(&mut r, t(0), addr(1, 1), 1);
    let (g2, _) = create(&mut r, t(0), addr(1, 2), 2);
    refused(&mut r, t(0), addr(1, 3), 3);
    create(&mut r, t(0), addr(2, 1), 4); // other source is fine
    r.authorize(g2); // authorized groups do not count
    create(&mut r, t(0), addr(1, 3), 3);
}

#[test]
fn pending_cap_counts_ipv6_per_56() {
    let mut r = reg();
    // Two /64s of one /56 count as one source.
    let v6 = |net: u16, port| SocketAddr::from(([0x2001, 0xdb8, 0, net, 0, 0, 0, 1], port));
    create(&mut r, t(0), v6(0x0001, 1), 1);
    create(&mut r, t(0), v6(0x00ff, 1), 2);
    refused(&mut r, t(0), v6(0x0002, 1), 3);
    create(&mut r, t(0), v6(0x0100, 1), 4); // next /56
}

#[test]
fn debug_hides_id_bytes() {
    let mut r = reg();
    let o = r.on_datagram(t(0), addr(1, 1), &reg1(&sender_id(0x5A)));
    let s = format!("{o:?}");
    assert!(s.contains("258 bytes") && !s.contains("90"), "{s}");
}

mod cookie;
mod limits;
mod props;
