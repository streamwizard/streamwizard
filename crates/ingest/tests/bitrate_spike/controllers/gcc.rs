use super::*;

// ---------- A: GCC ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Usage {
    Normal,
    Over,
    Under,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Aimd {
    Hold,
    Increase,
    Decrease,
}

/// Trendline over-use detector + AIMD + loss bound.
pub struct Gcc {
    /// Ignore over-use while a keyframe burst drains (see
    /// [`Signals::in_keyframe_shadow`]).
    pub keyframe_shadow: bool,
    cur: Option<Group>,
    prev: Option<Group>,
    first_arrival: Option<u64>,
    acc_ms: f64,
    smoothed_ms: f64,
    window: VecDeque<(f64, f64)>,
    num_deltas: u32,
    gamma_ms: f64,
    time_over_ms: f64,
    overuse_count: u32,
    prev_trend: f64,
    last_threshold_update: Option<u64>,
    usage: Usage,
    state: Aimd,
    rate: f64,
    last_update: u64,
    last_decrease: u64,
    avg_max: Option<f64>,
    var_max: f64,
    loss_rate: f64,
    last_loss_eval: u64,
    last_loss_cut: u64,
    data_since: Option<u64>,
}

const TRENDLINE_WINDOW: usize = 20;
const TRENDLINE_SMOOTHING: f64 = 0.9;
const TRENDLINE_GAIN: f64 = 4.0;
const K_UP: f64 = 0.01;
const K_DOWN: f64 = 0.000_18;
const OVERUSE_TIME_MS: f64 = 10.0;
const BETA: f64 = 0.85;

impl Gcc {
    pub fn new(start_kbps: u32) -> Self {
        Self {
            keyframe_shadow: true,
            cur: None,
            prev: None,
            first_arrival: None,
            acc_ms: 0.0,
            smoothed_ms: 0.0,
            window: VecDeque::new(),
            num_deltas: 0,
            gamma_ms: 12.5,
            time_over_ms: -1.0,
            overuse_count: 0,
            prev_trend: 0.0,
            last_threshold_update: None,
            usage: Usage::Normal,
            state: Aimd::Increase,
            rate: wire_bps(start_kbps),
            last_update: 0,
            last_decrease: 0,
            avg_max: None,
            var_max: 0.4,
            loss_rate: wire_bps(CEILING_KBPS),
            last_loss_eval: 0,
            last_loss_cut: 0,
            data_since: None,
        }
    }

    /// One packet group (groups within 5 ms of send time merge, as in
    /// GCC's burst grouping).
    fn on_group(&mut self, g: Group, now: u64, recv: f64, sig: &Signals) {
        match self.cur.as_mut() {
            Some(c) if g.send_us < c.send_us + 5_000 => {
                c.last_arrival_us = c.last_arrival_us.max(g.last_arrival_us);
                c.wire_bytes += g.wire_bytes;
                c.packets += g.packets;
                return;
            }
            _ => {}
        }
        let done = self.cur.replace(g);
        let Some(done) = done else { return };
        // A keyframe burst without a pacer is a delay step of its own
        // serialization that drains over hundreds of ms: groups in its
        // shadow are left out and the next one re-anchors.
        if self.keyframe_shadow
            && sig.in_keyframe_shadow(done.last_arrival_us, recv, 4.0, 300_000, 1_000_000)
        {
            self.prev = None;
            return;
        }
        if let Some(prev) = self.prev {
            let arr = done.last_arrival_us as f64 - prev.last_arrival_us as f64;
            let send = done.send_us as f64 - prev.send_us as f64;
            if arr >= 0.0 {
                self.trend_sample(done, (arr - send) / 1000.0, send / 1000.0, now);
            }
        }
        self.prev = Some(done);
    }

    fn trend_sample(&mut self, g: Group, d_ms: f64, ts_delta_ms: f64, now: u64) {
        let first = *self.first_arrival.get_or_insert(g.last_arrival_us);
        self.num_deltas = (self.num_deltas + 1).min(1000);
        self.acc_ms += d_ms;
        self.smoothed_ms =
            TRENDLINE_SMOOTHING * self.smoothed_ms + (1.0 - TRENDLINE_SMOOTHING) * self.acc_ms;
        let x = (g.last_arrival_us - first) as f64 / 1000.0;
        self.window.push_back((x, self.smoothed_ms));
        if self.window.len() > TRENDLINE_WINDOW {
            self.window.pop_front();
        }
        let mut trend = self.prev_trend;
        if self.window.len() == TRENDLINE_WINDOW {
            let n = self.window.len() as f64;
            let (sx, sy) = self
                .window
                .iter()
                .fold((0.0, 0.0), |(a, b), &(x, y)| (a + x, b + y));
            let (mx, my) = (sx / n, sy / n);
            let (num, den) = self.window.iter().fold((0.0, 0.0), |(a, b), &(x, y)| {
                (a + (x - mx) * (y - my), b + (x - mx) * (x - mx))
            });
            if den > 0.0 {
                trend = num / den;
            }
        }
        let modified = f64::from(self.num_deltas.min(60)) * trend * TRENDLINE_GAIN;
        self.usage = self.detect(modified, ts_delta_ms, now);
    }

