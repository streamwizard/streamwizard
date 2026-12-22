// SPDX-License-Identifier: MIT
//! FEC in the simulation (SWIRL-281).
//!
//! The server runs the real parity rule ([`FecControl`]) in every run, fed
//! like the ingest feeds it (every `DATA` that is not a copy, copies for
//! link liveness, the paths' delay spread, RTT, budget, reorder window;
//! never congested: the plain simulation has no bitrate
//! controller). Without [`Scenario::fec`] it is only a shadow: its parity
//! is recorded ([`FecOutcome::max_pct`]) and no `FEEDBACK` is sent, and
//! [`Sim::run`] asserts it stayed 0. The phone's fallback (20 % after 1 s
//! without `FEEDBACK` or `ACK`) runs in every run, as on a real phone, so
//! a run whose return path is silent that long sends repairs.
//!
//! With [`FecSim`] the server sends a `FEEDBACK` (target 0, so no bitrate
//! change) every 100 ms and at once on a change, carrying the parity
//! (`control: false`: always 0, FEC forced off) and turns the receiver's
//! FEC buffer on. The phone keeps the last value (at least 20 % after 1 s
//! without `FEEDBACK` or `ACK`, the real sender's fallback) and protects frames with
//! the same core as the real sender ([`fec_fragment_size`],
//! [`fec_encode_frame`]); audio goes again 30 ms later. The repair
//! scheduling of the real sender (pacer, link choice) is not modelled:
//! repairs go right after their frame on path A.

use protocol::reliability::{FecControl, GapStats};

use super::*;

/// FEC for one run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FecSim {
    /// The rule decides the parity; `false`: the `FEEDBACK` says 0.
    pub control: bool,
}

/// What FEC did in a run.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FecOutcome {
    /// Highest parity the rule chose (also in shadow runs).
    pub max_pct: u8,
    /// Sim time the rule first turned FEC on.
    pub on_at: Option<u64>,
    /// The rule's parity at each whole second (`[n]`: at `n` s).
    pub pct_by_second: Vec<u8>,
    pub feedback_sent: u64,
    pub repairs_sent: u64,
    pub audio_copies: u64,
    /// The phone's fallback (1 s without `FEEDBACK` or `ACK`) raised the
    /// parity.
    pub fallback_used: bool,
    /// When the fallback first fired, and the last `FEEDBACK`/`ACK` before
    /// it (`0`: none yet).
    pub fallback_at: Option<(u64, u64)>,
}

const FEEDBACK_INTERVAL_US: u64 = 100_000;
const AUDIO_COPY_DELAY_US: u64 = 30_000;
/// `sender::bitrate::SILENCE_US` (the sender crate is not a dependency here).
const FALLBACK_AFTER_US: u64 = 1_000_000;

#[derive(Debug, Default)]
pub(super) struct FecState {
    control: FecControl,
    /// The phone's last `fec_parity_pct` and when a `FEEDBACK` came.
    phone_pct: u8,
    phone_feedback_at: Option<u64>,
    phone_ack_at: Option<u64>,
    next_feedback_at: u64,
}

impl Sim {
    /// A `DATA` the receiver just took; `before`: its gap stats before.
    pub(super) fn fec_server_data(
        &mut self,
        now: u64,
        link: u8,
        seq: u32,
        counter: u64,
        before: GapStats,
    ) {
        let after = self.receiver.stats().gaps;
        let copy = after.duplicates > before.duplicates || after.old > before.old;
        if copy {
            self.fec.control.on_link_arrival(now, link);
        } else {
            self.fec.control.on_data(now, link, seq, counter, false);
        }
    }

