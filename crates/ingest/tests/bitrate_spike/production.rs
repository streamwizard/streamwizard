//! Candidate D through the production code (SWIRL-38): the ingest's own
//! [`BitrateControl`] (`crates/ingest/src/bitrate.rs`: estimator, queue
//! delay controller and `FEEDBACK` timing) behind the harness's server
//! hook, so the simulation runs exactly what a session task runs. The
//! session task does the same calls: `on_data` for every authentic `DATA`
//! packet, `update` and `poll` on its timer.

use std::cell::RefCell;
use std::rc::Rc;

use ingest::bitrate::{BitrateConfig, BitrateControl, Cut, DataPacket};
use protocol::Receiver;

use crate::harness::{DataArrival, RateDecision, ServerRateControl};

/// One trace line every 100 ms (for `SWIRL44_TRACE`).
pub type Trace = Rc<RefCell<Vec<String>>>;

/// What a run showed the controller (SWIRL-159: the cellular model's fit
/// against the recordings, and would-be cuts in fixed-target mode).
#[derive(Debug, Clone, Default)]
#[allow(dead_code)]
pub struct Probe {
    /// Server arrival time of every `DATA` packet, µs.
    pub arrivals: Vec<u64>,
    /// The controller's queue estimate (with corrections) every 100 ms,
    /// from the end of the no-target time on, µs.
    pub queue_us: Vec<i64>,
    /// Every cut the controller made (in fixed-target mode: would have
    /// made).
    pub cuts: Vec<Cut>,
}

#[allow(dead_code)]
pub type ProbeRef = Rc<RefCell<Probe>>;

/// What the session task hands the estimator for a harness arrival.
pub fn packet(a: &DataArrival) -> DataPacket {
    let h = &a.header;
    DataPacket {
        arrival_us: a.now_us,
        tx_counter: a.tx_counter,
        seq: h.seq,
        capture_ts: h.capture_ts,
        frame_seq: h.frame_seq,
        frame_type: h.frame_type,
        frag_index: h.frag_index,
        frag_count: h.frag_count,
        wire_len: a.wire_len,
    }
}

/// The production controller as a harness server. The session starts at
/// the first call (the no-target time, if any, counts from there).
pub struct Production {
    config: BitrateConfig,
    bc: Option<BitrateControl>,
    trace: Option<(Trace, u64)>,
    /// The probe and its next queue sample time.
    probe: Option<(ProbeRef, u64)>,
}

impl Production {
    pub fn new(config: BitrateConfig, trace: Option<Trace>) -> Self {
        Self {
            config,
            bc: None,
            trace: trace.map(|t| (t, 0)),
            probe: None,
        }
    }

    /// Also fills `probe`.
    #[allow(dead_code)]
    pub fn with_probe(mut self, probe: ProbeRef) -> Self {
        self.probe = Some((probe, 0));
        self
    }

    fn bc(&mut self, now: u64) -> &mut BitrateControl {
        let config = self.config;
        self.bc
            .get_or_insert_with(|| BitrateControl::new(config, now))
    }
}

impl ServerRateControl for Production {
    fn on_data(&mut self, a: &DataArrival, _rx: &Receiver) {
        self.bc(a.now_us).on_data(&packet(a));
        if let Some((p, _)) = &self.probe {
            p.borrow_mut().arrivals.push(a.now_us);
        }
    }

    fn poll(&mut self, now: u64, rx: &Receiver) -> Option<RateDecision> {
        let bc = self.bc(now);
        let cuts = bc.controller().cuts();
        bc.update(now);
        if let Some((p, next)) = self.probe.as_mut() {
            let bc = self.bc.as_ref().expect("created");
            if bc.controller().cuts() != cuts
                && let Some(c) = bc.controller().last_cut()
            {
                p.borrow_mut().cuts.push(*c);
            }
            if now >= *next && bc.controller_target() > 0 {
                *next = now + 100_000;
                if let Some(q) = bc.controller().queue_us() {
                    p.borrow_mut().queue_us.push(q);
                }
            }
        }
        if let Some((trace, next)) = self.trace.as_mut()
            && now >= *next
        {
            *next = now + 100_000;
            let bc = self.bc.as_mut().expect("created");
            let s = bc.stats(now);
            let est = bc.estimator();
            trace.borrow_mut().push(format!(
                "t={:7.2} q={:>6} recv={:6.0} off={:6.0} disp={:>6} loss={:.3} srtt={:4} \
                 cuts={} target={}",
                now as f64 / 1e6 - 1.0,
                s.queue_ms.map_or("-".into(), |q| format!("{q:.0}")),
                est.recv_bps(now) / 1000.0,
                est.offered_bps() / 1000.0,
                est.dispersion_bps(now)
                    .map_or("-".into(), |d| format!("{:.0}", d / 1000.0)),
                est.loss(),
                rx.rtt().srtt_us() / 1000,
                s.cuts,
                s.target_kbps,
            ));
        }
        let bc = self.bc.as_mut().expect("created");
        let target = bc.poll(now)?;
        let (recv_rate_kbps, loss_permyriad) = bc.link_stats(now);
        Some(RateDecision {
            target_kbps: target,
            recv_rate_kbps,
            loss_permyriad,
        })
    }
}
