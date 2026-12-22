// SPDX-License-Identifier: MIT
//! Receive side of one session direction: gap tracking (NACK/ACK),
//! reassembly, playout and RTT probing.

use std::collections::VecDeque;

use crate::body::{Body, LinkHello, Nack, Probe};
use crate::error::ConfigError;
use crate::fec::FecRepair;
use crate::frag::{PushOutcome, Reassembler, ReassemblerConfig, ReassemblerStats};
use crate::header::PacketType;
use crate::media::MediaPacket;

use super::clock::PlayoutClock;
use super::clock_sync::{ClockSync, ClockSyncStats};
use super::config::ReliabilityConfig;
use super::fec_rx::{FecRx, FecRxStats};
use super::gaps::{GapDeadline, GapStats, GapTracker, SeqStatus};
use super::playout::{Playout, PlayoutStats, ReceiverEvent};
use super::rtt::{
    ProbeSample, Prober, ProberStats, RttEstimator, probe_due_us, probe_reply, probing_allowed,
};

/// Counters since creation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ReceiverStats {
    /// `DATA` packets handed to [`Receiver::on_data`].
    pub data_packets: u64,
    /// Packets that arrived after their frame's release time; dropped
    /// before reassembly.
    pub too_late_packets: u64,
    /// Packets whose frame would be released more than the budget plus
    /// 5 s after its arrival; dropped before reassembly (SWIRL-454).
    pub too_early_packets: u64,
    pub gaps: GapStats,
    pub reassembly: ReassemblerStats,
    pub playout: PlayoutStats,
    pub probes: ProberStats,
    pub clock_sync: ClockSyncStats,
    pub fec: FecRxStats,
}

/// Receiver of one session direction (the server for phone media, the
/// phone for the return feed). Sans-IO: it never touches a socket or a
/// clock.
///
/// Use it like this, with `now_us` from one monotonic microsecond clock:
///
/// 1. Open each datagram with the [`Opener`](crate::Opener) and pass
///    `DATA` bodies to [`Self::on_data`], `PROBE` bodies to
///    [`Self::on_probe`] and `LINK_HELLO` bodies to
///    [`Self::on_link_hello`].
/// 2. Call [`Self::poll`] after that, and whenever the time from
///    [`Self::next_timeout`] is reached.
/// 3. After each poll, seal and send every body from
///    [`Self::poll_transmit`] (`ACK`, `NACK`, `PROBE`) and handle every
///    [`ReceiverEvent`] from [`Self::poll_event`].
#[derive(Debug)]
pub struct Receiver {
    config: ReliabilityConfig,
    gaps: GapTracker,
    reassembler: Reassembler,
    clock: PlayoutClock,
    playout: Playout,
    prober: Prober,
    rtt: RttEstimator,
    /// The peer's clock, from the probe replies (§4.8).
    clock_sync: ClockSync,
    fec: FecRx,
    transmit: VecDeque<Body<'static>>,
    data_packets: u64,
    too_late_packets: u64,
    too_early_packets: u64,
    /// Arrival of the last `DATA` (for `probe_active_window_us`).
    last_data_us: Option<u64>,
    /// The caller probes ([`Self::set_external_probing`]).
    external_probing: bool,
}

/// A frame released more than `latency + this` after its packet arrives is
/// dropped, so a peer cannot park frames until the session ends
/// (SWIRL-454). Honest packets get there only when the path got faster than
/// the playout clock's offset, such as a session that started in a queue
/// (SWIRL-196, ~1 s seen); 5 s leaves room for that, and the clock slews
/// down meanwhile.
const TOO_EARLY_SLACK_US: u64 = 5_000_000;

/// Incomplete frames per second of frame age the reassembler keeps: 60 fps
/// video plus about 50 audio frames, with margin.
const FRAMES_PER_AGE_SECOND: u64 = 120;

