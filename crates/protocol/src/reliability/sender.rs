// SPDX-License-Identifier: MIT
//! Send side of one session direction: retransmit buffer and RTT probing.

use std::collections::VecDeque;

use crate::body::{Ack, Body, Nack, Probe};
use crate::error::ConfigError;
use crate::media::MediaPacket;

use super::clock_sync::{ClockSync, ClockSyncStats};
use super::config::ReliabilityConfig;
use super::retransmit::{RetransmitBuffer, RetransmitStats};
use super::rtt::{Prober, ProberStats, RttEstimator, probe_due_us, probe_reply, probing_allowed};

/// The probe timeout doubles at most this often (it is capped at the
/// latency budget long before).
const MAX_PTO_DOUBLINGS: u32 = 16;

/// Counters since creation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SenderStats {
    pub retransmit: RetransmitStats,
    pub probes: ProberStats,
    pub clock_sync: ClockSyncStats,
    pub acks: u64,
    pub nacks: u64,
}

/// Sender of one session direction (the phone for media, the server for
/// the return feed). Sans-IO: it never touches a socket or a clock.
///
/// `now_us` must be on the clock `capture_ts` is on (the sender's capture
/// clock; with §4.8 that becomes the shared server clock), because expiry
/// compares the two.
///
/// Use it like this:
///
/// 1. Fragment each frame with [`fragment`](crate::fragment), seal and send
///    every fragment, and pass it to [`Self::on_data_sent`].
/// 2. Pass opened `ACK`, `NACK` and `PROBE` bodies to [`Self::on_ack`],
///    [`Self::on_nack`] and [`Self::on_probe`].
/// 3. Call [`Self::poll`] after that and whenever [`Self::next_timeout`]
///    is reached. Then seal and send every packet from
///    [`Self::poll_retransmit`] and every body from
///    [`Self::poll_transmit`].
///
/// Each retransmit is sealed again and so gets a new `tx_counter` from the
/// [`Sealer`](crate::Sealer); it keeps its `seq`. Never resend old
/// ciphertext: the counter (the nonce) must never repeat.
#[derive(Debug)]
pub struct Sender {
    config: ReliabilityConfig,
    buffer: RetransmitBuffer,
    prober: Prober,
    rtt: RttEstimator,
    /// The peer's clock, from the probe replies (§4.8).
    clock_sync: ClockSync,
    resend: VecDeque<u32>,
    transmit: VecDeque<Body<'static>>,
    /// Time of the last new `DATA` send or tail probe.
    last_activity_us: u64,
    /// Tail-loss probes since the last new `DATA` or ACK progress; each
    /// one doubles the probe timeout.
    pto_count: u32,
    /// Time of the last new `DATA` send (for `probe_active_window_us`).
    last_data_us: Option<u64>,
    acks: u64,
    nacks: u64,
}

impl Sender {
    pub fn new(config: ReliabilityConfig) -> Result<Self, ConfigError> {
        config.validate()?;
        Ok(Self {
            buffer: RetransmitBuffer::new(config.latency_us, config.retransmit_buffer_bytes),
            prober: Prober::new(config.probe_interval_us, config.max_outstanding_probes),
            rtt: RttEstimator::new(config.initial_rtt_us),
            clock_sync: ClockSync::new(),
            resend: VecDeque::new(),
            transmit: VecDeque::new(),
            last_activity_us: 0,
            pto_count: 0,
            last_data_us: None,
            acks: 0,
            nacks: 0,
            config,
        })
    }

    pub fn config(&self) -> &ReliabilityConfig {
        &self.config
    }

    pub fn rtt(&self) -> &RttEstimator {
        &self.rtt
    }

    /// Estimate of the peer's clock from this end's probe replies
    /// (§4.8): `peer ≈ local + offset` on the `now_us` clock. Only
    /// measured; it changes no timing.
    pub fn clock_sync(&self) -> &ClockSync {
        &self.clock_sync
    }

    pub fn stats(&self) -> SenderStats {
        SenderStats {
            retransmit: self.buffer.stats(),
            probes: self.prober.stats(),
            clock_sync: self.clock_sync.stats(),
            acks: self.acks,
            nacks: self.nacks,
        }
    }

    /// Packets held for retransmission.
    pub fn buffered_packets(&self) -> usize {
        self.buffer.len()
    }

    /// Bytes held for retransmission.
    pub fn buffered_bytes(&self) -> usize {
        self.buffer.bytes()
    }

    /// Records a `DATA` packet that was just sent for the first time.
    pub fn on_data_sent(&mut self, packet: &MediaPacket<'_>, now_us: u64) {
        self.buffer.insert(packet);
        self.last_activity_us = now_us;
        self.last_data_us = Some(now_us);
        self.pto_count = 0;
    }

    /// Current tail-loss probe timeout (PTO, after RFC 9002 §6.2 and
    /// RFC 8985 §7):
    ///
    /// `SRTT + max(4 × RTTVAR, 1 ms) + ack_interval`, that is the RTO
    /// (which has the 1 ms granularity floor, RFC 9002 `kGranularity`)
    /// plus the receiver's maximum ACK delay, so always at least one RTO.
    /// Without the ACK delay the probe fires before the ACK that makes it
    /// unnecessary can arrive. Doubled for every probe since the last new
    /// `DATA` or ACK progress, and capped at the latency budget (a packet
    /// that waited longer cannot make its deadline anyway).
    pub fn pto_us(&self) -> u64 {
        let base = self
            .rtt
            .rto_us()
            .saturating_add(self.config.ack_interval_us);
        let backed_off = base.saturating_mul(1u64 << self.pto_count.min(MAX_PTO_DOUBLINGS));
        backed_off.min(self.config.latency_us.max(base))
    }

