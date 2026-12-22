//! SWIRL-159: the bitrate trace closes the loop. A real ingest records a
//! fake-phone session through a throttled link (`SWL_BITRATE_TRACE_DIR`),
//! and the replay of that file with the recorded tuning makes exactly the
//! decisions the session made: the same targets at the same times and the
//! same cuts. Fixed-target mode sends one target from the first `FEEDBACK`
//! on and records the cuts it did not apply.

mod common;

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use common::throttle::{Throttle, ThrottleConfig};
use common::*;
use ingest::bitrate::Tuning;
use ingest::bitrate_replay::{
    Exactness, exactness, recorded_cuts, recorded_emits, replay, signals,
};
use ingest::bitrate_trace::{self, Event, TraceFile};
use ingest::fake_phone::{self, AdaptiveVideo, FakePhoneReport};
use protocol::ReliabilityConfig;
use wiremock::MockServer;

fn only_file(dir: &Path) -> PathBuf {
    let files: Vec<PathBuf> = std::fs::read_dir(dir)
        .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
        .map(|e| e.unwrap().path())
        .collect();
    assert_eq!(files.len(), 1, "{files:?}");
    files.into_iter().next().unwrap()
}

/// FEEDBACK datagrams the packet trace saw go out.
fn feedback_out(trace_dir: &Path) -> usize {
    std::fs::read_to_string(only_file(trace_dir))
        .unwrap()
        .lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .filter(|l| l["type"] == "FEEDBACK" && l["dir"] == "out" && l["verdict"] == "ok")
        .count()
}

