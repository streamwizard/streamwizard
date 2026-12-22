use super::*;

impl Uplink {
    /// Replaces the pacer (a fresh bucket; a rate set with
    /// [`Self::set_pacing_rate`] and the wake quantum are kept).
    pub fn set_pacing(&mut self, pacing: PacingConfig) {
        let rate = self.pacer.rate_kbps();
        self.pacer = Pacer::new(pacing);
        self.pacer.set_rate_kbps(rate);
        self.pacer.set_wake_quantum_us(self.power.wake_quantum_us);
        self.max_wait_us = pacing.max_wait_for(self.sender.config().latency_us);
    }

    pub fn pacing(&self) -> &PacingConfig {
        self.pacer.config()
    }

    /// Power test switches (SWIRL-476, [`PowerConfig`]), clamped. With a
    /// non-default probe interval, raises the link timeout to what it
    /// needs ([`PowerConfig::link_timeout_us`]); call it after
    /// [`Self::set_link_timeouts`].
    pub fn set_power(&mut self, power: PowerConfig) {
        self.power = power.clamped();
        self.pacer.set_wake_quantum_us(self.power.wake_quantum_us);
        let link_us = self.power.link_timeout_us(self.link_timeout_us);
        self.set_link_timeouts(link_us, self.idle_timeout_us);
    }

    pub fn power(&self) -> &PowerConfig {
        &self.power
    }

    /// The top wire speed for `DATA` in kbit/s, 0 = automatic (see
    /// [`Pacer::set_rate_kbps`]). The bitrate controller leaves it
    /// automatic (§4.7, [`crate::Sender::set_pacing_rate`]).
    pub fn set_pacing_rate(&mut self, kbps: u32) {
        self.pacer.set_rate_kbps(kbps);
    }

    /// Starts the session's media `seq` at `first_seq` instead of 0 (it is
    /// announced in every `LINK_HELLO`). Only before the first frame:
    /// returns `false` and changes nothing once a frame was sent.
    pub fn set_first_seq(&mut self, first_seq: u32) -> bool {
        if self.stats.frames > 0 {
            return false;
        }
        self.first_seq = first_seq;
        self.next_seq = first_seq;
        true
    }

    pub fn first_seq(&self) -> u32 {
        self.first_seq
    }

    pub fn stats(&self) -> UplinkStats {
        self.stats
    }

    pub fn sender_stats(&self) -> SenderStats {
        self.sender.stats()
    }

    pub fn srtt_us(&self) -> u64 {
        self.sender.rtt().srtt_us()
    }

    /// `DATA` packets not yet ACKed or expired.
    pub fn unacked(&self) -> usize {
        self.sender.buffered_packets()
    }

    /// Payload bytes of [`Self::unacked`].
    pub fn unacked_bytes(&self) -> usize {
        self.sender.buffered_bytes()
    }

    /// Frames queued that have not started sending.
    pub fn waiting_frames(&self) -> usize {
        self.waiting.len()
    }

    /// Fragments still to send: of the waiting frames and the rest of the
    /// frame in flight (retransmits not included).
    pub fn waiting_packets(&self) -> u64 {
        self.waiting_packets
    }

    /// Age of the oldest waiting frame at `now_us`, 0 if none.
    pub fn queue_age_us(&self, now_us: u64) -> u64 {
        self.waiting
            .front()
            .map_or(0, |w| now_us.saturating_sub(w.queued_us))
    }

    /// Current pacing speed in kbit/s (full datagrams), 0 with pacing off.
    pub fn pacing_speed_kbps(&self) -> u64 {
        self.pacer.speed_kbps()
    }
}
