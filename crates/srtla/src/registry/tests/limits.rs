//! Pending clock, caps on pending groups, creation bucket, fresh links.

use super::*;

const KEEPALIVE: [u8; 2] = [0x90, 0x00];

/// An SRT handshake (control type 0) as the sender's first SRT packet.
fn handshake() -> Vec<u8> {
    let mut v = vec![0x80, 0x00];
    v.extend([0; 46]);
    v
}

fn pending_end(out: &[Removed], g: GroupNum) -> bool {
    matches!(out.last(), Some(Removed::Group { group, reason: GroupEnd::PendingTimeout }) if *group == g)
}

#[test]
fn pending_clock_starts_at_first_srt_packet() {
    // Wire notes B9: a sender registered 6 s before its handshake.
    let mut r = reg();
    let (g, full) = create(&mut r, t(0), addr(1, 1), 1);
    let a = r.link_of(addr(1, 1)).unwrap().1;
    join(&mut r, t(0), addr(1, 2), &full);
    for s in 1..=7 {
        r.on_datagram(t(s * 1000), addr(1, 1), &KEEPALIVE);
        r.on_datagram(t(s * 1000), addr(1, 2), &KEEPALIVE);
        assert!(r.poll(t(s * 1000)).is_empty(), "removed at {s} s");
    }
    assert_eq!(
        r.on_datagram(t(7000), addr(1, 1), &handshake()),
        Outcome::Forward { group: g, link: a }
    );
    // Not authorized 5 s after the handshake: gone, keepalives or not.
    r.on_datagram(t(11_000), addr(1, 2), &KEEPALIVE);
    assert!(r.poll(t(11_999)).is_empty());
    assert!(pending_end(&r.poll(t(12_000)), g));
}

#[test]
fn silent_pending_group_goes_after_pending_timeout() {
    let mut r = reg();
    let (g1, _) = create(&mut r, t(0), addr(1, 1), 1); // silent after REG2
    let (g2, _) = create(&mut r, t(0), addr(2, 1), 2);
    r.on_datagram(t(1000), addr(2, 1), &KEEPALIVE);
    assert!(pending_end(&r.poll(t(5000)), g1));
    assert!(r.poll(t(5999)).is_empty());
    assert!(pending_end(&r.poll(t(6000)), g2));
}

#[test]
fn pending_without_srt_has_a_hard_cap() {
    let mut r = reg();
    let (g, _) = create(&mut r, t(0), addr(1, 1), 1);
    for s in 1..15 {
        r.on_datagram(t(s * 1000), addr(1, 1), &KEEPALIVE);
        assert!(r.poll(t(s * 1000)).is_empty());
    }
    assert!(pending_end(&r.poll(t(15_000)), g));
}

#[test]
fn pending_groups_have_their_own_cap() {
    let mut r = reg_with(Config {
        max_groups: 10,
        max_pending_groups: 2,
        ..Config::default()
    });
    let (g1, _) = create(&mut r, t(0), addr(1, 1), 1);
    create(&mut r, t(0), addr(2, 1), 2);
    // Both sent their handshake: no place is free.
    r.on_datagram(t(0), addr(1, 1), &handshake());
    r.on_datagram(t(0), addr(2, 1), &handshake());
    refused(&mut r, t(0), addr(3, 1), 3);
    r.authorize(g1);
    create(&mut r, t(0), addr(3, 1), 3);
}

/// The caps the ingest uses: 128 groups, 96 of them pending.
fn front_caps() -> Config {
    Config {
        max_groups: 128,
        max_pending_groups: 96,
        ..Config::default()
    }
}

