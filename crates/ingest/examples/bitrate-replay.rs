//! Bitrate replay (SWIRL-159): runs recorded bitrate traces
//! (`SWL_BITRATE_TRACE_DIR`, [`ingest::bitrate_trace`]) through the
//! production bitrate control with other tuning, and compares.
//!
//! ```text
//! cargo run --release -p ingest --example bitrate-replay -- \
//!   traces/bitrate/*.jsonl --set q120 --q-hi-ms 120 --set anchor1s --anchor-window-ms 1000
//! ```
//!
//! OPEN LOOP: the recorded phone followed the recorded targets. A replayed
//! target shows whether a cut would have fired on that input, not what the
//! stream would then have done (see [`ingest::bitrate_replay`]).

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use ingest::bitrate::{self, Tuning};
use ingest::bitrate_replay::{
    self, GAP_THRESHOLDS_US, Percentiles, ReplayResult, Summary, exactness, recorded_cuts,
    recorded_emits, replay, signals, span, summarize,
};
#[path = "bitrate-replay/replay_run.rs"]
mod replay_run;
use ingest::bitrate_trace::{self, TraceFile};
use replay_run::run;

const OPEN_LOOP: &str = "OPEN-LOOP REPLAY: the recorded phone followed the recorded targets, so the \
recorded arrivals stay as they were whatever a replay decides. A replayed target only shows whether a \
cut would have fired on this input (and how deep), not what the stream would then have done.";

const USAGE: &str = "usage: bitrate-replay [options] <trace.jsonl>... [--set <name> <overrides>]...

Runs each bitrate trace (SWL_BITRATE_TRACE_DIR) through the production
bitrate control: once with the default tuning (row `default`; with the
recorded tuning this makes exactly the recorded decisions, column `exact`),
and once per --set. Prints per file: the input's arrival gaps and receive
rates, a table of cuts, cuts per minute, target min/mean/max, time below
--below-kbps and the queue estimate's percentiles, and the cuts of each row;
with several files a comparison table at the end.

OPEN LOOP: the recorded phone followed the recorded targets. A replayed
target only shows whether a cut would have fired on that input, not what
the stream would then have done.

options:
  --set <name>          start a tuning set (the overrides after it, on top of
                        the overrides given before the first --set)
  --below-kbps <n>      threshold for `below` (default 2000)
  --csv-dir <dir>       write <file>.<set>.csv per file and set: every 100 ms
                        t_s, queue_ms, recv200_kbps, recv500_kbps,
                        target_recorded_kbps, target_replayed_kbps
  --no-cuts             leave out the per-cut lists
  -h, --help

tuning overrides (times in ms, may have decimals; defaults in brackets):
  --q-hi-ms <x>         congested above this queue [60]
  --q-area <x>          ... once its excursion above it has this area,
                        ms x s (0: at once) [5]
  --q-rise <x>          ... or at once when it rose at least this fast,
                        ms per s, in each half of the rise window (0: off) [350]
  --q-rise-window-ms <x>  the rise rule's window [200]
  --cut-lookahead-ms <x>  a rise cut drains the queue projected this far
                        ahead at its rise over the rise window (0: off) [600]
  --q-lo-ms <x>         grow only below this queue [25]
  --queue-window-ms <x> window of the queue's minimum filter [100]
  --stall-gap-ms <x>    an arrival gap this long is a path stall [80]
  --stall-hold-ms <x>   a stall's step is subtracted this long [400]
  --no-stall-rule       do not subtract stalls
  --no-keyframe-allowance  do not subtract the keyframe backlog
  --keyframe-floor <0|1>  the allowance never goes below the queue the
                        keyframe found [1]
  --anchor-short-ms <x> cut anchor: min of the receive rate over this [200]
  --anchor-long-ms <x>  ... and over this [500]
  --anchor-window-ms <x>  both anchor windows at once
  --cut-factor <x>      cut to C x max(min_cut, cut_factor - q/drain) [0.85]
  --drain-s <x>         [2.0]
  --min-cut <x>         [0.5]
  --hold-ms <x>         hold after a cut [600]
  --recut-factor <x>    inside the hold cut only if q > max(f x q_cut, ...) [2]
  --recut-margin-ms <x> ... q_cut + margin) [150]
  --loss-guard <x>      loss share that counts with a queue over q_lo [0.15]
  --near-ramp <x>       growth per second near the last cut [1.03]
  --fast-ramp <x>       growth per second below 0.7 x dispersion [1.4]
  --probe-ramp <x>      growth per second otherwise [1.08]
  --near-window-ms <x>  how long after a cut `near` applies [10000]
  --dispersion-ramp <0|1>  use the dispersion growth hint [1]
  --outage-ms <x>       no DATA this long is an outage [300]
  --resume-grace-ms <x> after an outage only a deep queue cuts this long [500]
  --resume-q-ms <x>     ... deeper than this [300]

