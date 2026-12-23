//! Links whose socket takes no datagram now: the kernel's send buffer is
//! full, e.g. a Wi-Fi going out of range whose queue no longer drains.
//!
//! The driver's sends never wait, so it hears this at once and says so
//! ([`Uplink::on_refused`], [`Uplink::link_writable`]):
//!
//! - the refused `DATA` goes again first, sealed again, and nothing is lost;
//! - no `DATA` is routed to the link while another usable link takes it;
//! - with no such link `DATA` waits ([`Uplink::poll_send`] hands out
//!   nothing), as it would behind a slow network: waiting frames get old and
//!   are dropped by the usual rule.
//!
//! Control datagrams are not held back: a probe the socket refuses is never
//! answered, so a link that stays blocked is dead after the link timeout.

use super::*;

impl Uplink {
    /// The socket of `o`'s link did not take `o`: its send buffer is full.
    pub fn on_refused(&mut self, o: &Outgoing, now_us: u64) {
        let Some(slot) = self.slot_of(o.link_id) else {
            return;
        };
        self.blocked.insert(slot);
        if o.packet_type == PacketType::Data
            && let Some(seq) = o.seq
        {
            if !o.retransmit {
                self.flight.forget(seq, slot);
            }
            self.sender.requeue(seq);
            self.note_resends(now_us);
        }
    }

    /// The socket of `link_id` takes datagrams again.
    pub fn link_writable(&mut self, link_id: u8) {
        if let Some(slot) = self.slot_of(link_id) {
            self.blocked.remove(slot);
            self.held = false;
        }
    }

    /// Whether the socket of `link_id` refused a datagram and has not been
    /// reported writable since.
    pub fn link_blocked(&self, link_id: u8) -> bool {
        self.slot_of(link_id)
            .is_some_and(|s| self.blocked.contains(s))
    }

    /// The links `DATA` may use now: the dormant primary, else the alive
    /// ones, else (none alive) all; without the blocked ones.
    pub(super) fn open_links(&self, now_us: u64) -> LinkSet {
        let mut all = LinkSet::default();
        let mut alive = LinkSet::default();
        let latest = self.latest_slot();
        for slot in 0..MAX_LINKS as u8 {
            if self.link(slot).is_some() {
                all.insert(slot);
                if self.alive_slot(slot, latest, now_us) {
                    alive.insert(slot);
                }
            }
        }
        let usable = match self.dormant_primary() {
            Some(p) => LinkSet::one(p),
            None if alive.is_empty() => all,
            None => alive,
        };
        LinkSet(usable.0 & !self.blocked.0)
    }

    /// Whether `DATA` must wait: every link it may use is blocked.
    pub(super) fn update_held(&mut self, now_us: u64) -> bool {
        self.held = !self.blocked.is_empty() && self.open_links(now_us).is_empty();
        self.held
    }
}