/// A fake-phone session through a 20 Mbit/s link that drops to
/// `throttle_bps` 3 s into the stream for 3 s; the ingest records its
/// bitrate trace. Returns the trace, the phone's report and the packet
/// trace directory.
async fn recorded_session(
    n: u64,
    fixed_kbps: Option<u32>,
    throttle_bps: u64,
) -> (TraceFile, PathBuf, FakePhoneReport, PathBuf) {
    let mock = MockServer::start().await;
    let (id, key) = (session_id(15_900 + n), secret(159 + n as u8));
    mock_session_latency(&mock, id, &key, serde_json::json!(2000)).await;
    let name = format!("bitrate-trace-{n}");
    let bitrate_dir = test_dir(&name).join("bitrate");
    let dir = bitrate_dir.clone();
    let ingest = TestIngest::start(&name, &mock, move |c| {
        c.record = false;
        c.srt_output = None;
        c.plugin_listen = None;
        c.bitrate_trace_dir = Some(dir);
        c.bitrate.fixed_kbps = fixed_kbps;
    })
    .await;
    let throttle = Throttle::start(
        ingest.addr,
        ThrottleConfig {
            rate_bps: 20_000_000,
            queue: Duration::from_millis(500),
            delay: Duration::from_millis(15),
            seed: n,
            ..ThrottleConfig::default()
        },
    )
    .await;
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 2);
    let mut config = phone_config(throttle.addr, id, key, frames);
    config.speed = 1.0;
    config.reliability = ReliabilityConfig::with_latency(2_000_000);
    config.adaptive = Some(AdaptiveVideo::default());
    let phone = tokio::spawn(fake_phone::run(config));
    let t0 = Instant::now();
    tokio::time::sleep_until((t0 + Duration::from_secs(3)).into()).await;
    throttle.set_rate(throttle_bps);
    tokio::time::sleep_until((t0 + Duration::from_secs(6)).into()).await;
    throttle.set_rate(20_000_000);
    let report = phone.await.unwrap().expect("fake phone runs");
    let trace_dir = ingest.trace_dir.clone();
    ingest.stop().await;
    let path = only_file(&bitrate_dir);
    let trace = bitrate_trace::read(&path).expect("bitrate trace reads");
    (trace, path, report, trace_dir)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn replay_of_a_recorded_session_makes_exactly_its_decisions() {
    let (trace, path, report, trace_dir) = recorded_session(1, None, 1_500_000).await;
    assert_eq!(trace.header.config.tuning, Tuning::default());
    assert_eq!(trace.header.config.fixed_kbps, None);
    assert_eq!(trace.dropped(), Some(0), "nothing dropped");
    assert!(!trace.truncated());
    assert_eq!(trace.bad_lines, 0);
    let emits = recorded_emits(&trace);
    let cuts = recorded_cuts(&trace);
    let kf = trace
        .events
        .iter()
        .filter(|e| matches!(e, Event::Keyframe { .. }))
        .count();
    let packets = trace
        .events
        .iter()
        .filter(|e| matches!(e, Event::Data(_)))
        .count();
    let bytes = std::fs::metadata(&path).unwrap().len();
    eprintln!(
        "{}: {bytes} B, {packets} DATA, {} B per DATA line on average (everything \
         included), {} emits, {} cuts, {kf} keyframe FEEDBACK",
        path.display(),
        bytes / packets as u64,
        emits.len(),
        cuts.len()
    );
    // Every FEEDBACK the session sent is in the trace.
    assert_eq!(feedback_out(&trace_dir), emits.len() + kf);
    // The phone got the recorded targets.
    assert!(!report.bitrate_targets.is_empty());
    for &(_, k) in &report.bitrate_targets {
        assert!(emits.iter().any(|&(_, e)| e == k), "{k} recorded");
    }
    assert!(
        !cuts.is_empty(),
        "the throttle makes the controller cut: {emits:?}"
    );
    assert!(cuts.iter().all(|c| c.to_kbps < c.from_kbps));
    // The loop: the replay with the recorded tuning decides exactly the same.
    let result = replay(&trace, trace.header.config.tuning);
    assert_eq!(result.emits, emits);
    assert_eq!(result.cuts, cuts);
    assert_eq!(
        exactness(&trace, &result),
        Exactness {
            emits: Some(true),
            cuts: Some(true)
        }
    );
    let sig = signals(&trace, &result.samples);
    eprintln!("{sig:?}");
    assert_eq!(sig.packets, packets as u64);
    // A lax tuning decides differently on the same input (open loop).
    let lax = replay(
        &trace,
        Tuning {
            q_hi_us: 2_000_000,
            loss_guard: 1.0,
            ..Tuning::default()
        },
    );
    assert!(lax.cuts.len() < cuts.len(), "{lax:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn fixed_target_mode_sends_one_target_and_records_the_cuts_it_skipped() {
    let (trace, _path, report, trace_dir) = recorded_session(2, Some(3000), 2_000_000).await;
    assert_eq!(trace.header.config.fixed_kbps, Some(3000));
    assert_eq!(trace.dropped(), Some(0));
    // From the first FEEDBACK on, inside the no-target second too.
    let emits = recorded_emits(&trace);
    assert!(
        emits
            .first()
            .is_some_and(|&(t, k)| t < 500_000 && k == 3000),
        "{emits:?}"
    );
    assert!(emits.iter().all(|&(_, k)| k == 3000));
    assert!(
        report.bitrate_targets.iter().all(|&(_, k)| k == 3000),
        "{report:?}"
    );
    // 3 Mbit/s into a 2 Mbit/s link: the controller would have cut.
    let skipped: Vec<bool> = trace
        .events
        .iter()
        .filter_map(|e| match e {
            Event::Cut { applied, .. } => Some(*applied),
            _ => None,
        })
        .collect();
    assert!(
        !skipped.is_empty() && skipped.iter().all(|a| !a),
        "{skipped:?}"
    );
    let stats = trace_stats(&trace_dir);
    let b = &stats["bitrate"];
    assert_eq!(b["fixed_kbps"], 3000, "{b}");
    assert_eq!(b["target_kbps"], 3000);
    assert_eq!(b["cuts"], skipped.len() as u64);
    assert_eq!(b["trace_dropped"], 0);
    // The replay runs the controller: the cuts it would have made.
    let result = replay(&trace, Tuning::default());
    assert_eq!(
        exactness(&trace, &result),
        Exactness {
            emits: None,
            cuts: Some(true)
        }
    );
}
