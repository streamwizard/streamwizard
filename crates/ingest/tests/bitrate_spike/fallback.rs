//! Phone-side fallback when no `FEEDBACK` arrives (SWIRL-44 spike). The
//! phone knows only its own clock, when the last `FEEDBACK` and `ACK`
//! arrived, its unacked bytes and its probe RTT. It cannot tell a dead
//! downlink from a dead or congested uplink: with neither `FEEDBACK` nor
//! `ACK`, every packet stays unacked until it expires, whatever the
//! uplink does. So the rule is time-based: the server is the authority
//! while it is heard; once it has been silent for `silence_us` the phone
//! steps down on its own (to `first_cut` × its current target, then
//! `step` × every `step_us`, down to the floor) and holds there. The next
//! `FEEDBACK` takes over again (the harness applies its target).

use crate::controllers::FLOOR_KBPS;
use crate::harness::{PhoneFallback, PhoneView};

#[derive(Debug, Clone)]
pub struct Fallback {
    pub silence_us: u64,
    pub first_cut: f64,
    pub step: f64,
    pub step_us: u64,
    active: bool,
    level: u32,
    last_step: u64,
    start: Option<u64>,
}

impl Fallback {
    /// Silence = 10 `FEEDBACK` intervals, at least 1 s.
    pub fn new(feedback_interval_us: u64) -> Self {
        Self {
            silence_us: (10 * feedback_interval_us).max(1_000_000),
            first_cut: 0.5,
            step: 0.7,
            step_us: 2_000_000,
            active: false,
            level: 0,
            last_step: 0,
            start: None,
        }
    }
}

impl PhoneFallback for Fallback {
    fn on_frame(&mut self, v: &PhoneView) -> Option<u32> {
        let start = *self.start.get_or_insert(v.now_us);
        let since_start = v.now_us - start;
        let silent = |s: Option<u64>| s.unwrap_or(since_start) > self.silence_us;
        let lost = silent(v.since_feedback_us) && silent(v.since_ack_us);
        if !lost {
            self.active = false;
            return None;
        }
        if !self.active {
            self.active = true;
            self.level = ((f64::from(v.encoder_kbps) * self.first_cut) as u32).max(FLOOR_KBPS);
            self.last_step = v.now_us;
            return Some(self.level);
        }
        if v.now_us >= self.last_step + self.step_us && self.level > FLOOR_KBPS {
            self.level = ((f64::from(self.level) * self.step) as u32).max(FLOOR_KBPS);
            self.last_step = v.now_us;
            return Some(self.level);
        }
        None
    }
}
