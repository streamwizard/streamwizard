//! Replays a bitrate trace ([`crate::bitrate_trace`]) through the
//! production [`BitrateControl`] with a given [`Tuning`] (SWIRL-159). Used
//! by `examples/bitrate-replay.rs`; nothing in the server calls it.
//!
//! **Open loop.** The recorded phone followed the recorded targets, so the
//! recorded arrivals are what they are whatever the replay decides. A
//! replayed target only shows whether a cut would have fired on that input
//! (and how deep), not what the stream would have done after it: a higher
//! target would have filled the queue sooner, a lower one would have
//! drained it.
//!
//! With the recorded tuning and settings, a replay makes exactly the
//! recorded decisions (same targets at the same times, same cuts), as long
//! as the recording dropped nothing (`end.dropped` is 0) and was not
//! truncated. A fixed-target recording replays in control mode: the
//! replayed targets are what the controller would have sent, and its cuts
//! are the recorded (not applied) ones. A recording with bitrate control
//! off has no steps (the control never ran); its replay steps the control
//! every [`SYNTHETIC_STEP_US`] instead, as the spike's simulation did, so
//! it is not exact by construction.

use crate::bitrate::{BitrateConfig, BitrateControl, Cut, Tuning, WindowSum};
use crate::bitrate_trace::{self, Event, TraceFile};

/// Sample period of [`ReplayResult::samples`].
pub const SAMPLE_US: u64 = 100_000;
/// Step period of a replay of a recording with bitrate control off.
pub const SYNTHETIC_STEP_US: u64 = 10_000;

/// The state every [`SAMPLE_US`] of a replay.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Sample {
    pub t_us: u64,
    /// The controller's queue estimate (with corrections) at its last
    /// update, µs.
    pub queue_us: Option<i64>,
    /// Receive rate over 200 ms and 500 ms (every `DATA` datagram), bit/s.
    /// These windows are fixed, whatever the tuning's anchor windows.
    pub recv200_bps: f64,
    pub recv500_bps: f64,
    /// Newest target the recording sent and the replay sent (0: none).
    pub recorded_kbps: u32,
    pub replayed_kbps: u32,
}

/// What a replay decided.
#[derive(Debug, Clone, PartialEq)]
pub struct ReplayResult {
    pub tuning: Tuning,
    /// Every target `poll` sent: `(t, kbps)`.
    pub emits: Vec<(u64, u32)>,
    pub cuts: Vec<Cut>,
    pub samples: Vec<Sample>,
}

/// The session's settings with another tuning, in control mode (control
/// on and fixed target off, so a fixed-target or control-off recording
/// shows the controller's targets).
pub fn replay_config(trace: &TraceFile, tuning: Tuning) -> BitrateConfig {
    BitrateConfig {
        enabled: true,
        tuning,
        fixed_kbps: None,
        ..trace.header.config
    }
}

/// Whether a replay of `trace` steps on its own clock (the recording had
/// bitrate control off, so it has no steps).
pub fn synthetic_steps(trace: &TraceFile) -> bool {
    !trace.header.config.enabled
}

/// First `DATA` arrival and the end of the trace (the `end` line, else the
/// last event), session µs.
pub fn span(trace: &TraceFile) -> (u64, u64) {
    let first = trace
        .events
        .iter()
        .find_map(|e| match e {
            Event::Data(p) => Some(p.t),
            _ => None,
        })
        .unwrap_or(0);
    let end = trace
        .events
        .iter()
        .rev()
        .find_map(|e| match e {
            Event::End { t, .. } => Some(*t),
            _ => None,
        })
        .or_else(|| {
            trace
                .events
                .iter()
                .filter_map(bitrate_trace::event_time)
                .max()
        })
        .unwrap_or(first);
    (first, end.max(first))
}

