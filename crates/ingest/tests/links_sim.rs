//! SWIRL-36: the bitrate control and the per-link estimates with the video
//! split over two links of different delay, in the deterministic
//! simulation of `stall.rs` (the real `sender::Uplink`, `protocol::Receiver`
//! and production `BitrateControl` on a simulated clock; its module docs
//! list what it models and leaves out), driven by a `sim::LinkSetup`:
//! per-link rate, delay, delay steps, jitter, loss and queue over time,
//! and manual link shares (SWIRL-212).
//!
//! The phone run of 2026-11-26 (S24, Wi-Fi RTT 6 ms + LTE RTT 55 ms, 6 Mbit/s
//! ceiling, 2 s budget) held 6000 kbit/s with the video 90/10 but fell to
//! 500–1100 kbit/s within 20 s at 50/50 and 10/90, on cuts of the loss
//! guard with a queue of only 25–35 ms and no frame lost. The model here:
//! Wi-Fi 3 ms one way with 2 ms jitter; LTE 27 ms one way with 15 ms jitter
//! and slow delay steps of up to 30 ms (the SWIRL-159 cellular model);
//! both 20 Mbit/s, far above the stream.
//!
//! `cargo test -p ingest --test links_sim -- --nocapture` prints each run.

#[path = "stall/sim.rs"]
mod sim;

use sim::{CELL, LinkRun, LinkSetup, MAX_KBPS, PathSpec, Profile, Scenario, Variant, WIFI};
#[path = "links_sim/auto_split.rs"]
mod auto_split;
#[path = "links_sim/per_link.rs"]
mod per_link;

const RUN_US: u64 = 60_000_000;

fn scenario(duration_us: u64) -> Scenario {
    Scenario {
        variant: Variant::Hold,
        downlink_dead: false,
        two_links: true,
        profile: Profile::Clean,
        duration_us,
        seed: 36,
        gop_phase_frames: 0,
    }
}

fn wifi() -> PathSpec {
    PathSpec {
        delays: vec![(0, 3_000)],
        jitter: vec![(0, 10_000)],
        ..PathSpec::default()
    }
}

fn lte() -> PathSpec {
    PathSpec {
        delays: vec![(0, 35_000)],
        jitter: vec![(0, 30_000)],
        steps: Some((300_000, 3_000_000, 45_000)),
        gaps: Some((4.0, 15_000, 60_000)),
        ..PathSpec::default()
    }
}

fn split(cell: u8, wifi: u8) -> Vec<(u64, Vec<(u8, u8)>)> {
    vec![(0, vec![(CELL, cell), (WIFI, wifi)])]
}

/// Target per 5 s: (min, mean) from `from_us` on, and the cuts.
fn report(name: &str, r: &LinkRun, from_us: u64) {
    let mut line = String::new();
    let mut t = from_us;
    while t < RUN_US {
        let (mut min, mut sum, mut n) = (u32::MAX, 0u64, 0u64);
        let mut s = t;
        while s < t + 5_000_000 {
            let k = r.target_at(s);
            min = min.min(k);
            sum += u64::from(k);
            n += 1;
            s += 100_000;
        }
        line.push_str(&format!(" {}s:{}/{}", t / 1_000_000, min, sum / n));
        t += 5_000_000;
    }
    let loss = r.cuts.iter().filter(|c| c.loss).count();
    let rise = r.cuts.iter().filter(|c| c.rise).count();
    println!(
        "{name}: cuts {} (loss {loss}, rise {rise}), lost v/a {}/{}, drops {:?}\n  target min/mean per 5 s:{line}",
        r.cuts.len(),
        r.metrics.lost_video,
        r.metrics.lost_audio,
        r.path_drops,
    );
    for c in r.cuts.iter().take(8) {
        println!(
            "  cut {:.2}s q {:.1} ms {} -> {} loss {} rise {}",
            c.at_us as f64 / 1e6,
            c.queue_us as f64 / 1000.0,
            c.from_kbps,
            c.to_kbps,
            c.loss,
            c.rise
        );
    }
}

fn min_target(r: &LinkRun, from_us: u64) -> u32 {
    (from_us / 100_000..RUN_US / 100_000)
        .map(|i| r.target_at(i * 100_000))
        .min()
        .unwrap_or(0)
}

/// Mean and highest session loss the ingest reported (0.01 %).
fn reported_loss(r: &LinkRun) -> (u64, u16) {
    let l: Vec<u16> = r
        .samples
        .iter()
        .filter_map(|s| s.feedback.first().map(|l| l.loss_permyriad))
        .collect();
    let mean = l.iter().map(|&x| u64::from(x)).sum::<u64>() / l.len().max(1) as u64;
    (mean, l.iter().copied().max().unwrap_or(0))
}

/// The video 50/50 (and 10/90) over a fast and a slow, jittery link, both
/// with ample capacity: the target stays within 10 % of the ceiling, no
/// cut on loss. Before SWIRL-36 the slow link's reordering read as about
/// 10 % loss and the loss guard cut the stream to 1.3–2 Mbit/s.
#[test]
fn video_on_two_links_of_different_delay_holds_the_ceiling() {
    let mut failed = Vec::new();
    for (name, cell, wifi_share) in [("50/50", 50, 50), ("10/90 (lte 90)", 90, 10)] {
        let setup = LinkSetup {
            cell_up: lte(),
            wifi_up: wifi(),
            shares: split(cell, wifi_share),
            limits: Vec::new(),
            sample_us: 100_000,
        };
        let r = sim::run_links(&scenario(RUN_US), &setup);
        report(name, &r, 10_000_000);
        let (mean, max) = reported_loss(&r);
        let min = min_target(&r, 10_000_000);
        println!("  session loss 0.01 %: mean {mean}, max {max}; lowest target from 10 s: {min}");
        let loss_cuts = r.cuts.iter().filter(|c| c.loss).count();
        if loss_cuts > 0 {
            failed.push(format!("{name}: {loss_cuts} cuts on loss"));
        }
        if min * 10 < MAX_KBPS * 9 {
            failed.push(format!("{name}: target {min} kbit/s from 10 s on"));
        }
        if r.metrics.lost_video + r.metrics.lost_audio > 0 {
            failed.push(format!("{name}: frames lost"));
        }
    }
    assert!(failed.is_empty(), "{failed:?}");
}

/// One value of a sample, `None` when it is not there.
type Series = fn(&sim::LinkSample) -> Option<f64>;

/// Mean of `f` over `[a, b)`.
fn mean(r: &LinkRun, f: Series, a: u64, b: u64) -> Option<f64> {
    let v: Vec<f64> = r
        .samples
        .iter()
        .filter(|s| s.t_us >= a && s.t_us < b)
        .filter_map(f)
        .collect();
    (!v.is_empty()).then(|| v.iter().sum::<f64>() / v.len() as f64)
}