SWIRL-209 (all off by default):
  --preset <name>       the whole tuning of this set (or of the base, before
                        the first --set) becomes this preset; overrides after
                        it apply on top. Presets: default, s209-anchor,
                        s209-depth, s209-cap, s209-hyst, s209-ac, s209-all,
                        s209-all-ceil (SWL_BITRATE_TUNING)
  --anchor-floor <x>    the cut anchor is at least x times the long-window
                        rate, except right after a stall (0: off) [0]
  --cap-memory-ms <x>   a cut's long-window rate is remembered as the
                        capacity this long (0: off) [0]
  --cap-fast-frac <x>   ... growth fast only up to x times it [0]
  --cap-slow-ramp <x>   ... and at most this per second above [0]
  --cap-ceiling <x>     ... and never above x times the highest standing-queue
                        rate of the last 10 s (0: off) [0]
  --hyst-band <x>       two cuts within this share of each other hold growth
                        at (1 - x) times the lower (0: off) [0]
  --hyst-hold-ms <x>    ... this long [0]

Copy a trace out of the local container first, e.g.
  docker cp swl-ingest-local-ingest-1:/data/traces/bitrate ./bitrate-traces";

struct Set {
    name: String,
    tuning: Tuning,
    /// The overrides, as given (for the header).
    changes: Vec<String>,
}

struct Args {
    files: Vec<PathBuf>,
    sets: Vec<Set>,
    below_kbps: u32,
    csv_dir: Option<PathBuf>,
    cuts: bool,
}

fn ms(v: f64) -> u64 {
    (v * 1000.0).round() as u64
}

/// Applies one override; `Ok(false)` if `flag` is not one.
fn apply(t: &mut Tuning, flag: &str, value: Option<&str>) -> Result<bool, String> {
    let num = || -> Result<f64, String> {
        let v = value.ok_or_else(|| format!("{flag} needs a value"))?;
        v.parse::<f64>()
            .ok()
            .filter(|x| x.is_finite() && *x >= 0.0)
            .ok_or_else(|| format!("{flag}: expected a number >= 0, got {v}"))
    };
    match flag {
        "--q-hi-ms" => t.q_hi_us = ms(num()?) as i64,
        "--q-area" => t.q_area_ms_s = num()?,
        "--q-rise" => t.q_rise_ms_s = num()?,
        "--q-rise-window-ms" => t.q_rise_window_us = ms(num()?),
        "--cut-lookahead-ms" => t.cut_lookahead_us = ms(num()?),
        "--q-lo-ms" => t.q_lo_us = ms(num()?) as i64,
        "--queue-window-ms" => t.queue_window_us = ms(num()?),
        "--stall-gap-ms" => t.stall_gap_us = ms(num()?),
        "--stall-hold-ms" => t.stall_hold_us = ms(num()?),
        "--anchor-short-ms" => t.anchor_short_us = ms(num()?),
        "--anchor-long-ms" => t.anchor_long_us = ms(num()?),
        "--anchor-window-ms" => {
            let w = ms(num()?);
            t.anchor_short_us = w;
            t.anchor_long_us = w;
        }
        "--cut-factor" => t.cut_factor = num()?,
        "--drain-s" => t.drain_s = num()?,
        "--min-cut" => t.min_cut = num()?,
        "--hold-ms" => t.hold_us = ms(num()?),
        "--recut-factor" => t.recut_factor = num()?,
        "--recut-margin-ms" => t.recut_margin_us = ms(num()?) as i64,
        "--loss-guard" => t.loss_guard = num()?,
        "--near-ramp" => t.near_ramp = num()?,
        "--fast-ramp" => t.fast_ramp = num()?,
        "--probe-ramp" => t.probe_ramp = num()?,
        "--near-window-ms" => t.near_window_us = ms(num()?),
        "--dispersion-ramp" => t.dispersion_ramp = num()? != 0.0,
        "--keyframe-floor" => t.keyframe_floor = num()? != 0.0,
        "--outage-ms" => t.outage_us = ms(num()?),
        "--resume-grace-ms" => t.resume_grace_us = ms(num()?),
        "--resume-q-ms" => t.resume_q_us = ms(num()?) as i64,
        "--anchor-floor" => t.anchor_floor = num()?,
        "--cap-memory-ms" => t.cap_memory_us = ms(num()?),
        "--cap-fast-frac" => t.cap_fast_frac = num()?,
        "--cap-slow-ramp" => t.cap_slow_ramp = num()?,
        "--cap-ceiling" => t.cap_ceiling = num()?,
        "--hyst-band" => t.hyst_band = num()?,
        "--hyst-hold-ms" => t.hyst_hold_us = ms(num()?),
        _ => return Ok(false),
    }
    Ok(true)
}