    /// Runs the rule; with [`Scenario::fec`] sends the `FEEDBACK`.
    pub(super) fn fec_server_step(&mut self, t: u64) {
        let now = Self::server_now(t);
        if let Some(b) = &self.sc.second_up {
            // The RTT difference of the two paths, as the ingest takes it
            // (both return on the down link).
            let down = self.sc.down.delay_us;
            let spread = (b.delay_us + down).abs_diff(self.sc.up.delay_us + down);
            self.fec.control.set_delay_spread_us(spread);
        }
        let rx = &self.receiver;
        let changed = self.fec.control.update(
            now,
            rx.config().latency_us,
            rx.rtt().srtt_us(),
            rx.reorder_window_us(),
        );
        let pct = self.fec.control.pct();
        self.out.fec.max_pct = self.out.fec.max_pct.max(pct);
        let secs = &mut self.out.fec.pct_by_second;
        if t >= secs.len() as u64 * 1_000_000 {
            secs.push(pct);
        }
        if pct > 0 && self.out.fec.on_at.is_none() {
            self.out.fec.on_at = Some(t);
        }
        let Some(sim) = self.sc.fec else {
            return;
        };
        let changed = changed.is_some() && sim.control;
        if changed {
            self.receiver.set_fec_active(pct > 0);
        }
        if !changed && t < self.fec.next_feedback_at {
            return;
        }
        self.fec.next_feedback_at = t + FEEDBACK_INTERVAL_US;
        let fb = Body::Feedback(Feedback {
            target_bitrate_kbps: 0,
            keyframe_request: false,
            links: Vec::new(),
            fec_parity_pct: Some(if sim.control { pct } else { 0 }),
            latency_ms: None,
        });
        let d = Self::seal(&self.server_keys.sealer, fb);
        self.out.fec.feedback_sent += 1;
        self.send_down(t, d);
    }

    pub(super) fn fec_phone_ack(&mut self, t: u64) {
        self.fec.phone_ack_at = Some(t);
    }

    pub(super) fn fec_phone_feedback(&mut self, t: u64, fb: &Feedback) {
        if let Some(p) = fb.fec_parity_pct {
            self.fec.phone_pct = p;
        }
        self.fec.phone_feedback_at = Some(t);
    }

    /// The parity the phone protects a frame with now.
    pub(super) fn fec_phone_pct(&mut self, t: u64) -> u8 {
        // The sender's `BitrateControl::in_fallback` rule: a step 1 s after
        // the later of the last FEEDBACK/ACK and the start of sending, until
        // the next FEEDBACK or ACK. The simulated phone sends from 0 on, all
        // the time, and has no bitrate floor (where the real one takes no
        // step). Every run, also without `Scenario::fec`: a real phone
        // falls back whether or not the ingest ever asked for FEC.
        let heard = self
            .fec
            .phone_feedback_at
            .max(self.fec.phone_ack_at)
            .unwrap_or(0);
        let fallback = t >= heard + FALLBACK_AFTER_US;
        let pct = fec_effective_pct(self.fec.phone_pct, fallback);
        if fallback && self.out.fec.fallback_at.is_none() {
            self.out.fec.fallback_at = Some((t, heard));
        }
        self.out.fec.fallback_used |= pct > self.fec.phone_pct;
        pct
    }

    /// The repairs of a frame, right after its `DATA`, on path A.
    pub(super) fn fec_send_repairs(&mut self, t: u64, first_seq: u32, bodies: &[Vec<u8>], pct: u8) {
        let refs: Vec<&[u8]> = bodies.iter().map(Vec::as_slice).collect();
        for block in fec_encode_frame(first_seq, &refs, pct) {
            for r in block.repairs() {
                let d = Self::seal(&self.phone_keys.sealer, Body::FecRepair(r));
                self.out.fec.repairs_sent += 1;
                self.send_up(t, d, false, false);
            }
        }
    }

    /// Queues the copy of an audio `DATA` body.
    pub(super) fn fec_queue_audio_copy(&mut self, t: u64, body: Vec<u8>) {
        self.push(t + AUDIO_COPY_DELAY_US, Kind::AudioCopy(body));
    }

    pub(super) fn fec_audio_copy(&mut self, t: u64, body: &[u8]) {
        let Ok(b) = Body::decode(PacketType::Data, body) else {
            return;
        };
        let d = Self::seal(&self.phone_keys.sealer, b);
        self.out.fec.audio_copies += 1;
        self.send_up(t, d, false, false);
    }
}

/// Encoded plaintext of a `DATA` body.
pub(super) fn data_body(p: &MediaPacket<'_>) -> Vec<u8> {
    let body = Body::Data(*p);
    let mut b = vec![0u8; body.encoded_len()];
    let n = body.encode(&mut b).expect("valid DATA");
    b.truncate(n);
    b
}

/// Video frames sent but never released, per minute of the run.
pub fn lost_video_per_min(o: &Outcome, duration_us: u64) -> f64 {
    let video = |t: FrameType| matches!(t, FrameType::VideoKey | FrameType::VideoDelta);
    let sent = o.sent.iter().filter(|f| video(f.frame_type)).count();
    let released = o.released.iter().filter(|f| video(f.frame_type)).count();
    (sent - released) as f64 * 60_000_000.0 / duration_us as f64
}