/// Reassembly limits for a `latency_us` budget. Deadline eviction does the
/// real work; the age limit (budget + 1 s) is a backstop, and the frame
/// count must cover that age, or a 10 s budget (SWIRL-374) on a slow link
/// would evict frames that still complete. The byte cap (16 MiB) holds about
/// 16 s of 8 Mbit/s media, so it stays as it is.
fn reassembler_config(latency_us: u64) -> ReassemblerConfig {
    let max_frame_age_us = latency_us + 1_000_000;
    let default = ReassemblerConfig::default();
    let by_age = (max_frame_age_us * FRAMES_PER_AGE_SECOND / 1_000_000) as usize;
    ReassemblerConfig {
        max_frames_in_flight: default.max_frames_in_flight.max(by_age),
        max_frame_age_us,
        ..default
    }
}

impl Receiver {
    pub fn new(config: ReliabilityConfig) -> Result<Self, ConfigError> {
        Self::with_latency_max(config, config.latency_us)
    }

    /// A receiver whose budget may later move between `config.latency_us`
    /// and `max_latency_us` ([`Self::set_latency_us`], SWIRL-375). The
    /// reassembler's age backstop and the FEC body store are sized for the
    /// max; the gap tracker keeps the start budget's reorder-window cap.
    pub fn with_latency_max(
        config: ReliabilityConfig,
        max_latency_us: u64,
    ) -> Result<Self, ConfigError> {
        config.validate()?;
        let max = ReliabilityConfig {
            latency_us: max_latency_us,
            ..config
        };
        max.validate()?;
        let max_latency_us = max_latency_us.max(config.latency_us);
        let reassembler = Reassembler::new(reassembler_config(max_latency_us));
        Ok(Self {
            gaps: GapTracker::new(&config),
            reassembler,
            clock: PlayoutClock::new(&config),
            playout: Playout::new(
                config.max_held_frames,
                config.max_held_bytes,
                config.max_feeds,
            ),
            prober: Prober::new(config.probe_interval_us, config.max_outstanding_probes),
            rtt: RttEstimator::new(config.initial_rtt_us),
            clock_sync: ClockSync::new(),
            fec: FecRx::new(max_latency_us),
            transmit: VecDeque::new(),
            data_packets: 0,
            too_late_packets: 0,
            too_early_packets: 0,
            last_data_us: None,
            external_probing: false,
            config,
        })
    }

    pub fn config(&self) -> &ReliabilityConfig {
        &self.config
    }

    /// The latency budget in use (starts at `config().latency_us`).
    pub fn latency_us(&self) -> u64 {
        self.config.latency_us
    }

