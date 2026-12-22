//! Authorizations in flight per source (SWIRL-508, module docs of
//! [`srt_in`](super), "Limits"): at most
//! [`SrtInputSettings::max_pending_per_source`] per source key
//! ([`source_key`]: IPv4 address, IPv6 /64), so one address cannot hold
//! every `max_pending` slot while rest-api is slow.
//!
//! The handshake filter takes the slot and records it by libsrt socket
//! id; `accept_loop` claims it as a [`SourceSlot`], which gives it back
//! when dropped (the authorize answered, or the sender went). A slot no
//! accept claimed (libsrt dropped the socket after the filter, for
//! example a wrong passphrase) comes back after [`UNCLAIMED_TTL`].

use std::net::IpAddr;

use super::*;
use crate::ratelimit::source_key;

/// A handshake's slot that `accept_loop` did not claim within this comes
/// back. The accept follows the filter within milliseconds.
const UNCLAIMED_TTL: Duration = Duration::from_secs(10);
/// Unclaimed slots at most; the oldest comes back.
const MAX_UNCLAIMED: usize = 1024;

#[derive(Default)]
struct State {
    /// Slots taken per source key; no zero entries.
    count: HashMap<IpAddr, usize>,
    /// Slots taken in the handshake, by libsrt socket id, until
    /// `accept_loop` claims them.
    unclaimed: HashMap<i32, (Instant, IpAddr)>,
}

fn give_back(count: &mut HashMap<IpAddr, usize>, src: IpAddr) {
    if let Some(n) = count.get_mut(&src) {
        *n -= 1;
        if *n == 0 {
            count.remove(&src);
        }
    }
}

pub(super) struct PendingSources {
    max: usize,
    state: Arc<Mutex<State>>,
}

impl PendingSources {
    pub(super) fn new(max: usize) -> Self {
        Self {
            max,
            state: Arc::default(),
        }
    }

    /// Takes a slot of `ip`'s source for the handshake of libsrt socket
    /// `socket`: false when the source is at the cap.
    pub(super) fn take(&self, socket: i32, ip: IpAddr, now: Instant) -> bool {
        let mut guard = lock(&self.state);
        let State { count, unclaimed } = &mut *guard;
        unclaimed.retain(|_, (at, src)| {
            let keep = now.saturating_duration_since(*at) < UNCLAIMED_TTL;
            if !keep {
                give_back(count, *src);
            }
            keep
        });
        let src = source_key(ip);
        if count.get(&src).is_some_and(|n| *n >= self.max) {
            return false;
        }
        if unclaimed.len() >= MAX_UNCLAIMED
            && let Some(old) = unclaimed
                .iter()
                .min_by_key(|(_, (at, _))| *at)
                .map(|(k, _)| *k)
            && let Some((_, s)) = unclaimed.remove(&old)
        {
            give_back(count, s);
        }
        *count.entry(src).or_default() += 1;
        if let Some((_, s)) = unclaimed.insert(socket, (now, src)) {
            give_back(count, s);
        }
        true
    }

    /// The slot the handshake of the accepted socket `socket` took: none
    /// without a source (behind `srtla_rec`) or when it already came back.
    pub(super) fn claim(&self, socket: i32) -> Option<SourceSlot> {
        let (_, src) = lock(&self.state).unclaimed.remove(&socket)?;
        Some(SourceSlot {
            state: self.state.clone(),
            src,
        })
    }
}

/// One source's slot, given back when dropped.
pub(super) struct SourceSlot {
    state: Arc<Mutex<State>>,
    src: IpAddr,
}

impl Drop for SourceSlot {
    fn drop(&mut self) {
        give_back(&mut lock(&self.state).count, self.src);
    }
}

#[cfg(test)]
mod tests;
