//! Stateless REG1 (design §4.7 rule 3): many senders, forged, expired and
//! old-key cookies.

use super::*;
use crate::packet::HALF_ID_LEN;
use std::net::Ipv4Addr;

fn ngp(r: &mut Registry, now: Instant, from: SocketAddr, id: &GroupId) {
    assert_eq!(reply_bytes(&r.on_datagram(now, from, &reg2(id))), NGP);
}

#[test]
fn reg1_from_many_sources_keeps_no_state() {
    let mut r = reg();
    for i in 0..10_000u32 {
        let [_, b, c, d] = i.to_be_bytes();
        let from = SocketAddr::from(([10, b, c, d.max(1)], 1024 + (i % 50_000) as u16));
        let o = r.on_datagram(t(u64::from(i / 10)), from, &reg1(&sender_id(i as u8)));
        assert_eq!(reply_bytes(&o).len(), REG_LEN);
    }
    assert!(r.groups.is_empty() && r.ids.is_empty() && r.addrs.is_empty());
    assert!(r.create_full_at.is_empty());
    // A real sender still registers.
    let (g, full) = create(&mut r, t(1000), addr(200, 1), 1);
    join(&mut r, t(1000), addr(201, 1), &full);
    assert_eq!(r.links(g).len(), 2);
}

#[test]
fn modified_cookie_gets_ngp() {
    let mut r = reg();
    let from = addr(1, 1);
    let full = cookie(&mut r, t(0), from, 1);
    // Sender half, address, port, time step, nonce, tag.
    for at in [0, 127, 128, 143, 144, 146, 149, 150, 200, 223, 224, 255] {
        let mut bad = full.clone();
        bad.0[at] ^= 1;
        ngp(&mut r, t(1), from, &bad);
    }
    assert_eq!(r.group_count(), 0);
    join(&mut r, t(1), from, &full);

    // The tag covers the time step: a cookie of step 1 made one step
    // older still passes the timing check, so only the tag rejects it.
    let from = addr(2, 1);
    let full = cookie(&mut r, t(15_000), from, 2);
    let mut older = full.clone();
    older.0[HALF_ID_LEN + 21] -= 1;
    ngp(&mut r, t(15_000), from, &older);
    join(&mut r, t(15_000), from, &full);
}

#[test]
fn cookie_of_another_key_gets_ngp() {
    let mut other = reg_with(Config::default());
    let mut r = Registry::new(Config::default(), |b: &mut [u8]| b.fill(0x5A));
    let full = cookie(&mut other, t(0), addr(1, 1), 1);
    ngp(&mut r, t(0), addr(1, 1), &full);
    // A made-up id with a zero tag is no cookie either.
    ngp(&mut r, t(0), addr(1, 1), &sender_id(0));
}

#[test]
fn cookie_expires_after_three_steps() {
    let mut r = reg();
    let a = cookie(&mut r, t(0), addr(1, 1), 1);
    let b = cookie(&mut r, t(0), addr(2, 1), 2);
    join(&mut r, t(29_999), addr(1, 1), &a);
    ngp(&mut r, t(30_000), addr(2, 1), &b);
}

#[test]
fn key_rotation_keeps_one_old_key() {
    let mut r = reg();
    let a = cookie(&mut r, t(0), addr(1, 1), 1);
    let b = cookie(&mut r, t(0), addr(2, 1), 2);
    r.cookies.rotate(&mut r.random, 0);
    join(&mut r, t(0), addr(1, 1), &a);
    r.cookies.rotate(&mut r.random, 0);
    ngp(&mut r, t(0), addr(2, 1), &b);
}

#[test]
fn key_rotates_every_10_minutes() {
    let mut r = reg();
    cookie(&mut r, t(0), addr(9, 1), 9); // starts the time steps
    let a = cookie(&mut r, t(599_999), addr(1, 1), 1);
    let before = r.cookies.generation();
    join(&mut r, t(600_000), addr(1, 1), &a); // rotated, old key still good
    assert_eq!(r.cookies.generation(), before + 1);
}

#[test]
fn implausible_creator_gets_ngp() {
    let mut r = reg();
    for from in [
        SocketAddr::from(([224, 0, 0, 1], 5000)),
        SocketAddr::from(([255, 255, 255, 255], 5000)),
        SocketAddr::from(([0, 0, 0, 0], 5000)),
        addr(1, 0),
    ] {
        let full = cookie(&mut r, t(0), from, 1);
        ngp(&mut r, t(0), addr(1, 1), &full);
    }
}

#[test]
fn ipv6_creator_round_trips() {
    let mut r = reg();
    let v6 = SocketAddr::from(([0x2001, 0xdb8, 1, 2, 3, 4, 5, 6], 4321));
    let full = cookie(&mut r, t(0), v6, 1);
    assert_eq!(full.0[HALF_ID_LEN..HALF_ID_LEN + 2], [0x20, 0x01]);
    join(&mut r, t(0), addr(1, 1), &full);
    let (g, _) = r.link_of(addr(1, 1)).unwrap();
    assert_eq!(r.creator(g), Some(v6));
}

/// A dual-stack listener sees IPv4 senders as v4-mapped: the creator
/// (canonical, from the cookie) still matches their next REG1.
#[test]
fn v4_mapped_creator_is_known() {
    let mut r = reg();
    let mapped = SocketAddr::from((Ipv4Addr::new(10, 0, 0, 1).to_ipv6_mapped(), 1));
    let full = cookie(&mut r, t(0), mapped, 1);
    join(&mut r, t(0), addr(5, 5), &full); // the creator is no link
    let (g, _) = r.link_of(addr(5, 5)).unwrap();
    assert_eq!(r.creator(g), Some(addr(1, 1)));
    let out = r.on_datagram(t(1), mapped, &reg1(&sender_id(2)));
    assert_eq!(reply_bytes(&out), ERR);
}
