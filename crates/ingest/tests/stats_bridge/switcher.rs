//! SWIRL-485: what the session samples tell the auto switcher (§17.3): the
//! picture (`fps`, `frames_lost`, `freeze_ms`), a sample at once on a feed
//! state change, and the end reasons `expired` and `replaced` (`stopped`,
//! `idle` and no reason are checked in `stats_bridge.rs` and `ending.rs`).
//! The squeeze comparison takes about a minute and is ignored by default:
//! `cargo test --release -p ingest --test stats_bridge -- --ignored
//! --nocapture fps_falls`.

use super::*;
use common::throttle::{Throttle, ThrottleConfig};
use ingest::fake_phone::AdaptiveVideo;
use ingest::live::{VideoEvent, VideoHook};
use ingest::outage::OutageHook;
use protocol::ReliabilityConfig;
use time::OffsetDateTime;

fn stat(c: &Call, k: &str) -> Option<f64> {
    c.body["stats"][k].as_f64()
}

fn at_once(c: &Call) -> bool {
    c.body["kind"] == "ingest_stats_now"
}

/// Video is taken away for 2 s (audio flows): the feed goes degraded and
/// back to live, each change with a sample at once; the 1 s samples keep
/// their grid; the freeze grows from sample to sample through the gap;
/// the samples at once stay out of the batch.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn feed_state_change_sends_a_sample_at_once_and_the_freeze_grows() {
    let mock = MockServer::start().await;
    let control = ControlPlane::mount(&mock, Options::default()).await;
    let (id, key) = (session_id(4851), secret(185));
    mock_session(&mock, id, &key, in_a_day()).await;
    let changes: Arc<Mutex<Vec<(Instant, &'static str)>>> = Arc::default();
    let hook = {
        let c = changes.clone();
        OutageHook(Arc::new(move |_, t| {
            c.lock().unwrap().push((Instant::now(), t.to.as_str()));
        }))
    };
    let ingest = TestIngest::start("switcher-at-once", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.outage_hook = Some(hook);
    })
    .await;
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 4);
    let mut config = phone_config(ingest.addr, id, key, frames);
    config.speed = 1.0;
    config.video_gaps = vec![(Duration::from_secs(3), Duration::from_secs(2))];
    fake_phone::run(config).await.expect("fake phone runs");
    assert!(wait_for(Duration::from_secs(6), || control.count(&end_path()) == 1).await);
    ingest.stop().await;

    let frames = control.calls(FRAME);
    for f in &frames {
        eprintln!(
            "{:>5} ms {}{}",
            f.at.duration_since(frames[0].at).as_millis(),
            if at_once(f) { "AT ONCE " } else { "" },
            f.body
        );
    }
    let changes = changes.lock().unwrap().clone();
    eprintln!("changes {changes:?}");
    assert!(
        changes.iter().any(|c| c.1 == "degraded") && changes.iter().any(|c| c.1 == "live"),
        "{changes:?}"
    );
    // One sample at once per change, right after it, with the new state.
    let now: Vec<&Call> = frames.iter().filter(|f| at_once(f)).collect();
    assert_eq!(now.len(), changes.len(), "{changes:?}");
    for (f, (at, state)) in now.iter().zip(&changes) {
        assert_eq!(f.body["feed_state"], *state, "{}", f.body);
        let after = f.at.saturating_duration_since(*at);
        assert!(
            after < Duration::from_millis(300),
            "{after:?} after the change"
        );
        // A rate over a real window, never over a few ms.
        assert!(
            stat(f, "kbps").is_some() && stat(f, "fps").is_some(),
            "{}",
            f.body
        );
    }
    // The 1 s samples keep their grid.
    let regular: Vec<&Call> = frames.iter().filter(|f| !at_once(f)).collect();
    let gaps: Vec<f64> = regular
        .windows(2)
        .map(|w| w[1].at.duration_since(w[0].at).as_secs_f64())
        .collect();
    // (The last one comes at the phone's stop, SWIRL-137.)
    let grid = &gaps[..gaps.len() - 1];
    assert!(grid.iter().all(|g| (0.8..=1.2).contains(g)), "{gaps:?}");
    // While video flows: about 30 fps, nothing lost, short freezes.
    let flowing: Vec<&Call> = regular
        .iter()
        .copied()
        .filter(|f| f.body["feed_state"] == "live" && stat(f, "fps").is_some_and(|v| v > 20.0))
        .collect();
    assert!(flowing.len() >= 4, "{flowing:?}");
    for f in &flowing {
        assert!(
            (25.0..=35.0).contains(&stat(f, "fps").unwrap()),
            "{}",
            f.body
        );
        assert_eq!(stat(f, "frames_lost"), Some(0.0), "{}", f.body);
        assert!(stat(f, "freeze_ms").unwrap() < 300.0, "{}", f.body);
    }
    // Through the gap the freeze grows from sample to sample (not reset
    // at each), up to about the 2 s gap.
    let freezes: Vec<f64> = regular
        .iter()
        .filter_map(|f| stat(f, "freeze_ms"))
        .collect();
    let peak = freezes.iter().copied().fold(0.0, f64::max);
    assert!(
        (1700.0..=2600.0).contains(&peak),
        "peak freeze {peak}: {freezes:?}"
    );
    let i = freezes.iter().position(|&v| v == peak).unwrap();
    assert!(
        i > 0 && freezes[i - 1] >= 500.0 && freezes[i - 1] < peak,
        "the window before saw it growing: {freezes:?}"
    );
    assert!(
        regular.iter().any(|f| stat(f, "fps") == Some(0.0)),
        "a second without a picture"
    );
    for f in &regular {
        for k in ["links", "links_alive"] {
            assert_eq!(stat(f, k), Some(1.0), "{k}: {}", f.body);
        }
        let (target, floor) = (stat(f, "target_kbps"), stat(f, "floor_kbps"));
        assert_eq!(target.is_some(), floor.is_some(), "{}", f.body);
    }
    assert!(
        regular.iter().any(|f| stat(f, "target_kbps").is_some()),
        "the controller's target once it sends one"
    );
    // The batch has the 1 s samples only.
    let rows: usize = control
        .calls(ROWS)
        .iter()
        .map(|c| c.body["rows"].as_array().unwrap().len())
        .sum();
    assert_eq!(rows, regular.len());
}

