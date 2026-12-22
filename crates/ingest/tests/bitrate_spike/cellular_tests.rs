use super::*;

// ---------------------------------------------------------------------------
// SWIRL-159: the cellular model against the S24 recordings

/// What a recording at a fixed target showed (S24 indoors on 5G, straight
/// to a test ingest, 2026-11-22, §4.7).
struct Recorded {
    /// Wire rate the phone sent (its encoder undershoots the target); the
    /// simulation sends the same wire rate.
    wire_kbps: u32,
    /// Arrival gaps p50/p90/p99, ms.
    gaps_ms: [f64; 3],
    /// Gaps of 40/80/150 ms and more, per minute.
    gaps_ge_per_min: [f64; 3],
    /// The SWIRL-38 controller's queue estimate p50/p90/p99/max, ms.
    queue_ms: [f64; 4],
    /// Cuts it would have made per minute (open-loop replay).
    cuts_per_min: f64,
}

const RECORDED: [Recorded; 2] = [
    Recorded {
        wire_kbps: 2_680,
        gaps_ms: [1.0, 9.2, 30.1],
        gaps_ge_per_min: [36.0, 0.3, 0.3],
        queue_ms: [16.0, 26.0, 42.0, 66.0],
        cuts_per_min: 2.8,
    },
    Recorded {
        wire_kbps: 3_990,
        gaps_ms: [1.0, 5.3, 21.1],
        gaps_ge_per_min: [13.9, 0.3, 0.3],
        queue_ms: [15.0, 30.0, 80.0, 127.0],
        cuts_per_min: 8.7,
    },
];

/// One cellular run with the production controller and a probe. With
/// `fixed`, every `FEEDBACK` carries that target (the recordings'
/// fixed-target mode); the controller still runs and its cuts are the
/// would-be cuts.
fn probe_run(
    kind: Kind,
    seed: u64,
    fixed: Option<u32>,
    tuning: Tuning,
) -> (Metrics, production::Probe) {
    let cfg = Cfg::default();
    let spec = Spec::new(kind, kind.seed(seed), cfg.latency_us);
    let probe = Rc::new(RefCell::new(production::Probe::default()));
    let start = fixed.unwrap_or(ingest::bitrate::DEFAULT_START_KBPS);
    let server = Production::new(
        BitrateConfig {
            tuning,
            fixed_kbps: fixed,
            ..BitrateConfig::default()
        },
        None,
    )
    .with_probe(probe.clone());
    let setup = RcSetup {
        server: Box::new(server),
        phone: Box::new(Fallback::new(cfg.feedback_interval_us)),
        start_kbps: start,
        encoder_lag_us: cfg.encoder_lag_us,
        keyframe_requests: true,
        tick_us: 10_000,
    };
    let o = harness::run_rc(spec.scenario(), setup);
    let m = metrics::compute(&spec, &o);
    let p = probe.borrow().clone();
    (m, p)
}

fn pct(v: &mut [f64], p: f64) -> f64 {
    v.sort_by(f64::total_cmp);
    v[((p * v.len() as f64).ceil() as usize).clamp(1, v.len()) - 1]
}

/// Arrival-gap percentiles (ms), gaps ≥ 40/80/150 ms per minute, queue
/// percentiles (ms) and cuts per minute of one probe.
fn probe_stats(p: &production::Probe, secs: f64) -> ([f64; 3], [f64; 3], [f64; 4], f64) {
    let mut gaps: Vec<f64> = p
        .arrivals
        .windows(2)
        .map(|w| (w[1] - w[0]) as f64 / 1000.0)
        .collect();
    let per_min = |th: f64, g: &[f64]| g.iter().filter(|&&x| x >= th).count() as f64 / secs * 60.0;
    let ge = [
        per_min(40.0, &gaps),
        per_min(80.0, &gaps),
        per_min(150.0, &gaps),
    ];
    let g = [
        pct(&mut gaps, 0.5),
        pct(&mut gaps, 0.9),
        pct(&mut gaps, 0.99),
    ];
    let mut q: Vec<f64> = p.queue_us.iter().map(|&q| q as f64 / 1000.0).collect();
    let qs = [
        pct(&mut q, 0.5),
        pct(&mut q, 0.9),
        pct(&mut q, 0.99),
        pct(&mut q, 1.0),
    ];
    (g, ge, qs, p.cuts.len() as f64 / secs * 60.0)
}

/// The cellular model (`scenarios::cellular`) at a fixed 2500 and
/// 4000 kbit/s against the recordings, and today's controller on it in
/// closed loop. Run with `--release -- --ignored --nocapture cellular_fit`.
#[test]
#[ignore = "cellular model fit; run with --release -- --ignored --nocapture"]
fn cellular_fit() {
    let fmt = |g: [f64; 3], ge: [f64; 3], q: [f64; 4], cuts: f64| {
        format!(
            "gaps p50/p90/p99 {:4.1}/{:4.1}/{:4.1} ms  >=40/80/150 per min {:5.1}/{:4.1}/{:4.1}  q p50/p90/p99/max {:3.0}/{:3.0}/{:3.0}/{:3.0} ms  would-be cuts {:4.1}/min",
            g[0], g[1], g[2], ge[0], ge[1], ge[2], q[0], q[1], q[2], q[3], cuts
        )
    };
    for tuning in [
        ("SWIRL-38", Tuning::swirl38()),
        ("default", Tuning::default()),
    ] {
        println!("== tuning {}", tuning.0);
        for r in RECORDED {
            let (wire, rg, rge, rq, rc) = (
                r.wire_kbps,
                r.gaps_ms,
                r.gaps_ge_per_min,
                r.queue_ms,
                r.cuts_per_min,
            );
            let k = ingest::bitrate::video_kbps(f64::from(wire) * 1000.0, 100, 50_000);
            println!("recorded at {wire} kbit/s wire: {}", fmt(rg, rge, rq, rc));
            for seed in 0..SEEDS {
                let (m, p) = probe_run(Kind::CellSteady, seed, Some(k), tuning.1);
                let (g, ge, q, c) = probe_stats(&p, 180.0);
                println!(
                    "sim fixed {k} s{seed}: {}  (lost {} frozen {:.0} ms)",
                    fmt(g, ge, q, c),
                    m.video_drops,
                    m.frozen_ms
                );
            }
        }
        for (kind, seed) in [Kind::CellSteady, Kind::CellPoor]
            .into_iter()
            .flat_map(|k| (0..SEEDS).map(move |s| (k, s)))
        {
            let (m, p) = probe_run(kind, seed, None, tuning.1);
            let low = p.cuts.iter().filter(|c| c.to_kbps <= 600).count();
            println!(
                "sim control {} s{seed}: cuts {:.1}/min ({low} to <= 600 kbit/s), mean target {:.0} kbit/s ({:.2} of capacity), frozen {:.0} ms, lost {}",
                kind.name(),
                p.cuts.len() as f64 / 3.0,
                m.target_mean_kbps,
                m.target_over_cap,
                m.frozen_ms,
                m.video_drops
            );
        }
    }
    println!(
        "recorded control (A): 14.9 cuts/min, mean target 2036 kbit/s, 112 s of 186 below 2000; \
         gaps >= 40/80/150 ms per min 95/12.6/1.6"
    );
    let (_, p) = probe_run(Kind::CellPoor, 0, Some(2_000), Tuning::swirl38());
    let (g, ge, q, c) = probe_stats(&p, 180.0);
    println!("sim poor fixed 2000: {}", fmt(g, ge, q, c));
}
