use super::*;

/// Every scenario for each tuning of [`candidates`] (`SWIRL159_CANDS`:
/// comma-separated names to run only those; `SWIRL159_KINDS=cell`: only
/// the cellular scenarios), and the 0.8 s budget on the steps.
#[test]
#[ignore = "SWIRL-159 tuning candidates; run with --release -- --ignored --nocapture"]
fn tuning_candidates() {
    let t0 = std::time::Instant::now();
    let only = std::env::var("SWIRL159_CANDS").ok();
    let cands: Vec<(String, Cfg)> = candidates()
        .into_iter()
        .filter(|(n, _)| only.as_ref().is_none_or(|o| o.split(',').any(|x| x == *n)))
        .map(|(n, qd)| {
            (
                n.to_string(),
                Cfg {
                    qd,
                    ..Cfg::default()
                },
            )
        })
        .collect();
    let kinds: Vec<Kind> = if std::env::var("SWIRL159_KINDS").is_ok_and(|k| k == "cell") {
        scenarios::CELL.to_vec()
    } else {
        scenarios::ALL.to_vec()
    };
    print_sweep("tuning candidates, 2 s budget", cands.clone(), &kinds);
    let short: Vec<(String, Cfg)> = cands
        .into_iter()
        .map(|(n, c)| {
            (
                n,
                Cfg {
                    latency_us: 800_000,
                    ..c
                },
            )
        })
        .collect();
    print_sweep(
        "tuning candidates, 0.8 s budget",
        short,
        &[
            Kind::Steps,
            Kind::StepsDeep,
            Kind::FeedbackLoss,
            Kind::CellSteps,
        ],
    );
    println!("({:.1} s)", t0.elapsed().as_secs_f64());
}

// ---------------------------------------------------------------------------
// SWIRL-209: candidates against the saw-tooth on weak cellular

/// SWIRL-209's scenarios at the 2 s budget: the cellular ones and the ones
/// where growth and cuts matter.
const S209_KINDS: [Kind; 11] = [
    Kind::CellSteady,
    Kind::CellPoor,
    Kind::CellSteps,
    Kind::CellStall,
    Kind::Steps,
    Kind::StepsDeep,
    Kind::FeedbackLoss,
    Kind::Walk,
    Kind::Spikes,
    Kind::Loss2,
    Kind::Outage,
];
/// ... and at the 0.8 s budget.
const S209_SHORT_KINDS: [Kind; 4] = [
    Kind::Steps,
    Kind::StepsDeep,
    Kind::FeedbackLoss,
    Kind::CellSteps,
];

fn print_209(title: &str, variants: &[(String, Cfg)], kinds: &[Kind]) {
    println!("\n== {title}");
    println!("{}", metrics::header209());
    let results = run_variants(variants, kinds);
    let mut chunks = results.chunks(SEEDS as usize);
    for (name, _) in variants {
        for &kind in kinds {
            let chunk = chunks.next().expect("chunk");
            println!("{}", metrics::row209(name, kind.name(), chunk));
        }
    }
}

/// `default` and each SWIRL-209 preset ([`ingest::bitrate::PRESETS`]) in
/// closed loop, all seeds: freezes, lost frames, target ÷ capacity,
/// cuts/min, the applied target's swing and the restore time.
/// `SWIRL209_CANDS`: comma-separated preset names to run only those;
/// `SWIRL209_KINDS=cell`: only the cellular scenarios.
#[test]
#[ignore = "SWIRL-209 candidates; run with --release -- --ignored --nocapture"]
fn swirl209_candidates() {
    let t0 = std::time::Instant::now();
    let only = std::env::var("SWIRL209_CANDS").ok();
    let cands: Vec<(String, Cfg)> = ingest::bitrate::PRESETS
        .into_iter()
        .filter(|n| only.as_ref().is_none_or(|o| o.split(',').any(|x| x == *n)))
        .map(|n| {
            (
                n.to_string(),
                Cfg {
                    qd: ingest::bitrate::preset(n).expect("preset"),
                    ..Cfg::default()
                },
            )
        })
        .collect();
    assert!(!cands.is_empty(), "no preset matches SWIRL209_CANDS");
    let cell = std::env::var("SWIRL209_KINDS").is_ok_and(|k| k == "cell");
    let pick = |kinds: &[Kind]| -> Vec<Kind> {
        kinds
            .iter()
            .copied()
            .filter(|k| !cell || scenarios::CELL.contains(k))
            .collect()
    };
    print_209(
        "SWIRL-209 candidates, 2 s budget",
        &cands,
        &pick(&S209_KINDS),
    );
    let short: Vec<(String, Cfg)> = cands
        .into_iter()
        .map(|(n, c)| {
            (
                n,
                Cfg {
                    latency_us: 800_000,
                    ..c
                },
            )
        })
        .collect();
    print_209(
        "SWIRL-209 candidates, 0.8 s budget",
        &short,
        &pick(&S209_SHORT_KINDS),
    );
    println!("({:.1} s)", t0.elapsed().as_secs_f64());
}

/// The spike's main claim, one seed: without bitrate control the capacity
/// steps freeze the stream for most of the 3 and 1 Mbit/s phases; with
/// candidate D the deep-queue run has no freeze and no lost frame, and
/// the 500 ms-queue run keeps one short freeze at the 3 → 1 Mbit/s step
/// (encoder lag; see the module docs of `queue_delay.rs`).
#[test]
fn bitrate_control_prevents_the_freeze() {
    let job = |kind, cand| Job {
        kind,
        seed: 0,
        cand,
        cfg: Cfg::default(),
    };
    let r = run_all(&[
        job(Kind::StepsDeep, Cand::None),
        job(Kind::StepsDeep, Cand::D),
        job(Kind::Steps, Cand::None),
        job(Kind::Steps, Cand::D),
    ]);
    for (name, m) in ["deep none", "deep D", "q0.5 none", "q0.5 D"]
        .iter()
        .zip(&r)
    {
        println!("{name}: {m:?}");
    }
    assert!(r[0].freezes_1s >= 1 && r[0].frozen_ms > 30_000.0);
    assert_eq!((r[1].freezes_1s, r[1].video_drops), (0, 0));
    assert!(r[1].fit_never == 0 && r[1].fit_ms.is_some_and(|ms| ms < 1_000.0));
    assert!(r[2].freezes_1s >= 1 && r[2].frozen_ms > 30_000.0);
    assert!(r[3].frozen_ms < 0.1 * r[2].frozen_ms);
    assert!(r[3].restore_s.is_some_and(|s| s < 20.0));
}

#[test]
fn same_seed_same_metrics() {
    let job = Job {
        kind: Kind::Walk,
        seed: 0,
        cand: Cand::A,
        cfg: Cfg::default(),
    };
    let spec = Spec::new(job.kind, job.kind.seed(0), job.cfg.latency_us);
    let mut short = spec.scenario();
    short.duration_us = 15_000_000;
    let a = harness::run_rc(short.clone(), setup(job.cand, &job.cfg, None));
    let b = harness::run_rc(short, setup(job.cand, &job.cfg, None));
    assert_eq!(a, b);
}
