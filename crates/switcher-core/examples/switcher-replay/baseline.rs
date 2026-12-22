//! The old switcher's rules, for the baseline: a port of
//! `modules/engine/{user-monitor,metric-streaks}.ts` of the old TypeScript switcher
//! and the presets and latency scaling of
//! `packages/schemas/src/auto-switcher/{constants,auto-switcher}.ts`
//! (streamwizard, branch local/full-stack-live, 2026-12-15).
//!
//! Kept: per-metric bad/good streaks of samples in a row (bitrate, RTT,
//! `drop_pct`); startup gate; live → degraded after `trigger` bad polls;
//! degraded → live after `recover` good polls of every metric; offline on
//! a session end or `offline_timeout` s without samples (checked on a 1 s
//! tick); a resumed or new session re-passes the startup gate; RTT limit
//! and trigger polls scaled by `latency_ms` / 4000. Left out (no effect on
//! scenes): warning source, chat, hold, auto stop, retries.

use switcher_core::{Kind, Sample};

#[derive(Debug, Clone, Copy)]
pub struct Thresholds {
    bitrate_min: f64,
    rtt_max: f64,
    loss_max: f64,
    trigger: u32,
    recover: u32,
    startup: u32,
    offline_timeout_s: u64,
}

/// `AUTO_SWITCHER_PRESET_THRESHOLDS` (old constants.ts).
pub fn preset(name: &str) -> Thresholds {
    let b =
        |bitrate_min, rtt_max, loss_max, trigger, recover, startup, offline_timeout_s| Thresholds {
            bitrate_min,
            rtt_max,
            loss_max,
            trigger,
            recover,
            startup,
            offline_timeout_s,
        };
    match name {
        "relaxed" => b(300.0, 2000.0, 2.0, 6, 15, 8, 10),
        "balanced" => b(500.0, 1500.0, 1.0, 4, 8, 6, 7),
        _ => b(600.0, 1000.0, 0.5, 2, 5, 4, 5),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Idle,
    Startup,
    Live,
    Degraded,
    Offline,
}

pub struct Old {
    base: Thresholds,
    phase: Phase,
    session: Option<String>,
    last_stats: u64,
    latency: Option<f64>,
    /// (bad, good) for bitrate, rtt, loss.
    streaks: [(u32, u32); 3],
    scene: Kind,
    pub switches: Vec<(u64, Kind)>,
}

impl Old {
    pub fn new(base: Thresholds) -> Self {
        Self {
            base,
            phase: Phase::Idle,
            session: None,
            last_stats: 0,
            latency: None,
            streaks: [(0, 0); 3],
            scene: Kind::Offline,
            switches: Vec::new(),
        }
    }

    /// `scaleThresholdsToLatency`.
    fn t(&self) -> Thresholds {
        let Some(l) = self.latency.filter(|l| *l > 0.0) else {
            return self.base;
        };
        let f = l.clamp(800.0, 8000.0) / 4000.0;
        Thresholds {
            rtt_max: (self.base.rtt_max * f).round(),
            trigger: ((f64::from(self.base.trigger) * f).round() as u32).clamp(1, 120),
            ..self.base
        }
    }

    pub fn sample(&mut self, s: &Sample, now: u64) {
        if self.session.as_deref() != Some(&s.session_id) || self.phase == Phase::Offline {
            self.session = Some(s.session_id.clone());
            self.phase = Phase::Startup;
            self.streaks = [(0, 0); 3];
        }
        self.last_stats = now;
        self.latency = s.latency_ms;
        let t = self.t();
        let ok = [
            s.kbps.is_none_or(|k| k >= t.bitrate_min),
            s.rtt_ms.is_none_or(|r| r <= t.rtt_max),
            s.drop_pct.is_none_or(|d| d <= t.loss_max),
        ];
        for (st, ok) in self.streaks.iter_mut().zip(ok) {
            *st = if ok { (0, st.1 + 1) } else { (st.0 + 1, 0) };
        }
        let any_bad = |n: u32| self.streaks.iter().any(|s| s.0 >= n);
        let all_good = |n: u32| self.streaks.iter().all(|s| s.1 >= n);
        match self.phase {
            Phase::Startup if any_bad(t.startup) => self.go(Phase::Degraded, Kind::Low, now),
            Phase::Startup if all_good(t.startup) => self.go(Phase::Live, Kind::Live, now),
            Phase::Live if any_bad(t.trigger) => self.go(Phase::Degraded, Kind::Low, now),
            Phase::Degraded if all_good(t.recover) => self.go(Phase::Live, Kind::Live, now),
            _ => {}
        }
    }

    pub fn ended(&mut self, session: &str, now: u64) {
        if self.session.as_deref() == Some(session) {
            self.offline(now);
        }
    }

    /// The old 1 Hz tick: offline after `offline_timeout` s without samples.
    pub fn tick(&mut self, now: u64) {
        let timeout = self.t().offline_timeout_s * 1000;
        if self.session.is_some() && now > self.last_stats + timeout {
            self.offline(now);
        }
    }

    fn offline(&mut self, now: u64) {
        if !matches!(self.phase, Phase::Offline | Phase::Idle) {
            self.go(Phase::Offline, Kind::Offline, now);
        }
    }

    fn go(&mut self, phase: Phase, scene: Kind, now: u64) {
        self.phase = phase;
        if phase == Phase::Offline {
            self.streaks = [(0, 0); 3];
        }
        if scene != self.scene {
            self.scene = scene;
            self.switches.push((now, scene));
        }
    }
}