/// One delta frame never arrives: the outputs skip the deltas after it
/// until the next keyframe, and so do the samples' picture fields: one
/// frame lost, and a freeze from the frame before it to that keyframe.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn after_a_lost_delta_the_picture_waits_for_the_keyframe() {
    use protocol::FrameType;
    let mock = MockServer::start().await;
    let control = ControlPlane::mount(&mock, Options::default()).await;
    let (id, key) = (session_id(4857), secret(191));
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("switcher-lost-delta", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
    })
    .await;
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 2);
    let video: Vec<(usize, bool, u64)> = frames
        .iter()
        .enumerate()
        .filter(|(_, f)| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta))
        .map(|(i, f)| (i, f.frame_type == FrameType::VideoKey, f.ts_us))
        .collect();
    // The delta halfway between the second keyframe and the third.
    let keys: Vec<usize> = (0..video.len()).filter(|&i| video[i].1).collect();
    let mid = (keys[1] + keys[2]) / 2;
    assert!(
        keys[2] - keys[1] >= 4,
        "a GOP of {} frames",
        keys[2] - keys[1]
    );
    let (lost, prev, next_key) = (video[mid], video[mid - 1], video[keys[2]]);
    assert!(!lost.1, "a delta");
    let expected_ms = (next_key.2 - prev.2) as f64 / 1000.0;
    let mut config = phone_config(ingest.addr, id, key, frames);
    config.speed = 1.0;
    config.withhold_frames = [lost.0].into();
    fake_phone::run(config).await.expect("fake phone runs");
    assert!(wait_for(Duration::from_secs(6), || control.count(&end_path()) == 1).await);
    ingest.stop().await;
    let regular: Vec<Call> = control
        .calls(FRAME)
        .into_iter()
        .filter(|f| !at_once(f))
        .collect();
    let lost_total: f64 = regular.iter().filter_map(|f| stat(f, "frames_lost")).sum();
    let freeze = regular
        .iter()
        .filter_map(|f| stat(f, "freeze_ms"))
        .fold(0.0, f64::max);
    eprintln!("lost {lost_total}, longest freeze {freeze} ms, expected {expected_ms:.0} ms");
    assert_eq!(lost_total, 1.0);
    assert!(
        (freeze - expected_ms).abs() < 150.0,
        "freeze {freeze} ms, frame before the loss to the next keyframe {expected_ms:.0} ms"
    );
}

