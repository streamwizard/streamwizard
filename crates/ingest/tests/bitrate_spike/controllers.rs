//! Candidate bitrate controllers (SWIRL-44 spike). All run on the
//! server (§4.7) on top of [`Signals`] and send the decision as the
//! `FEEDBACK` target. Designed from published descriptions only:
//!
//! - **A, delay gradient + loss** ([`Gcc`]): Google Congestion Control as
//!   in draft-ietf-rmcat-gcc-02 and Carlucci et al., "Analysis and Design
//!   of the Google Congestion Control for Web Real-time Communication
//!   (WebRTC)", MMSys 2016: per packet group the one-way delay variation
//!   `d = Δarrival − Δsend`, accumulated and smoothed, a linear
//!   regression slope over 20 groups ("trendline", as described for
//!   WebRTC since 2017), an over-use detector with an adaptive threshold
//!   (K_u 0.01, K_d 0.00018, 6..600 ms, 10 ms over-use time), the AIMD
//!   rate controller (decrease to 0.85 × receive rate, 8 %/s
//!   multiplicative increase, additive near the last congestion point,
//!   at most 1.5 × receive rate) and the loss-based bound (above 10 %
//!   loss × (1 − 0.5 p), below 2 % grow). The packet group is one frame
//!   (the phone sends a frame as one burst at `capture_ts`).
//! - **B, loss only** ([`LossOnly`]): cut on loss above 10 %, additive
//!   increase below 2 %. The baseline.
//! - **C, receive rate with probing** ([`Bbr`]): after BBR (Cardwell et
//!   al., "BBR: Congestion-Based Congestion Control", ACM Queue 2016): a
//!   windowed max of the delivery rate (app-limited samples only raise
//!   it), the minimum one-way delay as the empty-queue reference, startup
//!   with gain 2 until the rate stops growing, a drain when a standing
//!   queue appears, and gain cycling (1.25 up, 0.85 down, 1.0 cruise)
//!   with growing probe steps when probes succeed (as BBRv2's ProbeBW_UP).
//! - **none**: fixed 6 Mbit/s, the behaviour before SWIRL-38.
//! - **D**, queue delay + receive rate, is the production controller
//!   (`ingest::bitrate`); the spike runs it through `production.rs`.
//!
//! Rates inside the controllers are wire rates (bit/s of datagrams,
//! audio included); the `FEEDBACK` target is the video encoder rate
//! ([`video_kbps`]).

use std::cell::RefCell;
use std::collections::VecDeque;
use std::rc::Rc;

use protocol::Receiver;

use crate::harness::{DataArrival, PlayoutSignal, RateDecision, ServerRateControl};
use crate::signals::{Group, Signals};
#[path = "controllers/bbr.rs"]
mod bbr;
#[path = "controllers/gcc.rs"]
mod gcc;
pub use bbr::Bbr;
#[allow(unused_imports)] // kept for its old path
pub use gcc::{Gcc, Usage};

/// Limits and wire-rate helpers shared with the production controller
/// (`ingest::bitrate`, SWIRL-38), so every candidate runs under the same
/// floor, ceiling and audio/header overhead.
pub use ingest::bitrate::{
    DEFAULT_MAX_KBPS as CEILING_KBPS, DEFAULT_MIN_KBPS as FLOOR_KBPS, Emitter, OUTAGE_US, wire_bps,
};

/// Video target (kbps) that fills `wire` bit/s, clamped to floor/ceiling.
pub fn video_kbps(wire: f64) -> u32 {
    ingest::bitrate::video_kbps(wire, FLOOR_KBPS, CEILING_KBPS)
}

/// A server-side controller on top of [`Signals`]. `update` runs every
/// harness tick (10 ms) and returns the video target (kbps), or `None`
/// for no target.
pub trait Controller {
    fn update(&mut self, now: u64, sig: &mut Signals, rx: &Receiver) -> Option<u32>;
}

/// One trace line every 100 ms (for `SWIRL44_TRACE`).
pub type Trace = Rc<RefCell<Vec<String>>>;

