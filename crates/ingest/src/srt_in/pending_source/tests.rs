use super::*;

fn ip(s: &str) -> IpAddr {
    s.parse().unwrap()
}

fn held(p: &PendingSources, src: &str) -> usize {
    lock(&p.state)
        .count
        .get(&source_key(ip(src)))
        .copied()
        .unwrap_or(0)
}

#[test]
fn fifth_from_one_source_is_rejected_while_another_source_gets_in() {
    let p = PendingSources::new(4);
    let now = Instant::now();
    for socket in 1..=4 {
        assert!(p.take(socket, ip("198.51.100.7"), now));
    }
    assert!(!p.take(5, ip("198.51.100.7"), now), "the fifth");
    assert!(p.take(6, ip("198.51.100.8"), now), "another source");
    // An IPv4-mapped IPv6 peer (a listener on `::`) is the same source.
    assert!(!p.take(7, ip("::ffff:198.51.100.7"), now));
    assert_eq!(held(&p, "198.51.100.7"), 4);
}

/// `connection` drops the slot when the authorize answers, whatever the
/// answer (ok, refused, error, the client's timeout), and when it returns
/// before the authorize.
#[test]
fn a_claimed_slot_comes_back_when_dropped() {
    let p = PendingSources::new(1);
    let now = Instant::now();
    assert!(p.take(1, ip("198.51.100.7"), now));
    let slot = p.claim(1).expect("taken in the handshake");
    assert!(p.claim(1).is_none(), "claimed once");
    assert!(!p.take(2, ip("198.51.100.7"), now), "still in flight");
    drop(slot);
    assert_eq!(held(&p, "198.51.100.7"), 0);
    assert!(lock(&p.state).count.is_empty(), "no zero entries");
    assert!(p.take(3, ip("198.51.100.7"), now), "free again");
}

/// libsrt dropped the socket after the filter (no accept): the slot comes
/// back after [`UNCLAIMED_TTL`].
#[test]
fn an_unclaimed_slot_comes_back_after_its_ttl() {
    let p = PendingSources::new(2);
    let t0 = Instant::now();
    assert!(p.take(1, ip("198.51.100.7"), t0));
    assert!(p.take(2, ip("198.51.100.7"), t0));
    let almost = t0 + UNCLAIMED_TTL - Duration::from_millis(1);
    assert!(!p.take(3, ip("198.51.100.7"), almost));
    assert!(p.take(4, ip("198.51.100.7"), t0 + UNCLAIMED_TTL));
    assert!(p.claim(1).is_none(), "pruned: nothing to give back twice");
    assert_eq!(held(&p, "198.51.100.7"), 1);
}

#[test]
fn ipv6_addresses_of_one_64_share_the_count() {
    let p = PendingSources::new(2);
    let now = Instant::now();
    assert!(p.take(1, ip("2001:db8:1:2::1"), now));
    assert!(p.take(2, ip("2001:db8:1:2:ffff::9"), now));
    assert!(!p.take(3, ip("2001:db8:1:2::3"), now), "same /64");
    assert!(p.take(4, ip("2001:db8:1:3::1"), now), "another /64");
}

#[test]
fn a_reused_socket_id_gives_the_old_slot_back() {
    let p = PendingSources::new(4);
    let now = Instant::now();
    assert!(p.take(1, ip("198.51.100.7"), now));
    assert!(p.take(1, ip("198.51.100.8"), now));
    assert_eq!(held(&p, "198.51.100.7"), 0);
    assert_eq!(held(&p, "198.51.100.8"), 1);
}

#[test]
fn unclaimed_slots_are_capped() {
    let p = PendingSources::new(1);
    let now = Instant::now();
    for i in 0..=MAX_UNCLAIMED as u32 {
        let src = IpAddr::V4(std::net::Ipv4Addr::from(0x0a00_0000 + i));
        assert!(p.take(i as i32, src, now + Duration::from_micros(i.into())));
    }
    let s = lock(&p.state);
    assert_eq!(s.unclaimed.len(), MAX_UNCLAIMED);
    assert_eq!(s.count.len(), MAX_UNCLAIMED, "the oldest came back");
    assert!(!s.unclaimed.contains_key(&0));
}
