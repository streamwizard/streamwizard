//! A link whose kernel send buffer is full (a Wi-Fi going out of range).
//! Sends never wait for it ([`batch_io`]), so the one sender thread keeps
//! serving the other links; the uplink keeps `DATA` off it meanwhile
//! (`uplink/blocked.rs`).

use super::*;

/// How often a blocked link's socket is asked whether it takes datagrams
/// again.
const BLOCKED_CHECK_US: u64 = 10_000;

impl Core {
    /// Opens the blocked links whose sockets take datagrams again.
    pub(super) fn check_blocked(&mut self) {
        for l in &self.links {
            if self.uplink.link_blocked(l.id)
                && !self.full.as_mut().is_some_and(|f| f(l.id))
                && batch_io::writable(&l.socket)
            {
                self.uplink.link_writable(l.id);
            }
        }
    }

    /// When [`Self::check_blocked`] must run next.
    pub(super) fn next_blocked_check_us(&self, now: u64) -> Option<u64> {
        self.links
            .iter()
            .any(|l| self.uplink.link_blocked(l.id))
            .then_some(now + BLOCKED_CHECK_US)
    }
}