/// Overrides without a value.
fn apply_switch(t: &mut Tuning, flag: &str) -> bool {
    match flag {
        "--no-stall-rule" => t.stall_rule = false,
        "--no-keyframe-allowance" => t.keyframe_allowance = false,
        _ => return false,
    }
    true
}

fn parse_args(args: &[String]) -> Result<Option<Args>, String> {
    let mut files = Vec::new();
    let mut base = Tuning::default();
    let mut base_changes: Vec<String> = Vec::new();
    let mut sets: Vec<Set> = Vec::new();
    let mut below_kbps = 2000;
    let mut csv_dir = None;
    let mut cuts = true;
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        let value = args.get(i + 1).map(String::as_str);
        let (tuning, changes) = match sets.last_mut() {
            Some(s) => (&mut s.tuning, &mut s.changes),
            None => (&mut base, &mut base_changes),
        };
        match a {
            "-h" | "--help" => return Ok(None),
            "--set" => {
                let name = value.ok_or("--set needs a name")?.to_owned();
                if name == "default" || name == "recorded" || sets.iter().any(|s| s.name == name) {
                    return Err(format!("--set {name}: name taken"));
                }
                sets.push(Set {
                    name,
                    tuning: base,
                    changes: base_changes.clone(),
                });
                i += 2;
            }
            "--below-kbps" => {
                below_kbps = value
                    .and_then(|v| v.parse().ok())
                    .ok_or("--below-kbps needs kbit/s")?;
                i += 2;
            }
            "--csv-dir" => {
                csv_dir = Some(PathBuf::from(value.ok_or("--csv-dir needs a directory")?));
                i += 2;
            }
            "--no-cuts" => {
                cuts = false;
                i += 1;
            }
            "--preset" => {
                let name = value.ok_or("--preset needs a name")?;
                *tuning = bitrate::preset(name).ok_or_else(|| {
                    format!(
                        "--preset {name}: unknown (one of {})",
                        bitrate::PRESETS.join(", ")
                    )
                })?;
                changes.push(format!("--preset {name}"));
                i += 2;
            }
            f if apply_switch(tuning, f) => {
                changes.push(f.to_owned());
                i += 1;
            }
            f if f.starts_with("--") => {
                if !apply(tuning, f, value)? {
                    return Err(format!("unknown option {f}"));
                }
                changes.push(format!("{f} {}", value.unwrap_or_default()));
                i += 2;
            }
            f => {
                files.push(PathBuf::from(f));
                i += 1;
            }
        }
    }
    if files.is_empty() {
        return Err("no trace file given".to_owned());
    }
    if sets.is_empty() && !base_changes.is_empty() {
        sets.push(Set {
            name: "custom".to_owned(),
            tuning: base,
            changes: base_changes,
        });
    }
    Ok(Some(Args {
        files,
        sets,
        below_kbps,
        csv_dir,
        cuts,
    }))
}

const OPEN_LOOP_SHORT: &str = "open loop: replayed cuts on recorded input";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args = match parse_args(&args) {
        Ok(Some(a)) => a,
        Ok(None) => {
            println!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        Err(e) => {
            eprintln!("bitrate-replay: {e}\n\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("bitrate-replay: {e}");
            ExitCode::FAILURE
        }
    }
}