    /// When a tail-loss probe is due (nothing new sent for one PTO while
    /// packets are un-ACKed).
    fn tail_probe_due_us(&self) -> Option<u64> {
        (!self.buffer.is_empty()).then(|| self.last_activity_us.saturating_add(self.pto_us()))
    }

    /// Handles an opened `ACK`. An ACK that removes packets from the
    /// buffer (progress) resets the probe backoff.
    pub fn on_ack(&mut self, ack: &Ack) {
        self.acks += 1;
        let before = self.buffer.len();
        self.buffer.on_ack(ack);
        if self.buffer.len() < before {
            self.pto_count = 0;
        }
    }

    /// Handles an opened `NACK`: queues the seqs still worth resending
    /// (a seq already queued is not queued again).
    pub fn on_nack(&mut self, nack: &Nack, now_us: u64) {
        self.nacks += 1;
        let seqs = self.buffer.on_nack(nack, now_us, self.rtt.srtt_us());
        self.resend.extend(seqs);
    }

    /// The socket did not take the packet just handed out for `seq` (its
    /// buffer is full): queues it again, as if it was NACKed.
    pub fn requeue(&mut self, seq: u32) {
        if self.buffer.requeue(seq) {
            self.resend.push_back(seq);
        }
    }

    /// A feed whose video chain a NACK showed broken (SWIRL-182): the
    /// phone no longer holds the start of the gap, so the receiver cannot
    /// decode until the next keyframe. Ask that feed's encoder for one now.
    /// Reported once per break, not again until a keyframe of the feed was
    /// sent. Call it after [`Self::on_nack`].
    pub fn take_keyframe_needed(&mut self) -> Option<u8> {
        self.buffer.take_keyframe_needed()
    }

    /// The seqs the last NACK asked for that the phone will not resend
    /// (SWIRL-284): send them as a `CONTROL` [`CMD_GONE`](crate::CMD_GONE)
    /// ([`Nack::gone_payload`]) so the receiver stops NACKing them. A lost
    /// notice heals itself: the next NACK for them gives another. Call it
    /// after [`Self::on_nack`].
    pub fn take_gone(&mut self) -> Option<Nack> {
        self.buffer.take_gone()
    }

    /// Handles an opened `PROBE`: answers requests, measures replies.
    pub fn on_probe(&mut self, probe: &Probe, now_us: u64) {
        if probe.is_reply {
            if let Some(sample) = self.prober.on_reply_sample(probe, now_us) {
                self.rtt.on_sample(sample.rtt_us());
                self.clock_sync.on_sample(&sample);
            }
        } else if let Some(reply) = probe_reply(probe, now_us) {
            self.transmit.push_back(Body::Probe(reply));
        }
    }

    /// Runs the timers: drops expired packets, queues a tail-loss probe
    /// (after one [`Self::pto_us`] without new `DATA`) and an RTT probe if
    /// due (with `probe_active_window_us`, only while media flows).
    pub fn poll(&mut self, now_us: u64) {
        let srtt = self.rtt.srtt_us();
        self.buffer.expire(now_us, srtt);
        if self.tail_probe_due_us().is_some_and(|t| now_us >= t) {
            self.last_activity_us = now_us;
            // `take_tail_probe` skips a packet that can no longer make its
            // deadline or was resent within the last SRTT.
            if let Some(seq) = self.buffer.take_tail_probe(now_us, srtt) {
                self.resend.push_back(seq);
                self.pto_count = self.pto_count.saturating_add(1);
            }
        }
        if probing_allowed(
            self.config.probe_active_window_us,
            self.last_data_us,
            now_us,
        ) && let Some(probe) = self.prober.poll(now_us)
        {
            self.transmit.push_back(Body::Probe(probe));
        }
    }

    /// Whether retransmits are queued ([`Self::poll_retransmit`] may still
    /// skip them as expired or ACKed).
    pub fn retransmits_queued(&self) -> bool {
        !self.resend.is_empty()
    }

    /// Next packet to retransmit (seal it again and send it now: its
    /// once-per-SRTT timer starts here). Skips seqs that expired or were
    /// ACKed since the NACK.
    pub fn poll_retransmit(&mut self, now_us: u64) -> Option<MediaPacket<'_>> {
        let srtt = self.rtt.srtt_us();
        while let Some(seq) = self.resend.pop_front() {
            if self.buffer.check_live(seq, now_us, srtt) {
                self.buffer.mark_sent(seq, now_us);
                return self.buffer.get(seq);
            }
        }
        None
    }

    /// Next control body (`PROBE`) to seal and send.
    pub fn poll_transmit(&mut self) -> Option<Body<'static>> {
        self.transmit.pop_front()
    }

    /// When [`Self::poll`] must run next. `Some(0)` while retransmits or
    /// bodies are queued.
    pub fn next_timeout(&self) -> Option<u64> {
        if !self.resend.is_empty() || !self.transmit.is_empty() {
            return Some(0);
        }
        let expiry = self.buffer.next_expiry_us(self.rtt.srtt_us());
        Some(
            expiry
                .unwrap_or(u64::MAX)
                .min(self.tail_probe_due_us().unwrap_or(u64::MAX))
                .min(
                    probe_due_us(
                        self.config.probe_active_window_us,
                        self.last_data_us,
                        self.prober.next_due_us(),
                    )
                    .unwrap_or(u64::MAX),
                ),
        )
    }
}

#[cfg(test)]
mod tests;
