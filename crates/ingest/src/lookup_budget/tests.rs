use super::*;
use std::net::Ipv4Addr;
use std::time::Duration;

fn ip(n: u8) -> IpAddr {
    IpAddr::V4(Ipv4Addr::new(192, 0, 2, n))
}

/// The default limits with a node bucket that never binds, so a test
/// sees the per-source limits alone.
fn per_source_only() -> LookupLimits {
    LookupLimits {
        node: RateLimit {
            burst: 1_000_000,
            per_second: 1_000_000.0,
        },
        ..LookupLimits::default()
    }
}

/// `n` lookups from `ip` started at `now` and finished as misses.
fn misses(l: &mut LookupLimiter, ip: IpAddr, n: usize, now: Instant) {
    for _ in 0..n {
        let t = l.try_start(ip, now).expect("within budget");
        l.finish(t, Cost::Miss, now);
    }
}

#[test]
fn defaults_are_the_reasoned_values() {
    let l = LookupLimits::default();
    assert_eq!(l.per_source_in_flight, 4);
    assert_eq!(l.misses.burst, 10);
    assert!((l.misses.per_second * 30.0 - 1.0).abs() < 1e-12);
    assert_eq!((l.node.burst, l.node.per_second), (32, 10.0));
    assert!(l.is_valid());
    let mut bad = l;
    bad.misses.per_second = 0.0;
    assert!(!bad.is_valid());
    bad = l;
    bad.per_source_in_flight = 0;
    assert!(!bad.is_valid());
    bad = l;
    bad.node.burst = 0;
    assert!(!bad.is_valid());
}

#[test]
fn at_most_four_in_flight_per_source() {
    let t0 = Instant::now();
    let mut l = LookupLimiter::new(per_source_only(), 16, t0);
    let tickets: Vec<_> = (0..4).map(|_| l.try_start(ip(1), t0).unwrap()).collect();
    assert_eq!(l.try_start(ip(1), t0), Err(OverBudget::InFlight));
    // Another source is not affected.
    assert!(l.try_start(ip(2), t0).is_ok());
    // One finishes (found): one more may start.
    l.finish(tickets[0], Cost::Free, t0);
    assert!(l.try_start(ip(1), t0).is_ok());
    assert_eq!(l.try_start(ip(1), t0), Err(OverBudget::InFlight));
}

#[test]
fn ten_misses_then_one_per_30_s() {
    let t0 = Instant::now();
    let mut l = LookupLimiter::new(per_source_only(), 16, t0);
    misses(&mut l, ip(1), 10, t0);
    assert_eq!(l.try_start(ip(1), t0), Err(OverBudget::Misses));
    assert!(l.try_start(ip(2), t0).is_ok(), "per source");
    // Not yet after 29 s...
    let t29 = t0 + Duration::from_secs(29);
    assert_eq!(l.try_start(ip(1), t29), Err(OverBudget::Misses));
    // ...one after 30 s, and only one.
    let t30 = t0 + Duration::from_secs(30);
    misses(&mut l, ip(1), 1, t30);
    assert_eq!(l.try_start(ip(1), t30), Err(OverBudget::Misses));
    // 5 min refill the whole burst, no more.
    let later = t30 + Duration::from_secs(3600);
    misses(&mut l, ip(1), 10, later);
    assert_eq!(l.try_start(ip(1), later), Err(OverBudget::Misses));
}

#[test]
fn found_sessions_cost_nothing() {
    let t0 = Instant::now();
    let mut l = LookupLimiter::new(per_source_only(), 16, t0);
    for _ in 0..1000 {
        let t = l.try_start(ip(1), t0).unwrap();
        l.finish(t, Cost::Free, t0);
    }
    // The whole miss burst is still there.
    misses(&mut l, ip(1), 10, t0);
    assert_eq!(l.try_start(ip(1), t0), Err(OverBudget::Misses));
}

