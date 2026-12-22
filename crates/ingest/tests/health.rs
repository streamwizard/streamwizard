//! SWIRL-151: the health endpoint and the start-up line.
//!
//! `ingest serve` runs as a process with every secret-like variable it
//! reads set to a sentinel: its start-up line shows the version and
//! settings and no sentinel, `ingest
//! health` passes while it runs, fails while it is stopped (SIGSTOP: a hung
//! process) and after it exited. Phones with fast clocks (a forced clock
//! fault) show up in `/health`'s clock fields, the ones the alerter's
//! `ingest.clock_drift` and `ingest.clock_error` rules read.

mod common;

use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::*;
use ingest::fake_phone;
use ingest::health;
use wiremock::MockServer;

/// Every `SWL_*` variable the crate's sources name whose name has a
/// SECRET, KEY, TOKEN, PASS or PASSWORD part (not KEYFRAME), each with a
/// unique sentinel value.
fn secret_vars() -> Vec<(String, String)> {
    fn walk(dir: &std::path::Path, out: &mut Vec<String>) {
        for e in std::fs::read_dir(dir).unwrap().map(Result::unwrap) {
            let path = e.path();
            if path.is_dir() {
                walk(&path, out);
            } else if path.extension().is_some_and(|x| x == "rs") {
                let src = std::fs::read_to_string(&path).unwrap();
                for part in src.split("\"SWL_").skip(1) {
                    let name: String = part
                        .chars()
                        .take_while(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || *c == '_')
                        .collect();
                    if part[name.len()..].starts_with('"') {
                        out.push(format!("SWL_{name}"));
                    }
                }
            }
        }
    }
    let mut names = Vec::new();
    walk(
        &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut names,
    );
    names.sort();
    names.dedup();
    names
        .into_iter()
        .filter(|n| {
            n.split('_')
                .any(|p| matches!(p, "SECRET" | "KEY" | "TOKEN" | "PASS" | "PASSWORD"))
        })
        .enumerate()
        .map(|(i, n)| (n, format!("sentinel{i}x7Qv{i}")))
        .collect()
}

fn ingest() -> Command {
    Command::new(env!("CARGO_BIN_EXE_ingest"))
}

/// `ingest health` against `addr`: its exit code.
fn health_cmd(addr: &str) -> i32 {
    ingest()
        .arg("health")
        .env_clear()
        .env(health::ENV_HEALTH_LISTEN, addr)
        .stderr(Stdio::null())
        .status()
        .expect("ingest health runs")
        .code()
        .unwrap_or(-1)
}

fn signal(child: &Child, sig: &str) {
    let ok = Command::new("kill")
        .args([sig, &child.id().to_string()])
        .status()
        .expect("kill runs")
        .success();
    assert!(ok, "kill {sig}");
}

