use super::*;

#[test]
#[ignore = "sweeps for candidate D; run with --release -- --ignored --nocapture"]
fn sweeps() {
    let t0 = std::time::Instant::now();
    let base = Cfg::default();
    print_sweep(
        "FEEDBACK interval",
        [50_000, 100_000, 200_000, 500_000]
            .into_iter()
            .map(|us| {
                (
                    format!("fb {} ms", us / 1000),
                    Cfg {
                        feedback_interval_us: us,
                        ..base
                    },
                )
            })
            .collect(),
        &SWEEP_KINDS,
    );
    print_sweep(
        "encoder lag",
        [0, 200_000, 500_000, 1_000_000]
            .into_iter()
            .map(|us| {
                (
                    format!("lag {} ms", us / 1000),
                    Cfg {
                        encoder_lag_us: us,
                        ..base
                    },
                )
            })
            .collect(),
        &SWEEP_KINDS,
    );
    print_sweep(
        "latency budget",
        [800_000, 2_000_000]
            .into_iter()
            .map(|us| {
                (
                    format!("budget {:.1} s", us as f64 / 1e6),
                    Cfg {
                        latency_us: us,
                        ..base
                    },
                )
            })
            .collect(),
        &SWEEP_KINDS,
    );
    println!("({:.1} s)", t0.elapsed().as_secs_f64());
}

#[test]
#[ignore = "ablations of candidate D; run with --release -- --ignored --nocapture"]
fn ablations() {
    let t0 = std::time::Instant::now();
    let base = Cfg::default();
    let qd = base.qd;
    let v = |name: &str, qd: Tuning| (name.to_string(), Cfg { qd, ..base });
    let variants = vec![
        v("D", qd),
        v(
            "no keyframe",
            Tuning {
                keyframe_allowance: false,
                ..qd
            },
        ),
        v(
            "no stall",
            Tuning {
                stall_rule: false,
                ..qd
            },
        ),
        v(
            "no disp ramp",
            Tuning {
                dispersion_ramp: false,
                ..qd
            },
        ),
        v("drain 1 s", Tuning { drain_s: 1.0, ..qd }),
        v(
            "q_hi 40 ms",
            Tuning {
                q_hi_us: 40_000,
                ..qd
            },
        ),
        v(
            "q_hi 100 ms",
            Tuning {
                q_hi_us: 100_000,
                ..qd
            },
        ),
        v(
            "hold 300 ms",
            Tuning {
                hold_us: 300_000,
                ..qd
            },
        ),
        v(
            "cut 0.9",
            Tuning {
                cut_factor: 0.9,
                ..qd
            },
        ),
    ];
    let mut kinds = SWEEP_KINDS.to_vec();
    kinds.extend([Kind::Standing, Kind::Start2M, Kind::Loss2]);
    print_sweep("ablations", variants, &kinds);
    let starts = [6_000, 2_500, 1_500]
        .into_iter()
        .map(|k| {
            (
                format!("start {k}"),
                Cfg {
                    start_kbps: k,
                    ..base
                },
            )
        })
        .collect();
    print_sweep(
        "start-up rate",
        starts,
        &[Kind::Steps, Kind::Start2M, Kind::Walk],
    );
    println!("({:.1} s)", t0.elapsed().as_secs_f64());
}
