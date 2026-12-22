// SPDX-License-Identifier: MIT
use super::*;

// ---------- rate control hooks (SWIRL-44) ----------

/// One `DATA` packet as the server opened it: what the ingest has per
/// packet.
#[derive(Debug, Clone, Copy)]
pub struct DataArrival {
    /// Server clock, µs.
    pub now_us: u64,
    pub header: MediaHeader,
    pub payload_len: usize,
    /// Datagram size on the wire (clear header + body + tag).
    pub wire_len: usize,
    /// From the clear header; tells originals from retransmits (§4.5).
    pub tx_counter: u64,
}

/// A playout event of the receiver, as the ingest sees it.
#[derive(Debug, Clone, Copy)]
pub enum PlayoutSignal {
    Released {
        frame_type: FrameType,
        capture_ts: u64,
        len: usize,
    },
    Late {
        frame_type: FrameType,
    },
    Lost {
        count: u32,
        frame_type: Option<FrameType>,
    },
}

/// A bitrate decision: the server sends it as a `FEEDBACK`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RateDecision {
    /// Video encoder target; 0 = no target in this message.
    pub target_kbps: u32,
    /// Link stats for the `FEEDBACK` (one link).
    pub recv_rate_kbps: u32,
    pub loss_permyriad: u16,
}

/// Server side of a bitrate controller. It gets what the real ingest has
/// (every opened `DATA` packet with its server arrival time, playout
/// events, the NACKs the receiver sent, and the [`Receiver`] itself for
/// RTT, playout clock and stats) and decides when to send a `FEEDBACK`.
pub trait ServerRateControl {
    fn on_data(&mut self, arrival: &DataArrival, rx: &Receiver);
    fn on_playout(&mut self, _now_us: u64, _event: &PlayoutSignal, _rx: &Receiver) {}
    /// The receiver sent a `NACK` for `seqs` seqs.
    fn on_nack(&mut self, _now_us: u64, _seqs: u32) {}
    /// Called every [`RcSetup::tick_us`] on the server clock. `Some` sends a
    /// sealed `FEEDBACK` on the downlink (it can be delayed or lost).
    fn poll(&mut self, now_us: u64, rx: &Receiver) -> Option<RateDecision>;
}

/// What the phone knows on its own, for a fallback when no `FEEDBACK`
/// arrives.
#[derive(Debug, Clone, Copy)]
pub struct PhoneView {
    /// Phone clock, µs.
    pub now_us: u64,
    /// Time since the last `FEEDBACK` / `ACK` arrived (`None`: none yet).
    pub since_feedback_us: Option<u64>,
    pub since_ack_us: Option<u64>,
    /// Bytes in the retransmit buffer (sent, not ACKed, still in time).
    pub unacked_bytes: usize,
    /// The phone's own probe RTT.
    pub srtt_us: u64,
    /// Last non-zero target from the server (0: none yet).
    pub server_target_kbps: u32,
    /// Target the encoder was last asked for.
    pub encoder_kbps: u32,
}

/// Phone-side fallback rule, called before every video frame. `Some`
/// asks the encoder for a new target. A `FEEDBACK` target from the
/// server is always applied when it arrives.
pub trait PhoneFallback {
    fn on_frame(&mut self, view: &PhoneView) -> Option<u32>;
}

/// No fallback: the phone only follows the server.
pub struct NoFallback;

impl PhoneFallback for NoFallback {
    fn on_frame(&mut self, _view: &PhoneView) -> Option<u32> {
        None
    }
}

/// Bitrate control for one run ([`run_rc`]).
pub struct RcSetup {
    pub server: Box<dyn ServerRateControl>,
    pub phone: Box<dyn PhoneFallback>,
    /// Encoder target at start, kbps.
    pub start_kbps: u32,
    /// Time from the request to the encoder producing frames at the new
    /// target (step change). Real MediaCodec behaviour is unknown.
    pub encoder_lag_us: u64,
    /// The server sends keyframe requests (`FEEDBACK` flag, at most one per
    /// second, as the ingest does) and the phone's next frame is a
    /// keyframe (the GOP restarts there).
    pub keyframe_requests: bool,
    /// Server controller poll interval.
    pub tick_us: u64,
}

