use super::*;

// ---------------------------------------------------------------------------
// Per-link estimates follow a change on one link (SWIRL-36)

/// A row of the lag table: name, value, change at, after-level window,
/// unit, lag limit ms.
type Row = (&'static str, Series, u64, (u64, u64), fn(f64) -> f64, u64);

fn phone_cell(s: &sim::LinkSample) -> Option<&sender::LinkStats> {
    s.phone.iter().find(|l| l.link_id == CELL)
}
fn phone_wifi(s: &sim::LinkSample) -> Option<&sender::LinkStats> {
    s.phone.iter().find(|l| l.link_id == WIFI)
}
fn ingest_cell(s: &sim::LinkSample) -> Option<&ingest::bitrate::LinkEstimate> {
    s.ingest.iter().find(|l| l.link_id == CELL)
}
fn feedback_cell(s: &sim::LinkSample) -> Option<&protocol::LinkStats> {
    s.feedback.iter().find(|l| l.link_id == CELL)
}

/// The run of [`per_link_estimates_follow_a_change_on_one_link`]: Wi-Fi
/// 3 ms (jitter 2 ms) and LTE 35 ms (jitter 5 ms), both 20 Mbit/s, the
/// video 50/50, and on the LTE link: video share 30 % at 10 s, one-way
/// delay +40 ms at 15 s, jitter 25 ms at 20 s, 5 % loss at 25 s, all the
/// video at 30 s (its loss is attributable at the ingest then), 30 % again
/// at 34 s, the rate down to 1.2 Mbit/s (500 ms drop-tail queue; it
/// carried about 1.9) at 36 s, until 44 s.
const CHANGE_RUN_US: u64 = 44_000_000;

fn change_setup() -> LinkSetup {
    LinkSetup {
        cell_up: PathSpec {
            rates: vec![(0, 20e6), (36_000_000, 1.2e6)],
            delays: vec![(0, 35_000), (15_000_000, 75_000)],
            jitter: vec![(0, 5_000), (20_000_000, 25_000)],
            loss: vec![(0, 0.0), (25_000_000, 0.05)],
            max_sojourn_us: Some(500_000),
            ..PathSpec::default()
        },
        wifi_up: PathSpec {
            delays: vec![(0, 3_000)],
            jitter: vec![(0, 2_000)],
            ..PathSpec::default()
        },
        shares: vec![
            (0, vec![(CELL, 50), (WIFI, 50)]),
            (10_000_000, vec![(CELL, 30), (WIFI, 70)]),
            (30_000_000, vec![(CELL, 100), (WIFI, 0)]),
            (34_000_000, vec![(CELL, 30), (WIFI, 70)]),
        ],
        limits: Vec::new(),
        sample_us: 10_000,
    }
}

/// A value's step at `at`: the level over the 1 s before, the level over
/// `after` (from, to after `at`), and how long after `at` the value first
/// got halfway between them, ms.
struct Step {
    before: f64,
    after: f64,
    lag_ms: Option<u64>,
}

fn step(r: &LinkRun, f: Series, at: u64, after: (u64, u64)) -> Step {
    let before = mean(r, f, at - 1_000_000, at).unwrap_or(0.0);
    let after_v = mean(r, f, at + after.0, at + after.1).unwrap_or(0.0);
    let half = before + (after_v - before) / 2.0;
    let up = after_v > before;
    let lag_ms = r
        .samples
        .iter()
        .filter(|s| s.t_us >= at && s.t_us < at + after.1)
        .find(|s| f(s).is_some_and(|v| if up { v >= half } else { v <= half }))
        .map(|s| (s.t_us - at) / 1000);
    Step {
        before,
        after: after_v,
        lag_ms,
    }
}

/// SWIRL-36: one link's delay, jitter, loss and capacity
/// change mid-run (and its video share, by the manual shares); the
/// per-link values on both sides follow. Prints each value's level before
/// and after and its lag (to halfway), and checks the lags and the levels.
///
/// Limits: 500 ms for the delay, queue, jitter, in-flight, rate and share
/// values (each measured 10–500 ms). The loss values and the ingest's
/// probe RTT are slower by design: a loss is only known when its `NACK`
/// comes (after the reorder window, up to 250 ms here, plus half a round
/// trip) and the counts are halved every second (phone) or kept over 1 s
/// (ingest), 0.8–1.3 s to halfway; the ingest's probe RTT is RFC 6298
/// smoothing at its probe rate, 0.9 s.
#[test]
fn per_link_estimates_follow_a_change_on_one_link() {
    let r = sim::run_links(&scenario(CHANGE_RUN_US), &change_setup());
    let ms = |us: f64| us / 1000.0;
    #[rustfmt::skip]
    let rows: Vec<Row> = vec![
        // (name, value, change at, after-level window, unit, lag limit ms)
        ("ingest video share, lte", |s| ingest_cell(s).map(|l| f64::from(l.video_share_permille)), 10_000_000, (1_500_000, 4_000_000), |v| v / 10.0, 800),
        ("phone srtt, lte", |s| phone_cell(s).map(|l| l.srtt_us as f64), 15_000_000, (1_500_000, 4_000_000), ms, 500),
        ("phone in flight bytes, lte", |s| phone_cell(s).map(|l| l.inflight_bytes as f64), 15_000_000, (1_500_000, 4_000_000), |v| v / 1000.0, 500),
        ("ingest probe rtt (FEEDBACK), lte", |s| feedback_cell(s).map(|l| f64::from(l.rtt_us)), 15_000_000, (1_500_000, 4_000_000), ms, 1_000),
        ("ingest queue, lte", |s| ingest_cell(s).and_then(|l| l.queue_us).map(|q| q as f64), 15_000_000, (1_500_000, 4_000_000), ms, 300),
        ("ingest jitter, lte", |s| ingest_cell(s).map(|l| l.jitter_us as f64), 20_000_000, (1_500_000, 4_000_000), ms, 500),
        ("phone rtt var, lte", |s| phone_cell(s).map(|l| l.rttvar_us as f64), 20_000_000, (1_500_000, 4_000_000), ms, 500),
        ("phone loss, lte", |s| phone_cell(s).map(|l| f64::from(l.loss_permille)), 25_000_000, (1_500_000, 4_000_000), |v| v / 10.0, 1_500),
        ("ingest session loss (FEEDBACK)", |s| feedback_cell(s).map(|l| f64::from(l.loss_permyriad)), 25_000_000, (1_500_000, 4_000_000), |v| v / 100.0, 1_000),
        ("ingest loss, lte (attributable from 30 s)", |s| ingest_cell(s).and_then(|l| l.loss_permyriad).map(f64::from), 30_000_000, (1_500_000, 3_500_000), |v| v / 100.0, 1_200),
        ("phone delivered, lte", |s| phone_cell(s).map(|l| f64::from(l.delivered_kbps)), 36_000_000, (600_000, 1_200_000), |v| v, 500),
        ("ingest recv rate (FEEDBACK), lte", |s| feedback_cell(s).map(|l| f64::from(l.recv_rate_kbps)), 36_000_000, (600_000, 1_200_000), |v| v, 500),
        ("phone in flight bytes, lte (rate)", |s| phone_cell(s).map(|l| l.inflight_bytes as f64), 36_000_000, (300_000, 1_000_000), |v| v / 1000.0, 500),
        ("ingest queue, lte (rate)", |s| ingest_cell(s).and_then(|l| l.queue_us).map(|q| q as f64), 36_000_000, (300_000, 1_000_000), ms, 400),
    ];
    println!(
        "{:<44} {:>10} {:>10} {:>8}",
        "value", "before", "after", "lag ms"
    );
    let mut failed = Vec::new();
    for (name, f, at, after, unit, limit) in rows {
        let s = step(&r, f, at, after);
        let lag = s.lag_ms.map_or_else(|| "-".to_owned(), |l| l.to_string());
        println!(
            "{name:<44} {:>10.1} {:>10.1} {lag:>8}   (change at {} s)",
            unit(s.before),
            unit(s.after),
            at / 1_000_000
        );
        if s.lag_ms.is_none_or(|l| l > limit) {
            failed.push(format!("{name}: lag {lag} ms (limit {limit})"));
        }
    }
    println!(
        "frames lost v/a {}/{}, path drops {:?}",
        r.metrics.lost_video, r.metrics.lost_audio, r.path_drops
    );
    let target = r.target_at(43_000_000);
    println!("target at 43 s: {target} kbit/s; cuts {}", r.cuts.len());
    for c in &r.cuts {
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
    // The levels make sense.
    let at = |t: u64, f: Series| mean(&r, f, t - 1_000_000, t).unwrap_or(0.0);
    let share = at(15_000_000, |s| {
        ingest_cell(s).map(|l| f64::from(l.video_share_permille))
    });
    assert!((280.0..=320.0).contains(&share), "lte video share {share}");
    let srtt = at(20_000_000, |s| phone_cell(s).map(|l| l.srtt_us as f64));
    // 35 + 40 ms up, 20 ms down.
    assert!((92_000.0..=105_000.0).contains(&srtt), "lte srtt {srtt}");
    let q = at(20_000_000, |s| {
        ingest_cell(s).and_then(|l| l.queue_us).map(|q| q as f64)
    });
    assert!((38_000.0..=46_000.0).contains(&q), "lte queue {q}");
    let phone_loss = at(30_000_000, |s| {
        phone_cell(s).map(|l| f64::from(l.loss_permille))
    });
    assert!((30.0..=80.0).contains(&phone_loss), "lte loss {phone_loss}");
    let wifi_loss = at(30_000_000, |s| {
        phone_wifi(s).map(|l| f64::from(l.loss_permille))
    });
    assert!(wifi_loss < 10.0, "wi-fi loss {wifi_loss}");
    let ingest_loss = at(34_000_000, |s| {
        ingest_cell(s).and_then(|l| l.loss_permyriad).map(f64::from)
    });
    assert!(
        (300.0..=700.0).contains(&ingest_loss),
        "lte loss at the ingest {ingest_loss}"
    );
    let split_loss = r
        .samples
        .iter()
        .filter(|s| (26_000_000..30_000_000).contains(&s.t_us))
        .filter_map(ingest_cell)
        .filter(|l| l.loss_permyriad.is_some())
        .count();
    assert_eq!(split_loss, 0, "split video: per-link loss not attributable");
    // The rate drop: what the ingest receives on the link is its new
    // capacity at once. The control cuts on that link's queue at once;
    // once the queue passes the reorder window the link's originals arrive
    // after their retransmits (sent on every link) and its queue is no
    // longer the session's, so the control grows back while the link
    // stays overloaded (§4.6 "Manual link shares", SWIRL-37).
    let fed = mean(
        &r,
        |s| feedback_cell(s).map(|l| f64::from(l.recv_rate_kbps)),
        36_600_000,
        37_200_000,
    )
    .unwrap_or(0.0);
    assert!((1_000.0..=1_450.0).contains(&fed), "lte receive rate {fed}");
    let first_cut = r
        .cuts
        .iter()
        .find(|c| c.at_us >= 36_000_000)
        .map(|c| c.at_us);
    assert!(
        first_cut.is_some_and(|t| t < 36_600_000),
        "a queue on one link cuts: {first_cut:?}"
    );
    assert_eq!(r.metrics.lost_video + r.metrics.lost_audio, 0);
    assert!(failed.is_empty(), "{failed:?}");
}

/// The other session-wide inputs of the bitrate control with the video on
/// two links (SWIRL-36 part A, item 3): a delivery stall of 100–300 ms on
/// one link (a cellular link's harmless gaps) while the other keeps
/// delivering, video 50/50. The session sees no arrival gap, so the
/// session's stall rule did not discount the stalled link's step, and its
/// seqs, NACKed and repaired over the other link meanwhile, counted as
/// lost: a 200 ms stall cut 6000 → 5879 and a 300 ms one 6000 → 4344, both
/// on the loss guard. Now a stall of one link discounts its own step, and
/// a first send that arrives after its retransmit was late, not lost: no
/// cut.
#[test]
fn one_link_stalls_while_the_other_delivers() {
    for (name, stall_ms, on_lte) in [
        ("lte stalls 100 ms", 100, true),
        ("lte stalls 200 ms", 200, true),
        ("lte stalls 300 ms", 300, true),
        ("wi-fi stalls 200 ms", 200, false),
    ] {
        let stalled = PathSpec {
            rates: vec![
                (0, 20e6),
                (20_000_000, 0.0),
                (20_000_000 + stall_ms * 1000, 20e6),
            ],
            ..PathSpec::default()
        };
        let (mut cell, mut wifi) = (
            PathSpec {
                delays: vec![(0, 35_000)],
                jitter: vec![(0, 5_000)],
                ..PathSpec::default()
            },
            wifi(),
        );
        let target = if on_lte { &mut cell } else { &mut wifi };
        target.rates = stalled.rates;
        let setup = LinkSetup {
            cell_up: cell,
            wifi_up: wifi,
            shares: split(50, 50),
            limits: Vec::new(),
            sample_us: 0,
        };
        let r = sim::run_links(&scenario(30_000_000), &setup);
        let cuts: Vec<String> = r
            .cuts
            .iter()
            .map(|c| {
                format!(
                    "{:.2}s q {:.0} ms {}->{}{}{}",
                    c.at_us as f64 / 1e6,
                    c.queue_us as f64 / 1000.0,
                    c.from_kbps,
                    c.to_kbps,
                    if c.loss { " loss" } else { "" },
                    if c.rise { " rise" } else { "" }
                )
            })
            .collect();
        println!(
            "{name}: lost v/a {}/{}, cuts {cuts:?}, target at 25 s {}",
            r.metrics.lost_video,
            r.metrics.lost_audio,
            r.target_at(25_000_000)
        );
        assert!(cuts.is_empty(), "{name}: {cuts:?}");
        assert_eq!(r.metrics.lost_video + r.metrics.lost_audio, 0, "{name}");
    }
}
