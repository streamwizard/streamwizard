use super::*;

const NODE: IpAddr = IpAddr::V4(std::net::Ipv4Addr::new(192, 0, 2, 1));
const OTHER: IpAddr = IpAddr::V4(std::net::Ipv4Addr::new(192, 0, 2, 2));

/// Uses up `ip`'s budget with keys of its own.
fn use_up(b: &mut KeyBudget, ip: IpAddr, now: Instant) {
    for i in 0..REFUSED_LIMIT.burst {
        b.looked_up(ip, &format!("new-{i}"), true, now);
    }
}

#[test]
fn a_key_costs_its_source_once() {
    let now = Instant::now();
    let mut b = KeyBudget::new(now);
    for _ in 0..10 * REFUSED_LIMIT.burst {
        assert!(b.allows(NODE, "dead", now));
        b.looked_up(NODE, "dead", true, now);
    }
    assert!(b.allows(NODE, "another", now));
    use_up(&mut b, NODE, now);
    assert!(!b.allows(NODE, "another", now), "new keys wait");
    assert!(b.allows(NODE, "dead", now), "used before");
    assert!(b.allows(OTHER, "another", now), "its own budget");
    assert!(b.allows(OTHER, "dead", now));
}

#[test]
fn a_right_key_is_free_and_stays_usable() {
    let now = Instant::now();
    let mut b = KeyBudget::new(now);
    b.looked_up(NODE, "live", false, now);
    use_up(&mut b, NODE, now);
    assert!(b.allows(NODE, "live", now));
    let mut last = b;
    use_up(&mut last, NODE, now + KNOWN_FOR);
    assert!(
        !last.allows(NODE, "live", now + KNOWN_FOR),
        "forgotten after {KNOWN_FOR:?}"
    );
}

#[test]
fn the_remembered_keys_are_bounded() {
    let now = Instant::now();
    let mut b = KeyBudget::new(now);
    for i in 0..MAX_KNOWN + 100 {
        b.looked_up(NODE, &format!("k{i}"), false, now);
    }
    assert_eq!(b.known.len(), MAX_KNOWN);
    // Old ones make room.
    b.looked_up(NODE, "late", false, now + KNOWN_FOR);
    assert_eq!(b.known.len(), 1);
}