/// Runs `trace` through a new [`BitrateControl`] with `tuning`: every
/// packet to `on_data_link` (with its recorded link and duplicate flag;
/// link 0 and none in traces before SWIRL-36), every recorded step to
/// `update` and `poll`, in the recorded order (see the module docs: open
/// loop).
pub fn replay(trace: &TraceFile, tuning: Tuning) -> ReplayResult {
    let mut bc = BitrateControl::new(replay_config(trace, tuning), 0);
    let mut r200 = WindowSum::new(200_000);
    let mut r500 = WindowSum::new(500_000);
    let (_, end) = span(trace);
    let mut emits = Vec::new();
    let mut cuts = Vec::new();
    let mut samples = Vec::new();
    let mut next_sample = 0u64;
    let mut recorded = 0u32;
    let mut replayed = 0u32;
    let synthetic = synthetic_steps(trace);
    let mut next_step = 0u64;
    let mut run_step = |t: u64, bc: &mut BitrateControl, replayed: &mut u32| {
        let step = bitrate_trace::step(bc, t, None);
        if let Some(k) = step.due {
            emits.push((t, k));
            *replayed = k;
        }
        if let Some(c) = step.cut {
            cuts.push(c);
        }
    };
    let mut sample_until =
        |t: u64, bc: &BitrateControl, r200: &mut WindowSum, r500: &mut WindowSum, rec, rep| {
            while next_sample < t {
                samples.push(Sample {
                    t_us: next_sample,
                    queue_us: bc.controller().queue_us(),
                    recv200_bps: r200.per_s(next_sample) * 8.0,
                    recv500_bps: r500.per_s(next_sample) * 8.0,
                    recorded_kbps: rec,
                    replayed_kbps: rep,
                });
                next_sample += SAMPLE_US;
            }
        };
    for ev in &trace.events {
        if let Some(t) = bitrate_trace::event_time(ev) {
            while synthetic && next_step < t {
                sample_until(next_step + 1, &bc, &mut r200, &mut r500, recorded, replayed);
                run_step(next_step, &mut bc, &mut replayed);
                next_step += SYNTHETIC_STEP_US;
            }
            sample_until(t, &bc, &mut r200, &mut r500, recorded, replayed);
        }
        match *ev {
            Event::Data(line) => {
                let Some(p) = line.packet() else { continue };
                if !line.dup {
                    r200.push(p.arrival_us, p.wire_len as u64);
                    r500.push(p.arrival_us, p.wire_len as u64);
                }
                bc.on_data_link(&p, line.li, line.dup);
            }
            Event::Step { t, e } => {
                if let Some(k) = e {
                    recorded = k;
                }
                run_step(t, &mut bc, &mut replayed);
            }
            _ => {}
        }
    }
    while synthetic && next_step <= end {
        sample_until(next_step + 1, &bc, &mut r200, &mut r500, recorded, replayed);
        run_step(next_step, &mut bc, &mut replayed);
        next_step += SYNTHETIC_STEP_US;
    }
    sample_until(end + 1, &bc, &mut r200, &mut r500, recorded, replayed);
    drop(run_step);
    ReplayResult {
        tuning,
        emits,
        cuts,
        samples,
    }
}

/// The targets the recorded session sent from `poll`: `(t, kbps)`.
pub fn recorded_emits(trace: &TraceFile) -> Vec<(u64, u32)> {
    trace
        .events
        .iter()
        .filter_map(|e| match *e {
            Event::Step { t, e: Some(k) } => Some((t, k)),
            _ => None,
        })
        .collect()
}

