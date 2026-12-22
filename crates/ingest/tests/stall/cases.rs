use super::*;

/// Today's code reproduces a stall of the ride's shape: seconds of audio
/// and picture lost, and a path that held packets for seconds.
#[test]
fn baseline_reproduces_the_stall() {
    println!("{}", header());
    for variant in [Variant::Hold, Variant::Ride] {
        let sc = Scenario {
            duration_us: BASELINE_RUN_US,
            ..scenario(variant, false, false)
        };
        let m = sim::run(&sc, &A);
        println!("{}", row(&A, labels(&sc), &m));
        assert_eq!(m.target_at_stall_kbps, 6_000, "{m:?}");
        assert!(m.audio_gap_ms >= 1_500, "{m:?}");
        assert!(m.picture_gap_ms >= 2_000, "{m:?}");
        assert!(m.peak_queue_ms >= 1_500, "{m:?}");
        assert!(m.recover_ms.is_some(), "the stall cuts the bitrate: {m:?}");
        assert!(m.lost_video + m.lost_audio > 30, "{m:?}");
        if variant == Variant::Ride {
            assert!(
                m.drops_of(&[DropKind::Stale], None) > 50,
                "the blocked sender drops stale frames: {m:?}"
            );
        }
    }
}

#[test]
fn simulation_is_deterministic() {
    // The pause, the stall state, the cap and audio first all run here.
    let sc = Scenario {
        duration_us: 15_000_000,
        ..scenario(Variant::Ride, true, false)
    };
    let cand = cand(
        "B200+D1750+E400s",
        plus(plus(b(200), d(1750)), e_in_stall(400)),
    );
    let m = sim::run(&sc, &cand);
    assert!(m.stalls > 0, "{m:?}");
    assert_eq!(m, sim::run(&sc, &cand));
    let two = Scenario {
        two_links: true,
        ..sc
    };
    assert_eq!(sim::run(&two, &A), sim::run(&two, &A));
    let other = Scenario { seed: 7, ..sc };
    assert_ne!(m.digest, sim::run(&other, &cand).digest);
}

/// The full comparison (SWIRL-208): every candidate in every variant,
/// then the no-stall control rows.
#[test]
#[ignore = "comparison table: cargo test --release -p ingest --test stall -- --ignored --nocapture"]
fn stall_candidates() {
    let cands = candidates();
    println!("{}", header());
    for two_links in [false, true] {
        for variant in [Variant::Hold, Variant::Ride] {
            for downlink_dead in [false, true] {
                let sc = scenario(variant, downlink_dead, two_links);
                for cand in &cands {
                    let m = sim::run(&sc, cand);
                    println!("{}", row(cand, labels(&sc), &m));
                }
                println!();
            }
        }
    }
    // Controls: a clean link and harmless 100-300 ms gaps. A candidate
    // must not lose or drop anything nor change the bitrate against A.
    println!("controls (60 s, one link)");
    println!("{}", header());
    for profile in [Profile::Clean, Profile::CellGaps] {
        let sc = Scenario {
            variant: Variant::Hold,
            downlink_dead: false,
            two_links: false,
            profile,
            duration_us: CONTROL_RUN_US,
            seed: SEED,
            gop_phase_frames: GOP_PHASE,
        };
        for cand in &cands {
            let m = sim::run(&sc, cand);
            println!("{}", row(cand, labels(&sc), &m));
        }
        println!();
    }
    // Where the stall falls in the GOP decides much of the picture gap:
    // the same one-link stall with the natural keyframes shifted.
    println!(
        "keyframe phase sweep (one link; natural keyframe 0, 0.5, 1 and 1.5 s before the stall): \
         audio / picture gap min-max ms, lost (video+audio) min-max"
    );
    for (variant, downlink_dead, label) in [
        (Variant::Hold, false, "H up"),
        (Variant::Hold, true, "H dead"),
        (Variant::Ride, false, "R up"),
        (Variant::Ride, true, "R dead"),
    ] {
        for name in SWEEP {
            let cand = cands.iter().find(|c| c.name == *name).expect("candidate");
            let ms: Vec<Metrics> = [0, 15, 30, 45]
                .iter()
                .map(|&phase| {
                    let sc = Scenario {
                        gop_phase_frames: phase,
                        ..scenario(variant, downlink_dead, false)
                    };
                    sim::run(&sc, cand)
                })
                .collect();
            let span = |f: &dyn Fn(&Metrics) -> u64| {
                let v: Vec<u64> = ms.iter().map(f).collect();
                format!(
                    "{:>5}-{:<5}",
                    v.iter().min().expect("runs"),
                    v.iter().max().expect("runs")
                )
            };
            println!(
                "{:<12} {:<6} | audio {} | picture {} | lost {}",
                cand.name,
                label,
                span(&|m| m.audio_gap_ms),
                span(&|m| m.picture_gap_ms),
                span(&|m| m.lost_video + m.lost_audio),
            );
        }
        println!();
    }
}

/// One run with a trace on stderr, for looking into a row:
/// `CAND=C200 PROFILE=gap|clean|stall [R=1] [DEAD=1] [TWO=1]
/// SWIRL208_TRACE=1 cargo test --release -p ingest --test stall one_run --
/// --ignored --nocapture`.
#[test]
#[ignore = "debugging aid"]
fn one_run() {
    let var = |k: &str| std::env::var(k).ok();
    let name = var("CAND").unwrap_or_default();
    let cand = candidates()
        .into_iter()
        .find(|c| c.name == name)
        .unwrap_or(A);
    let profile = match var("PROFILE").as_deref() {
        Some("gap") => Profile::CellGaps,
        Some("clean") => Profile::Clean,
        _ => Profile::Stall,
    };
    let variant = if var("R").is_some() {
        Variant::Ride
    } else {
        Variant::Hold
    };
    let sc = Scenario {
        profile,
        duration_us: CONTROL_RUN_US,
        ..scenario(variant, var("DEAD").is_some(), var("TWO").is_some())
    };
    let m = sim::run(&sc, &cand);
    println!("{}", header());
    println!("{}", row(&cand, labels(&sc), &m));
    println!("{m:?}");
}
