use super::*;

fn env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
    let pairs: Vec<(String, String)> = pairs
        .iter()
        .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
        .collect();
    move |k| pairs.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone())
}

#[test]
fn listen_setting() {
    let default = DEFAULT_HEALTH_LISTEN.parse().ok();
    assert_eq!(listen_from_lookup(env(&[])).unwrap(), default);
    assert_eq!(
        listen_from_lookup(env(&[(ENV_HEALTH_LISTEN, " ")])).unwrap(),
        default
    );
    assert_eq!(
        listen_from_lookup(env(&[(ENV_HEALTH_LISTEN, "off")])).unwrap(),
        None
    );
    assert_eq!(
        listen_from_lookup(env(&[(ENV_HEALTH_LISTEN, "0.0.0.0:9")])).unwrap(),
        "0.0.0.0:9".parse().ok()
    );
    assert!(listen_from_lookup(env(&[(ENV_HEALTH_LISTEN, "nope")])).is_err());
    assert_eq!(
        local("0.0.0.0:9".parse().unwrap()),
        "127.0.0.1:9".parse().unwrap()
    );
    assert_eq!(local("[::]:9".parse().unwrap()), "[::1]:9".parse().unwrap());
    assert_eq!(
        local("10.0.0.1:9".parse().unwrap()),
        "10.0.0.1:9".parse().unwrap()
    );
}

fn clock(drift_ppm: Option<i64>, error_us: i64) -> ClockHealth {
    ClockHealth {
        offset_error_us: error_us,
        drift_ppm,
        slew_limited: false,
        slew_limited_us: 0,
        max_slew_ppm: 500,
    }
}

#[test]
fn clock_gauges_keep_the_worst_of_two_windows() {
    let g = Gauges::default();
    let now = Instant::now();
    let w = Duration::from_millis(CLOCK_WINDOW_MS);
    // The start of a window (N) and points in it.
    let n = now + Duration::from_millis(CLOCK_WINDOW_MS - ms_at(now) % CLOCK_WINDOW_MS);
    let at = |windows: u32, ms: u64| n + w * windows + Duration::from_millis(ms);
    assert_eq!(g.clock_worst(at(0, 0)), (None, None), "no session yet");
    g.clock(at(0, 100), clock(None, 2_000), None);
    g.clock(at(0, 200), clock(Some(30), 1_000), None);
    // A spike late in window N ...
    g.clock(at(0, 9_900), clock(Some(-700), -150_000), None);
    assert_eq!(g.clock_worst(at(0, 9_950)), (Some(700), Some(150_000)));
    // ... is still read early in N+1, after a session recorded there.
    g.clock(at(1, 50), clock(Some(20), 500), None);
    assert_eq!(g.clock_worst(at(1, 100)), (Some(700), Some(150_000)));
    // Reading does not reset (the healthcheck reads too).
    assert_eq!(g.clock_worst(at(1, 100)), (Some(700), Some(150_000)));
    // In N+2 only N+1's worst is left; in N+3 nothing.
    assert_eq!(g.clock_worst(at(2, 0)), (Some(20), Some(500)));
    assert_eq!(g.clock_worst(at(3, 0)), (None, None));
    // Saturated, not wrapped.
    g.clock(at(3, 0), clock(Some(i64::MIN), i64::MIN), None);
    assert_eq!(
        g.clock_worst(at(3, 1)),
        (Some(u64::from(u32::MAX)), Some(u64::from(u32::MAX)))
    );
}

/// SWIRL-334: a session whose drift is out of the clock sync's range has
/// no playout drift; it counts with the sync's cap (1000 ppm), so the
/// alerter's `ingest.clock_drift` (crit 450 ppm) fires.
#[test]
fn out_of_range_drift_counts_as_the_cap() {
    let g = Gauges::default();
    let t = Instant::now();
    let sync = |drift_ppm: f64, drift_out_of_range| {
        Some(ClockEstimate {
            offset_us: 0,
            drift_ppm,
            uncertainty_us: 100,
            min_rtt_us: 200,
            trusted_samples: 8,
            drift_out_of_range,
        })
    };
    // At the cap for less than 10 s: not yet.
    g.clock(t, clock(None, -50_000), sync(-1_000.0, false));
    assert_eq!(g.clock_worst(t), (None, Some(50_000)));
    g.clock(t, clock(None, -350_000), sync(-1_000.0, true));
    assert_eq!(g.clock_worst(t), (Some(1_000), Some(350_000)));
    // A fitted playout drift is what counts when there is one.
    let g = Gauges::default();
    g.clock(t, clock(Some(30), 1_000), sync(1_000.0, true));
    assert_eq!(g.clock_worst(t), (Some(30), Some(1_000)));
}

