// SPDX-License-Identifier: MIT
use super::*;

/// Random windows `[start, end)` from 0 to `until_us`: starts at about
/// `per_s` per second (exponential spacing), lengths uniform in
/// `lo_us..=hi_us`. Not merged.
pub fn random_windows(
    rng: &mut Rng,
    until_us: u64,
    per_s: f64,
    lo_us: u64,
    hi_us: u64,
) -> Vec<(u64, u64)> {
    let mut out = Vec::new();
    if per_s <= 0.0 {
        return out;
    }
    let mut t = 0f64;
    loop {
        t += -(1.0 - rng.unit()).ln() / per_s * 1e6;
        if t >= until_us as f64 {
            return out;
        }
        let a = t as u64;
        out.push((a, a + rng.between(lo_us, hi_us)));
    }
}

/// Sorts `windows` and merges the ones that overlap or touch.
pub fn merge_windows(mut windows: Vec<(u64, u64)>) -> Vec<(u64, u64)> {
    windows.sort_unstable();
    let mut out: Vec<(u64, u64)> = Vec::new();
    for (a, b) in windows {
        match out.last_mut() {
            Some(last) if a <= last.1 => last.1 = last.1.max(b),
            _ => out.push((a, b)),
        }
    }
    out
}

/// A piecewise-constant capacity wobble on top of a rate schedule
/// (cellular, SWIRL-159): from 0 to `until_us`, segments of uniform
/// `segment_us` length, each with a factor uniform in `range` or, with a
/// chance of `dip_chance`, uniform in `dip`. Returns the schedule
/// `base × factor` with a change at every segment and every base change.
pub fn modulate_capacity(
    base: &[(u64, u64)],
    until_us: u64,
    rng: &mut Rng,
    segment_us: (u64, u64),
    range: (f64, f64),
    dip_chance: f64,
    dip: (f64, f64),
) -> Vec<(u64, u64)> {
    let rate = |t: u64| {
        let i = base.partition_point(|&(s, _)| s <= t);
        base[i.saturating_sub(1)].1
    };
    let mut factors = Vec::new();
    let mut t = 0;
    while t < until_us {
        let (lo, hi) = if rng.chance(dip_chance) { dip } else { range };
        factors.push((t, lo + (hi - lo) * rng.unit()));
        t += rng.between(segment_us.0, segment_us.1);
    }
    let mut starts: Vec<u64> = factors.iter().map(|&(s, _)| s).collect();
    starts.extend(base.iter().map(|&(s, _)| s).filter(|&s| s < until_us));
    starts.sort_unstable();
    starts.dedup();
    starts
        .into_iter()
        .map(|s| {
            let i = factors.partition_point(|&(fs, _)| fs <= s);
            let f = factors[i.saturating_sub(1)].1;
            (s, ((rate(s) as f64 * f) as u64).max(1_000))
        })
        .collect()
}
