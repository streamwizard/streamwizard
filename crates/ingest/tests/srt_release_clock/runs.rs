use super::*;

/// Skips the start: the playout clock's warm-up and the correction's first
/// slew (see `ts.rs`).
const SETTLE_S: f64 = 10.0;

async fn run(name: &str, n: u8, mode: TimestampMode, secs: u64, ppm: i64) -> RunResult {
    logs();
    let mock = MockServer::start().await;
    let id = session_id(1450 + u64::from(n));
    let key = secret(n);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start(name, &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.srt_timestamps = mode;
        c.stats_interval = Duration::from_secs(1);
    })
    .await;
    let srt_addr = ingest.srt_addr.expect("SRT output on");
    let frames = continuous_av(secs);
    let total = frames.len() as u64;
    let mut config = phone_config(ingest.addr, id, key, frames);
    config.speed = 1.0;
    config.clock_ppm = ppm;
    config.seed = u64::from(n);
    // On a loaded machine the sender may drop a stale frame (and gate the
    // deltas up to the next keyframe); the clock measurement does not need
    // every frame.
    config.tolerate_drops = true;
    let phone = tokio::spawn(fake_phone::run(config));
    let caller = Caller::start(srt_addr, "out-1");
    let connected = caller.connected.clone();
    assert!(
        wait_for(Duration::from_secs(10), || connected.load(Ordering::SeqCst)).await,
        "{name}: caller connected"
    );
    let report = phone.await.unwrap().expect("fake phone runs");
    let stats = ingest.stats.clone();
    assert!(
        wait_for(Duration::from_secs(10), || {
            // Frames the ingest gave up (lost or late, possible on a loaded
            // machine) are accounted for too.
            let s = stats.snapshot();
            s.frames_released + s.frames_lost + s.frames_late >= total - report.frames_dropped
        })
        .await,
        "{name}: all frames released, lost or late: {:?}",
        stats.snapshot()
    );
    // The SRT latency and the last stats line.
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let got = caller.finish().await;
    let snap = ingest.stop().await;
    eprintln!(
        "{name}: phone sent {} frames ({} dropped by the sender), {} datagrams; caller got {} bytes, {} video / {} audio PES",
        report.frames_sent,
        report.frames_dropped,
        report.datagrams_sent,
        got.bytes,
        got.video.len(),
        got.audio.len()
    );
    assert!(got.video.len() > 30 * 10, "{name}: video arrived");
    let t0 = got.video[0].0;
    let p0 = got.video[0].1;
    let secs_of = |at: Instant| at.saturating_duration_since(t0).as_secs_f64();
    let pts_s = |pts: u64| (pts as f64 - p0 as f64) / 90_000.0;
    if let Ok(path) = std::env::var("SWL_TEST_DUMP") {
        // kind, arrival (s), PTS (90 kHz) per PES, for a closer look.
        let mut out = String::new();
        for (kind, v) in [("v", &got.video), ("a", &got.audio)] {
            for &(at, pts) in v {
                out += &format!("{kind},{:.6},{pts}\n", secs_of(at));
            }
        }
        std::fs::write(format!("{path}-{name}.csv"), out).unwrap();
    }
    // The lower envelope: per second of arrival time, the video PES with
    // the least delay (arrival - PTS).
    let mut envelope: Vec<(f64, f64)> = Vec::new();
    for &(at, pts) in &got.video {
        let (t, p) = (secs_of(at), pts_s(pts));
        if t < SETTLE_S {
            continue;
        }
        match envelope.last_mut() {
            Some(e) if e.0.floor() == t.floor() => {
                if t - p < e.0 - e.1 {
                    *e = (t, p);
                }
            }
            _ => envelope.push((t, p)),
        }
    }
    assert!(
        envelope.len() >= 10,
        "{name}: enough video after the warm-up"
    );
    let (a, b) = robust_fit(&envelope);
    // Delay of the line's residuals: arrival - PTS relative to the start.
    let delay_ms = |range: std::ops::Range<usize>| {
        let mut d: Vec<f64> = envelope[range]
            .iter()
            .map(|(t, p)| (t - p) * 1000.0)
            .collect();
        median(&mut d)
    };
    let k = envelope.len().min(5);
    let stalled_seconds = envelope
        .iter()
        .filter(|(t, p)| (a + b * t - p) * 1000.0 > 20.0)
        .count();
    let mut av: Vec<f64> = got
        .audio
        .iter()
        .map(|&(at, pts)| (secs_of(at), pts_s(pts)))
        .filter(|&(t, _)| t >= SETTLE_S)
        .map(|(t, p)| (p - (a + b * t)) * 1000.0)
        .collect();
    let av_median = median(&mut av);
    RunResult {
        slope_ppm: (b - 1.0) * 1e6,
        delay_start_ms: delay_ms(0..k),
        delay_end_ms: delay_ms(envelope.len() - k..envelope.len()),
        stalled_seconds,
        av_median_ms: av_median,
        av_p5_ms: quantile(&mut av, 0.05),
        av_p95_ms: quantile(&mut av, 0.95),
        av_min_ms: av.first().copied().unwrap_or(0.0),
        av_max_ms: av.last().copied().unwrap_or(0.0),
        clock_sync_drift_ppm: clock_sync_drift_ppm(id),
        stats: snap,
        video_pes: got.video.len(),
        audio_pes: got.audio.len(),
    }
}