#[test]
fn refused_ids_count_once() {
    let g = Gauges::default();
    assert!(g.first_refusal(0x1234_5678_9abc_def0));
    assert!(!g.first_refusal(0x1234_5678_9abc_def0), "the same id again");
    assert!(g.first_refusal(0x0fed_cba9_8765_4321));
    // 100 phones retrying 10 times each: about 100 (collisions recount).
    let ids: Vec<u64> = (1..=100u64)
        .map(|i| i.wrapping_mul(0x2545_f491_4f6c_dd1d))
        .collect();
    let counted = (0..10)
        .flat_map(|_| ids.iter())
        .filter(|&&id| g.first_refusal(id))
        .count();
    assert!((100..150).contains(&counted), "{counted}");
}

#[test]
fn lookup_errors_leave_out_429_and_expired() {
    assert!(!lookup_error(&LookupError::RateLimited {
        retry_after: None
    }));
    assert!(!lookup_error(&LookupError::Expired));
    assert!(lookup_error(&LookupError::BodyTooLarge));
}

#[test]
fn hung_dispatcher_is_503() {
    let stats = ServerStats::default();
    let t = Instant::now();
    stats.health.beat(t);
    stats.sessions_refused_full.store(2, Ordering::Relaxed);
    stats.srt_in_rejected_busy.store(1, Ordering::Relaxed);
    stats.lookup_errors.store(4, Ordering::Relaxed);
    stats.recheck_failures.store(9, Ordering::Relaxed);
    stats.health.clock(t, clock(Some(-12), 1_234), None);
    let (status, body) = health(&stats, None, t + Duration::from_millis(100));
    assert_eq!(status, "200 OK");
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["status"], "ok");
    assert_eq!(v["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(v["dispatcher_beat_age_ms"], 100);
    assert_eq!(v["clock_drift_ppm_max"], 12);
    assert_eq!(v["clock_error_ms_max"], 1.2);
    assert_eq!(v["sessions_refused_full"], 2);
    assert_eq!(v["lookup_failures"], 4);
    assert_eq!(v["server"]["lookup_errors"], 4);
    assert!(v["control"].is_null());

    let (status, body) = health(&stats, None, t + HUNG_AFTER + Duration::from_millis(1));
    assert_eq!(status, "503 Service Unavailable");
    assert!(body.contains(r#""status":"hung""#), "{body}");
}

#[tokio::test]
async fn serves_health_over_tcp() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let stats = Arc::new(ServerStats::default());
    let control = Some(Arc::new(ControlStats::default()));
    let task = tokio::spawn(serve(listener, stats.clone(), control));
    stats.health.beat(Instant::now());
    let get = |path: &'static str| {
        tokio::task::spawn_blocking(move || {
            let mut s = std::net::TcpStream::connect(addr).unwrap();
            write!(s, "GET {path} HTTP/1.1\r\nhost: x\r\n\r\n").unwrap();
            let mut out = String::new();
            s.read_to_string(&mut out).unwrap();
            out
        })
    };
    let ok = get("/health").await.unwrap();
    assert!(ok.starts_with("HTTP/1.1 200 OK\r\n"), "{ok}");
    assert!(ok.contains(r#""control":{"reports_started":0"#), "{ok}");
    let missing = get("/metrics").await.unwrap();
    assert!(missing.starts_with("HTTP/1.1 404 "), "{missing}");
    // The probe returns the body (`ingest health --json`).
    let body = tokio::task::spawn_blocking(move || probe(addr, Duration::from_secs(2)))
        .await
        .unwrap()
        .unwrap();
    let json: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(json["status"], "ok", "{body}");
    assert_eq!(json["sessions_running"], 0, "{body}");
    assert_eq!(json["control"]["sessions_open"], 0, "{body}");
    task.abort();
    let _ = task.await;
    // Nothing listens any more: the probe fails.
    let down = tokio::task::spawn_blocking(move || probe(addr, Duration::from_secs(2)))
        .await
        .unwrap();
    assert!(down.is_err(), "{down:?}");
}

/// Idle connections holding every slot: a probe waits for one and still
/// gets its answer.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn idle_connections_do_not_starve_the_probe() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let stats = Arc::new(ServerStats::default());
    let task = tokio::spawn(serve(listener, stats.clone(), None));
    stats.health.beat(Instant::now());
    // Twice the slots, connected and silent.
    let idle: Vec<std::net::TcpStream> = (0..2 * MAX_CONNS)
        .map(|_| std::net::TcpStream::connect(addr).unwrap())
        .collect();
    let t = Instant::now();
    let probed = tokio::task::spawn_blocking(move || probe(addr, Duration::from_secs(3)))
        .await
        .unwrap();
    assert!(probed.is_ok(), "{probed:?} after {:?}", t.elapsed());
    drop(idle);
    task.abort();
}
