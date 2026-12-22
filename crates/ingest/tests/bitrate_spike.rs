//! SWIRL-44 spike: bandwidth estimation and congestion control. Test-only
//! experiment code; no production path changes.
//!
//! Runs the protocol simulation (`crates/protocol/tests/harness`, the real
//! fragment / seal / open / `Receiver` path on a simulated clock) with an
//! uplink bottleneck and the bitrate-control hooks, for candidate
//! controllers that live here (the protocol crate, which the plugin links,
//! gets only the generic link model and hooks). See
//! `bitrate_spike/controllers.rs` for the candidates and their sources.
//! Candidate D, the one chosen, is the production controller
//! (`ingest::bitrate`, SWIRL-38), run through `bitrate_spike/production.rs`.
//!
//! - `cargo test -p ingest --test bitrate_spike`: determinism and the
//!   main claim (no bitrate control freezes on the capacity steps; the
//!   recommended controller does not), one seed each.
//! - `cargo test --release -p ingest --test bitrate_spike -- --ignored
//!   --nocapture`: the full results table (every scenario × candidate ×
//!   5 seeds) and the sweeps for the recommended candidate.
//! - `swirl209_candidates` (ignored): the SWIRL-209 presets, with the
//!   target swing (`SWIRL209_CANDS`, `SWIRL209_KINDS=cell` filter).
//! - `SWIRL44_TRACE=Steps:D:0` (scenario kind, candidate, seed index)
//!   prints a 100 ms trace of the signals for that run.

#[path = "../../protocol/tests/harness/mod.rs"]
mod harness;

#[path = "bitrate_spike/cellular_tests.rs"]
mod cellular_tests;
#[path = "bitrate_spike/controllers.rs"]
mod controllers;
#[path = "bitrate_spike/fallback.rs"]
mod fallback;
#[path = "bitrate_spike/metrics.rs"]
mod metrics;
#[path = "bitrate_spike/production.rs"]
mod production;
#[path = "bitrate_spike/scenarios.rs"]
mod scenarios;
#[path = "bitrate_spike/signals.rs"]
mod signals;
#[path = "bitrate_spike/sweep_tests.rs"]
mod sweep_tests;
#[path = "bitrate_spike/tuning_tests.rs"]
mod tuning_tests;

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use controllers::{Bbr, CEILING_KBPS, Fixed, Gcc, LossOnly, Server};
use fallback::Fallback;
use harness::{NoFallback, RcSetup, ServerRateControl};
use ingest::bitrate::{BitrateConfig, Limits, Tuning};
use metrics::Metrics;
use production::Production;
use scenarios::{Kind, Spec};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Cand {
    None,
    A,
    B,
    C,
    D,
}

impl Cand {
    fn name(self) -> &'static str {
        match self {
            Cand::None => "none",
            Cand::A => "A",
            Cand::B => "B",
            Cand::C => "C",
            Cand::D => "D",
        }
    }
}

const CANDS: [Cand; 5] = [Cand::None, Cand::A, Cand::B, Cand::C, Cand::D];
const SEEDS: u64 = 5;

#[derive(Debug, Clone, Copy)]
struct Cfg {
    feedback_interval_us: u64,
    encoder_lag_us: u64,
    latency_us: u64,
    start_kbps: u32,
    qd: Tuning,
}

