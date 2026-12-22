//! Per-run metrics and the results table (SWIRL-44 spike).

use crate::controllers::{CEILING_KBPS, wire_bps};
use crate::harness::{Outcome, VideoMark};
use crate::scenarios::Spec;
use ingest::bitrate::video_kbps;

/// A gap in the shown video timeline at least this long counts as frozen.
const FREEZE_MIN_US: u64 = 100_000;
const FRAME_US: u64 = 16_667;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Metrics {
    /// Capacity drop below the send rate → wire rate of the encoder target
    /// fits (ms): mean over the drops that fit before the next change.
    pub fit_ms: Option<f64>,
    /// Drops that never fit before the next change.
    pub fit_never: u32,
    pub freezes_1s: u32,
    pub longest_ms: f64,
    pub frozen_ms: f64,
    /// Late + lost video frames.
    pub video_drops: u64,
    /// Capacity back at the ceiling (or an uplink outage over) → video
    /// target ≥ 90 % of the ceiling (s): mean over the restores that got
    /// there.
    pub restore_s: Option<f64>,
    pub restore_never: u32,
    /// Original `DATA` wire rate ÷ mean usable capacity (`min(capacity,
    /// wire rate at the ceiling)`, 0 in uplink outages).
    pub util: f64,
    pub cuts: u32,
    pub false_cuts: u32,
    pub peak_queue_ms: f64,
    /// `DATA` packets that arrived after their frame's release time.
    pub stale_pkts: u64,
    pub fb_count: u64,
    pub fb_bytes_per_s: f64,
    pub forced_keyframes: u64,
    pub fallback_requests: u64,
    /// Start → video target ≥ 90 % of the ceiling (s), if the link carries
    /// the ceiling from the start.
    pub startup_s: Option<f64>,
    /// Video target in effect, time-weighted over the run (SWIRL-159).
    pub target_mean_kbps: f64,
    /// `target_mean_kbps` ÷ the mean video rate the capacity carries
    /// (`video_kbps` of the capacity, at most the ceiling; outages and
    /// stalls left out).
    pub target_over_cap: f64,
    /// Cuts (`cuts`) per minute of the run (SWIRL-209).
    pub cuts_per_min: f64,
    /// Swing of the applied encoder target (SWIRL-209): for every 10 s
    /// window (1 s steps) its max ÷ min; the median and the 90th
    /// percentile over the windows.
    pub swing_p50: f64,
    pub swing_p90: f64,
}

/// Window and step of the target swing ([`Metrics::swing_p50`]).
const SWING_WINDOW_US: u64 = 10_000_000;
const SWING_STEP_US: u64 = 1_000_000;

/// Max ÷ min of the step function `applied` over every
/// `[w, w + SWING_WINDOW_US]`, `w` in `SWING_STEP_US` steps up to `end`.
fn swings(applied: &[(u64, u32)], end: u64) -> Vec<f64> {
    let mut out = Vec::new();
    let mut w = 0;
    while w + SWING_WINDOW_US <= end {
        let first = applied_at(applied, w);
        let (mut lo, mut hi) = (first, first);
        let i = applied.partition_point(|&(s, _)| s <= w);
        for &(_, k) in applied[i..]
            .iter()
            .take_while(|&&(s, _)| s <= w + SWING_WINDOW_US)
        {
            lo = lo.min(k);
            hi = hi.max(k);
        }
        if lo > 0 {
            out.push(f64::from(hi) / f64::from(lo));
        }
        w += SWING_STEP_US;
    }
    out
}

/// Nearest-rank percentile of `v` (sorted in place); 1.0 if empty.
fn percentile(v: &mut [f64], p: f64) -> f64 {
    if v.is_empty() {
        return 1.0;
    }
    v.sort_by(f64::total_cmp);
    v[((p * v.len() as f64).ceil() as usize).clamp(1, v.len()) - 1]
}

/// Encoder target in effect at `t` (step function).
fn applied_at(applied: &[(u64, u32)], t: u64) -> u32 {
    let i = applied.partition_point(|&(s, _)| s <= t);
    applied[i.saturating_sub(1)].1
}

