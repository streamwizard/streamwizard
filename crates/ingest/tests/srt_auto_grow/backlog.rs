//! SWIRL-444: frames lost after an outage while the backlog drains. Both
//! links go out together; cellular comes back first behind a rate cap
//! only a little above the media rate, so it resends the outage backlog
//! slower than real time; Wi-Fi comes back [`WIFI_LATER_MS`] later. The
//! budget grew during the silence only, so without the backlog rule the
//! frames of the middle of the outage missed their deadline before Wi-Fi
//! returned (measured on the S24: 114 frames lost, too_late 500, given_up
//! 308). Here: 66–83 lost without the rule, 8–16 with it. The rest goes
//! with the phone's repair back-off: it stalls the head of the drain
//! (the oldest hole waits ~0.8 s for each retry), so the budget follows
//! that hole's deadline to the max. With a fixed pacing rate (no
//! back-off) 0–5 are lost, and with a faster cellular link the budget
//! stays near the silence grow ([`fast_drain_without_repair_backoff`]).
//!
//! ```text
//! cargo test -p ingest --test srt_auto_grow backlog -- --ignored --nocapture --test-threads=1
//! ```

use super::*;
use ingest::fake_phone::LinkShape;
use protocol::LinkKind;

const BACKLOG_SECS: u64 = 30;
/// Both links out from 8 s for 6.5 s (the S24 run).
const START_MS: u64 = 8_000;
const BOTH_OUT_MS: u64 = 6_500;
/// Wi-Fi back this long after cellular (the S24 run).
const WIFI_LATER_MS: u64 = 3_700;
/// Cellular's cap over the media rate. The fixture is about 0.35 Mbit/s;
/// at 1.5× the link has only about half the media rate left for the
/// resends next to the live stream, so the backlog drains at about half
/// real time, as the S24's cellular did (a deadline catch-up of ~3.6 s
/// after a 6.6 s outage).
const CELL_CAP_X: f64 = 1.5;

struct Outcome {
    lost: u64,
    too_late: u64,
    given_up: u64,
    budget_ms: u64,
}

/// Media rate of `frames` in kbit/s.
fn media_kbps(frames: &[MediaFrame]) -> f64 {
    let bytes: usize = frames.iter().map(|f| f.data.len()).sum();
    let secs = frames.last().unwrap().ts_us as f64 / 1e6;
    bytes as f64 * 8.0 / 1000.0 / secs
}

/// `pacing_rate_kbps`: the phone's fixed pacing rate (no repair
/// back-off), 0 = automatic.
async fn run_backlog(name: &str, n: u64, cap_x: f64, pacing_rate_kbps: u32) -> Outcome {
    // The `latency budget grew` lines (reason, from, to) for the report.
    let _ = tracing_subscriber::fmt()
        .with_env_filter("ingest::live::grow=info")
        .with_writer(std::io::stderr)
        .with_ansi(false)
        .try_init();
    let mock = MockServer::start().await;
    let control = ControlPlane::mount(&mock, Options::default()).await;
    let id = session_id(4440 + n);
    let key = secret(0x44 + n as u8);
    let mut body = session_json(id, &key, in_a_day());
    body["latency_ms"] = 2000.into();
    body["latency_max_ms"] = 10_000.into();
    Mock::given(method("GET"))
        .and(path(lookup_path(id)))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(&mock)
        .await;
    let ingest = TestIngest::start(name, &mock, |c| {
        c.trace_dir = None;
        c.record = false;
    })
    .await;
    let frames = continuous_av(BACKLOG_SECS);
    let cap = (media_kbps(&frames) * cap_x) as u32;
    let mut config = phone_config(ingest.addr, id, key, frames);
    config.speed = 1.0;
    config.seed = 44 + n;
    config.reliability = ReliabilityConfig::with_latency(10_000_000);
    config.tolerate_drops = true;
    let start = Duration::from_millis(START_MS);
    let mut wifi = LinkShape::new(LinkKind::Wifi);
    wifi.delay = Duration::from_millis(20);
    wifi.outages = vec![(start, Duration::from_millis(BOTH_OUT_MS + WIFI_LATER_MS))];
    let mut cell = LinkShape::new(LinkKind::Cellular);
    cell.delay = Duration::from_millis(60);
    cell.rate_kbps = Some(cap);
    cell.outages = vec![(start, Duration::from_millis(BOTH_OUT_MS))];
    config.links = vec![wifi, cell];
    config.pacing_rate_kbps = pacing_rate_kbps;
    let report = fake_phone::run(config).await.expect("fake phone runs");
    // The release delay.
    tokio::time::sleep(Duration::from_millis(3000)).await;
    let snap = ingest.stop().await;
    let stats: Vec<_> = control
        .calls(FRAME)
        .iter()
        .map(|f| f.body["stats"].clone())
        .collect();
    let num = |s: &serde_json::Value, k: &str| s[k].as_u64().unwrap_or(0);
    let o = Outcome {
        lost: snap.frames_lost,
        too_late: stats.iter().map(|s| num(s, "pkt_recv_belated")).sum(),
        given_up: stats
            .iter()
            .map(|s| num(s, "pkt_recv_drop_total"))
            .max()
            .unwrap_or(0),
        budget_ms: stats
            .iter()
            .map(|s| num(s, "latency_ms"))
            .max()
            .unwrap_or(0),
    };
    let budgets: Vec<_> = stats.iter().map(|s| num(s, "latency_ms")).collect();
    eprintln!(
        "[{name}] cell cap {cap} kbit/s; phone: retransmits {}; server: released {} \
         lost {} late {}; too_late {} given_up {} budget {} ms\nbudgets: {budgets:?}",
        report.retransmits,
        snap.frames_released,
        o.lost,
        snap.frames_late,
        o.too_late,
        o.given_up,
        o.budget_ms,
    );
    for l in &report.links {
        eprintln!("{l:?}");
    }
    o
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "real time, about 35 s"]
async fn slow_drain_after_an_outage() {
    let o = run_backlog("auto-grow-backlog", 1, CELL_CAP_X, 0).await;
    assert!(o.budget_ms >= 7500, "grew during the silence");
    // Without the backlog rule 66–83; the rest is the phone's repair
    // back-off (see the module docs).
    assert!(
        o.lost <= 40,
        "far fewer frames lost while the backlog drains"
    );
}

/// The budget grows only as far as the drain needs. Cellular at 3× the
/// media rate drains the 6.5 s backlog at about twice real time (~3.3 s),
/// and without the phone's repair back-off the oldest hole fills well
/// before its deadline: the silence grow (6.5 s + the first packet's way
/// + 1 s, rounded up: 8 s) covers it, one more step at most. Keyed to
/// the early bound (the outage start), the rule grew until the backlog was
/// filled: 6.5 + 3.3 + 1 s, the 10 s max.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "real time, about 35 s"]
async fn fast_drain_without_repair_backoff() {
    let o = run_backlog("auto-grow-backlog-fast", 2, 3.0, 50_000).await;
    assert!(o.budget_ms >= 7500, "grew during the silence");
    assert!(o.budget_ms <= 9000, "grew only as far as the drain needs");
    assert_eq!(o.lost, 0);
}
