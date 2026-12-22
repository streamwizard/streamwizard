//! Spike scenarios (SWIRL-44): cellular-like uplink (30 ms one way,
//! ±15 ms walk jitter) with a bottleneck, the same downlink without one.
//!
//! The `Cell*` scenarios (SWIRL-159) use the cellular link model fitted to
//! the S24's 5G recordings (§4.7): grant-based delivery (bursts with
//! gaps), a capacity that wobbles around its schedule, 30 fps video with a
//! 2 s GOP as the phone sends it. See [`cellular`].

use protocol::ReliabilityConfig;

use crate::harness::{
    Bottleneck, Grants, LinkSpec, QueueLimit, Rng, Scenario, merge_windows, modulate_capacity,
    random_windows,
};

const S: u64 = 1_000_000;
const M: u64 = 1_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// 1: 8 → 3 → 1 → 8 Mbit/s, 25 s each; 500 ms queue.
    Steps,
    /// 1: the same with a 3 s queue (bufferbloat).
    StepsDeep,
    /// 2: 8 Mbit/s, then 3 Mbit/s from 10 s with a 3 s queue.
    Standing,
    /// 3: random loss both ways at 8 Mbit/s (no bottleneck below the
    /// send rate).
    Loss2,
    Loss5,
    /// 4: +150 ms for 300 ms every 4 s (handover), no capacity change.
    Spikes,
    /// 5: 5 s outage both ways at 20 s.
    Outage,
    /// 6a: downlink 30 % loss; 8 → 3 → 8 Mbit/s.
    FeedbackLoss,
    /// 6b: downlink dead 20–30 s; uplink 3 Mbit/s 22–35 s.
    FeedbackDead,
    /// 7: random walk 2–7 Mbit/s, a step every 2–5 s; 1 s queue.
    Walk,
    /// Start-up on a 2 Mbit/s link (1 s queue).
    Start2M,
    /// SWIRL-159: cellular model, 5 Mbit/s nominal, 3 min.
    CellSteady,
    /// Cellular, 5 → 2.5 Mbit/s at 60 s → 5 at 120 s, 3 min.
    CellSteps,
    /// Cellular, 5 Mbit/s with a 4 s stall (no service) at 60 s, 2 min.
    CellStall,
    /// Cellular with recording A's delivery gaps, 5 Mbit/s, 3 min.
    CellPoor,
}

/// The cellular scenarios (SWIRL-159).
pub const CELL: [Kind; 4] = [
    Kind::CellSteady,
    Kind::CellPoor,
    Kind::CellSteps,
    Kind::CellStall,
];

pub const ALL: [Kind; 15] = [
    Kind::Steps,
    Kind::StepsDeep,
    Kind::Standing,
    Kind::Loss2,
    Kind::Loss5,
    Kind::Spikes,
    Kind::Outage,
    Kind::FeedbackLoss,
    Kind::FeedbackDead,
    Kind::Walk,
    Kind::Start2M,
    Kind::CellSteady,
    Kind::CellPoor,
    Kind::CellSteps,
    Kind::CellStall,
];

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::Steps => "1 steps q0.5s",
            Kind::StepsDeep => "1 steps q3s",
            Kind::Standing => "2 standing q3s",
            Kind::Loss2 => "3 loss 2%",
            Kind::Loss5 => "3 loss 5%",
            Kind::Spikes => "4 delay spikes",
            Kind::Outage => "5 outage 5s",
            Kind::FeedbackLoss => "6a down 30%",
            Kind::FeedbackDead => "6b down dead",
            Kind::Walk => "7 walk 2-7M",
            Kind::Start2M => "8 start 2M",
            Kind::CellSteady => "9 cell 5M",
            Kind::CellSteps => "9 cell 5-2.5-5",
            Kind::CellStall => "9 cell stall 4s",
            Kind::CellPoor => "9 cell poor 5M",
        }
    }

    /// Scenario seeds: the same for every candidate (paired comparison).
    pub fn seed(self, k: u64) -> u64 {
        0x5EED_4400 + (self as u64) * 0x10 + k
    }
}

/// One scenario instance: the link plan the metrics also need.
#[derive(Debug, Clone)]
pub struct Spec {
    pub kind: Kind,
    pub seed: u64,
    pub duration_us: u64,
    pub latency_us: u64,
    pub capacity: Vec<(u64, u64)>,
    pub queue: QueueLimit,
    pub up_loss: f64,
    pub down_loss: f64,
    /// Outages of the uplink (also the downlink for [`Kind::Outage`]).
    pub up_outages: Vec<(u64, u64)>,
    pub down_outages: Vec<(u64, u64)>,
    pub spikes: Vec<(u64, u64, u64)>,
    /// The cellular model (SWIRL-159).
    pub cellular: Option<Cellular>,
    /// Uplink service stalls (no grant at all), `[start, end)`: the
    /// scenario's long ones (the metrics treat them as outages).
    pub stalls: Vec<(u64, u64)>,
    /// The cellular model's short service pauses (noise, not outages).
    pub pauses: Vec<(u64, u64)>,
}

