//! SWIRL-40: the ingest's outage state per feed, end to end. A fake phone
//! (its `outages`: every datagram dropped both ways) streams to a real
//! ingest with the SRT output (`fill`, SWIRL-185) and one SRT caller on
//! the session's output key. The caller never disconnects and never waits
//! more than 1 s for bytes; the feed's transitions (through
//! `ServerConfig::outage_hook`) are the expected ones, and Down comes at
//! most 3.5 s after the phone went silent.

mod common;

use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::*;
use ingest::fake_phone;
use ingest::outage::{FeedHealth, OutageHook, Transition};
use ingest::ts::TimestampMode;
use ingest::{ServerConfig, StatsSnapshot};
use protocol::ReliabilityConfig;
use srt::{ErrorKind, Options, SrtSocket};
use wiremock::MockServer;

use FeedHealth::*;

/// What one SRT caller saw: bytes, the longest wait between two reads
/// (from the first byte on), and whether the connection broke.
struct Caller {
    bytes: usize,
    max_gap: Duration,
    broke: bool,
}

fn caller(addr: SocketAddr, stop: Arc<AtomicBool>) -> std::thread::JoinHandle<Caller> {
    std::thread::spawn(move || {
        let options = Options {
            latency: Some(Duration::from_millis(120)),
            stream_id: Some("out-1".into()),
            connect_timeout: Some(Duration::from_secs(1)),
            recv_timeout: Some(Duration::from_millis(50)),
            ..Options::default()
        };
        let end = Instant::now() + Duration::from_secs(10);
        let sock = loop {
            match SrtSocket::connect(addr, &options) {
                Ok(sock) => break sock,
                Err(e) if e.kind() == ErrorKind::Rejected && Instant::now() < end => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(e) => panic!("SRT caller could not connect: {e}"),
            }
        };
        let mut out = Caller {
            bytes: 0,
            max_gap: Duration::ZERO,
            broke: false,
        };
        let mut last: Option<Instant> = None;
        let mut buf = [0u8; 1500];
        while !stop.load(Ordering::SeqCst) {
            match sock.recv(&mut buf) {
                Ok(n) => {
                    let now = Instant::now();
                    if let Some(l) = last {
                        out.max_gap = out.max_gap.max(now - l);
                    }
                    last = Some(now);
                    out.bytes += n;
                }
                Err(e) if e.kind() == ErrorKind::Timeout => {}
                Err(_) => {
                    out.broke = true;
                    break;
                }
            }
        }
        out
    })
}

struct Run {
    /// Transitions until the phone stopped, with when they happened
    /// relative to the phone's start.
    transitions: Vec<(Duration, Transition)>,
    caller: Caller,
    snap: StatsSnapshot,
}

/// One run: `secs` of real-time A/V with `outages` (from the phone's
/// start).
async fn run(name: &str, n: u64, secs: u64, outages: Vec<(Duration, Duration)>) -> Run {
    run_with(name, n, secs, outages, Some(Duration::MAX), |_| {}).await
}

