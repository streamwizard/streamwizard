//! Switcher replay (SWIRL-484, §17.9): sample traces through the new
//! engine and, as the baseline, the old TypeScript rules; prints the
//! scene timeline and a scorecard per trace and preset.
//!
//! ```text
//! cargo run -p switcher-core --example switcher-replay              # synthetic traces
//! cargo run -p switcher-core --example switcher-replay -- trace.jsonl --preset move --timeline
//! ```
//!
//! Input: JSON lines, `{"t_ms": <ms>, <ingest_stats fields>}` per sample
//! (with `"now": true` for an `ingest_stats_now` one),
//! `{"t_ms": <ms>, "end": "<reason>", "session_id": ".."}` per session end.
//!
//! **Bad picture**, on the screen's clock, with fixed viewer-side limits
//! that are in neither rule set, and without the engine's own code:
//!
//! - *Synthetic traces*, from what really arrived (the truth they are built
//!   from, so a gap without samples is scored by the video in it): frozen
//!   when no video arrived during the whole budget before a moment (not
//!   even a repair could fill it), else bad when the video that arrived one
//!   budget earlier ran under 15 fps.
//! - *Recorded traces*, from the samples: video arrived when `kbps` > 0 and
//!   `feed_state` is not `down`. Frozen as above (also after a session
//!   end); else bad when the sample covering the moment has `fps` < 15 or
//!   `drop_pct` > 2 (both measured at release, so on the screen's clock
//!   already); only without `fps`, `kbps` < 400 one budget earlier. No
//!   samples around a moment: unknown, not counted.
//!
//! Scorecard, from one budget after the first sample on, OBS starting on the offline scene,
//! a switch taking effect at once for both rule sets: `bad_live` seconds of
//! bad picture on a live scene, `good_hidden` seconds of good picture
//! behind the low or offline scene, `switches`.
//!
//! The four presets are a copy of constants.ts (`presets.rs`); each is
//! compared with the old preset it replaces (`fixed` with `fast`).

#[path = "switcher-replay/baseline.rs"]
mod baseline;
#[path = "switcher-replay/presets.rs"]
mod presets;
#[path = "switcher-replay/score.rs"]
mod score;
#[path = "switcher-replay/traces.rs"]
mod traces;

use std::path::Path;
use std::process::ExitCode;

use switcher_core::sim::Sim;
use switcher_core::{Config, EndReason, Input, Kind, SceneRef, Settings};

use score::Score;
use traces::{Event, Trace};

const USAGE: &str = "usage: switcher-replay [--preset fixed|city|move|remote] [--latency-ms N] [--timeline] [trace.jsonl ...]
Without files: the synthetic traces (outages 2/8/20/90 s, squeezes to 700 and
300 kbit/s, flapping 3 s / 3 s, a 10 s gap without samples) at --latency-ms
(default 2000).";

fn scene(name: &str) -> SceneRef {
    SceneRef {
        uuid: name.into(),
        name: name.into(),
    }
}

fn config(settings: Settings) -> Config {
    Config {
        live_scenes: vec![scene("live")],
        low_scene: Some(scene("low")),
        offline_scene: Some(scene("offline")),
        pinned_stream_key_id: None,
        hold: None,
        warning_source: false,
        auto_stop_minutes: None,
        chat_notices: false,
        settings,
    }
}

/// The engine starts this long before the trace, as a service runs long
/// before a stream: else `min_scene_time_s` would count from its start.
const WARM_MS: u64 = 600_000;

/// The new engine on `trace`: (time, kind) of each scene change.
fn run_new(trace: &Trace, settings: Settings) -> Vec<(u64, Kind)> {
    let cfg = config(settings);
    let mut sim = Sim::new(cfg.clone(), scene("offline"), 0);
    for (t, e) in &trace.events {
        sim.at(WARM_MS + *t);
        sim.input(match e {
            Event::Sample(s, false) => Input::Sample(s.clone()),
            Event::Sample(s, true) => Input::SampleNow(s.clone()),
            Event::End { session, reason } => Input::SessionEnded {
                session_id: session.clone(),
                reason: reason.as_deref().and_then(EndReason::parse),
            },
        });
    }
    sim.at(WARM_MS + trace.end_ms);
    sim.sets
        .iter()
        .map(|r| (r.at - WARM_MS, cfg.kind(&r.scene.uuid)))
        .collect()
}