    fn detect(&mut self, t: f64, ts_delta_ms: f64, now: u64) -> Usage {
        if self.num_deltas < 2 {
            return Usage::Normal;
        }
        let mut usage = self.usage;
        if t > self.gamma_ms {
            if self.time_over_ms < 0.0 {
                self.time_over_ms = ts_delta_ms / 2.0;
            } else {
                self.time_over_ms += ts_delta_ms;
            }
            self.overuse_count += 1;
            if self.time_over_ms > OVERUSE_TIME_MS && self.overuse_count > 1 && t >= self.prev_trend
            {
                self.time_over_ms = 0.0;
                self.overuse_count = 0;
                usage = Usage::Over;
            }
        } else if t < -self.gamma_ms {
            self.time_over_ms = -1.0;
            self.overuse_count = 0;
            usage = Usage::Under;
        } else {
            self.time_over_ms = -1.0;
            self.overuse_count = 0;
            usage = Usage::Normal;
        }
        self.prev_trend = t;
        // Adaptive threshold.
        let last = *self.last_threshold_update.get_or_insert(now);
        if t.abs() <= self.gamma_ms + 15.0 {
            let k = if t.abs() < self.gamma_ms {
                K_DOWN
            } else {
                K_UP
            };
            let dt = ((now - last) as f64 / 1000.0).min(100.0);
            self.gamma_ms = (self.gamma_ms + k * (t.abs() - self.gamma_ms) * dt).clamp(6.0, 600.0);
        }
        self.last_threshold_update = Some(now);
        usage
    }
}

impl Controller for Gcc {
    fn update(&mut self, now: u64, sig: &mut Signals, rx: &Receiver) -> Option<u32> {
        let recv = sig.recv_bps(now);
        while let Some(g) = sig.pop_group() {
            self.on_group(g, now, recv, sig);
        }
        let outage = sig.silence_us(now).is_none_or(|s| s > OUTAGE_US);
        if outage {
            self.data_since = None;
            self.last_update = now;
            return Some(video_kbps(self.rate.min(self.loss_rate)));
        }
        let since = *self.data_since.get_or_insert(now);
        let dt = (now.saturating_sub(self.last_update)).min(1_000_000) as f64 / 1e6;
        self.last_update = now;
        let rtt = rx.rtt().srtt_us();
        // State machine (draft-ietf-rmcat-gcc-02 §5.5).
        match self.usage {
            Usage::Over => self.state = Aimd::Decrease,
            Usage::Under => self.state = Aimd::Hold,
            Usage::Normal => {
                if self.state == Aimd::Hold {
                    self.state = Aimd::Increase;
                }
            }
        }
        let measured = now >= since + 1_000_000;
        match self.state {
            Aimd::Increase => {
                if let Some(m) = self.avg_max
                    && recv > m + 3.0 * (self.var_max * m).sqrt()
                {
                    self.avg_max = None;
                }
                let near = self.avg_max.is_some();
                if near {
                    let bits_per_frame = self.rate / 60.0;
                    let packets = (bits_per_frame / 9_600.0).ceil().max(1.0);
                    let response = rtt as f64 / 1e6 + 0.1;
                    let inc = (bits_per_frame / packets / response).max(4_000.0);
                    self.rate += inc * dt;
                } else {
                    self.rate *= 1.08f64.powf(dt);
                }
            }
            Aimd::Decrease => {
                if now >= self.last_decrease + rtt && measured {
                    let r = BETA * recv;
                    if r < self.rate {
                        self.rate = r;
                    }
                    // Average of the receive rate at decreases.
                    let m = self.avg_max.map_or(recv, |m| 0.95 * m + 0.05 * recv);
                    let norm = m.max(1.0);
                    let var = 0.95 * self.var_max + 0.05 * (m - recv).powi(2) / norm;
                    self.var_max = var.clamp(0.4, 2.5);
                    self.avg_max = Some(m);
                    self.last_decrease = now;
                }
                self.state = Aimd::Hold;
                self.usage = Usage::Normal;
            }
            Aimd::Hold => {}
        }
        if measured {
            self.rate = self.rate.min(1.5 * recv.max(wire_bps(FLOOR_KBPS)));
        }
        self.rate = self
            .rate
            .clamp(wire_bps(FLOOR_KBPS), wire_bps(CEILING_KBPS));
        // Loss-based bound, evaluated every 500 ms over the last second
        // (once a second of data is in).
        if measured && now >= self.last_loss_eval + 500_000 {
            let ldt = (now - self.last_loss_eval.max(now - 1_000_000)) as f64 / 1e6;
            self.last_loss_eval = now;
            let p = sig.loss();
            if p > 0.10 {
                if now >= self.last_loss_cut + 300_000 + rtt {
                    // From the rate being sent (GCC's A_s), not from a
                    // bound that sat above it.
                    self.loss_rate = self.loss_rate.min(self.rate) * (1.0 - 0.5 * p);
                    self.last_loss_cut = now;
                }
            } else if p < 0.02 {
                self.loss_rate *= 1.08f64.powf(ldt);
            }
            self.loss_rate = self
                .loss_rate
                .clamp(wire_bps(FLOOR_KBPS), wire_bps(CEILING_KBPS));
        }
        Some(video_kbps(self.rate.min(self.loss_rate)))
    }
}