impl Default for Cfg {
    fn default() -> Self {
        Self {
            feedback_interval_us: 100_000,
            encoder_lag_us: 200_000,
            latency_us: 2_000_000,
            start_kbps: CEILING_KBPS,
            // `SWIRL159_TUNING=<name>`: a tuning of `candidates` instead
            // (for `SWIRL44_TRACE`).
            qd: std::env::var("SWIRL159_TUNING")
                .ok()
                .and_then(|n| candidates().into_iter().find(|(c, _)| *c == n))
                .map_or_else(Tuning::default, |(_, t)| t),
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Job {
    kind: Kind,
    seed: u64,
    cand: Cand,
    cfg: Cfg,
}

fn setup(cand: Cand, cfg: &Cfg, trace: Option<controllers::Trace>) -> RcSetup {
    let fb = cfg.feedback_interval_us;
    let start = cfg.start_kbps;
    let server: Box<dyn ServerRateControl> = match cand {
        Cand::None => Box::new(Server::new(Fixed, fb, trace)),
        Cand::A => Box::new(Server::new(Gcc::new(start), fb, trace)),
        Cand::B => Box::new(Server::new(LossOnly::new(start), fb, trace)),
        Cand::C => Box::new(Server::new(Bbr::new(start), fb, trace)),
        // The spike's D: no no-target time (the stream starts with the
        // session), the start rate as the phone's encoder rate.
        Cand::D => Box::new(Production::new(
            BitrateConfig {
                limits: Limits {
                    start_kbps: start,
                    ..Limits::default()
                },
                tuning: cfg.qd,
                feedback_interval_us: fb,
                no_target_us: 0,
                ..BitrateConfig::default()
            },
            trace,
        )),
    };
    RcSetup {
        server,
        phone: if cand == Cand::None {
            Box::new(NoFallback)
        } else {
            Box::new(Fallback::new(fb))
        },
        start_kbps: start,
        encoder_lag_us: cfg.encoder_lag_us,
        keyframe_requests: true,
        tick_us: 10_000,
    }
}

fn traced(job: &Job) -> bool {
    std::env::var("SWIRL44_TRACE")
        .is_ok_and(|v| v == format!("{:?}:{}:{}", job.kind, job.cand.name(), job.seed))
}

fn run_job(job: &Job) -> Metrics {
    let spec = Spec::new(job.kind, job.kind.seed(job.seed), job.cfg.latency_us);
    let trace = traced(job).then(|| Rc::new(RefCell::new(Vec::new())));
    let o = harness::run_rc(spec.scenario(), setup(job.cand, &job.cfg, trace.clone()));
    let m = metrics::compute(&spec, &o);
    if let Some(t) = trace {
        let rc = o.rc.as_ref().expect("rc");
        let mut out = format!("--- trace {job:?}\n");
        for l in t.borrow().iter() {
            out.push_str(l);
            out.push('\n');
        }
        out.push_str(&format!("applied {:?}\n", rc.applied));
        if let Ok(w) = std::env::var("SWIRL44_WINDOW") {
            let (a, b) = w.split_once('-').expect("from-to");
            let (a, b): (u64, u64) = (a.parse().expect("s"), b.parse().expect("s"));
            let r = a * 1_000_000..b * 1_000_000;
            out.push_str(&format!(
                "requests {:?}\nqueue {:?}\nsent {:?}\n",
                rc.requests
                    .iter()
                    .filter(|x| r.contains(&x.0))
                    .collect::<Vec<_>>(),
                rc.up_queue_trace
                    .iter()
                    .filter(|x| r.contains(&x.0))
                    .collect::<Vec<_>>(),
                o.sent
                    .iter()
                    .filter(|f| r.contains(&f.capture_sim_us) && f.frame_type.is_video())
                    .map(|f| (f.capture_sim_us / 1000, f.len))
                    .collect::<Vec<_>>(),
            ));
        }
        out.push_str(&format!(
            "retransmits {} (spurious {}, redundant {}), DATA lost on the uplink {}, \
             queue drops {}, retransmit bytes {} of {}\n",
            o.sender.retransmit.retransmitted,
            o.spurious_retransmits,
            o.redundant_retransmits,
            o.up_data_dropped,
            rc.up_queue_drops,
            rc.retransmit_wire_bytes,
            rc.data_wire_bytes,
        ));
        out.push_str(&format!("{m:?}\n"));
        println!("{out}");
    }
    m
}

/// Runs the jobs on all cores; results in job order (deterministic).
fn run_all(jobs: &[Job]) -> Vec<Metrics> {
    let n = std::thread::available_parallelism().map_or(4, |n| n.get());
    let next = AtomicUsize::new(0);
    let results: Vec<Mutex<Option<Metrics>>> = jobs.iter().map(|_| Mutex::new(None)).collect();
    std::thread::scope(|s| {
        for _ in 0..n.min(jobs.len()) {
            s.spawn(|| {
                loop {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    let Some(job) = jobs.get(i) else { break };
                    let m = run_job(job);
                    *results[i].lock().expect("lock") = Some(m);
                }
            });
        }
    });
    results
        .into_iter()
        .map(|r| r.into_inner().expect("lock").expect("ran"))
        .collect()
}

/// Table rows for `kinds × cands`, `SEEDS` seeds each.
fn table(kinds: &[Kind], cands: &[Cand], cfg: Cfg) -> Vec<String> {
    let mut jobs = Vec::new();
    for &kind in kinds {
        for &cand in cands {
            for seed in 0..SEEDS {
                jobs.push(Job {
                    kind,
                    seed,
                    cand,
                    cfg,
                });
            }
        }
    }
    let results = run_all(&jobs);
    let mut rows = Vec::new();
    for (i, chunk) in results.chunks(SEEDS as usize).enumerate() {
        let job = jobs[i * SEEDS as usize];
        rows.push(metrics::row(job.kind.name(), job.cand.name(), chunk));
    }
    rows
}

#[test]
#[ignore = "full results table; run with --release -- --ignored --nocapture"]
fn results_table() {
    let t0 = std::time::Instant::now();
    let rows = table(&scenarios::ALL, &CANDS, Cfg::default());
    println!("{}", metrics::header());
    for r in rows {
        println!("{r}");
    }
    println!("({:.1} s)", t0.elapsed().as_secs_f64());
}

/// Scenarios for the sweeps: the ones where a knob can matter.
const SWEEP_KINDS: [Kind; 7] = [
    Kind::Steps,
    Kind::StepsDeep,
    Kind::Loss5,
    Kind::Spikes,
    Kind::FeedbackLoss,
    Kind::FeedbackDead,
    Kind::Walk,
];

/// Candidate D with each variant on each kind, `SEEDS` seeds each: the
/// metrics in variant-major, then kind, then seed order.
fn run_variants(variants: &[(String, Cfg)], kinds: &[Kind]) -> Vec<Metrics> {
    let mut jobs = Vec::new();
    for (_, cfg) in variants {
        for &kind in kinds {
            for seed in 0..SEEDS {
                jobs.push(Job {
                    kind,
                    seed,
                    cand: Cand::D,
                    cfg: *cfg,
                });
            }
        }
    }
    run_all(&jobs)
}

fn print_sweep(title: &str, variants: Vec<(String, Cfg)>, kinds: &[Kind]) {
    println!("\n== {title}");
    println!("{:<14} {}", "variant", metrics::header());
    let results = run_variants(&variants, kinds);
    let mut chunks = results.chunks(SEEDS as usize);
    for (name, _) in &variants {
        for &kind in kinds {
            let chunk = chunks.next().expect("chunk");
            println!("{name:<14} {}", metrics::row(kind.name(), "D", chunk));
            if kind == Kind::Steps && title == "start-up rate" {
                println!(
                    "{name:<14} start-up to 90 % of the ceiling, s: {}",
                    metrics::startup(chunk)
                );
            }
        }
    }
}

/// The tunings SWIRL-159 compared (§4.7), on top of the SWIRL-38 one.
fn candidates() -> Vec<(&'static str, Tuning)> {
    let base = Tuning::swirl38();
    let a = |area: f64| Tuning {
        q_area_ms_s: area,
        keyframe_floor: true,
        ..base
    };
    vec![
        ("SWIRL-38", base),
        ("A2", a(2.0)),
        ("A3", a(3.0)),
        ("A5", a(5.0)),
        ("A7", a(7.0)),
        ("A10", a(10.0)),
        ("A15", a(15.0)),
        ("A20", a(20.0)),
        (
            "A5 c0.9",
            Tuning {
                cut_factor: 0.9,
                ..a(5.0)
            },
        ),
        (
            "A5 near1.05",
            Tuning {
                near_ramp: 1.05,
                ..a(5.0)
            },
        ),
        (
            "A5 c.9 n1.05",
            Tuning {
                cut_factor: 0.9,
                near_ramp: 1.05,
                ..a(5.0)
            },
        ),
        (
            "A5 hold400",
            Tuning {
                hold_us: 400_000,
                ..a(5.0)
            },
        ),
        (
            "A5 nw5s",
            Tuning {
                near_window_us: 5_000_000,
                ..a(5.0)
            },
        ),
        (
            "A10 nokf",
            Tuning {
                keyframe_floor: false,
                ..a(10.0)
            },
        ),
        (
            "A10 a500",
            Tuning {
                anchor_short_us: 500_000,
                ..a(10.0)
            },
        ),
        (
            "A10 q80",
            Tuning {
                q_hi_us: 80_000,
                ..a(10.0)
            },
        ),
        (
            "A5 r400w150",
            Tuning {
                q_rise_ms_s: 400.0,
                q_rise_window_us: 150_000,
                ..a(5.0)
            },
        ),
        (
            "A5 r500w150",
            Tuning {
                q_rise_ms_s: 500.0,
                q_rise_window_us: 150_000,
                ..a(5.0)
            },
        ),
        (
            "A5 r300w200",
            Tuning {
                q_rise_ms_s: 300.0,
                q_rise_window_us: 200_000,
                ..a(5.0)
            },
        ),
        (
            "A5 r350w200",
            Tuning {
                q_rise_ms_s: 350.0,
                q_rise_window_us: 200_000,
                ..a(5.0)
            },
        ),
        (
            "A5 r350w200 la300",
            Tuning {
                q_rise_ms_s: 350.0,
                q_rise_window_us: 200_000,
                cut_lookahead_us: 300_000,
                ..a(5.0)
            },
        ),
        (
            "A5 r350w200 la600",
            Tuning {
                q_rise_ms_s: 350.0,
                q_rise_window_us: 200_000,
                cut_lookahead_us: 600_000,
                ..a(5.0)
            },
        ),
        (
            "A5 r350w200 la900",
            Tuning {
                q_rise_ms_s: 350.0,
                q_rise_window_us: 200_000,
                cut_lookahead_us: 900_000,
                ..a(5.0)
            },
        ),
        (
            "A5 r400w150 la600",
            Tuning {
                q_rise_ms_s: 400.0,
                q_rise_window_us: 150_000,
                cut_lookahead_us: 600_000,
                ..a(5.0)
            },
        ),
        ("default", Tuning::default()),
    ]
}