    /// Moves the latency budget (SWIRL-375). Raising it only delays the
    /// frames still held. Lowering it drops every held complete frame whose
    /// new release time is already past `now_us` (reported
    /// [`ReceiverEvent::Lost`], video ones raise
    /// [`ReceiverEvent::KeyframeNeeded`]) instead of releasing them in a
    /// burst; incomplete frames past the new deadline go at the next
    /// [`Self::poll`]. Returns the frames dropped. The caller keeps the
    /// value within the range the receiver was built for.
    pub fn set_latency_us(&mut self, latency_us: u64, now_us: u64) -> u64 {
        let lower = latency_us < self.config.latency_us;
        self.config.latency_us = latency_us;
        self.gaps.set_latency_us(latency_us);
        if !lower {
            return 0;
        }
        let clock = &self.clock;
        self.playout
            .drop_due(now_us, |c| clock.release_at(c, latency_us))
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

    pub fn clock(&self) -> &PlayoutClock {
        &self.clock
    }

    /// The reorder window in use: how long a gap waits before its first
    /// NACK (§4.5).
    pub fn reorder_window_us(&self) -> u64 {
        self.gaps.reorder_window_us(self.rtt.min_us())
    }

    /// Measured time from a NACK to the arrival of the retransmit it
    /// caused; the NACK retry interval follows its RTO (§4.5).
    pub fn repair_rtt(&self) -> &RttEstimator {
        self.gaps.repair_rtt()
    }

    pub fn stats(&self) -> ReceiverStats {
        ReceiverStats {
            data_packets: self.data_packets,
            too_late_packets: self.too_late_packets,
            too_early_packets: self.too_early_packets,
            gaps: self.gaps.stats(),
            reassembly: self.reassembler.stats(),
            playout: self.playout.stats(),
            probes: self.prober.stats(),
            clock_sync: self.clock_sync.stats(),
            fec: self.fec.stats(),
        }
    }

    /// Frames still to come out: complete ones waiting for their release
    /// time and incomplete ones before their deadline.
    pub fn holds_frames(&self) -> bool {
        self.playout.held() > 0 || self.reassembler.frames_in_flight() > 0
    }

    /// `(capture before its gap, capture its give-up deadline is taken
    /// from)` of the oldest missing packet; `None`: none missing.
    pub fn oldest_gap_bounds(&self) -> Option<(u64, u64)> {
        self.gaps.oldest_missing_bounds()
    }

    /// Local release time of a frame captured at `capture_ts`.
    pub fn release_at(&self, capture_ts: u64) -> Option<u64> {
        self.clock.release_at(capture_ts, self.config.latency_us)
    }

    /// Whether the feed needs a keyframe (see [`ReceiverEvent::KeyframeNeeded`]).
    pub fn keyframe_needed(&self, feed_id: u8) -> bool {
        self.playout.keyframe_needed(feed_id)
    }

    pub fn clear_keyframe_needed(&mut self, feed_id: u8) {
        self.playout.clear_keyframe_needed(feed_id);
    }

    /// Picks how the deadline of a missing seq is estimated (outage tests
    /// only, SWIRL-136; see [`GapDeadline`]).
    #[doc(hidden)]
    pub fn set_gap_deadline(&mut self, estimate: GapDeadline) {
        self.gaps.set_deadline_estimate(estimate);
    }

    /// Handles one opened `DATA` packet (original, retransmit or
    /// duplicate). `tx_counter` is the packet's transmit counter from the
    /// clear header ([`Packet::tx_counter`](crate::Packet) after
    /// [`Opener::open`](crate::Opener::open)); it tells originals from
    /// retransmits for the reorder window (§4.5).
    pub fn on_data(&mut self, packet: &MediaPacket<'_>, tx_counter: u64, now_us: u64) {
        self.data_packets += 1;
        self.last_data_us = Some(now_us);
        let h = &packet.header;
        self.clock.observe(now_us, h.capture_ts);
        if self
            .gaps
            .on_packet(h.seq, h.frag_index, h.capture_ts, tx_counter, now_us)
            == SeqStatus::Duplicate
        {
            return;
        }
        if self.fec.has_pending() {
            // A later packet or time may settle a block (FEC-aware NACK).
            self.gaps.wake(now_us);
        }
        let rebuilt = match self.gaps.ext(h.seq) {
            Some(ext) => self.fec.on_data(ext, packet, tx_counter, now_us),
            None => Vec::new(),
        };
        self.deliver(packet, now_us);
        self.deliver_rebuilt(rebuilt, now_us);
    }

    /// Handles one opened `FEC_REPAIR` (§4.5): rebuilds lost `DATA` of its
    /// block once enough shards are in and hands them on like `DATA` that
    /// arrived, flagged as rebuilt ([`FecRxStats::rebuilt`]: no arrival
    /// time, no RTT or repair sample, lost for congestion). Repairs have no
    /// media seq: no gaps, no ACK ranges. A repair before any `DATA` is
    /// dropped.
    pub fn on_fec_repair(&mut self, repair: &FecRepair<'_>, tx_counter: u64, now_us: u64) {
        let rebuilt = match self.gaps.ext(repair.first_seq) {
            Some(first) => self.fec.on_repair(first, repair, tx_counter, now_us),
            None => {
                self.fec.on_repair_without_data();
                return;
            }
        };
        self.gaps.wake(now_us);
        self.deliver_rebuilt(rebuilt, now_us);
    }

    /// The ingest asks the phone for FEC (parity > 0): keep `DATA` bodies
    /// from now on, so the first block can be rebuilt too. Off: bodies are
    /// kept only within 5 s of the last repair; a session that never sees
    /// FEC copies nothing.
    pub fn set_fec_active(&mut self, on: bool) {
        self.fec.set_active(on);
    }

    fn deliver_rebuilt(&mut self, rebuilt: Vec<(u64, Vec<u8>)>, now_us: u64) {
        for (ext, bytes) in rebuilt {
            let packet = match Body::decode(PacketType::Data, &bytes) {
                Ok(Body::Data(p)) if p.header.seq == ext as u32 => p,
                _ => {
                    self.fec.note_rebuilt(false);
                    continue;
                }
            };
            let h = &packet.header;
            if self
                .gaps
                .on_rebuilt(h.seq, h.frag_index, h.capture_ts, now_us)
                == SeqStatus::Duplicate
            {
                continue;
            }
            self.fec.note_rebuilt(true);
            self.deliver(&packet, now_us);
        }
    }

    /// Passes a new `DATA` (arrived or rebuilt) to reassembly and playout.
    fn deliver(&mut self, packet: &MediaPacket<'_>, now_us: u64) {
        let h = &packet.header;
        // `Old` packets still go on: a seq given up on an early deadline
        // estimate may still make its frame's real deadline.
        let Some(release_at) = self.release_at(h.capture_ts) else {
            return;
        };
        if now_us > release_at {
            self.too_late_packets += 1;
            return;
        }
        // The current budget, so a grow (SWIRL-375) raises the cap with it.
        let cap = now_us
            .saturating_add(self.config.latency_us)
            .saturating_add(TOO_EARLY_SLACK_US);
        if release_at > cap {
            self.too_early_packets += 1;
            return;
        }
        if let PushOutcome::Complete(frame) = self.reassembler.push(h, packet.payload, now_us) {
            self.playout.insert(frame, release_at, now_us);
        }
    }

    /// Handles one opened `LINK_HELLO`: takes the sender's `first_seq`, so
    /// `DATA` lost before the first packet that arrives is NACKed too (see
    /// [`Self::set_first_seq`]).
    pub fn on_link_hello(&mut self, hello: &LinkHello, now_us: u64) {
        self.set_first_seq(hello.first_seq, now_us);
    }

    /// Handles the payload of an opened `CONTROL`
    /// [`CMD_GONE`](crate::CMD_GONE): the sender will not resend these
    /// seqs (SWIRL-284), so the missing ones among them are given up now
    /// instead of NACKed until their deadline. A malformed payload is
    /// ignored.
    pub fn on_gone(&mut self, payload: &[u8]) {
        if let Some(gone) = Nack::from_gone_payload(payload) {
            self.gaps.on_gone(&gone);
        }
    }

    /// Sets the sender's first media seq of the session. Gap tracking
    /// starts there if this comes before the first ACK and is within
    /// `max_tracked_seqs` of the packets seen; otherwise it is ignored and
    /// tracking starts at the first packet's frame (§4.5).
    pub fn set_first_seq(&mut self, first_seq: u32, now_us: u64) {
        self.gaps.set_first_seq(first_seq, now_us);
    }

    /// The caller runs the RTT probes itself, for example one prober per
    /// link of a bonded session (SWIRL-202): [`Self::poll`] sends no probe
    /// requests from now on. The caller hands in the RTT the gap tracker
    /// uses with [`Self::set_rtt`] and clock samples with
    /// [`Self::on_clock_sample`]; [`Self::on_probe`] still works for
    /// requests and for replies to probes this receiver sent before.
    pub fn set_external_probing(&mut self) {
        self.external_probing = true;
    }

    /// Replaces the RTT estimate the gap tracker uses (NACK timing, the
    /// reorder window's floor, give-up), with [`Self::set_external_probing`].
    pub fn set_rtt(&mut self, rtt: RttEstimator) {
        self.rtt = rtt;
    }

    /// Handles one opened `PROBE`: answers requests, measures replies.
    pub fn on_probe(&mut self, probe: &Probe, now_us: u64) {
        if probe.is_reply {
            if let Some(sample) = self.prober.on_reply_sample(probe, now_us) {
                self.rtt.on_sample(sample.rtt_us());
                self.on_clock_sample(&sample);
            }
        } else if let Some(reply) = probe_reply(probe, now_us) {
            self.transmit.push_back(Body::Probe(reply));
        }
    }

    /// Adds a round trip this receiver's own prober did not send to the
    /// clock estimate ([`Self::clock_sync`]) only, not to the RTT. For
    /// probes the caller matches itself, such as a plugin's heartbeat
    /// `PROBE` (the peer answers it like any probe request, on the same
    /// clock), so the estimate exists before media flows.
    ///
    /// A restart of the estimate (a peer clock step, §4.8) also restarts
    /// the playout clock's baseline (SWIRL-189): the step is followed at
    /// the slew rate instead of being held as queueing.
    pub fn on_clock_sample(&mut self, sample: &ProbeSample) {
        let resets = self.clock_sync.stats().resets;
        self.clock_sync.on_sample(sample);
        if self.clock_sync.stats().resets != resets {
            self.clock.on_peer_clock_step();
        }
    }

    /// Runs all timers: drops frames past their deadline, sends NACKs,
    /// ACKs and probes, releases due frames.
    pub fn poll(&mut self, now_us: u64) {
        let latency = self.config.latency_us;
        let clock = &self.clock;
        if let Some(cutoff) = clock.capture_cutoff(now_us, latency) {
            for e in self.reassembler.evict_captured_before(cutoff) {
                self.playout
                    .lost_incomplete(e.feed_id, e.frame_seq, e.frame_type);
            }
        }
        self.fec.expire(now_us);
        let fec = &self.fec;
        for nack in self.gaps.poll_held(
            now_us,
            &self.rtt,
            |c| clock.release_at(c, latency),
            |ext, window| fec.hold(ext, window),
        ) {
            self.transmit.push_back(Body::Nack(nack));
        }
        if let Some(ack) = self.gaps.poll_ack(now_us, self.config.ack_interval_us) {
            self.transmit.push_back(Body::Ack(ack));
        }
        if !self.external_probing
            && probing_allowed(
                self.config.probe_active_window_us,
                self.last_data_us,
                now_us,
            )
            && let Some(probe) = self.prober.poll(now_us)
        {
            self.transmit.push_back(Body::Probe(probe));
        }
        self.playout.poll(now_us, |c| clock.release_at(c, latency));
    }

    /// Next control body to seal and send.
    pub fn poll_transmit(&mut self) -> Option<Body<'static>> {
        self.transmit.pop_front()
    }

    /// Next output event.
    pub fn poll_event(&mut self) -> Option<ReceiverEvent> {
        self.playout.pop_event()
    }

    /// When [`Self::poll`] must run next.
    pub fn next_timeout(&self) -> Option<u64> {
        let latency = self.config.latency_us;
        let clock = &self.clock;
        let release = |c| clock.release_at(c, latency);
        [
            self.gaps.next_timeout(),
            probe_due_us(
                self.config.probe_active_window_us,
                self.last_data_us,
                self.prober.next_due_us(),
            )
            .filter(|_| !self.external_probing),
            self.playout.next_due(release),
            self.reassembler
                .oldest_incomplete_capture_ts()
                .and_then(release)
                .map(|t| t.saturating_add(1)),
        ]
        .into_iter()
        .flatten()
        .min()
    }
}

#[cfg(test)]
mod fec_tests;
#[cfg(test)]
mod limits_tests;
#[cfg(test)]
mod tests;