fn env_u64(name: &str, default: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(default)
}

fn summary(label: &str, r: &RunResult) {
    let s = &r.stats;
    eprintln!(
        "{label}: PTS vs arrival slope {:+.2} ppm; delay (arrival - PTS) {:.1} ms at the start, \
         {:.1} ms at the end ({:+.1} ms), {} stalled seconds; A/V (audio PTS - video line) \
         median {:.1} ms, p5..p95 {:.1}..{:.1} ms, min..max {:.1}..{:.1} ms; ingest clock sync \
         drift {:?} ppm; audio drift dropped {}, inserted {}, resyncs {}, silence {}; PES video \
         {} audio {}; frames lost {} late {}",
        r.slope_ppm,
        r.delay_start_ms,
        r.delay_end_ms,
        r.delay_end_ms - r.delay_start_ms,
        r.stalled_seconds,
        r.av_median_ms,
        r.av_p5_ms,
        r.av_p95_ms,
        r.av_min_ms,
        r.av_max_ms,
        r.clock_sync_drift_ppm,
        s.audio_drift_dropped,
        s.audio_drift_inserted,
        s.audio_resyncs,
        s.audio_silence_frames,
        r.video_pes,
        r.audio_pes,
        s.frames_lost,
        s.frames_late,
    );
}

/// The release run's checks (also used by the long run).
fn check_release(r: &RunResult, ppm: i64) {
    assert!(
        r.slope_ppm.abs() <= 20.0,
        "release clock: PTS run at the arrival rate: {r:?}"
    );
    let drift = r.clock_sync_drift_ppm.expect("clock sync drift logged");
    assert!(
        (drift - ppm as f64).abs() <= 20.0,
        "the ingest sees the phone clock's drift: {drift} ppm, {r:?}"
    );
    // Audio within 16 ms of the video timeline by construction; arrival
    // jitter on top, loosely (stalls only add to the low end).
    assert!(r.av_median_ms.abs() <= 16.0, "A/V: {r:?}");
    assert!(r.av_p95_ms <= 30.0 && r.av_p5_ms >= -40.0, "A/V: {r:?}");
    assert_eq!(r.stats.audio_resyncs, 0, "{r:?}");
}

/// A phone clock 100 ppm fast: on the release clock the PTS follow the
/// arrival rate, on capture timestamps they run 100 ppm fast.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn fast_phone_clock_stays_on_the_ingest_clock() {
    let secs = env_u64("SWL_TEST_SKEW_SECS", 60).max(25);
    // At the same time (no extra wall time), as long: the slope over a
    // short run is noisy (a few ms of arrival jitter).
    let (release, capture) = tokio::join!(
        run("release-clock", 1, TimestampMode::Release, secs, 100),
        run("capture-clock", 2, TimestampMode::Capture, secs, 100),
    );
    summary(&format!("release, {secs} s"), &release);
    summary(&format!("capture, {secs} s"), &capture);
    check_release(&release, 100);
    assert!(
        (capture.slope_ppm - 100.0).abs() <= 40.0,
        "capture timestamps run at the phone clock's +100 ppm: {capture:?}"
    );
    let s = capture.stats;
    assert_eq!(
        (
            s.audio_drift_dropped,
            s.audio_drift_inserted,
            s.audio_resyncs
        ),
        (0, 0, 0),
        "capture mode corrects nothing"
    );
}

/// The long version, for a 2 h run by hand (see the module docs). Prints a
/// summary; checks the same as the short release run.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "long: 2 h by default (SWL_TEST_SKEW_SECS)"]
async fn long_run_summary() {
    let secs = env_u64("SWL_TEST_SKEW_SECS", 7200).max(25);
    let ppm = std::env::var("SWL_TEST_SKEW_PPM")
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(100i64);
    let r = run("release-clock-long", 3, TimestampMode::Release, secs, ppm).await;
    summary(&format!("long release run, {secs} s at {ppm:+} ppm"), &r);
    let expected = secs as f64 * ppm.unsigned_abs() as f64 * 1e-6 / (1024.0 / 48_000.0);
    eprintln!(
        "expected about {expected:.1} audio frames {} for {secs} s at {ppm:+} ppm",
        if ppm >= 0 { "dropped" } else { "inserted" }
    );
    check_release(&r, ppm);
}
