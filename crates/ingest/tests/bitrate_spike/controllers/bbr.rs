use super::*;

// ---------- C: BBR-style ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BbrMode {
    Startup,
    Drain,
    ProbeBw,
}

pub struct Bbr {
    mode: BbrMode,
    /// `(t, bit/s)` delivery-rate samples in the max filter.
    samples: VecDeque<(u64, f64)>,
    btlbw: f64,
    target: f64,
    last_round: u64,
    phase_start: u64,
    phase: usize,
    /// Probe gain step: grows while probes succeed.
    probe_step: f64,
    probe_ok: bool,
    full_bw: f64,
    rounds_flat: u32,
}

/// Standing queue that starts a drain, and "empty" queue (app-limited).
const BBR_DRAIN_Q_US: i64 = 60_000;
const BBR_EMPTY_Q_US: i64 = 25_000;
const BBR_PHASE_US: u64 = 600_000;

impl Bbr {
    pub fn new(start_kbps: u32) -> Self {
        let w = wire_bps(start_kbps);
        Self {
            mode: BbrMode::Startup,
            samples: VecDeque::new(),
            btlbw: w,
            target: w,
            last_round: 0,
            phase_start: 0,
            phase: 0,
            probe_step: 0.125,
            probe_ok: true,
            full_bw: 0.0,
            rounds_flat: 0,
        }
    }
}

impl Controller for Bbr {
    fn update(&mut self, now: u64, sig: &mut Signals, _rx: &Receiver) -> Option<u32> {
        if now < self.last_round + 100_000 || sig.silence_us(now).is_none_or(|s| s > OUTAGE_US) {
            return Some(video_kbps(self.target));
        }
        self.last_round = now;
        let rate = sig.recv_bps(now);
        let Some(q) = sig.queue_us(now) else {
            return Some(video_kbps(self.target));
        };
        let app_limited = q < BBR_EMPTY_Q_US;
        if !app_limited || rate > self.btlbw {
            self.samples.push_back((now, rate));
        }
        while self
            .samples
            .front()
            .is_some_and(|&(t, _)| t + 3_000_000 < now)
        {
            self.samples.pop_front();
        }
        if let Some(m) = self.samples.iter().map(|&(_, r)| r).reduce(f64::max) {
            self.btlbw = m;
        }
        if q > BBR_DRAIN_Q_US {
            // A standing queue: the link is full, so the delivery rate (over
            // the shortest window) is the bottleneck rate.
            let r = sig.recv_bps_short(now).min(rate);
            self.samples.clear();
            self.samples.push_back((now, r));
            self.btlbw = r;
            if self.mode != BbrMode::Drain {
                self.mode = BbrMode::Drain;
                self.probe_step = 0.125;
            }
        }
        let ceiling = wire_bps(CEILING_KBPS);
        match self.mode {
            BbrMode::Startup => {
                if now >= self.phase_start + BBR_PHASE_US {
                    self.phase_start = now;
                    if self.btlbw >= self.full_bw * 1.25 {
                        self.full_bw = self.btlbw;
                        self.rounds_flat = 0;
                    } else {
                        self.rounds_flat += 1;
                    }
                    if self.rounds_flat >= 3 || self.btlbw >= ceiling {
                        self.mode = BbrMode::ProbeBw;
                        self.phase = 2;
                    }
                }
                self.target = 2.0 * self.btlbw;
            }
            BbrMode::Drain => {
                self.target = 0.75 * self.btlbw;
                if q < BBR_EMPTY_Q_US {
                    self.mode = BbrMode::ProbeBw;
                    self.phase = 2;
                    self.phase_start = now;
                }
            }
            BbrMode::ProbeBw => {
                if now >= self.phase_start + BBR_PHASE_US {
                    self.phase_start = now;
                    if self.phase == 0 {
                        // End of a probe: did the rate rise without a queue?
                        if self.probe_ok && rate > self.btlbw * 0.98 {
                            self.probe_step = (self.probe_step * 2.0).min(1.0);
                        } else {
                            self.probe_step = 0.125;
                        }
                    }
                    self.phase = (self.phase + 1) % 5;
                    self.probe_ok = true;
                }
                if self.phase == 0 && q > BBR_EMPTY_Q_US {
                    self.probe_ok = false;
                }
                let gain = match self.phase {
                    0 => 1.0 + self.probe_step,
                    1 => 0.85,
                    _ => 1.0,
                };
                let headroom = if app_limited { 1.0 } else { 0.9 };
                self.target = gain * self.btlbw * headroom;
            }
        }
        self.target = self.target.clamp(wire_bps(FLOOR_KBPS), ceiling);
        Some(video_kbps(self.target))
    }
}
