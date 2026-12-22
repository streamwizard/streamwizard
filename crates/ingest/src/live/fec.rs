//! FEC on the ingest side (SWIRL-281): repairs into the receiver, the
//! parity decision ([`FecControl`]) and its effect on the receiver.

use protocol::FecRepair;

use super::*;

impl Live {
    /// A `FEC_REPAIR`: the receiver rebuilds lost `DATA` from it. Rebuilt
    /// `DATA` never reaches the bitrate estimator, so its seq stays lost
    /// there (a first-sight gap) and gives no arrival sample; the repair's
    /// bytes count in the receive rate (the target is the wire rate).
    pub(super) fn on_fec_repair(
        &mut self,
        r: &FecRepair<'_>,
        tx_counter: u64,
        size: usize,
        now_us: u64,
    ) {
        self.receiver.on_fec_repair(r, tx_counter, now_us);
        self.bitrate.estimator().on_repair(now_us, size);
        inc(&self.stats.fec_repairs);
    }

    /// A `DATA` that is not a copy from another link: the FEC loss sample.
    pub(super) fn fec_on_data(&mut self, p: &DataPacket, link_id: u8) {
        let congested = self.bitrate.controller().congested(p.arrival_us);
        self.fec
            .on_data(p.arrival_us, link_id, p.seq, p.tx_counter, congested);
    }

    /// The delay spread of the alive links with RTT samples, for the FEC
    /// loss count's gap hold: max − min SRTT.
    pub(super) fn fec_delay_spread(&mut self) {
        let srtts = self
            .links
            .values()
            .filter(|l| l.alive && l.rtt.samples() > 0)
            .map(|l| l.rtt.srtt_us());
        let (lo, hi) = srtts.fold((u64::MAX, 0), |(lo, hi), s| (lo.min(s), hi.max(s)));
        // The full RTT difference: the extra delay is mostly on the uplink.
        self.fec.set_delay_spread_us(hi.saturating_sub(lo));
    }

    /// Runs the parity rule; `true` when it changed (a `FEEDBACK` goes out
    /// now). The receiver keeps `DATA` for rebuilds while it is on.
    pub(super) fn fec_step(&mut self, now_us: u64) -> bool {
        let rebuilt = self.receiver.stats().fec.rebuilt;
        add(&self.stats.fec_rebuilt, rebuilt - self.fec_rebuilt_seen);
        self.fec_rebuilt_seen = rebuilt;
        // A phone whose build predates the FEEDBACK field (or not known
        // yet) is never told to send parity, so FEC stays off and its
        // FEEDBACK keeps the v1 layout (SWIRL-327). The kept build never
        // changes once known, so FEC was never on for such a phone.
        if self.lease.client_build() < crate::features::FEC_FEEDBACK_FIELD {
            return false;
        }
        let budget = self.receiver.config().latency_us;
        // The reply link is the lowest-RTT alive link.
        let rtt = self.receiver.rtt().srtt_us();
        let window = self.receiver.reorder_window_us();
        let Some(pct) = self.fec.update(now_us, budget, rtt, window) else {
            return false;
        };
        self.receiver.set_fec_active(pct > 0);
        info!(
            session = %self.id,
            parity_pct = pct,
            loss_permyriad = (self.fec.loss() * 10_000.0) as u32,
            rtt_ms = rtt / 1000,
            "fec parity changed"
        );
        true
    }
}