/// The cellular link model's parameters (SWIRL-159), fitted to the S24's
/// 5G recordings at a fixed 2500 and 4000 kbit/s (§4.7): arrival gaps,
/// gaps of 40 ms and more, queue-estimate percentiles and the cuts the
/// SWIRL-38 controller would have made.
#[derive(Debug, Clone)]
pub struct Cellular {
    /// Delivery in bursts: packets wait for the next grant after the
    /// bottleneck ([`Grants`]).
    pub grants: Grants,
    /// Service pauses (no grant: the queue builds and drains at the
    /// capacity after it), `(per second, lo µs, hi µs)` per class.
    pub pauses: Vec<(f64, u64, u64)>,
    /// Capacity wobble: segment length, factor range, dip chance and range
    /// ([`modulate_capacity`]).
    pub segment_us: (u64, u64),
    pub range: (f64, f64),
    pub dip_chance: f64,
    pub dip: (f64, f64),
    /// Uplink one-way delay and walk jitter.
    pub delay_us: u64,
    pub jitter_us: u64,
    /// Slow delay steps: an extra delay uniform in `step_extra_us`, a new
    /// one every `step_segment_us` (the floor a min filter sees moves).
    pub step_segment_us: (u64, u64),
    pub step_extra_us: (u64, u64),
}

/// The fitted model.
pub fn cellular() -> Cellular {
    Cellular {
        grants: Grants {
            interval_us: (1_000, 8_000),
            gaps: vec![(4.0, 15_000, 40_000)],
        },
        pauses: vec![(0.3, 40_000, 65_000), (0.003, 80_000, 200_000)],
        segment_us: (500_000, 3_000_000),
        range: (0.85, 1.15),
        dip_chance: 0.015,
        dip: (0.65, 0.85),
        delay_us: 35_000,
        jitter_us: 5_000,
        step_segment_us: (300_000, 3_000_000),
        step_extra_us: (0, 22_000),
    }
}

/// The same with recording A's delivery gaps (a worse radio channel: about
/// 1.6 gaps of 40 ms or more per second, 0.2 of 80 ms, 0.03 of 150 ms).
pub fn cellular_poor() -> Cellular {
    Cellular {
        pauses: vec![
            (1.3, 40_000, 75_000),
            (0.1, 80_000, 140_000),
            (0.015, 150_000, 330_000),
        ],
        ..cellular()
    }
}