#[test]
fn lookups_in_flight_reserve_their_miss_token() {
    let t0 = Instant::now();
    let mut l = LookupLimiter::new(per_source_only(), 16, t0);
    misses(&mut l, ip(1), 8, t0);
    // Two tokens left: two in flight, not four.
    let a = l.try_start(ip(1), t0).unwrap();
    let b = l.try_start(ip(1), t0).unwrap();
    assert_eq!(l.try_start(ip(1), t0), Err(OverBudget::Misses));
    // A found one gives its token back.
    l.finish(a, Cost::Free, t0);
    let c = l.try_start(ip(1), t0).unwrap();
    l.finish(b, Cost::Miss, t0);
    l.finish(c, Cost::Miss, t0);
    // Exactly the burst of misses, never more.
    assert_eq!(l.try_start(ip(1), t0), Err(OverBudget::Misses));
}

#[test]
fn node_bucket_32_then_10_per_second() {
    let t0 = Instant::now();
    let mut l = LookupLimiter::new(LookupLimits::default(), 1024, t0);
    // 32 sources, one found lookup each.
    for n in 0..32u8 {
        let t = l.try_start(ip(n), t0).unwrap();
        l.finish(t, Cost::Free, t0);
    }
    assert_eq!(l.try_start(ip(100), t0), Err(OverBudget::Node));
    // 10/s: one token per 100 ms.
    let t50 = t0 + Duration::from_millis(50);
    assert_eq!(l.try_start(ip(100), t50), Err(OverBudget::Node));
    let t100 = t0 + Duration::from_millis(100);
    assert!(l.try_start(ip(100), t100).is_ok());
    assert_eq!(l.try_start(ip(101), t100), Err(OverBudget::Node));
    // In 1 s, 10 more.
    let t1100 = t100 + Duration::from_secs(1);
    let started = (0..20u8)
        .filter(|&n| l.try_start(ip(150 + n), t1100).is_ok())
        .count();
    assert_eq!(started, 10);
}

#[test]
fn a_source_over_budget_takes_no_node_token_and_the_node_none_of_the_source() {
    let t0 = Instant::now();
    let limits = LookupLimits {
        node: RateLimit {
            burst: 11,
            per_second: 0.001,
        },
        ..LookupLimits::default()
    };
    let mut l = LookupLimiter::new(limits, 16, t0);
    misses(&mut l, ip(1), 10, t0);
    // The source is empty: 100 refusals take no node token.
    for _ in 0..100 {
        assert_eq!(l.try_start(ip(1), t0), Err(OverBudget::Misses));
    }
    let t = l.try_start(ip(2), t0).expect("the node's 11th token");
    l.finish(t, Cost::Free, t0);
    // The node is empty: refusals leave a source as it was.
    for _ in 0..100 {
        assert_eq!(l.try_start(ip(3), t0), Err(OverBudget::Node));
    }
    assert_eq!(l.tracked_sources(), 2, "a refused source is not tracked");
}

#[test]
fn ipv6_by_48_and_mapped_v4() {
    let a: IpAddr = "2001:db8:1:2::1".parse().unwrap();
    let b: IpAddr = "2001:db8:1:ffff:1:2:3:4".parse().unwrap();
    let c: IpAddr = "2001:db8:2::1".parse().unwrap();
    assert_eq!(lookup_source_key(a), lookup_source_key(b));
    assert_ne!(lookup_source_key(a), lookup_source_key(c));
    let mapped: IpAddr = "::ffff:192.0.2.1".parse().unwrap();
    assert_eq!(lookup_source_key(mapped), ip(1));

    // Every /64 of a /48 shares one budget.
    let t0 = Instant::now();
    let mut l = LookupLimiter::new(per_source_only(), 16, t0);
    for n in 0..10u16 {
        let addr = IpAddr::V6(Ipv6Addr::new(0x2001, 0xdb8, 1, n, 0, 0, 0, 1));
        misses(&mut l, addr, 1, t0);
    }
    let next = IpAddr::V6(Ipv6Addr::new(0x2001, 0xdb8, 1, 0xbeef, 0, 0, 0, 1));
    assert_eq!(l.try_start(next, t0), Err(OverBudget::Misses));
    assert!(l.try_start(c, t0).is_ok(), "another /48");
}

