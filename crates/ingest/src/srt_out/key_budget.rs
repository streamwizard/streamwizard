//! How many output keys a caller's address may try (SWIRL-503, SW-806).
//!
//! The OBS containers of a node come from one address, so the address says
//! nothing about whose caller it is; the key does. A source pays one token
//! of [`REFUSED_LIMIT`] for a wrong key that is new to it. A key it already
//! used, right or wrong, costs nothing and is looked up even when the
//! source is over its budget. So an OBS that keeps asking for a key without
//! a live session holds up no other OBS behind the same address, and a
//! source that tries one new key after another is still slowed down.

use std::collections::HashMap;
use std::hash::{BuildHasher, RandomState};
use std::net::IpAddr;
use std::time::{Duration, Instant};

use crate::ratelimit::{InvalidLimiter, RateLimit, source_key};

/// Wrong keys new to a source: a burst, then this many per second.
pub(super) const REFUSED_LIMIT: RateLimit = RateLimit {
    burst: 60,
    per_second: 5.0,
};
/// Sources the budget tracks (as the SRT input).
const REFUSED_SOURCES: usize = 65_536;
/// How long after its last use a source's key is remembered. OBS retries
/// every 2 to 10 s.
const KNOWN_FOR: Duration = Duration::from_secs(600);
/// Remembered keys of all sources: more than one source can add within
/// [`KNOWN_FOR`] at the refill rate. When full, a new key is not remembered.
const MAX_KNOWN: usize = 16_384;

pub(super) struct KeyBudget {
    limiter: InvalidLimiter,
    /// Last use of each source's keys, by the key's hash (never the key).
    known: HashMap<(IpAddr, u64), Instant>,
    hasher: RandomState,
}

impl KeyBudget {
    pub(super) fn new(now: Instant) -> Self {
        Self {
            limiter: InvalidLimiter::new(REFUSED_LIMIT, REFUSED_SOURCES, now),
            known: HashMap::new(),
            hasher: RandomState::new(),
        }
    }

    /// Whether `key` from `ip` may be looked up.
    pub(super) fn allows(&mut self, ip: IpAddr, key: &str, now: Instant) -> bool {
        self.is_known(&self.id(ip, key), now) || self.limiter.allows(ip, now)
    }

    /// `key` from `ip` was looked up; `wrong`: nothing is routed under it.
    pub(super) fn looked_up(&mut self, ip: IpAddr, key: &str, wrong: bool, now: Instant) {
        let id = self.id(ip, key);
        if wrong && !self.is_known(&id, now) {
            self.limiter.charge(ip, now);
        }
        if self.known.len() >= MAX_KNOWN && !self.known.contains_key(&id) {
            self.known
                .retain(|_, at| now.saturating_duration_since(*at) < KNOWN_FOR);
            if self.known.len() >= MAX_KNOWN {
                return;
            }
        }
        self.known.insert(id, now);
    }

    fn id(&self, ip: IpAddr, key: &str) -> (IpAddr, u64) {
        (source_key(ip), self.hasher.hash_one(key))
    }

    fn is_known(&self, id: &(IpAddr, u64), now: Instant) -> bool {
        self.known
            .get(id)
            .is_some_and(|at| now.saturating_duration_since(*at) < KNOWN_FOR)
    }
}

#[cfg(test)]
mod tests;