/// The phone's stop with a budget past the 5 s report gap: the drain
/// (budget + 200 ms) outlasts the gap from the last packet, and the end is
/// still `stopped`, after the drain's last sample.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stop_with_a_long_budget_ends_with_reason_stopped() {
    for (n, ms) in [(4858_u64, 6000_u64), (4859, 10_000)] {
        let mock = MockServer::start().await;
        let control = ControlPlane::mount(&mock, Options::default()).await;
        let (id, key) = (session_id(n), secret(n as u8));
        mock_session_latency(&mock, id, &key, serde_json::json!(ms)).await;
        let ingest = TestIngest::start("switcher-stop-long-budget", &mock, |c| {
            c.trace_dir = None;
            c.record = false;
        })
        .await;
        let mut config = phone_config(ingest.addr, id, key, fixture_frames());
        config.speed = 1.0;
        config.reliability = ReliabilityConfig::with_latency(ms * 1000);
        fake_phone::run(config).await.expect("fake phone runs");
        let stopped = Instant::now();
        assert!(
            wait_for(Duration::from_millis(ms + 3000), || control
                .count(&end_path())
                == 1)
            .await,
            "{ms} ms: {:?}",
            control.all()
        );
        let end = control.calls(&end_path())[0].clone();
        let frames = control.calls(FRAME);
        eprintln!(
            "{ms} ms budget: end {:?} after the stop",
            end.at.duration_since(stopped)
        );
        assert_eq!(end.body["reason"], "stopped", "{ms} ms: {}", end.body);
        assert_eq!(
            stat(&frames[frames.len() - 1], "latency_ms"),
            Some(ms as f64)
        );
        let s = ingest.stop().await;
        assert_eq!(s.sessions_stopped, 1, "{ms} ms: {s:?}");
    }
}

/// The session's `expires_at` passes without a renewal: `expired`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_expired_session_ends_with_reason_expired() {
    let mock = MockServer::start().await;
    let control = ControlPlane::mount(&mock, Options::default()).await;
    let (id, key) = (session_id(4853), secret(187));
    let expires = OffsetDateTime::now_utc() + Duration::from_secs(4);
    mock_session(&mock, id, &key, expires).await;
    let ingest = TestIngest::start("switcher-expired", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
    })
    .await;
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 4);
    let mut config = phone_config(ingest.addr, id, key, frames);
    config.speed = 1.0;
    let phone = tokio::spawn(fake_phone::run(config));
    assert!(
        wait_for(Duration::from_secs(10), || control.count(&end_path()) == 1).await,
        "{:?}",
        control.all()
    );
    let end = &control.calls(&end_path())[0];
    assert_eq!(end.body["reason"], "expired", "{}", end.body);
    phone.abort();
    let s = ingest.stop().await;
    assert_eq!(s.sessions_expired, 1, "{s:?}");
}

/// A second phone session takes the first one's output key; the first goes
/// silent and its report ends with `replaced`, not `idle`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_whose_output_key_a_newer_one_took_ends_with_reason_replaced() {
    let mock = MockServer::start().await;
    let control = ControlPlane::mount(&mock, Options::default()).await;
    let (old_id, old_key) = (session_id(4854), secret(188));
    let (new_id, new_key) = (session_id(4855), secret(189));
    mock_session(&mock, old_id, &old_key, in_a_day()).await;
    mock_session(&mock, new_id, &new_key, in_a_day()).await;
    let ingest = TestIngest::start("switcher-replaced", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.report.report_gap = Duration::from_millis(2500);
    })
    .await;
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 3);
    // The old phone goes silent at 2 s (its stop is lost too).
    let mut old = phone_config(ingest.addr, old_id, old_key, frames.clone());
    old.speed = 1.0;
    old.outages = vec![(Duration::from_secs(2), Duration::from_secs(60))];
    let old = tokio::spawn(fake_phone::run(old));
    tokio::time::sleep(Duration::from_millis(2500)).await;
    let mut new = phone_config(ingest.addr, new_id, new_key, frames);
    new.speed = 1.0;
    let new = tokio::spawn(fake_phone::run(new));
    assert!(
        wait_for(Duration::from_secs(8), || control.count(&end_path()) >= 1).await,
        "{:?}",
        control.all()
    );
    assert_eq!(control.count(OPEN), 2);
    let end = &control.calls(&end_path())[0];
    assert_eq!(end.body["reason"], "replaced", "{}", end.body);
    new.await.unwrap().expect("the new phone runs");
    assert!(wait_for(Duration::from_secs(4), || control.count(&end_path()) == 2).await);
    assert_eq!(control.calls(&end_path())[1].body["reason"], "stopped");
    old.abort();
    ingest.stop().await;
}

