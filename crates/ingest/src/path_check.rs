//! Path check before a phone link or a plugin peer moves to a new address
//! (SWIRL-509, §5.3 *Links*). A newer authentic packet from another address
//! makes that address the **candidate** and gets a `PROBE` request sent
//! there; the address moves only on the authentic reply with that id from
//! the candidate. Sends stay on the current address meanwhile, so a
//! datagram replayed from elsewhere cannot redirect them.

use std::net::SocketAddr;
use std::time::{Duration, Instant};

/// Shortest wait for a challenge reply before a new challenge may go out.
const MIN_WAIT: Duration = Duration::from_millis(200);

/// One link's (or plugin connection's) check: at most one candidate.
#[derive(Debug)]
pub(crate) struct PathCheck {
    /// Challenge ids are `id_base | (n & id_mask)`, chosen by the owner so
    /// they do not meet its prober's ids.
    id_base: u32,
    id_mask: u32,
    n: u32,
    candidate: Option<Candidate>,
}

#[derive(Debug, Clone, Copy)]
struct Candidate {
    addr: SocketAddr,
    probe_id: u32,
    /// Until then no new challenge goes out.
    retry_at: Instant,
}

/// What a `PROBE` reply is to the check.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Reply {
    /// Not the pending challenge: the prober's.
    NotChallenge,
    /// The challenge id from another address: ignored, no sample.
    WrongAddress,
    /// The candidate answered from its address: move there.
    Move(SocketAddr),
}

impl PathCheck {
    pub(crate) fn new(id_base: u32, id_mask: u32) -> Self {
        Self {
            id_base,
            id_mask,
            n: 0,
            candidate: None,
        }
    }

    /// A newer authentic packet (higher `tx_counter`) from `src`, sends
    /// going to `current`. Returns the id of a `PROBE` request to send to
    /// `src` now.
    pub(crate) fn on_newer(
        &mut self,
        current: SocketAddr,
        src: SocketAddr,
        srtt_us: u64,
        now: Instant,
    ) -> Option<u32> {
        if src == current {
            // The peer is still there.
            self.candidate = None;
            return None;
        }
        let probe_id = match self.candidate {
            Some(c) if now < c.retry_at => return None,
            // Same id again: a reply later than the wait (its own packet
            // gets here first) still counts, also when SRTT is too low for
            // the new path.
            Some(c) if c.addr == src => c.probe_id,
            _ => {
                let id = self.id_base | (self.n & self.id_mask);
                self.n = self.n.wrapping_add(1);
                id
            }
        };
        let wait = Duration::from_micros(srtt_us.saturating_mul(2)).max(MIN_WAIT);
        self.candidate = Some(Candidate {
            addr: src,
            probe_id,
            retry_at: now + wait,
        });
        Some(probe_id)
    }

    /// An authentic `PROBE` reply with `probe_id` from `src`.
    pub(crate) fn on_reply(&mut self, probe_id: u32, src: SocketAddr) -> Reply {
        match self.candidate {
            Some(c) if c.probe_id == probe_id && c.addr == src => {
                self.candidate = None;
                Reply::Move(src)
            }
            Some(c) if c.probe_id == probe_id => Reply::WrongAddress,
            _ => Reply::NotChallenge,
        }
    }

    /// Forgets the candidate (the peer was forgotten).
    pub(crate) fn clear(&mut self) {
        self.candidate = None;
    }
}

#[cfg(test)]
mod tests;