/// What a video frame was for a decoder showing the released stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoMark {
    Key,
    Delta,
    /// Lost or late at its release time.
    Dropped,
}

/// Results of a run with bitrate control.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RcOutcome {
    /// Encoder target in effect, `(sim µs, video kbps)`, one entry per
    /// change (the first at 0).
    pub applied: Vec<(u64, u32)>,
    /// Encoder target requests: `(sim µs, kbps, from the phone fallback)`.
    pub requests: Vec<(u64, u32, bool)>,
    /// `FEEDBACK`s the server sent (and their datagram bytes) and the phone
    /// received.
    pub feedback_sent: u64,
    pub feedback_bytes: u64,
    pub feedback_received: u64,
    pub keyframe_requests_sent: u64,
    /// Keyframes the phone produced because of a request.
    pub forced_keyframes: u64,
    /// Sim times of the `FEEDBACK`s with a keyframe request and of the
    /// forced keyframes (SWIRL-182).
    pub keyframe_request_at: Vec<u64>,
    pub forced_key_at: Vec<u64>,
    /// Keyframes the phone made because its own retransmit buffer found a
    /// broken chain (`Sender::take_keyframe_needed`), and when.
    pub phone_forced_keyframes: u64,
    pub phone_forced_key_at: Vec<u64>,
    /// Video frames in release order, at their release (or drop) time.
    pub video: Vec<(u64, VideoMark)>,
    /// Uplink bottleneck: drop-tail drops, peak queue delay, sampled queue
    /// delay `(sim µs, µs)`.
    pub up_queue_drops: u64,
    pub up_peak_queue_us: u64,
    pub up_queue_trace: Vec<(u64, u32)>,
    /// Uplink `DATA` datagram bytes sent: originals and retransmits.
    pub data_wire_bytes: u64,
    pub retransmit_wire_bytes: u64,
}

// ---------- scenario ----------

#[derive(Debug, Clone)]
pub struct Scenario {
    pub name: &'static str,
    pub seed: u64,
    /// Media is generated for `0..duration_us`.
    pub duration_us: u64,
    pub config: ReliabilityConfig,
    pub up: LinkSpec,
    pub down: LinkSpec,
    /// Phone clock rate error in ppm (positive: phone clock runs fast).
    pub phone_drift_ppm: i64,
    pub video_bps: u64,
    /// Chance that the phone sends a `DATA` packet twice, sealed twice (new
    /// counter each), as the bonding scheduler does on two links.
    pub duplicate_sends: f64,
    /// The phone announces its `first_seq` in `LINK_HELLO`.
    pub hello: bool,
    /// The first this many `LINK_HELLO`s are dropped before the link.
    pub drop_first_hellos: u64,
    /// The first this many original `DATA` sends are dropped before the
    /// link (retransmits are not).
    pub drop_first_data: u64,
    /// A second uplink (path B) for original `DATA` (see the module docs).
    pub second_up: Option<LinkSpec>,
    /// Share of the original `DATA` packets sent on `second_up`.
    pub second_share: f64,
    /// From this sim time on the scheduler parks path B: no `DATA` on it.
    pub second_parked_from: Option<u64>,
    /// Video frames per second, frames per GOP and keyframe size in delta
    /// frames (60, 120 and 6 by default; the S24 sends 30, 60 and about
    /// 6.5, SWIRL-159).
    pub video_fps: u64,
    pub gop_frames: u64,
    pub key_factor: u64,
    /// How the receiver estimates the deadline of a missing seq
    /// (SWIRL-136); `None`: the receiver's default.
    pub gap_deadline: Option<GapDeadline>,
    /// FEC in the loop (SWIRL-281); `None`: the rule runs as a shadow only.
    pub fec: Option<FecSim>,
}

impl Scenario {
    /// 5 % loss each way, ±20 ms jitter, 25 ms one-way (50 ms RTT), 2 s
    /// latency, 60 s.
    pub fn baseline(name: &'static str, seed: u64) -> Self {
        Self {
            name,
            seed,
            duration_us: 60_000_000,
            config: ReliabilityConfig::default(),
            up: LinkSpec::new(25_000, 20_000, 0.05),
            down: LinkSpec::new(25_000, 20_000, 0.05),
            phone_drift_ppm: 0,
            video_bps: 6_000_000,
            duplicate_sends: 0.0,
            hello: true,
            drop_first_hellos: 0,
            drop_first_data: 0,
            second_up: None,
            second_share: 0.0,
            second_parked_from: None,
            video_fps: 60,
            gop_frames: 120,
            key_factor: 6,
            gap_deadline: None,
            fec: None,
        }
    }

