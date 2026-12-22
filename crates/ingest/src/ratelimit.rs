//! Token bucket per source address for invalid packets (architecture
//! §5.3).
//!
//! Every invalid datagram costs its source one token: in the dispatcher a
//! malformed header, session id 0, or an id the ingest does not hold (new,
//! or negative-cached: unknown, expired, revoked); in a session task a
//! failed tag, a replay or a too-old counter. A source with less than one
//! token is over budget: the dispatcher drops its malformed and unheld-id
//! datagrams unread (before any negative-cache or lookup work) until the
//! bucket refills. Valid traffic costs nothing, so a well-behaved phone
//! never runs dry.
//!
//! The budget never applies to ids the ingest **holds** (in the session
//! table, or in the key ring: keys out, parked or spent; SWIRL-178): their
//! datagrams are neither checked nor charged by the dispatcher. So phones
//! behind one carrier NAT address share a bucket, but what a neighbour on
//! that address sends never touches their running or resuming sessions.
//!
//! Sources are IPv4 addresses and IPv6 /64 prefixes (one subscriber usually
//! holds a whole /64). The table is bounded: when it is full, buckets that
//! have refilled are forgotten, and if that frees nothing, new sources share
//! one overflow bucket.
//!
//! A new session's id is not held yet, so it waits until its source is back
//! within budget; the phone keeps resending its hello.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv6Addr};
use std::time::Instant;

/// Budget for invalid packets per source.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RateLimit {
    /// Invalid packets a source may send in a burst.
    pub burst: u32,
    /// Refill rate in invalid packets per second.
    pub per_second: f64,
}

impl Default for RateLimit {
    fn default() -> Self {
        Self {
            burst: 200,
            per_second: 50.0,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Bucket {
    tokens: f64,
    updated: Instant,
}

impl Bucket {
    fn full(limit: &RateLimit, now: Instant) -> Self {
        Self {
            tokens: f64::from(limit.burst),
            updated: now,
        }
    }

    fn refill(&mut self, now: Instant, limit: &RateLimit) {
        let dt = now.saturating_duration_since(self.updated).as_secs_f64();
        self.tokens = (self.tokens + dt * limit.per_second).min(f64::from(limit.burst));
        self.updated = now;
    }
}

/// Key of a source: the IPv4 address, or the /64 of an IPv6 address
/// (IPv4-mapped IPv6 addresses count as IPv4).
pub fn source_key(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V4(_) => ip,
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => IpAddr::V4(v4),
            None => {
                let s = v6.segments();
                IpAddr::V6(Ipv6Addr::new(s[0], s[1], s[2], s[3], 0, 0, 0, 0))
            }
        },
    }
}

/// See the module docs.
#[derive(Debug)]
pub struct InvalidLimiter {
    limit: RateLimit,
    max_sources: usize,
    buckets: HashMap<IpAddr, Bucket>,
    overflow: Bucket,
}

impl InvalidLimiter {
    pub fn new(limit: RateLimit, max_sources: usize, now: Instant) -> Self {
        Self {
            limit,
            max_sources: max_sources.max(1),
            buckets: HashMap::new(),
            overflow: Bucket::full(&limit, now),
        }
    }

    /// Whether `ip` is within its budget. Does not take a token.
    pub fn allows(&mut self, ip: IpAddr, now: Instant) -> bool {
        let limit = self.limit;
        let tracked = self.buckets.len();
        match self.buckets.get_mut(&source_key(ip)) {
            Some(b) => {
                b.refill(now, &limit);
                b.tokens >= 1.0
            }
            // Untracked sources are within budget unless the table is full
            // and the shared overflow bucket is empty.
            None if tracked < self.max_sources => true,
            None => {
                self.overflow.refill(now, &limit);
                self.overflow.tokens >= 1.0
            }
        }
    }

    /// Takes one token from `ip` for an invalid packet.
    pub fn charge(&mut self, ip: IpAddr, now: Instant) {
        let key = source_key(ip);
        let limit = self.limit;
        if !self.buckets.contains_key(&key) && self.buckets.len() >= self.max_sources {
            self.prune(now);
        }
        let bucket = if self.buckets.contains_key(&key) || self.buckets.len() < self.max_sources {
            self.buckets.entry(key).or_insert(Bucket {
                tokens: f64::from(limit.burst),
                updated: now,
            })
        } else {
            &mut self.overflow
        };
        bucket.refill(now, &limit);
        bucket.tokens = (bucket.tokens - 1.0).max(0.0);
    }

    /// Forgets sources whose bucket has refilled completely.
    pub fn prune(&mut self, now: Instant) {
        let limit = self.limit;
        self.buckets.retain(|_, b| {
            b.refill(now, &limit);
            b.tokens < f64::from(limit.burst)
        });
    }

    pub fn tracked_sources(&self) -> usize {
        self.buckets.len()
    }
}

/// Region ping echoes (SWIRL-314, §4.4) a source and the node may answer.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EchoLimits {
    pub per_source: RateLimit,
    pub node: RateLimit,
}

