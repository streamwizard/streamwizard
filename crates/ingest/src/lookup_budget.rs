//! Lookup budget for **new** session ids (architecture §5.3 "Lookup
//! budget", SWIRL-179).
//!
//! A new id (not in the session table, not in the key ring, not in the
//! negative cache) costs a rest-api lookup, and rest-api limits a node's
//! lookups that find nothing (60 per 10 min, §4.2). So unauthenticated
//! traffic must not be able to spend that allowance, and valid sessions
//! must not wait behind junk. The dispatcher asks [`LookupLimiter`] before
//! it starts a new-id lookup:
//!
//! - **per source** (IPv4 address, IPv6 /48, see [`lookup_source_key`]):
//!   at most [`LookupLimits::per_source_in_flight`] lookups in flight, and
//!   a **miss bucket** ([`LookupLimits::misses`]). A lookup in flight
//!   reserves one token; a [`Cost::Miss`] takes it, a [`Cost::Free`] gives
//!   it back. So a source starts a lookup only while it has a token that no
//!   lookup in flight has reserved, and one source costs rest-api at most
//!   `burst` misses plus the refill, however many lookups it has in flight.
//!   A lookup that finds and starts a session is free, so phones behind
//!   one NAT address never drain it.
//! - **node-wide**: a token bucket ([`LookupLimits::node`]) of new-id
//!   lookups, found or not, taken when the lookup starts.
//!
//! The source is checked first: a source over its budget takes no node
//! token. Resume lookups of parked ids and the session tasks' re-checks
//! never come here (the dispatcher starts them without a [`Ticket`]), so
//! they are never limited and never cost a token.
//!
//! Which lookup outcomes are a miss is decided by the dispatcher (see
//! [`server`](mod@crate::server), `on_lookup`).
//!
//! **Table bound.** At most `max_sources` sources are tracked (the
//! dispatcher passes [`ServerConfig::max_tracked_sources`]). A source is
//! added only when one of its lookups starts. A source with nothing in
//! flight and a full bucket is in the same state as one never seen, so
//! [`LookupLimiter::prune`] (every second) forgets exactly those:
//! forgetting a source never gives it more budget, and no sender can evict
//! another source's state. While the table is full, untracked sources share
//! one overflow source (its own in-flight cap and miss bucket). With the
//! default limits the table cannot fill: a source stays tracked only while
//! it has a lookup in flight or a miss less than `burst / refill` (300 s)
//! old, and the node bucket allows at most 32 + 10/s new-id lookups, so at
//! most about 32 + 10 × 300 = 3,032 sources are tracked at once, far below
//! 65,536.
//!
//! The values are reasoned from session counts and the phone's hello rate,
//! not measured on real traffic (research note `swirl-142-junk-packet-limits`,
//! "Chosen fix" B).
//!
//! [`ServerConfig::max_tracked_sources`]: crate::ServerConfig::max_tracked_sources

use std::collections::HashMap;
use std::net::{IpAddr, Ipv6Addr};
use std::time::Instant;

use crate::ratelimit::RateLimit;

/// Slack for the float sums of many small refills (a token due at 30 s is
/// there at 30 s, not one step later).
const EPS: f64 = 1e-9;

/// The lookup budget's limits (see the module docs). Reasoned, not
/// measured.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LookupLimits {
    /// New-id lookups in flight per source at most. Default 4: a phone
    /// needs one, a few phones behind one NAT address starting at once a
    /// few; the phone resends its hello every 100 ms, so a hello dropped
    /// here costs it about 100 ms.
    pub per_source_in_flight: u32,
    /// Misses per source: burst 10, refilled 1 per 30 s (about 30 per
    /// 10 min, half of rest-api's 60 per node). A valid phone almost never
    /// misses (a mistyped or ended session), so 10 leave room for a few
    /// retries; an address that keeps sending unknown ids runs dry.
    pub misses: RateLimit,
    /// New-id lookups per node: burst 32 (the default lookups in flight),
    /// 10 per second, below rest-api's request limit for the route (30/s,
    /// burst 100) together with re-checks (256 sessions / 60 s, about 4/s)
    /// and resumes, so the ingest never makes rest-api refuse it for load.
    pub node: RateLimit,
}

impl Default for LookupLimits {
    fn default() -> Self {
        Self {
            per_source_in_flight: 4,
            misses: RateLimit {
                burst: 10,
                per_second: 1.0 / 30.0,
            },
            node: RateLimit {
                burst: 32,
                per_second: 10.0,
            },
        }
    }
}

impl LookupLimits {
    /// Every cap and burst at least 1, every refill finite and positive.
    pub fn is_valid(&self) -> bool {
        let bucket = |l: &RateLimit| l.burst > 0 && l.per_second.is_finite() && l.per_second > 0.0;
        self.per_source_in_flight > 0 && bucket(&self.misses) && bucket(&self.node)
    }
}

/// Key of a source for the lookup budget: the IPv4 address, or the /48 of
/// an IPv6 address (IPv4-mapped IPv6 addresses count as IPv4). Not the /64
/// of the invalid-packet budget: one IPv6 /48 holds 65,536 /64s, and
/// one holder should have one miss bucket.
pub fn lookup_source_key(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V4(_) => ip,
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => IpAddr::V4(v4),
            None => {
                let s = v6.segments();
                IpAddr::V6(Ipv6Addr::new(s[0], s[1], s[2], 0, 0, 0, 0, 0))
            }
        },
    }
}