    /// Bonding over two paths: 5 % loss each way, original `DATA` split
    /// evenly between path A (20 ms one-way, ±5 ms) and path B (80 ms
    /// one-way, ±5 ms); retransmits, probes and the return path on A.
    pub fn two_path(name: &'static str, seed: u64) -> Self {
        Self {
            up: LinkSpec::new(20_000, 5_000, 0.05),
            down: LinkSpec::new(20_000, 5_000, 0.05),
            second_up: Some(LinkSpec::new(80_000, 5_000, 0.05)),
            second_share: 0.5,
            ..Self::baseline(name, seed)
        }
    }
}

// ---------- results ----------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SentFrame {
    pub frame_seq: u32,
    pub capture_sim_us: u64,
    pub capture_ts: u64,
    pub frame_type: FrameType,
    pub len: usize,
    pub hash: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Released {
    pub frame_seq: u32,
    pub at_sim_us: u64,
    pub capture_ts: u64,
    pub frame_type: FrameType,
    pub len: usize,
    pub hash: u64,
    /// Release time minus the receiver's release time for the frame, at the
    /// moment of release (0 = exactly on time).
    pub lateness_us: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
    pub sent: Vec<SentFrame>,
    pub released: Vec<Released>,
    pub lost_events: Vec<(u32, u32, Option<FrameType>)>,
    pub late_events: Vec<u32>,
    pub keyframe_events: u64,
    /// Datagrams the opener rejected as replays (network duplicates).
    pub replays_rejected: u64,
    /// Any other open error. Must stay 0: it would mean a reused counter
    /// or a broken packet.
    pub open_errors: u64,
    /// Fastest one-way delay of any `DATA` packet (arrival − capture, sim
    /// time).
    pub min_data_owd_us: u64,
    pub sender: SenderStats,
    pub receiver: ReceiverStats,
    /// Datagrams sent and dropped on the uplink, both paths.
    pub up_sent: u64,
    pub up_dropped: u64,
    /// Of those, on path B.
    pub second_sent: u64,
    pub second_dropped: u64,
    /// Retransmits of a seq whose original (or a duplicate send) was or
    /// will be delivered (ground truth).
    pub spurious_retransmits: u64,
    /// Retransmits of a seq an earlier retransmit was or will be delivered
    /// for (ground truth).
    pub redundant_retransmits: u64,
    /// Receiver reorder window at the end.
    pub final_reorder_window_us: u64,
    /// For every `DATA` packet whose original never arrived: sim time from
    /// the original send to the arrival of the first retransmit.
    pub recovery_us: Vec<u64>,
    /// `DATA` datagrams (originals and retransmits) the uplink dropped.
    pub up_data_dropped: u64,
    /// Original `DATA` sends dropped on purpose (`drop_first_data`).
    pub forced_data_drops: u64,
    pub hellos_sent: u64,
    pub hellos_received: u64,
    pub down_sent: u64,
    pub down_dropped: u64,
    pub sender_srtt_us: u64,
    pub receiver_srtt_us: u64,
    /// Receiver playout offset at the end, converted to sim time (= the
    /// fastest one-way delay it found).
    pub final_offset_sim_us: i64,
    /// Clock sync at the end of the run (SWIRL-101): the server's estimate
    /// of the phone clock and the phone's estimate of the server clock,
    /// each as `(estimate − true offset, uncertainty)` in µs.
    pub server_sync: Option<(i64, u64)>,
    pub phone_sync: Option<(i64, u64)>,
    /// Bitrate control results ([`run_rc`] only).
    pub rc: Option<RcOutcome>,
    /// Uplink datagram bytes of retransmits (NACK answers and tail probes).
    pub retransmit_wire_bytes: u64,
    /// Every `NACK` the phone opened, with what its retransmit buffer did
    /// with it (SWIRL-136).
    pub nacks_at_phone: Vec<NackAtPhone>,
    /// Sim times of the `KeyframeNeeded` events and of the server steps
    /// that gave up seqs (SWIRL-182; also on a `CMD_GONE`, SWIRL-284).
    pub keyframe_needed_at: Vec<u64>,
    pub give_up_at: Vec<u64>,
    /// Every retransmit the phone sent: `(sim µs, frame_seq, frame_type)`.
    pub retransmitted: Vec<(u64, u32, FrameType)>,
    /// FEC (SWIRL-281), also the shadow rule of runs without it.
    pub fec: FecOutcome,
}