impl Default for EchoLimits {
    /// A phone pings each region 3 times per stream start; many phones can
    /// share a carrier NAT address. The node cap bounds what the node
    /// sends for all sources together: 200 × 16 B/s.
    fn default() -> Self {
        Self {
            per_source: RateLimit {
                burst: 20,
                per_second: 5.0,
            },
            node: RateLimit {
                burst: 200,
                per_second: 200.0,
            },
        }
    }
}

/// Echo budget: per source first (a source over its budget takes no node
/// token),
/// then the node.
#[derive(Debug)]
pub struct EchoLimiter {
    limits: EchoLimits,
    sources: InvalidLimiter,
    node: Bucket,
}

impl EchoLimiter {
    pub fn new(limits: EchoLimits, max_sources: usize, now: Instant) -> Self {
        Self {
            limits,
            sources: InvalidLimiter::new(limits.per_source, max_sources, now),
            node: Bucket::full(&limits.node, now),
        }
    }

    /// Takes a token for one echo reply to `ip`, or returns false.
    pub fn take(&mut self, ip: IpAddr, now: Instant) -> bool {
        if !self.sources.allows(ip, now) {
            return false;
        }
        self.node.refill(now, &self.limits.node);
        if self.node.tokens < 1.0 {
            return false;
        }
        self.node.tokens -= 1.0;
        self.sources.charge(ip, now);
        true
    }

    pub fn prune(&mut self, now: Instant) {
        self.sources.prune(now);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;
    use std::time::Duration;

    const LIMIT: RateLimit = RateLimit {
        burst: 5,
        per_second: 10.0,
    };

    #[test]
    fn burst_then_refill() {
        let t0 = Instant::now();
        let mut l = InvalidLimiter::new(LIMIT, 16, t0);
        let ip = IpAddr::V4(Ipv4Addr::new(192, 0, 2, 1));
        let other = IpAddr::V4(Ipv4Addr::new(192, 0, 2, 2));
        for _ in 0..5 {
            assert!(l.allows(ip, t0));
            l.charge(ip, t0);
        }
        assert!(!l.allows(ip, t0));
        assert!(l.allows(other, t0));
        // 10 per second: one token after 100 ms.
        assert!(!l.allows(ip, t0 + Duration::from_millis(50)));
        assert!(l.allows(ip, t0 + Duration::from_millis(100)));
        // Fully refilled sources are pruned.
        l.prune(t0 + Duration::from_secs(1));
        assert_eq!(l.tracked_sources(), 0);
    }

    #[test]
    fn ipv6_by_prefix_and_mapped_v4() {
        let a: IpAddr = "2001:db8:1:2::1".parse().unwrap();
        let b: IpAddr = "2001:db8:1:2:ffff::9".parse().unwrap();
        assert_eq!(source_key(a), source_key(b));
        let mapped: IpAddr = "::ffff:192.0.2.1".parse().unwrap();
        assert_eq!(source_key(mapped), IpAddr::V4(Ipv4Addr::new(192, 0, 2, 1)));
    }

    #[test]
    fn full_table_uses_overflow_bucket() {
        let t0 = Instant::now();
        let mut l = InvalidLimiter::new(LIMIT, 2, t0);
        let ip = |n| IpAddr::V4(Ipv4Addr::new(198, 51, 100, n));
        l.charge(ip(1), t0);
        l.charge(ip(2), t0);
        assert_eq!(l.tracked_sources(), 2);
        // New sources share the overflow bucket.
        for n in 3..8 {
            l.charge(ip(n), t0);
        }
        assert_eq!(l.tracked_sources(), 2);
        assert!(!l.allows(ip(9), t0));
        assert!(l.allows(ip(1), t0));
    }

    #[test]
    fn echo_per_source_then_node() {
        let t0 = Instant::now();
        let limits = EchoLimits {
            per_source: RateLimit {
                burst: 3,
                per_second: 1.0,
            },
            node: RateLimit {
                burst: 5,
                per_second: 10.0,
            },
        };
        let mut l = EchoLimiter::new(limits, 16, t0);
        let ip = |n| IpAddr::V4(Ipv4Addr::new(203, 0, 113, n));
        assert!((0..3).all(|_| l.take(ip(1), t0)));
        // Over its own budget: no node token taken.
        assert!(!l.take(ip(1), t0));
        assert!(l.take(ip(2), t0));
        assert!(l.take(ip(3), t0));
        // The node's 5 are gone, whatever the source.
        assert!(!l.take(ip(4), t0));
        // 10 per second: one node token after 100 ms; source 1 needs 1 s.
        let t1 = t0 + Duration::from_millis(100);
        assert!(!l.take(ip(1), t1));
        assert!(l.take(ip(4), t1));
        assert!(!l.take(ip(5), t1));
        assert!(l.take(ip(1), t0 + Duration::from_secs(1)));
    }
}