pub fn compute(spec: &Spec, o: &Outcome) -> Metrics {
    let rc = o.rc.as_ref().expect("rc run");
    let applied = &rc.applied;
    let end = spec.duration_us;
    let mut m = Metrics::default();

    // Capacity change events.
    let changes: Vec<(u64, u64, u64)> = spec
        .capacity
        .windows(2)
        .map(|w| (w[1].0, w[0].1, w[1].1))
        .collect();
    let next_change = |t: u64| {
        spec.capacity
            .iter()
            .map(|&(s, _)| s)
            .find(|&s| s > t)
            .unwrap_or(end)
            .min(end)
    };
    // Drops: new capacity below the wire rate in effect.
    let mut fits = Vec::new();
    for &(at, _, cap) in &changes {
        if wire_bps(applied_at(applied, at)) <= cap as f64 {
            continue;
        }
        let until = next_change(at);
        let fit = std::iter::once(at)
            .chain(
                applied
                    .iter()
                    .map(|&(t, _)| t)
                    .filter(|&t| t > at && t < until),
            )
            .find(|&t| wire_bps(applied_at(applied, t)) <= cap as f64);
        match fit {
            Some(t) => fits.push((t - at) as f64 / 1000.0),
            None => m.fit_never += 1,
        }
    }
    m.fit_ms = mean(&fits);

    // Restores: capacity back to carrying the ceiling, or an uplink outage
    // over.
    let ceiling_wire = wire_bps(CEILING_KBPS);
    let mut restore_at: Vec<u64> = changes
        .iter()
        .filter(|&&(_, from, to)| (from as f64) < ceiling_wire && to as f64 >= ceiling_wire)
        .map(|&(at, _, _)| at)
        .collect();
    restore_at.extend(spec.up_outages.iter().map(|&(_, b)| b));
    let goal = CEILING_KBPS * 9 / 10;
    let mut restores = Vec::new();
    for at in restore_at {
        let until = spec
            .capacity
            .iter()
            .filter(|&&(s, c)| s > at && (c as f64) < ceiling_wire)
            .map(|&(s, _)| s)
            .next()
            .unwrap_or(end);
        let got = std::iter::once(at)
            .chain(
                applied
                    .iter()
                    .map(|&(t, _)| t)
                    .filter(|&t| t > at && t < until),
            )
            .find(|&t| applied_at(applied, t) >= goal);
        match got {
            Some(t) => restores.push((t - at) as f64 / 1e6),
            None => m.restore_never += 1,
        }
    }
    m.restore_s = mean(&restores);
    if spec.capacity[0].1 as f64 >= ceiling_wire {
        let until = next_change(0);
        m.startup_s = applied
            .iter()
            .find(|&&(t, k)| t < until && k >= goal)
            .map(|&(t, _)| t as f64 / 1e6);
    }

    // Freezes: what a decoder shows. After a dropped video frame, deltas
    // are not shown until the next keyframe.
    let mut shown = Vec::new();
    let mut broken = false;
    for &(t, mark) in &rc.video {
        match mark {
            VideoMark::Dropped => {
                broken = true;
                m.video_drops += 1;
            }
            VideoMark::Key => {
                broken = false;
                shown.push(t);
            }
            VideoMark::Delta if !broken => shown.push(t),
            VideoMark::Delta => {}
        }
    }
    let first = rc.video.first().map_or(0, |&(t, _)| t);
    let last = rc.video.last().map_or(0, |&(t, _)| t);
    let mut prev = first;
    for t in shown.iter().copied().chain(std::iter::once(last)) {
        let gap = t.saturating_sub(prev);
        if gap >= FREEZE_MIN_US {
            m.frozen_ms += (gap - FRAME_US) as f64 / 1000.0;
            m.longest_ms = m.longest_ms.max(gap as f64 / 1000.0);
            if gap > 1_000_000 {
                m.freezes_1s += 1;
            }
        }
        prev = prev.max(t);
    }

    // Utilisation.
    let step = 10_000;
    let mut avail = 0.0;
    let mut t = 0;
    while t < end {
        if !spec.up_outage_at(t) {
            avail += (spec.capacity_at(t) as f64).min(ceiling_wire);
        }
        t += step;
    }
    let avail = avail / (end / step) as f64;
    // Mean target and what the capacity carries as video.
    let (mut tgt, mut carry, mut n) = (0.0, 0.0, 0.0);
    let mut t = 0;
    while t < end {
        tgt += f64::from(applied_at(applied, t));
        if !spec.up_outage_at(t) {
            carry += f64::from(video_kbps(spec.capacity_at(t) as f64, 0, CEILING_KBPS));
            n += 1.0;
        }
        t += step;
    }
    m.target_mean_kbps = tgt / (end / step) as f64;
    m.target_over_cap = if carry > 0.0 {
        m.target_mean_kbps / (carry / n)
    } else {
        0.0
    };
    let sent_bps = (rc.data_wire_bytes - rc.retransmit_wire_bytes) as f64 * 8.0 * 1e6 / end as f64;
    m.util = sent_bps / avail;

    // Cuts: a request at least 3 % below the previous one. False: the
    // capacity never fell below the wire rate being sent in the 3 s before
    // and no uplink outage overlapped them.
    let mut prev_req = applied[0].1;
    for &(t, kbps, fallback) in &rc.requests {
        if f64::from(kbps) < f64::from(prev_req) * 0.97 {
            m.cuts += 1;
            let from = t.saturating_sub(3_000_000);
            let sending = wire_bps(prev_req);
            let min_cap = spec
                .capacity
                .iter()
                .filter(|&&(s, _)| s > from && s <= t)
                .map(|&(_, c)| c)
                .chain(std::iter::once(spec.capacity_at(from)))
                .min()
                .expect("capacity");
            let outage = spec
                .up_outages
                .iter()
                .chain(&spec.stalls)
                .any(|&(a, b)| a < t && b > from);
            if (min_cap as f64) >= sending && !outage {
                m.false_cuts += 1;
            }
        }
        if fallback {
            m.fallback_requests += 1;
        }
        prev_req = kbps;
    }

    m.cuts_per_min = f64::from(m.cuts) / (end as f64 / 60e6);
    let mut sw = swings(applied, end);
    m.swing_p50 = percentile(&mut sw, 0.5);
    m.swing_p90 = percentile(&mut sw, 0.9);

    m.peak_queue_ms = rc.up_peak_queue_us as f64 / 1000.0;
    m.stale_pkts = o.receiver.too_late_packets;
    m.fb_count = rc.feedback_sent;
    m.fb_bytes_per_s = rc.feedback_bytes as f64 * 1e6 / (end + spec.latency_us) as f64;
    m.forced_keyframes = rc.forced_keyframes;
    m
}

