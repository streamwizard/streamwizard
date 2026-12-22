//! Return path: which link(s) SRT's packets go back on (SWIRL-468, wire
//! notes B4, design §4.5).
//!
//! libsrt's packets are forwarded unchanged:
//! - SRT ACK: every fresh link ([`Route::Fresh`]): answers go only to
//!   recently heard links (design §4.7).
//! - SRT NAK: per [`NakPolicy`]; by default one link, the one that most
//!   recently delivered a packet.
//! - Handshake answer: the link the sender's handshake came in on.
//! - Anything else (keepalive, shutdown, drop request, data): the link
//!   that most recently delivered a packet.
//!
//! A one-link packet whose link is gone falls back to the last delivering
//! link, then to the freshest registered link; never to every link.

use crate::registry::Link;
use crate::{LinkId, srt};

const HANDSHAKE: u16 = 0;
const ACK: u16 = 2;
const NAK: u16 = 3;

/// Where SRT NAKs go.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum NakPolicy {
    /// One link: the one that most recently delivered a packet.
    #[default]
    LastDelivering,
    /// Every fresh link (Moblin: every registered link).
    All,
}

/// Links to send one packet from libsrt on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    /// Every fresh link: [`crate::registry::Registry::fresh_links`].
    Fresh,
    One(LinkId),
    /// No link registered.
    None,
}

/// Return-path state of one group.
#[derive(Debug, Clone, Copy, Default)]
pub struct ReturnPath {
    pub nak: NakPolicy,
    last: Option<LinkId>,
    handshake: Option<LinkId>,
}

impl ReturnPath {
    pub fn new(nak: NakPolicy) -> Self {
        Self {
            nak,
            ..Self::default()
        }
    }

    /// An SRT packet (data or control) from the sender arrived on `link`.
    /// Call it for the packets that go on to libsrt, not for SRTLA's own
    /// messages, so "last delivering" means last link carrying SRT.
    pub fn on_incoming(&mut self, link: LinkId, pkt: &[u8]) {
        self.last = Some(link);
        if srt::control_type(pkt) == Some(HANDSHAKE) {
            self.handshake = Some(link);
        }
    }

    /// Links for `pkt` from libsrt. `links` are the group's registered
    /// links, freshest first, as [`crate::registry::Registry::links`] gives
    /// them.
    pub fn route(&self, pkt: &[u8], links: &[Link]) -> Route {
        let Some(freshest) = links.first() else {
            return Route::None;
        };
        let wanted = match srt::control_type(pkt) {
            Some(ACK) => return Route::Fresh,
            Some(NAK) if self.nak == NakPolicy::All => return Route::Fresh,
            Some(HANDSHAKE) => [self.handshake, self.last],
            _ => [self.last, None],
        };
        let registered = |l: &LinkId| links.iter().any(|k| k.id == *l);
        Route::One(
            wanted
                .into_iter()
                .flatten()
                .find(registered)
                .unwrap_or(freshest.id),
        )
    }
}

#[cfg(test)]
mod tests;