impl Spec {
    pub fn new(kind: Kind, seed: u64, latency_us: u64) -> Self {
        let mut s = Spec {
            kind,
            seed,
            duration_us: 60 * S,
            latency_us,
            capacity: vec![(0, 8 * M)],
            queue: QueueLimit::Ms(500),
            up_loss: 0.0,
            down_loss: 0.0,
            up_outages: Vec::new(),
            down_outages: Vec::new(),
            spikes: Vec::new(),
            cellular: None,
            stalls: Vec::new(),
            pauses: Vec::new(),
        };
        match kind {
            Kind::Steps | Kind::StepsDeep => {
                s.duration_us = 100 * S;
                s.capacity = vec![(0, 8 * M), (25 * S, 3 * M), (50 * S, M), (75 * S, 8 * M)];
                if kind == Kind::StepsDeep {
                    s.queue = QueueLimit::Ms(3_000);
                }
            }
            Kind::Standing => {
                s.capacity = vec![(0, 8 * M), (10 * S, 3 * M)];
                s.queue = QueueLimit::Ms(3_000);
            }
            Kind::Loss2 | Kind::Loss5 => {
                let p = if kind == Kind::Loss2 { 0.02 } else { 0.05 };
                s.up_loss = p;
                s.down_loss = p;
            }
            Kind::Spikes => {
                s.spikes = (1..15)
                    .map(|k| (k * 4 * S, k * 4 * S + 300_000, 150_000))
                    .collect();
            }
            Kind::Outage => {
                s.duration_us = 45 * S;
                s.up_outages = vec![(20 * S, 25 * S)];
                s.down_outages = vec![(20 * S, 25 * S)];
            }
            Kind::FeedbackLoss => {
                s.capacity = vec![(0, 8 * M), (20 * S, 3 * M), (40 * S, 8 * M)];
                s.down_loss = 0.30;
            }
            Kind::FeedbackDead => {
                s.duration_us = 50 * S;
                s.capacity = vec![(0, 8 * M), (22 * S, 3 * M), (35 * S, 8 * M)];
                s.down_outages = vec![(20 * S, 30 * S)];
            }
            Kind::Walk => {
                s.duration_us = 120 * S;
                s.queue = QueueLimit::Ms(1_000);
                let mut rng = Rng::new(seed ^ 0xCA9A_C17E);
                let (mut t, mut cap) = (0, 6 * M);
                s.capacity.clear();
                while t < s.duration_us {
                    s.capacity.push((t, cap));
                    t += rng.between(2_000, 5_000) * 1_000;
                    let step = rng.between(0, 3_000) as i64 * 1_000 - 1_500_000;
                    cap = (cap as i64 + step).clamp(2 * M as i64, 7 * M as i64) as u64;
                }
            }
            Kind::Start2M => {
                s.duration_us = 40 * S;
                s.capacity = vec![(0, 2 * M)];
                s.queue = QueueLimit::Ms(1_000);
            }
            Kind::CellSteady | Kind::CellPoor | Kind::CellSteps | Kind::CellStall => {
                let nominal = 5 * M;
                s.duration_us = if kind == Kind::CellStall {
                    120 * S
                } else {
                    180 * S
                };
                let base = if kind == Kind::CellSteps {
                    vec![(0, nominal), (60 * S, nominal / 2), (120 * S, nominal)]
                } else {
                    vec![(0, nominal)]
                };
                if kind == Kind::CellStall {
                    s.stalls = vec![(60 * S, 64 * S)];
                }
                s.queue = QueueLimit::Ms(2_000);
                let cell = if kind == Kind::CellPoor {
                    cellular_poor()
                } else {
                    cellular()
                };
                s = s.with_cellular(base, cell);
            }
        }
        s
    }

    /// The cellular model on `base` (the capacity schedule it wobbles
    /// around).
    pub fn with_cellular(mut self, base: Vec<(u64, u64)>, cell: Cellular) -> Self {
        let mut rng = Rng::new(self.seed ^ 0xCE11_0159);
        self.capacity = modulate_capacity(
            &base,
            self.duration_us,
            &mut rng,
            cell.segment_us,
            cell.range,
            cell.dip_chance,
            cell.dip,
        );
        for &(per_s, lo, hi) in &cell.pauses {
            self.pauses
                .extend(random_windows(&mut rng, self.duration_us, per_s, lo, hi));
        }
        let mut t = 0;
        while t < self.duration_us {
            let len = rng.between(cell.step_segment_us.0, cell.step_segment_us.1);
            let extra = rng.between(cell.step_extra_us.0, cell.step_extra_us.1);
            if extra > 0 {
                self.spikes.push((t, t + len, extra));
            }
            t += len;
        }
        self.cellular = Some(cell);
        self
    }

    pub fn scenario(&self) -> Scenario {
        let mut sc = Scenario::baseline(self.kind.name(), self.seed);
        sc.duration_us = self.duration_us;
        sc.config = ReliabilityConfig::with_latency(self.latency_us);
        let mut up = match &self.cellular {
            Some(c) => {
                sc.video_fps = 30;
                sc.gop_frames = 60;
                sc.key_factor = 6;
                let mut up = LinkSpec::new(c.delay_us, c.jitter_us, self.up_loss);
                up.grants = Some(c.grants.clone());
                up
            }
            None => LinkSpec::new(30_000, 15_000, self.up_loss),
        };
        let mut b = Bottleneck::new(self.capacity.clone(), self.queue);
        b.stalls = merge_windows(self.stalls.iter().chain(&self.pauses).copied().collect());
        up.bottleneck = Some(b);
        up.outages = self.up_outages.clone();
        up.delay_spikes = self.spikes.clone();
        let mut down = LinkSpec::new(30_000, 15_000, self.down_loss);
        down.outages = self.down_outages.clone();
        sc.up = up;
        sc.down = down;
        sc
    }

    pub fn capacity_at(&self, t: u64) -> u64 {
        let i = self.capacity.partition_point(|&(s, _)| s <= t);
        self.capacity[i.saturating_sub(1)].1
    }

    /// An uplink outage or service stall at `t`.
    pub fn up_outage_at(&self, t: u64) -> bool {
        self.up_outages
            .iter()
            .chain(&self.stalls)
            .any(|&(a, b)| (a..b).contains(&t))
    }
}