fn mean(v: &[f64]) -> Option<f64> {
    (!v.is_empty()).then(|| v.iter().sum::<f64>() / v.len() as f64)
}

/// Mean and worst over seeds, formatted `mean/worst`.
fn agg(vals: &[f64], high_is_bad: bool, prec: usize) -> String {
    if vals.is_empty() {
        return "-".into();
    }
    let mean = vals.iter().sum::<f64>() / vals.len() as f64;
    let worst = if high_is_bad {
        vals.iter().copied().fold(f64::MIN, f64::max)
    } else {
        vals.iter().copied().fold(f64::MAX, f64::min)
    };
    format!("{mean:.prec$}/{worst:.prec$}")
}

/// Mean/worst start-up time over seeds (`never` counted separately).
pub fn startup(runs: &[Metrics]) -> String {
    let v: Vec<f64> = runs.iter().filter_map(|m| m.startup_s).collect();
    let never = runs.len() - v.len();
    format!("{} (never {never})", agg(&v, true, 1))
}

/// Mean/worst restore time over seeds, with the restores that never got
/// there.
fn restore(runs: &[Metrics]) -> String {
    let rest: Vec<f64> = runs.iter().filter_map(|m| m.restore_s).collect();
    let rnever: u32 = runs.iter().map(|m| m.restore_never).sum();
    if rest.is_empty() && rnever > 0 {
        "never".to_string()
    } else {
        let mut s = agg(&rest, true, 1);
        if rnever > 0 {
            s.push_str(&format!(" {rnever}x"));
        }
        s
    }
}

/// Header of the SWIRL-209 table ([`row209`]).
pub fn header209() -> String {
    format!(
        "{:<15} {:<15} {:>7} {:>11} {:>9} {:>9} {:>11} {:>11} {:>11} {:>9}",
        "candidate",
        "scenario",
        "frz>1s",
        "frozen ms",
        "v.drops",
        "tgt/cap",
        "cuts/min",
        "swing p50",
        "swing p90",
        "restore s",
    )
}

