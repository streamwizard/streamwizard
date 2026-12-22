//! The picture on screen, judged from the samples alone (definition in the
//! header of `switcher-replay.rs`), and the scorecard of a scene timeline.

use switcher_core::Kind;

use switcher_core::FeedState;

use crate::traces::{Cond, Event, Trace, cond_at};

/// Grid of the scorecard, ms.
pub const STEP_MS: u64 = 100;
/// Below this a viewer sees stutter.
const BAD_FPS: f64 = 15.0;
/// Above this a viewer sees broken frames.
const BAD_DROP_PCT: f64 = 2.0;
/// Only when a sample has no `fps`: below this 720p turns to blocks.
const BAD_KBPS: f64 = 400.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pic {
    Good,
    Bad,
    Unknown,
}

#[derive(Debug, Clone, Copy)]
struct Cell {
    up: bool,
    kbps: Option<f64>,
    fps: Option<f64>,
    drop: Option<f64>,
    budget: u64,
}

/// The picture per [`STEP_MS`] from 0 to the trace's end: from the truth
/// of a synthetic trace, else from the samples.
pub fn picture(trace: &Trace, budget: u64) -> Vec<Pic> {
    let n = (trace.end_ms / STEP_MS) as usize + 1;
    match &trace.truth {
        Some(truth) => (0..n)
            .map(|i| from_truth(truth, i as u64 * STEP_MS, budget))
            .collect(),
        None => from_samples(trace, n),
    }
}

/// What really arrived: frozen when no video came during the whole budget
/// before the moment, else the frame rate of what arrived one budget ago.
fn from_truth(truth: &[(u64, u64, Cond)], t: u64, budget: u64) -> Pic {
    let from = t.saturating_sub(budget);
    let video = (from..=t)
        .step_by(STEP_MS as usize)
        .any(|x| !matches!(cond_at(truth, x), Cond::Down));
    if !video {
        return Pic::Bad;
    }
    match cond_at(truth, from) {
        Cond::Up { fps, .. } if fps < BAD_FPS => Pic::Bad,
        _ => Pic::Good,
    }
}

fn from_samples(trace: &Trace, n: usize) -> Vec<Pic> {
    let mut cells: Vec<Option<Cell>> = vec![None; n];
    let mut prev = 0;
    let mut budget = 0;
    let mut ended_at: Option<u64> = None;
    // Cells (a, b] get `c`.
    let mut fill = |a: u64, b: u64, c: Cell| {
        for cell in cells.iter_mut().take(idx(b) + 1).skip(idx(a) + 1) {
            *cell = Some(c);
        }
    };
    for (t, e) in &trace.events {
        let s = match e {
            Event::Sample(s, _) => s,
            Event::End { .. } => {
                ended_at = Some(*t);
                continue;
            }
        };
        budget = s.latency_ms.map_or(budget, |l| l as u64);
        let down = Cell {
            up: false,
            kbps: None,
            fps: None,
            drop: None,
            budget,
        };
        // Video arrived: a rate above 0 and a feed that is not down (the
        // scorecard's own rule, not the engine's).
        let up = s.kbps.map_or(
            matches!(s.feed_state, Some(FeedState::Live | FeedState::Recovering)),
            |k| k > 0.0,
        ) && s.feed_state != Some(FeedState::Down);
        // A sample reports the time since the one before; after an end nothing arrived.
        let from = prev.max(t.saturating_sub(1000));
        if let Some(e) = ended_at.take() {
            fill(e, from, down);
        }
        fill(
            from,
            *t,
            Cell {
                up,
                kbps: s.kbps,
                fps: s.fps,
                drop: s.drop_pct,
                budget,
            },
        );
        prev = *t;
    }
    if let Some(e) = ended_at {
        fill(
            e,
            trace.end_ms,
            Cell {
                up: false,
                kbps: None,
                fps: None,
                drop: None,
                budget,
            },
        );
    }
    (0..n).map(|i| judge(&cells, i)).collect()
}

fn idx(t: u64) -> usize {
    (t / STEP_MS) as usize
}

fn judge(cells: &[Option<Cell>], i: usize) -> Pic {
    let Some(budget) = cells[..=i].iter().rev().find_map(|c| c.map(|c| c.budget)) else {
        return Pic::Unknown;
    };
    let lag = idx(budget);
    let window = &cells[i.saturating_sub(lag)..=i];
    // Frozen: nothing arrived for a whole budget, so not even a repair could fill it.
    if window.iter().all(|c| c.is_none_or(|c| !c.up)) {
        return if window.iter().any(Option::is_some) {
            Pic::Bad
        } else {
            Pic::Unknown
        };
    }
    let Some(now) = cells[i] else {
        return Pic::Unknown;
    };
    let bad = match now.fps {
        Some(fps) => fps < BAD_FPS || now.drop.is_some_and(|d| d > BAD_DROP_PCT),
        None => cells[i.saturating_sub(lag)]
            .and_then(|c| c.kbps)
            .is_some_and(|k| k < BAD_KBPS),
    };
    if bad { Pic::Bad } else { Pic::Good }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct Score {
    pub bad_live_s: f64,
    pub good_hidden_s: f64,
    pub switches: usize,
}

/// `switches`: (time, kind) of every scene change; OBS starts on the
/// offline scene. Time before the first sample does not count.
pub fn score(pic: &[Pic], switches: &[(u64, Kind)], start_ms: u64) -> Score {
    let mut s = Score {
        switches: switches.len(),
        ..Score::default()
    };
    let step = STEP_MS as f64 / 1000.0;
    for (i, p) in pic.iter().enumerate().skip(idx(start_ms)) {
        let t = i as u64 * STEP_MS;
        let kind = switches
            .iter()
            .rev()
            .find(|w| w.0 <= t)
            .map_or(Kind::Offline, |w| w.1);
        match (p, kind == Kind::Live) {
            (Pic::Bad, true) => s.bad_live_s += step,
            (Pic::Good, false) => s.good_hidden_s += step,
            _ => {}
        }
    }
    s
}