/// The mean `fps` of the 1 s samples over the last 10 s of a 25 s squeeze
/// of the phone's only link to `bps` (after the first losses the outputs
/// wait for a keyframe: at 700 kbit/s the picture comes back about 8 s
/// in), and the squeeze's frames lost and longest freeze.
async fn squeezed(bps: u64) -> (f64, f64, f64) {
    const FREE_BPS: u64 = 20_000_000;
    let (squeeze_at, lift_at) = (Duration::from_secs(5), Duration::from_secs(30));
    let mock = MockServer::start().await;
    let control = ControlPlane::mount(&mock, Options::default()).await;
    let (id, key) = (session_id(4856), secret(190));
    mock_session(&mock, id, &key, in_a_day()).await;
    let released: Arc<Mutex<Vec<(Instant, bool)>>> = Arc::default();
    let hook = {
        let r = released.clone();
        VideoHook(Arc::new(move |feed, ev| {
            if let (0, VideoEvent::Frame { key }) = (feed, ev) {
                r.lock().unwrap().push((Instant::now(), key));
            }
        }))
    };
    let ingest = TestIngest::start("switcher-squeeze", &mock, |c| {
        c.video_hook = Some(hook);
        c.record = false;
        c.srt_output = None;
        c.plugin_listen = None;
        c.trace_dir = None;
        c.reliability = ReliabilityConfig::with_latency(2_000_000);
    })
    .await;
    let throttle = Throttle::start(
        ingest.addr,
        ThrottleConfig {
            rate_bps: FREE_BPS,
            queue: Duration::from_millis(500),
            delay: Duration::from_millis(15),
            seed: 485,
            ..ThrottleConfig::default()
        },
    )
    .await;
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 7);
    let mut config = phone_config(throttle.addr, id, key, frames);
    config.speed = 1.0;
    config.reliability = ReliabilityConfig::with_latency(2_000_000);
    config.adaptive = Some(AdaptiveVideo {
        start_kbps: 2_000,
        ..AdaptiveVideo::default()
    });
    config.tolerate_drops = true;
    let phone = tokio::spawn(fake_phone::run(config));
    let t0 = Instant::now();
    tokio::time::sleep_until((t0 + squeeze_at).into()).await;
    throttle.set_rate(bps);
    tokio::time::sleep_until((t0 + lift_at).into()).await;
    throttle.set_rate(FREE_BPS);
    let (start, from, to) = (
        t0 + squeeze_at,
        t0 + lift_at - Duration::from_secs(10),
        t0 + lift_at,
    );
    phone.abort();
    ingest.stop().await;
    let samples: Vec<Call> = control
        .calls(FRAME)
        .into_iter()
        .filter(|f| !at_once(f) && f.at > start + Duration::from_secs(1) && f.at <= to)
        .collect();
    for f in &samples {
        eprintln!("{} kbit/s squeeze: {}", bps / 1000, f.body["stats"]);
    }
    let released = released.lock().unwrap();
    let in_window =
        |a: Instant, b: Instant| released.iter().filter(move |(t, _)| (a..b).contains(t));
    let keys = in_window(from, to).filter(|(_, k)| *k).count();
    eprintln!(
        "{} kbit/s: {:.1} video frames/s released, {keys} keyframes",
        bps / 1000,
        in_window(from, to).count() as f64 / (to - from).as_secs_f64(),
    );
    let late: Vec<f64> = samples
        .iter()
        .filter(|f| f.at > from)
        .filter_map(|f| stat(f, "fps"))
        .collect();
    let fps = late.iter().sum::<f64>() / late.len().max(1) as f64;
    let lost: f64 = samples.iter().filter_map(|f| stat(f, "frames_lost")).sum();
    let freeze = samples
        .iter()
        .filter_map(|f| stat(f, "freeze_ms"))
        .fold(0.0, f64::max);
    eprintln!(
        "{} kbit/s: mean fps {fps:.1} over the last 10 s, {lost} frames lost, longest freeze {freeze} ms",
        bps / 1000
    );
    (fps, lost, freeze)
}

/// The frame rate tells a squeeze under the video floor from one above it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "about 70 s of real time"]
async fn fps_falls_at_a_300_kbit_squeeze_not_at_700() {
    let (fps_700, _, _) = squeezed(700_000).await;
    let (fps_300, lost_300, _) = squeezed(300_000).await;
    assert!(fps_700 >= 20.0, "700 kbit/s: {fps_700} fps");
    assert!(
        fps_300 < 0.6 * fps_700,
        "300 kbit/s: {fps_300} fps vs {fps_700} at 700"
    );
    assert!(lost_300 > 0.0);
}