/// [`run`] with a config `tweak` and the SRT caller for `caller_for`
/// from the start (`None`: no caller).
async fn run_with(
    name: &str,
    n: u64,
    secs: u64,
    outages: Vec<(Duration, Duration)>,
    caller_for: Option<Duration>,
    tweak: impl FnOnce(&mut ServerConfig),
) -> Run {
    let mock = MockServer::start().await;
    let id = session_id(4000 + n);
    let key = secret(40 + n as u8);
    mock_session(&mock, id, &key, in_a_day()).await;
    let seen: Arc<Mutex<Vec<(Instant, Transition)>>> = Arc::default();
    let hook = {
        let seen = seen.clone();
        OutageHook(Arc::new(move |_, t| {
            seen.lock().unwrap().push((Instant::now(), t));
        }))
    };
    let latency = 2_000_000;
    let ingest = TestIngest::start(name, &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_listen = None;
        c.srt_timestamps = TimestampMode::Release;
        c.reliability = ReliabilityConfig::with_latency(latency);
        c.outage_hook = Some(hook);
        tweak(c);
    })
    .await;
    let srt_addr = ingest.srt_addr.expect("SRT output on");
    let one = fixture_frames();
    let period = one.last().unwrap().ts_us.max(1);
    let frames: Vec<_> =
        fake_phone::repeat_av(&one, 30.0, (secs * 1_000_000 / period) as usize + 1)
            .into_iter()
            .filter(|f| f.ts_us < secs * 1_000_000)
            .collect();
    let mut config = phone_config(ingest.addr, id, key, frames);
    config.speed = 1.0;
    config.reliability = ReliabilityConfig::with_latency(latency);
    config.tolerate_drops = true;
    config.outages = outages;
    let stop = Arc::new(AtomicBool::new(false));
    let rec = caller_for.map(|_| caller(srt_addr, stop.clone()));
    if let Some(d) = caller_for.filter(|d| *d < Duration::from_secs(secs)) {
        let stop = stop.clone();
        tokio::spawn(async move {
            tokio::time::sleep(d).await;
            stop.store(true, Ordering::SeqCst);
        });
    }
    let start = Instant::now();
    let report = fake_phone::run(config).await.expect("fake phone runs");
    let ended = Instant::now();
    // The release delay and the SRT latency: the caller still reads.
    tokio::time::sleep(Duration::from_millis(500)).await;
    stop.store(true, Ordering::SeqCst);
    let caller = match rec {
        Some(rec) => tokio::task::spawn_blocking(move || rec.join().unwrap())
            .await
            .unwrap(),
        None => Caller {
            bytes: 0,
            max_gap: Duration::ZERO,
            broke: false,
        },
    };
    let snap = ingest.stop().await;
    eprintln!(
        "frames lost {}, phone dropped {}",
        snap.frames_lost, report.datagrams_dropped
    );
    let transitions = seen
        .lock()
        .unwrap()
        .iter()
        .filter(|(at, _)| *at < ended)
        .map(|(at, t)| (*at - start, *t))
        .collect();
    Run {
        transitions,
        caller,
        snap,
    }
}

fn path(r: &Run) -> Vec<(FeedHealth, FeedHealth)> {
    r.transitions.iter().map(|(_, t)| (t.from, t.to)).collect()
}

fn at(r: &Run, from: FeedHealth, to: FeedHealth) -> Duration {
    r.transitions
        .iter()
        .find(|(_, t)| t.from == from && t.to == to)
        .unwrap_or_else(|| panic!("no {from:?} -> {to:?}: {:?}", r.transitions))
        .0
}

fn check_caller(r: &Run) {
    let c = &r.caller;
    eprintln!(
        "caller: {} bytes, longest wait {:?}, broke {}",
        c.bytes, c.max_gap, c.broke
    );
    assert!(!c.broke, "the SRT caller stays connected");
    assert!(c.bytes > 100_000, "{} bytes", c.bytes);
    assert!(
        c.max_gap <= Duration::from_secs(1),
        "longest wait {:?}",
        c.max_gap
    );
}

/// One outage of `len` from 3 s on: Live → Degraded → Down → Recovering
/// → Live, Down at most 3.5 s after the phone went silent.
async fn single_outage(name: &str, n: u64, len: u64) -> Run {
    let start = Duration::from_secs(3);
    let len = Duration::from_secs(len);
    let r = run(name, n, len.as_secs() + 7, vec![(start, len)]).await;
    eprintln!("transitions: {:?}", r.transitions);
    check_caller(&r);
    assert_eq!(
        path(&r),
        [
            (Live, Degraded),
            (Degraded, Down),
            (Down, Recovering),
            (Recovering, Live)
        ]
    );
    let down = at(&r, Degraded, Down).saturating_sub(start);
    let back = at(&r, Recovering, Live).saturating_sub(start + len);
    eprintln!("{name}: Down {down:?} after the outage start, Live {back:?} after its end");
    assert!(down <= Duration::from_millis(3500), "Down after {down:?}");
    assert!(back <= Duration::from_secs(4), "Live after {back:?}");
    r
}

/// Four seconds: past `down_after` (3 s) with a margin, so the end of
/// the outage never races the Down.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn outage_of_4_s_goes_down_and_back() {
    single_outage("outage-state-4s", 1, 4).await;
}