/// One SWIRL-209 row: mean/worst over seeds (for `tgt/cap` the worst is
/// the lowest).
pub fn row209(cand: &str, scenario: &str, runs: &[Metrics]) -> String {
    let f = |g: fn(&Metrics) -> f64| runs.iter().map(g).collect::<Vec<f64>>();
    format!(
        "{:<15} {:<15} {:>7} {:>11} {:>9} {:>9} {:>11} {:>11} {:>11} {:>9}",
        cand,
        scenario,
        agg(&f(|m| f64::from(m.freezes_1s)), true, 1),
        agg(&f(|m| m.frozen_ms), true, 0),
        agg(&f(|m| m.video_drops as f64), true, 0),
        agg(&f(|m| m.target_over_cap), false, 2),
        agg(&f(|m| m.cuts_per_min), true, 1),
        agg(&f(|m| m.swing_p50), true, 2),
        agg(&f(|m| m.swing_p90), true, 2),
        restore(runs),
    )
}

pub fn header() -> String {
    format!(
        "{:<15} {:<5} {:>11} {:>7} {:>11} {:>11} {:>9} {:>9} {:>9} {:>9} {:>11} {:>11} {:>6} {:>5} {:>11} {:>9}",
        "scenario",
        "cand",
        "fit ms",
        "frz>1s",
        "longest ms",
        "frozen ms",
        "v.drops",
        "restore s",
        "util",
        "cuts f/t",
        "peak q ms",
        "stale pkts",
        "FB n",
        "FB/s",
        "tgt kbps",
        "tgt/cap",
    )
}

pub fn row(scenario: &str, cand: &str, runs: &[Metrics]) -> String {
    let f = |g: fn(&Metrics) -> f64| runs.iter().map(g).collect::<Vec<f64>>();
    let fits: Vec<f64> = runs.iter().filter_map(|m| m.fit_ms).collect();
    let never: u32 = runs.iter().map(|m| m.fit_never).sum();
    let fit = if fits.is_empty() && never > 0 {
        "never".to_string()
    } else {
        let mut s = agg(&fits, true, 0);
        if never > 0 {
            s.push_str(&format!(" {never}x"));
        }
        s
    };
    let restore = restore(runs);
    let cuts = format!(
        "{:.1}/{:.1}",
        runs.iter().map(|m| f64::from(m.false_cuts)).sum::<f64>() / runs.len() as f64,
        runs.iter().map(|m| f64::from(m.cuts)).sum::<f64>() / runs.len() as f64,
    );
    format!(
        "{:<15} {:<5} {:>11} {:>7} {:>11} {:>11} {:>9} {:>9} {:>9} {:>9} {:>11} {:>11} {:>6} {:>5.0} {:>11} {:>9}",
        scenario,
        cand,
        fit,
        agg(&f(|m| f64::from(m.freezes_1s)), true, 1),
        agg(&f(|m| m.longest_ms), true, 0),
        agg(&f(|m| m.frozen_ms), true, 0),
        agg(&f(|m| m.video_drops as f64), true, 0),
        restore,
        agg(&f(|m| m.util), false, 2),
        cuts,
        agg(&f(|m| m.peak_queue_ms), true, 0),
        agg(&f(|m| m.stale_pkts as f64), true, 0),
        (runs.iter().map(|m| m.fb_count).sum::<u64>() / runs.len() as u64),
        runs.iter().map(|m| m.fb_bytes_per_s).sum::<f64>() / runs.len() as f64,
        agg(&f(|m| m.target_mean_kbps), false, 0),
        agg(&f(|m| m.target_over_cap), false, 2),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn swing_of_a_step_function() {
        // 6000 until 12 s, 1500 until 14 s, then 3000; 30 s.
        let applied = [(0, 6_000), (12_000_000, 1_500), (14_000_000, 3_000)];
        let mut v = swings(&applied, 30_000_000);
        // Windows start at 0..=20 s: 21 windows.
        assert_eq!(v.len(), 21);
        assert_eq!(v[0], 1.0, "[0, 10] s: flat");
        assert_eq!(v[2], 4.0, "[2, 12] s: 6000 and 1500");
        assert_eq!(v[13], 2.0, "[13, 23] s: 1500 and 3000");
        assert_eq!(v[20], 1.0, "[20, 30] s: flat");
        assert_eq!(percentile(&mut v, 0.5), 2.0);
        assert_eq!(percentile(&mut v, 0.9), 4.0);
    }
}