/// The old rules on `trace`, ticked every second like the old service.
fn run_old(trace: &Trace, old_preset: &str) -> Vec<(u64, Kind)> {
    let mut old = baseline::Old::new(baseline::preset(old_preset));
    let mut events = trace.events.iter().peekable();
    for now in (0..=trace.end_ms).step_by(1000) {
        while let Some((t, e)) = events.next_if(|(t, _)| *t <= now) {
            match e {
                // The old service never subscribed to `ingest_stats_now`.
                Event::Sample(s, false) => old.sample(s, *t),
                Event::Sample(_, true) => {}
                Event::End { session, .. } => old.ended(session, *t),
            }
        }
        old.tick(now);
    }
    old.switches
}

fn timeline(label: &str, switches: &[(u64, Kind)]) {
    let list: Vec<String> = switches
        .iter()
        .map(|(t, k)| format!("{:.1}s {k:?}", *t as f64 / 1000.0))
        .collect();
    println!(
        "    {label}: {}",
        if list.is_empty() {
            "-".into()
        } else {
            list.join(", ")
        }
    );
}

fn row(trace: &str, preset: &str, new: Score, old_name: &str, old: Score) {
    let cols = |s: Score| {
        format!(
            "{:>8.1} {:>11.1} {:>8}",
            s.bad_live_s, s.good_hidden_s, s.switches
        )
    };
    println!(
        "{trace:<19} {preset:<7}|{}  |{}  {old_name}",
        cols(new),
        cols(old)
    );
}

fn main() -> ExitCode {
    let mut args = std::env::args().skip(1);
    let (mut only, mut latency, mut show_timeline, mut files) = (None, 2000, false, Vec::new());
    while let Some(a) = args.next() {
        match a.as_str() {
            "--preset" => only = args.next(),
            "--latency-ms" => latency = args.next().and_then(|v| v.parse().ok()).unwrap_or(0),
            "--timeline" => show_timeline = true,
            "-h" | "--help" => {
                println!("{USAGE}");
                return ExitCode::SUCCESS;
            }
            f => files.push(f.to_owned()),
        }
    }
    if latency == 0 {
        eprintln!("{USAGE}");
        return ExitCode::FAILURE;
    }
    let traces = if files.is_empty() {
        traces::synthetic(latency)
    } else {
        match files
            .iter()
            .map(|f| traces::load(Path::new(f)))
            .collect::<Result<Vec<_>, _>>()
        {
            Ok(t) => t,
            Err(e) => {
                eprintln!("{e}");
                return ExitCode::FAILURE;
            }
        }
    };
    let presets: Vec<_> = presets::ALL
        .iter()
        .filter(|p| only.as_deref().is_none_or(|o| o == p.0))
        .collect();
    if presets.is_empty() {
        eprintln!("{USAGE}");
        return ExitCode::FAILURE;
    }
    let head = format!("{:>8} {:>11} {:>8}", "bad_live", "good_hidden", "switches");
    println!("{:<19} {:<7}|{head}  |{head}", "", "",);
    println!(
        "{:<19} {:<7}|{:^30}  |{:^30}",
        "trace", "preset", "new rules", "old rules (old preset)"
    );
    for trace in &traces {
        // The screen shows the stream from one budget after its first sample.
        let (first, budget) = trace
            .events
            .iter()
            .find_map(|(t, e)| match e {
                Event::Sample(s, _) => Some((*t, s.latency_ms.unwrap_or(0.0) as u64)),
                Event::End { .. } => None,
            })
            .unwrap_or_default();
        let pic = score::picture(trace, budget);
        let start = first + budget;
        for (name, settings, old_name) in &presets {
            let new = run_new(trace, *settings);
            let old = run_old(trace, old_name);
            row(
                &trace.name,
                name,
                score::score(&pic, &new, start),
                old_name,
                score::score(&pic, &old, start),
            );
            if show_timeline {
                timeline("new", &new);
                timeline("old", &old);
            }
        }
    }
    ExitCode::SUCCESS
}