/// 1 s on / 1 s off five times: short dropouts, never Down.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn flapping_link_degrades_but_never_goes_down() {
    let outages = (0..5)
        .map(|i| (Duration::from_secs(3 + 2 * i), Duration::from_secs(1)))
        .collect();
    let r = run("outage-state-flap", 2, 16, outages).await;
    eprintln!("transitions: {:?}", r.transitions);
    check_caller(&r);
    let p = path(&r);
    assert!(!p.iter().any(|(_, t)| *t == Down), "{p:?}");
    assert_eq!(
        p.iter().filter(|&&s| s == (Live, Degraded)).count(),
        5,
        "{p:?}"
    );
    assert_eq!(p.last(), Some(&(Degraded, Live)), "{p:?}");
}

/// Real time (about 40 s), so `#[ignore]`d:
///
/// ```text
/// cargo test -p ingest --test outage_state -- --ignored --nocapture
/// ```
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "real time, about 40 s"]
async fn outage_of_30_s_keeps_the_caller() {
    single_outage("outage-state-30s", 3, 30).await;
}

/// Real time (about 60 s), under the 60 s idle timeout.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "real time, about 60 s"]
async fn outage_of_50_s_keeps_the_caller() {
    single_outage("outage-state-50s", 4, 50).await;
}

/// SWIRL-287: past the 60 s idle timeout the
/// session is held live for its caller (fill going), then the phone
/// returns on the same session. Real time (about 100 s).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "real time, about 100 s"]
async fn outage_of_90_s_keeps_the_caller() {
    let r = single_outage("outage-state-90s", 5, 90).await;
    assert_eq!(r.snap.sessions_idle, 0, "{:?}", r.snap);
    assert_eq!(r.snap.sessions_resumed, 0, "{:?}", r.snap);
}

/// SWIRL-287 with a short idle timeout (1 s): an outage of 4 s from 3 s.
async fn short_idle(n: u64, caller_for: Option<Duration>, hold: Duration) -> Run {
    let outages = vec![(Duration::from_secs(3), Duration::from_secs(4))];
    run_with("outage-state-hold", n, 10, outages, caller_for, |c| {
        c.idle_timeout = Duration::from_secs(1);
        c.idle_hold_max = hold;
    })
    .await
}

/// A caller holds the session past idle: no end, no resume, the caller
/// is fed throughout.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn idle_with_a_caller_holds_the_session() {
    let r = short_idle(6, Some(Duration::MAX), Duration::from_secs(30)).await;
    check_caller(&r);
    assert_eq!(r.snap.sessions_idle, 0, "{:?}", r.snap);
    assert_eq!(r.snap.sessions_resumed, 0, "{:?}", r.snap);
}

/// The hold cap (1 s past the 1 s idle) ends the session as idle: the
/// caller is closed and the phone resumes on parked keys.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn idle_hold_ends_at_its_cap() {
    let r = short_idle(7, Some(Duration::MAX), Duration::from_secs(1)).await;
    assert!(r.caller.broke, "the caller is closed at the cap");
    assert_eq!(r.snap.sessions_idle, 1, "{:?}", r.snap);
    assert!(r.snap.sessions_resumed >= 1, "{:?}", r.snap);
}

/// Without a caller the session ends at idle, as before the hold.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn idle_without_a_caller_ends() {
    let r = short_idle(8, None, Duration::from_secs(30)).await;
    assert_eq!(r.snap.sessions_idle, 1, "{:?}", r.snap);
    assert!(r.snap.sessions_resumed >= 1, "{:?}", r.snap);
}

/// Outage 3..13 s, idle at about 4 s, the caller leaves at 6 s (2 s into
/// the hold): the session ends as idle before the outage does, not at the
/// 30 s cap. The caller was fed up to 6 s without breaking, so the hold
/// really started (without it the session ends at 4 s and closes it).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn last_caller_leaving_ends_the_hold() {
    let outages = vec![(Duration::from_secs(3), Duration::from_secs(10))];
    let r = run_with(
        "outage-state-hold",
        9,
        16,
        outages,
        Some(Duration::from_secs(6)),
        |c| {
            c.idle_timeout = Duration::from_secs(1);
            c.idle_hold_max = Duration::from_secs(30);
        },
    )
    .await;
    assert!(!r.caller.broke, "the hold fed the caller until it left");
    assert_eq!(r.snap.sessions_idle, 1, "{:?}", r.snap);
    assert!(r.snap.sessions_resumed >= 1, "{:?}", r.snap);
}