/// One `NACK` as the phone handled it (SWIRL-136): what was asked and what
/// the retransmit buffer still held.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NackAtPhone {
    pub at_sim_us: u64,
    /// Seqs the NACK asked for.
    pub seqs: u64,
    /// Of those: resent, not (or no longer) held, removed as expired,
    /// suppressed (resent less than one SRTT ago).
    pub resent: u64,
    pub not_found: u64,
    pub expired: u64,
    pub suppressed: u64,
    /// Packets in the retransmit buffer after the NACK.
    pub buffered_after: usize,
}

impl Outcome {
    /// Fraction of sent frames that were released complete.
    pub fn delivered(&self) -> f64 {
        self.released.len() as f64 / self.sent.len() as f64
    }

    /// `DATA` packets that never arrived the first time they were sent
    /// (dropped by the link, retransmits included, or on purpose).
    pub fn data_lost(&self) -> u64 {
        self.up_data_dropped + self.forced_data_drops
    }

    /// Retransmits per lost `DATA` packet.
    pub fn retransmit_ratio(&self) -> f64 {
        self.sender.retransmit.retransmitted as f64 / self.data_lost().max(1) as f64
    }

    /// Retransmits that repaired a real loss (neither spurious nor
    /// redundant).
    pub fn needed_retransmits(&self) -> u64 {
        self.sender.retransmit.retransmitted
            - self.spurious_retransmits
            - self.redundant_retransmits
    }

    /// Mean and maximum of [`Self::recovery_us`], µs.
    pub fn recovery_mean_max_us(&self) -> (u64, u64) {
        let n = self.recovery_us.len().max(1) as u64;
        let sum: u64 = self.recovery_us.iter().sum();
        (sum / n, self.recovery_us.iter().copied().max().unwrap_or(0))
    }

    pub fn summary(&self, name: &str) -> String {
        let s = &self.sender.retransmit;
        let g = &self.receiver.gaps;
        let ro = &g.reorder;
        let max_late = self
            .released
            .iter()
            .map(|r| r.lateness_us)
            .max()
            .unwrap_or(0);
        format!(
            "[{name}] frames {}/{} released ({:.3} %), lost {} late {} keyframe_req {} | \
             up pkts {} (dropped {}, DATA dropped {} + forced {}), retransmits {} \
             ({:.2} per lost DATA; spurious {} redundant {}; tail probes {}, suppressed {}, \
             expired {}), NACK pkts {} seqs {}, ACKs {}, given up {}, too-late pkts {} | \
             reorder window {} us (samples {}, spurious NACKs {}, max sample {} us), \
             recovery mean {} us max {} us | \
             srtt phone {} ms server {} ms, offset {} us (fastest DATA {} us), \
             replays rejected {}, max release lateness {} us",
            self.released.len(),
            self.sent.len(),
            100.0 * self.delivered(),
            self.receiver.playout.lost,
            self.receiver.playout.late,
            self.keyframe_events,
            self.up_sent,
            self.up_dropped,
            self.up_data_dropped,
            self.forced_data_drops,
            s.retransmitted,
            self.retransmit_ratio(),
            self.spurious_retransmits,
            self.redundant_retransmits,
            s.tail_probes,
            s.suppressed,
            s.expired,
            g.nack_packets,
            g.nacked_seqs,
            g.ack_packets,
            g.given_up,
            self.receiver.too_late_packets,
            self.final_reorder_window_us,
            ro.samples,
            ro.spurious,
            ro.max_sample_us,
            self.recovery_mean_max_us().0,
            self.recovery_mean_max_us().1,
            self.sender_srtt_us / 1000,
            self.receiver_srtt_us / 1000,
            self.final_offset_sim_us,
            self.min_data_owd_us,
            self.replays_rejected,
            max_late,
        )
    }
}