/// The recorded session's cuts (in fixed-target mode: the ones it did not
/// apply).
pub fn recorded_cuts(trace: &TraceFile) -> Vec<Cut> {
    trace
        .events
        .iter()
        .filter_map(|e| match e {
            Event::Cut { cut, .. } => Some(*cut),
            _ => None,
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Summaries

/// p50, p90, p99 and the maximum of a set of values.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Percentiles {
    pub p50: f64,
    pub p90: f64,
    pub p99: f64,
    pub max: f64,
}

impl Percentiles {
    /// `None` for no values. Nearest rank.
    pub fn of(values: &[f64]) -> Option<Self> {
        if values.is_empty() {
            return None;
        }
        let mut v = values.to_vec();
        v.sort_by(f64::total_cmp);
        let at = |p: f64| v[((p * v.len() as f64).ceil() as usize).clamp(1, v.len()) - 1];
        Some(Self {
            p50: at(0.50),
            p90: at(0.90),
            p99: at(0.99),
            max: v[v.len() - 1],
        })
    }
}

/// What the input itself shows, whatever the tuning.
#[derive(Debug, Clone, PartialEq)]
pub struct Signals {
    pub packets: u64,
    pub duration_s: f64,
    /// Gaps between consecutive `DATA` arrivals, ms.
    pub gap_ms: Option<Percentiles>,
    /// Gaps of at least 40, 80 and 150 ms.
    pub gaps_ge: [u64; 3],
    /// Receive rate over 200 ms and 500 ms, sampled every 100 ms between
    /// the first and the last packet, kbit/s.
    pub recv200_kbps: Option<Percentiles>,
    pub recv500_kbps: Option<Percentiles>,
}

/// Gap thresholds of [`Signals::gaps_ge`], µs.
pub const GAP_THRESHOLDS_US: [u64; 3] = [40_000, 80_000, 150_000];

/// The input's signals; `samples` from any replay of it.
pub fn signals(trace: &TraceFile, samples: &[Sample]) -> Signals {
    let mut prev = None;
    let mut gaps = Vec::new();
    let mut gaps_ge = [0u64; 3];
    let mut packets = 0;
    let mut last = 0;
    for e in &trace.events {
        if let Event::Data(p) = e {
            packets += 1;
            if let Some(prev) = prev {
                let gap: u64 = p.t.saturating_sub(prev);
                gaps.push(gap as f64 / 1000.0);
                for (n, th) in gaps_ge.iter_mut().zip(GAP_THRESHOLDS_US) {
                    if gap >= th {
                        *n += 1;
                    }
                }
            }
            prev = Some(p.t);
            last = p.t;
        }
    }
    let (first, end) = span(trace);
    let in_media = |s: &&Sample| s.t_us >= first && s.t_us <= last;
    let r200: Vec<f64> = samples
        .iter()
        .filter(in_media)
        .map(|s| s.recv200_bps / 1000.0)
        .collect();
    let r500: Vec<f64> = samples
        .iter()
        .filter(in_media)
        .map(|s| s.recv500_bps / 1000.0)
        .collect();
    Signals {
        packets,
        duration_s: (end - first) as f64 / 1e6,
        gap_ms: Percentiles::of(&gaps),
        gaps_ge,
        recv200_kbps: Percentiles::of(&r200),
        recv500_kbps: Percentiles::of(&r500),
    }
}

/// What a set of decisions (recorded or replayed) did.
#[derive(Debug, Clone, PartialEq)]
pub struct Summary {
    pub cuts: usize,
    pub cuts_per_min: f64,
    /// Over the time with a target (> 0), time-weighted, kbit/s.
    pub target_min: Option<u32>,
    pub target_mean: Option<f64>,
    pub target_max: Option<u32>,
    /// Time with a target below `below_kbps`, s.
    pub below_s: f64,
    /// The queue estimate every 100 ms (a replay only), ms.
    pub queue_ms: Option<Percentiles>,
}

/// Summary of `emits` and `cuts` from `first` to `end` (session µs).
pub fn summarize(
    emits: &[(u64, u32)],
    cuts: usize,
    samples: Option<&[Sample]>,
    (first, end): (u64, u64),
    below_kbps: u32,
) -> Summary {
    let duration = (end - first) as f64 / 1e6;
    let mut min: Option<u32> = None;
    let mut max: Option<u32> = None;
    let (mut weighted, mut with_target, mut below) = (0.0, 0.0, 0.0);
    for (i, &(t, k)) in emits.iter().enumerate() {
        let until = emits.get(i + 1).map_or(end, |&(n, _)| n).min(end);
        if k == 0 || until <= t {
            continue;
        }
        let d = (until - t) as f64 / 1e6;
        min = Some(min.map_or(k, |m| m.min(k)));
        max = Some(max.map_or(k, |m| m.max(k)));
        weighted += f64::from(k) * d;
        with_target += d;
        if k < below_kbps {
            below += d;
        }
    }
    let queue_ms = samples.and_then(|s| {
        let q: Vec<f64> = s
            .iter()
            .filter(|s| s.t_us >= first && s.t_us <= end)
            .filter_map(|s| s.queue_us.map(|q| q as f64 / 1000.0))
            .collect();
        Percentiles::of(&q)
    });
    Summary {
        cuts,
        cuts_per_min: if duration > 0.0 {
            cuts as f64 / (duration / 60.0)
        } else {
            0.0
        },
        target_min: min,
        target_mean: (with_target > 0.0).then(|| weighted / with_target),
        target_max: max,
        below_s: below,
        queue_ms,
    }
}

/// Whether a replay made exactly the recorded decisions (`None`: does
/// not apply, see [`exactness`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Exactness {
    /// Same targets at the same times (not for a fixed-target recording,
    /// whose targets were not the controller's).
    pub emits: Option<bool>,
    /// Same cuts.
    pub cuts: Option<bool>,
}

/// Exactness of `result` against the recording. Neither applies to a
/// recording with bitrate control off (nothing was decided).
pub fn exactness(trace: &TraceFile, result: &ReplayResult) -> Exactness {
    let fixed = trace.header.config.fixed_kbps.is_some();
    let off = synthetic_steps(trace);
    Exactness {
        emits: (!fixed && !off).then(|| recorded_emits(trace) == result.emits),
        cuts: (!off).then(|| recorded_cuts(trace) == result.cuts),
    }
}

#[cfg(test)]
mod tests;