#[test]
fn start_line_has_no_secrets_and_health_follows_the_process() {
    let dir = test_dir("health-process");
    let secrets = secret_vars();
    let names: Vec<&str> = secrets.iter().map(|(n, _)| n.as_str()).collect();
    // The scan finds the one the ingest reads today.
    assert!(names.contains(&"SWL_NODE_API_KEY"), "{names:?}");
    let mut child = ingest()
        .arg("serve")
        .env_clear()
        .envs([
            ("SWL_LISTEN", "127.0.0.1:0"),
            ("SWL_SRT_OUTPUT", "off"),
            ("SWL_PLUGIN_LISTEN", "off"),
            (health::ENV_HEALTH_LISTEN, "127.0.0.1:0"),
            ("SWL_REST_API_URL", "http://127.0.0.1:9"),
            ("RUST_LOG", "info"),
            ("NO_COLOR", "1"),
        ])
        .envs(secrets.iter().map(|(n, v)| (n, v)))
        .env("SWL_OUTPUT_DIR", dir.join("recordings"))
        .stderr(Stdio::piped())
        .spawn()
        .expect("ingest serve starts");
    let log = Arc::new(Mutex::new(String::new()));
    let stderr = child.stderr.take().unwrap();
    let sink = log.clone();
    let reader = std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            let mut l = sink.lock().unwrap();
            l.push_str(&line);
            l.push('\n');
        }
    });
    let end = Instant::now() + Duration::from_secs(20);
    let addr = loop {
        let found = log
            .lock()
            .unwrap()
            .lines()
            .find(|l| l.contains("health endpoint listening"))
            .and_then(|l| l.split(" addr=").nth(1))
            .and_then(|a| a.split_whitespace().next())
            .map(str::to_owned);
        if let Some(a) = found {
            break a;
        }
        assert!(
            Instant::now() < end,
            "no health line: {}",
            log.lock().unwrap()
        );
        std::thread::sleep(Duration::from_millis(20));
    };

    let start = log
        .lock()
        .unwrap()
        .lines()
        .find(|l| l.contains(" starting; health "))
        .expect("start-up line")
        .to_owned();
    eprintln!("{start}");
    assert!(
        start.contains(concat!(
            "ingest ",
            env!("CARGO_PKG_VERSION"),
            " (protocol v"
        )),
        "{start}"
    );
    for shown in [
        "health 127.0.0.1:0",
        "latency_us: 2000000",
        "srt_latency: 300ms",
        "base_url: \"http://127.0.0.1:9/\"",
        "node_api_key: \"[REDACTED]\"",
    ] {
        assert!(start.contains(shown), "{shown} missing: {start}");
    }

    // Running: 200; a raw GET shows the JSON.
    assert_eq!(health_cmd(&addr), 0, "healthy while running");
    let mut s = std::net::TcpStream::connect(&addr).unwrap();
    s.write_all(b"GET /health HTTP/1.1\r\n\r\n").unwrap();
    let mut reply = String::new();
    s.read_to_string(&mut reply).unwrap();
    assert!(reply.starts_with("HTTP/1.1 200 OK"), "{reply}");
    let body: serde_json::Value =
        serde_json::from_str(reply.split("\r\n\r\n").nth(1).unwrap()).unwrap();
    assert_eq!(body["status"], "ok");
    assert!(body["control"].is_object(), "{body}");

    // Stopped (a hung process): the probe times out.
    signal(&child, "-STOP");
    let t = Instant::now();
    assert_eq!(health_cmd(&addr), 1, "unhealthy while stopped");
    eprintln!("stopped: probe failed after {:?}", t.elapsed());
    signal(&child, "-CONT");
    assert_eq!(health_cmd(&addr), 0, "healthy again");

    // Gone: refused.
    signal(&child, "-TERM");
    assert!(child.wait().unwrap().success(), "clean exit on SIGTERM");
    assert_eq!(health_cmd(&addr), 1, "unhealthy after exit");
    reader.join().unwrap();

    let all = log.lock().unwrap().clone();
    for (name, sentinel) in &secrets {
        assert!(
            !start.contains(sentinel.as_str()),
            "{name} in the start-up line: {start}"
        );
        assert!(!all.contains(sentinel.as_str()), "{name} in the log: {all}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn forced_clock_fault_shows_in_health() {
    let mock = MockServer::start().await;
    for n in [151, 152] {
        mock_session(&mock, session_id(n), &secret(n as u8), in_a_day()).await;
    }
    let ingest = TestIngest::start("health-clock", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
    })
    .await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(health::serve(listener, ingest.stats.clone(), None));
    let get = move || {
        tokio::task::spawn_blocking(move || {
            let mut s = std::net::TcpStream::connect(addr).unwrap();
            s.write_all(b"GET /health HTTP/1.1\r\n\r\n").unwrap();
            let mut reply = String::new();
            s.read_to_string(&mut reply).unwrap();
            let body = reply.split("\r\n\r\n").nth(1).unwrap().to_owned();
            serde_json::from_str::<serde_json::Value>(&body).unwrap()
        })
    };
    assert!(
        get().await.unwrap()["clock_drift_ppm_max"].is_null(),
        "no session yet"
    );

    // Two phones: one whose clock runs 1000 ppm fast (twice the playout
    // clock's slew limit: the fitted drift shows), one 2 % fast (its drift
    // is out of the clock sync's range and not fitted; it counts with the
    // 1000 ppm cap after ~20 s, SWIRL-334, see `clock_out_of_range.rs`, and
    // the playout clock falls behind at about 19.5 ms/s: the offset error
    // shows).
    let mut phones = Vec::new();
    for (n, ppm) in [(151u64, 1_000i64), (152, 20_000)] {
        let (id, key) = (session_id(n), secret(n as u8));
        let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, 4);
        let mut config = phone_config(ingest.addr, id, key, frames);
        config.speed = 1.0;
        config.clock_ppm = ppm;
        config.seed = n;
        config.tolerate_drops = true;
        phones.push(tokio::spawn(fake_phone::run(config)));
    }

    let mut worst = (0.0f64, 0.0f64);
    let end = Instant::now() + Duration::from_secs(30);
    while Instant::now() < end && !phones.iter().all(|p| p.is_finished()) {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let h = get().await.unwrap();
        let drift = h["clock_drift_ppm_max"].as_f64().unwrap_or(0.0);
        let error = h["clock_error_ms_max"].as_f64().unwrap_or(0.0);
        worst = (worst.0.max(drift), worst.1.max(error));
        if worst.0 > 450.0 && worst.1 > 100.0 {
            break;
        }
    }
    eprintln!(
        "worst clock_drift_ppm_max={} clock_error_ms_max={}",
        worst.0, worst.1
    );
    for p in phones {
        p.abort();
    }
    server.abort();
    ingest.stop().await;
    // The alerter's crit defaults: 450 ppm, 500 ms (warn 200 ppm, 100 ms).
    assert!(worst.0 > 450.0, "drift shows: {worst:?}");
    assert!(worst.1 > 100.0, "offset error shows: {worst:?}");
}