#[test]
fn silent_senders_do_not_keep_a_new_one_out() {
    // 48 sources hold two groups each and only send keepalives.
    let mut r = reg_with(front_caps());
    for s in 0..10u64 {
        for host in 1..=48 {
            for port in [1, 2] {
                if s == 0 {
                    create(&mut r, t(0), addr(host, port), host);
                } else {
                    r.on_datagram(t(s * 1000), addr(host, port), &KEEPALIVE);
                }
            }
        }
        assert!(r.poll(t(s * 1000)).is_empty());
    }
    assert_eq!(r.group_count(), 96);
    let (oldest, _) = r.link_of(addr(1, 1)).unwrap();
    let full = cookie(&mut r, t(9000), addr(100, 1), 1);
    let Outcome::Reply { reply, event } = r.on_datagram(t(9000), addr(100, 1), &reg2(&full)) else {
        panic!("no reply");
    };
    assert_eq!(reply.as_bytes(), REG3);
    let Some(Event::GroupCreated {
        group, replaced, ..
    }) = event
    else {
        panic!("no group: {event:?}");
    };
    assert_eq!(replaced, Some(oldest));
    assert_eq!(r.group_count(), 96);
    assert_eq!(r.link_of(addr(1, 1)), None);
    // It keeps its place while the others register again and again: they
    // hold more, or are at their own cap.
    for host in 1..=48 {
        let full = cookie(&mut r, t(10_000), addr(host, 9), host);
        r.on_datagram(t(10_000), addr(host, 9), &reg2(&full));
    }
    assert_eq!(r.group_count(), 96);
    assert_eq!(r.link_of(addr(100, 1)).map(|(g, _)| g), Some(group));
}

#[test]
fn a_group_with_its_handshake_sent_is_never_replaced() {
    let mut r = reg_with(Config {
        max_pending_groups: 3,
        ..Config::default()
    });
    let (g1, _) = create(&mut r, t(0), addr(1, 1), 1);
    r.on_datagram(t(0), addr(1, 1), &handshake());
    create(&mut r, t(0), addr(2, 1), 2);
    create(&mut r, t(0), addr(3, 1), 3);
    create(&mut r, t(0), addr(4, 1), 4); // instead of the second
    assert_eq!(r.link_of(addr(1, 1)).map(|(g, _)| g), Some(g1));
    assert_eq!(r.link_of(addr(2, 1)), None);
    assert!(r.link_of(addr(3, 1)).is_some());
}

#[test]
fn the_group_cap_makes_room_too() {
    let mut r = reg_with(Config {
        max_groups: 2,
        max_pending_groups: 2,
        ..Config::default()
    });
    let (g1, _) = create(&mut r, t(0), addr(1, 1), 1);
    r.on_datagram(t(0), addr(1, 1), &handshake());
    r.authorize(g1);
    create(&mut r, t(0), addr(2, 1), 2);
    create(&mut r, t(0), addr(3, 1), 3);
    assert_eq!(r.group_count(), 2);
    assert!(r.link_of(addr(1, 1)).is_some(), "authorized");
    assert_eq!(r.link_of(addr(2, 1)), None);
}

#[test]
fn creation_bucket_per_source() {
    let mut r = reg_with(Config {
        max_pending_per_source: 100,
        ..Config::default()
    });
    for port in 1..=4 {
        create(&mut r, t(0), addr(1, port), port as u8);
    }
    refused(&mut r, t(999), addr(1, 5), 5);
    create(&mut r, t(0), addr(2, 1), 6); // other source: own bucket
    create(&mut r, t(1000), addr(1, 5), 5); // one token back per second
    refused(&mut r, t(1000), addr(1, 6), 7);
    // Full buckets are forgotten: the table stays bounded.
    r.poll(t(4999));
    assert_eq!(r.create_full_at.len(), 1);
    r.poll(t(5000));
    assert!(r.create_full_at.is_empty());
}

#[test]
fn links_freshest_first_and_fresh_links() {
    let mut r = reg();
    let (g, full) = create(&mut r, t(0), addr(1, 1), 1);
    let a = r.link_of(addr(1, 1)).unwrap().1;
    let b = join(&mut r, t(0), addr(1, 2), &full);
    let c = join(&mut r, t(0), addr(1, 3), &full);
    let ids = |l: &[Link]| l.iter().map(|l| l.id).collect::<Vec<_>>();
    assert_eq!(ids(r.links(g)), [c, b, a]);
    r.on_datagram(t(1000), addr(1, 1), &data(1));
    r.on_datagram(t(2000), addr(1, 2), &KEEPALIVE);
    assert_eq!(ids(r.links(g)), [b, a, c]);
    assert_eq!(ids(r.fresh_links(g, t(2499))), [b, a, c]);
    assert_eq!(ids(r.fresh_links(g, t(2500))), [b, a]);
    assert_eq!(ids(r.fresh_links(g, t(3500))), [b]);
    assert!(r.fresh_links(g, t(4500)).is_empty());
    assert!(r.fresh_links(GroupNum(99), t(0)).is_empty());
}