/// Adapts a [`Controller`] to the harness hook.
pub struct Server<C> {
    pub sig: Signals,
    pub ctl: C,
    pub emit: Emitter,
    target: Option<u32>,
    trace: Option<(Trace, u64)>,
}

impl<C: Controller> Server<C> {
    pub fn new(ctl: C, feedback_interval_us: u64, trace: Option<Trace>) -> Self {
        Self {
            sig: Signals::default(),
            ctl,
            emit: Emitter::new(feedback_interval_us),
            target: None,
            trace: trace.map(|t| (t, 0)),
        }
    }
}

impl<C: Controller> ServerRateControl for Server<C> {
    fn on_data(&mut self, a: &DataArrival, rx: &Receiver) {
        self.sig.on_data(a, rx);
    }

    fn on_playout(&mut self, now_us: u64, ev: &PlayoutSignal, _rx: &Receiver) {
        self.sig.on_playout(now_us, ev);
    }

    fn on_nack(&mut self, now_us: u64, seqs: u32) {
        self.sig.on_nack(now_us, seqs);
    }

    fn poll(&mut self, now: u64, rx: &Receiver) -> Option<RateDecision> {
        let t = self.ctl.update(now, &mut self.sig, rx);
        if t.is_some() {
            self.target = t;
        }
        if let Some((trace, next)) = self.trace.as_mut()
            && now >= *next
        {
            *next = now + 100_000;
            let sig = &mut self.sig;
            trace.borrow_mut().push(format!(
                "t={:7.2} q={:>6} recv={:6.0} off={:6.0} disp={:>6} loss={:.3} head={:>6} \
                 srtt={:4} drops={} nacks={} target={}",
                now as f64 / 1e6 - 1.0,
                sig.queue_us(now)
                    .map_or("-".into(), |q| (q / 1000).to_string()),
                sig.recv_bps(now) / 1000.0,
                sig.offered_bps() / 1000.0,
                sig.dispersion_bps(now)
                    .map_or("-".into(), |d| format!("{:.0}", d / 1000.0)),
                sig.loss(),
                sig.headroom_us(now)
                    .map_or("-".into(), |h| (h / 1000).to_string()),
                rx.rtt().srtt_us() / 1000,
                sig.video_drops_1s(now),
                sig.nacked_seqs_1s(now),
                self.target.unwrap_or(0),
            ));
        }
        let sent = self.emit.decide(now, t)?;
        Some(RateDecision {
            target_kbps: sent,
            recv_rate_kbps: (self.sig.recv_bps(now) / 1000.0) as u32,
            loss_permyriad: (self.sig.loss() * 10_000.0) as u16,
        })
    }
}

// ---------- none ----------

/// Today's behaviour: no target (keyframe requests only).
pub struct Fixed;

impl Controller for Fixed {
    fn update(&mut self, _now: u64, _sig: &mut Signals, _rx: &Receiver) -> Option<u32> {
        None
    }
}

// ---------- B: loss only ----------

pub struct LossOnly {
    wire: f64,
    last_eval: u64,
    last_cut: u64,
}

impl LossOnly {
    pub fn new(start_kbps: u32) -> Self {
        Self {
            wire: wire_bps(start_kbps),
            last_eval: 0,
            last_cut: 0,
        }
    }
}

impl Controller for LossOnly {
    fn update(&mut self, now: u64, sig: &mut Signals, _rx: &Receiver) -> Option<u32> {
        if now < self.last_eval + 100_000 || sig.silence_us(now).is_none_or(|s| s > OUTAGE_US) {
            return Some(video_kbps(self.wire));
        }
        let dt = (now - self.last_eval.max(now - 1_000_000)) as f64 / 1e6;
        self.last_eval = now;
        let p = sig.loss();
        if p > 0.10 {
            if now >= self.last_cut + 500_000 {
                self.wire *= 1.0 - 0.5 * p;
                self.last_cut = now;
            }
        } else if p < 0.02 && now >= self.last_cut + 1_000_000 {
            // +250 kbit/s per second.
            self.wire += 250_000.0 * dt;
        }
        self.wire = self
            .wire
            .clamp(wire_bps(FLOOR_KBPS), wire_bps(CEILING_KBPS));
        Some(video_kbps(self.wire))
    }
}