#[test]
fn prune_forgets_only_sources_in_the_fresh_state() {
    let t0 = Instant::now();
    let mut l = LookupLimiter::new(per_source_only(), 16, t0);
    // One found lookup: fresh again.
    let t = l.try_start(ip(1), t0).unwrap();
    l.finish(t, Cost::Free, t0);
    // One miss: not fresh for 30 s.
    misses(&mut l, ip(2), 1, t0);
    // One in flight.
    let _in_flight = l.try_start(ip(3), t0).unwrap();
    l.prune(t0);
    assert_eq!(l.tracked_sources(), 2);
    l.prune(t0 + Duration::from_secs(29));
    assert_eq!(l.tracked_sources(), 2);
    l.prune(t0 + Duration::from_secs(30));
    assert_eq!(l.tracked_sources(), 1, "only the one in flight is left");
}

#[test]
fn full_table_shares_an_overflow_source_and_keeps_tracked_state() {
    let t0 = Instant::now();
    let mut l = LookupLimiter::new(per_source_only(), 2, t0);
    // The victim and one more source are tracked, both with misses.
    misses(&mut l, ip(1), 9, t0);
    misses(&mut l, ip(2), 1, t0);
    assert_eq!(l.tracked_sources(), 2);
    // New sources share the overflow: its 10 misses for all of them.
    for n in 10..20u8 {
        misses(&mut l, ip(n), 1, t0);
    }
    assert_eq!(l.try_start(ip(30), t0), Err(OverBudget::Misses));
    assert_eq!(l.tracked_sources(), 2, "the table does not grow");
    // The victim keeps its own state: one token, not a fresh ten and
    // not the overflow's none.
    misses(&mut l, ip(1), 1, t0);
    assert_eq!(l.try_start(ip(1), t0), Err(OverBudget::Misses));
    assert!(l.try_start(ip(2), t0).is_ok());
    // Pruning frees nothing while the tracked sources have misses.
    l.prune(t0 + Duration::from_secs(1));
    assert_eq!(l.tracked_sources(), 2);
}

#[test]
fn overflow_lookups_finish_on_the_overflow() {
    let t0 = Instant::now();
    let mut l = LookupLimiter::new(per_source_only(), 1, t0);
    let t1 = l.try_start(ip(1), t0).unwrap();
    // The table is full: ip(2) goes to the overflow...
    let t2 = l.try_start(ip(2), t0).unwrap();
    // ...and finishes there even after ip(1) is gone.
    l.finish(t1, Cost::Free, t0);
    l.prune(t0);
    assert_eq!(l.tracked_sources(), 0);
    l.finish(t2, Cost::Miss, t0);
    assert_eq!(l.tracked_sources(), 0);
    // The overflow lost one token, so 9 misses are left on it; a new
    // tracked source starts with 10.
    misses(&mut l, ip(3), 10, t0);
    assert_eq!(l.try_start(ip(3), t0), Err(OverBudget::Misses));
}

/// A new session from an address whose misses are used up waits until a
/// token comes back; it then starts and costs nothing.
#[test]
fn new_session_waits_for_a_miss_token() {
    let t0 = Instant::now();
    let mut l = LookupLimiter::new(LookupLimits::default(), 16, t0);
    // The address has used up its misses.
    misses(&mut l, ip(1), 10, t0);
    // The phone's hello every 100 ms is dropped...
    let mut t = t0;
    let mut dropped = 0;
    let started = loop {
        t += Duration::from_millis(100);
        match l.try_start(ip(1), t) {
            Ok(ticket) => break ticket,
            Err(e) => {
                assert_eq!(e, OverBudget::Misses);
                dropped += 1;
            }
        }
        assert!(t < t0 + Duration::from_secs(60), "never refused for good");
    };
    // ...until the first refill, 30 s after the misses.
    assert_eq!(t - t0, Duration::from_secs(30));
    assert_eq!(dropped, 299);
    // Found: free, so the next session from the address starts at once.
    l.finish(started, Cost::Free, t);
    let next = l.try_start(ip(1), t).expect("the token is back");
    l.finish(next, Cost::Free, t);
}

#[test]
fn would_start_takes_nothing() {
    let t0 = Instant::now();
    let limits = LookupLimits {
        node: RateLimit {
            burst: 1,
            per_second: 0.001,
        },
        ..LookupLimits::default()
    };
    let mut l = LookupLimiter::new(limits, 16, t0);
    for _ in 0..10 {
        assert_eq!(l.would_start(ip(1), t0), Ok(()));
    }
    assert!(l.try_start(ip(1), t0).is_ok());
    assert_eq!(l.would_start(ip(2), t0), Err(OverBudget::Node));
}