/// Which limit refused a new-id lookup.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OverBudget {
    /// The source has `per_source_in_flight` lookups in flight.
    InFlight,
    /// The source has no miss token that a lookup in flight has not
    /// reserved.
    Misses,
    /// The node has no lookup token.
    Node,
}

impl OverBudget {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InFlight => "source lookups in flight",
            Self::Misses => "source misses",
            Self::Node => "node lookup rate",
        }
    }
}

/// What a finished new-id lookup costs its source.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cost {
    /// Gives the reserved token back.
    Free,
    /// Takes the reserved token.
    Miss,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Slot {
    Source(IpAddr),
    Overflow,
}

/// A new-id lookup in flight: give it back with [`LookupLimiter::finish`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ticket {
    slot: Slot,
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

#[derive(Debug, Clone, Copy)]
struct Source {
    in_flight: u32,
    /// Miss tokens, the ones reserved by lookups in flight included.
    misses: Bucket,
}

impl Source {
    fn fresh(limits: &LookupLimits, now: Instant) -> Self {
        Self {
            in_flight: 0,
            misses: Bucket::full(&limits.misses, now),
        }
    }

    fn check(&mut self, limits: &LookupLimits, now: Instant) -> Result<(), OverBudget> {
        self.misses.refill(now, &limits.misses);
        if self.in_flight >= limits.per_source_in_flight {
            return Err(OverBudget::InFlight);
        }
        if self.misses.tokens - f64::from(self.in_flight) < 1.0 - EPS {
            return Err(OverBudget::Misses);
        }
        Ok(())
    }

    /// The state of a source never seen: forgetting it changes nothing.
    fn is_fresh(&self, limits: &LookupLimits) -> bool {
        self.in_flight == 0 && self.misses.tokens >= f64::from(limits.misses.burst) - EPS
    }
}

/// See the module docs.
#[derive(Debug)]
pub struct LookupLimiter {
    limits: LookupLimits,
    max_sources: usize,
    sources: HashMap<IpAddr, Source>,
    overflow: Source,
    node: Bucket,
}

impl LookupLimiter {
    pub fn new(limits: LookupLimits, max_sources: usize, now: Instant) -> Self {
        Self {
            limits,
            max_sources: max_sources.max(1),
            sources: HashMap::new(),
            overflow: Source::fresh(&limits, now),
            node: Bucket::full(&limits.node, now),
        }
    }

    /// Starts a new-id lookup from `ip` if the source and the node allow
    /// it: the source gets one more in flight (reserving a miss token) and
    /// the node loses a token. Over budget, nothing changes.
    pub fn try_start(&mut self, ip: IpAddr, now: Instant) -> Result<Ticket, OverBudget> {
        let limits = self.limits;
        let key = lookup_source_key(ip);
        let slot = if self.sources.contains_key(&key) || self.sources.len() < self.max_sources {
            Slot::Source(key)
        } else {
            Slot::Overflow
        };
        // A source not tracked yet is fresh, so within its budget.
        match slot {
            Slot::Source(k) => {
                if let Some(s) = self.sources.get_mut(&k) {
                    s.check(&limits, now)?;
                }
            }
            Slot::Overflow => self.overflow.check(&limits, now)?,
        }
        self.node.refill(now, &limits.node);
        if self.node.tokens < 1.0 - EPS {
            return Err(OverBudget::Node);
        }
        self.node.tokens = (self.node.tokens - 1.0).max(0.0);
        let source = match slot {
            Slot::Source(k) => self
                .sources
                .entry(k)
                .or_insert_with(|| Source::fresh(&limits, now)),
            Slot::Overflow => &mut self.overflow,
        };
        source.in_flight += 1;
        Ok(Ticket { slot })
    }

    /// A lookup started by [`try_start`](Self::try_start) finished: its
    /// source has one fewer in flight, and a [`Cost::Miss`] takes the
    /// reserved token.
    pub fn finish(&mut self, ticket: Ticket, cost: Cost, now: Instant) {
        let limits = self.limits;
        let source = match ticket.slot {
            // Never pruned while it has a lookup in flight.
            Slot::Source(k) => match self.sources.get_mut(&k) {
                Some(s) => s,
                None => return,
            },
            Slot::Overflow => &mut self.overflow,
        };
        source.misses.refill(now, &limits.misses);
        source.in_flight = source.in_flight.saturating_sub(1);
        if cost == Cost::Miss {
            source.misses.tokens = (source.misses.tokens - 1.0).max(0.0);
        }
    }

    /// Forgets sources in the state of a source never seen (nothing in
    /// flight, bucket full).
    pub fn prune(&mut self, now: Instant) {
        let limits = self.limits;
        self.sources.retain(|_, s| {
            s.misses.refill(now, &limits.misses);
            !s.is_fresh(&limits)
        });
    }

    pub fn tracked_sources(&self) -> usize {
        self.sources.len()
    }

    /// Whether a new-id lookup from `ip` would start now (nothing taken).
    pub fn would_start(&mut self, ip: IpAddr, now: Instant) -> Result<(), OverBudget> {
        let limits = self.limits;
        let key = lookup_source_key(ip);
        if let Some(s) = self.sources.get_mut(&key) {
            s.check(&limits, now)?;
        } else if self.sources.len() >= self.max_sources {
            self.overflow.check(&limits, now)?;
        }
        self.node.refill(now, &limits.node);
        if self.node.tokens < 1.0 - EPS {
            return Err(OverBudget::Node);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
