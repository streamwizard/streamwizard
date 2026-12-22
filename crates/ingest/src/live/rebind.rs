//! A link's address moves only after a path check (SWIRL-509, §5.3
//! *Links*, [`PathCheck`]): the challenge `PROBE` goes to the candidate
//! address, and the link moves on the reply from there.

use super::*;
use crate::path_check::Reply;

/// Challenge ids of link `link_id`: its byte on top (so [`probe_wire_id`]
/// routing finds the link) and `0x00F0_0000`, which its prober would reach
/// only after about 15.7 million probes.
pub(super) fn path_check(link_id: u8) -> PathCheck {
    PathCheck::new((u32::from(link_id) << 24) | 0x00F0_0000, 0x000F_FFFF)
}

impl Live {
    /// A newer authentic packet on `link_id` from `src`: may challenge
    /// `src` as the link's candidate address.
    pub(super) fn check_path(&mut self, link_id: u8, src: SocketAddr, now: Instant) {
        let now_us = self.now_us(now);
        let Some(link) = self.links.get_mut(&link_id) else {
            return;
        };
        if let Some(probe_id) = link.path.on_newer(link.addr, src, link.rtt.srtt_us(), now) {
            debug!(session = %self.id, link_id, addr = %src, "path check of a new link address");
            let probe = Probe {
                probe_id,
                is_reply: false,
                send_ts: now_us,
                echo_ts: 0,
            };
            self.pending
                .push((Route::To(link_id, src), Body::Probe(probe)));
        }
    }

    /// A `PROBE` reply on `link_id` from `src`: true when it was a path
    /// check's (moved or ignored), which feeds no prober, RTT or clock.
    /// Only the link's own challenge counts: its id carries the link's
    /// byte, so another link's reply never matches and cannot move it.
    pub(super) fn on_challenge_reply(&mut self, link_id: u8, p: &Probe, src: SocketAddr) -> bool {
        let Some(link) = self.links.get_mut(&link_id) else {
            return false;
        };
        match link.path.on_reply(p.probe_id, src) {
            Reply::NotChallenge => false,
            Reply::WrongAddress => {
                debug!(session = %self.id, link_id, addr = %src, "path check reply from another address; ignored");
                true
            }
            Reply::Move(to) => {
                info!(session = %self.id, link_id, from = %link.addr, to = %to, "link address changed (NAT rebinding)");
                link.addr = to;
                inc(&self.stats.link_rebinds);
                self.counters.rebinds += 1;
                true
            }
        }
    }
}
