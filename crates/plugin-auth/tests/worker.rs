// SPDX-License-Identifier: MIT
//! The exchange worker against the local mock rest-api (plain http on
//! loopback, port 0). Times are shrunk through `Timing` so the tests run in
//! milliseconds; every wait is on a condition with a timeout.

mod mock;
mod worker_failures;
mod worker_feeds;
mod worker_renewal;
mod worker_stop;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use mock::{Mock, Reply, json, response};
use plugin_auth::{
    Config, Error, Failure, LogLevel, LogSink, Reporter, Session, StartError, State, Status,
    StatusCell, Timing, Token, TokenError, TokenSource, Worker,
};

const TOKEN: &str = "swlp_Q0ZHSEpLTE1OUFFSU1RVVldYWVpbXF1eX2BhYmNkZWY";
const TOKEN_B: &str = "swlp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SECRET: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

const MS: Duration = Duration::from_millis(1);

fn session_json(id: u64, expires_in: u64) -> String {
    serde_json::json!({
        "session_id": format!("{id:016x}"),
        "session_secret": SECRET,
        "protocol_version": 1,
        "ingest": [{"host": "ingest.example", "port": 7001}, {"host": "10.0.0.2", "port": 7002}],
        "expires_at": "2026-11-27T10:00:00.000Z",
        "expires_in": expires_in,
        "latency_ms": 300,
        "instance": {"id": "6f1c2b9e-0000-4000-8000-000000000001", "name": "Cloud OBS 1"},
        "account": {"display_name": "Streamer"}
    })
    .to_string()
}

fn created(id: u64) -> Reply {
    Reply::Bytes(json(201, &session_json(id, 86_400)))
}

fn renewed(id: u64, expires_in: u64) -> Reply {
    Reply::Bytes(json(
        200,
        &format!(
            r#"{{"session_id":"{id:016x}","expires_at":"2026-11-27T10:00:00.000Z","expires_in":{expires_in}}}"#
        ),
    ))
}

fn status(code: u16) -> Reply {
    Reply::Bytes(response(code, &[], b""))
}

/// A token source whose token can be swapped; counts loads and forgets.
struct Tokens {
    token: Mutex<&'static str>,
    loads: AtomicUsize,
    forgot: AtomicUsize,
}

impl Tokens {
    fn new(t: &'static str) -> Arc<Self> {
        Arc::new(Self {
            token: Mutex::new(t),
            loads: AtomicUsize::new(0),
            forgot: AtomicUsize::new(0),
        })
    }
}

impl TokenSource for Tokens {
    fn load(&self) -> Result<Token, TokenError> {
        self.loads.fetch_add(1, Ordering::SeqCst);
        Token::parse(*self.token.lock().unwrap())
    }
    fn forget(&self) {
        self.forgot.fetch_add(1, Ordering::SeqCst);
    }
}

/// Every log line, for asserts.
#[derive(Default)]
struct Log(Mutex<Vec<(LogLevel, String)>>);

impl Log {
    fn sink(self: &Arc<Self>) -> LogSink {
        let me = self.clone();
        Arc::new(move |level, msg: &str| me.0.lock().unwrap().push((level, msg.to_owned())))
    }
    fn lines(&self) -> Vec<String> {
        self.0
            .lock()
            .unwrap()
            .iter()
            .map(|(_, l)| l.clone())
            .collect()
    }
    fn count(&self, prefix: &str) -> usize {
        self.lines()
            .iter()
            .filter(|l| l.starts_with(prefix))
            .count()
    }
    /// Waits until `n` lines start with `prefix` (the worker logs after
    /// the mock has seen the request).
    fn wait_count(&self, prefix: &str, n: usize) {
        wait_for(prefix, || self.count(prefix) >= n);
        assert_eq!(self.count(prefix), n, "{prefix}");
    }
    /// No line holds a token or the secret.
    fn assert_clean(&self) {
        for l in self.lines() {
            assert!(
                !l.contains("swlp_") && !l.contains(SECRET),
                "log line with a secret: {l}"
            );
        }
    }
}

fn cell() -> &'static StatusCell {
    Box::leak(Box::new(StatusCell::new()))
}

/// Timing for tests: every wait 1/100 of the real one, server seconds
/// 1 s (renewal tests set their own).
fn fast() -> Timing {
    let d = |ms| Duration::from_millis(ms);
    Timing {
        error_wait_first: d(20),
        error_wait_max: d(300),
        rate_limited_wait: d(100),
        forbidden_wait: d(600),
        token_recheck_wait: d(100),
        churn_gap_first: d(50),
        churn_gap_max: d(600),
        healthy_after: d(300),
        renew_retry_first: d(50),
        renew_retry_max: d(600),
        server_second: Duration::from_secs(1),
        end_connect_timeout: d(500),
        end_total_timeout: d(500),
        stop_wait: d(1500),
    }
}

struct Rig {
    w: Worker,
    tokens: Arc<Tokens>,
    log: Arc<Log>,
}

fn rig_with(url: &str, timing: Timing) -> Rig {
    let tokens = Tokens::new(TOKEN);
    let log = Arc::new(Log::default());
    let config = Config::new(Some(url), false, None)
        .with_timeouts(Duration::from_secs(2), Duration::from_secs(5));
    let w = Worker::with_token_source(config, tokens.clone(), timing, log.sink(), cell()).unwrap();
    Rig { w, tokens, log }
}

fn rig(m: &Mock) -> Rig {
    rig_with(&m.url(), fast())
}

/// Waits up to 5 s for `f`.
fn wait_for(what: &str, mut f: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(5);
    while !f() {
        assert!(Instant::now() < end, "timed out waiting for {what}");
        std::thread::sleep(MS);
    }
}

fn wait_state(w: &Worker, want: State) -> Status {
    let end = Instant::now() + Duration::from_secs(5);
    loop {
        let last = w.status();
        if last.state == want {
            return last;
        }
        // The last status tells a hanging request (fetching) from a
        // request that never went out.
        assert!(
            Instant::now() < end,
            "timed out waiting for {want:?}; the status is {last:?}"
        );
        std::thread::sleep(MS);
    }
}

/// Waits until a request can go out, then sends it.
fn request_when_allowed(w: &Worker) {
    wait_for("retry_in 0", || w.status().retry_in.is_zero());
    assert_eq!(w.request(), State::Fetching);
}

fn take(w: &Worker) -> (Session, Reporter) {
    wait_state(w, State::Ready);
    w.take().expect("a ready session")
}

// ---- ready, idempotent --------------------------------------------------

#[test]
fn a_request_makes_a_session_ready_once() {
    let m = Mock::start(vec![created(0xa1)]);
    let r = rig(&m);
    let st = r.w.status();
    assert_eq!(
        (st.state, st.failure, st.http_status, st.retry_in),
        (State::Idle, Failure::None, 0, Duration::ZERO)
    );
    assert!(r.w.take().is_none(), "nothing ready yet");
    assert!(m.no_more_requests(), "nothing is sent before a request");

    assert_eq!(r.w.request(), State::Fetching);
    let req = m.request();
    assert_eq!(
        (req.method.as_str(), req.target.as_str()),
        ("POST", "/api/obs-plugin/sessions")
    );
    assert_eq!(
        req.header("authorization"),
        Some(&*format!("Bearer {TOKEN}"))
    );
    let (s, rep) = take(&r.w);
    assert_eq!((s.session_id, rep.session_id()), (0xa1, 0xa1));
    assert_eq!(s.secret()[31], 31);
    assert_eq!(r.w.status().state, State::Idle);
    assert!(r.w.take().is_none(), "handed out once");
    assert_eq!(
        r.log.lines()[..2],
        [
            "plugin session requested".to_owned(),
            "plugin session received: session 00000000000000a1, ingest ingest.example:7001 \
             (+1 more), latency 300 ms, expires in 86400 s"
                .to_owned()
        ]
    );
    r.log.assert_clean();
}

#[test]
fn request_is_a_no_op_while_fetching_or_ready() {
    let m = Mock::start(vec![Reply::After(
        Duration::from_millis(200),
        json(201, &session_json(0xa2, 86_400)),
    )]);
    // A long churn gap: the asserts below take longer than 50 ms.
    let r = rig_with(
        &m.url(),
        Timing {
            churn_gap_first: Duration::from_secs(5),
            ..fast()
        },
    );
    assert_eq!(r.w.request(), State::Fetching);
    for _ in 0..20 {
        assert_eq!(r.w.request(), State::Fetching);
    }
    m.request();
    wait_state(&r.w, State::Ready);
    for _ in 0..20 {
        assert_eq!(r.w.request(), State::Ready);
    }
    assert!(
        m.no_request_within(Duration::from_millis(100)),
        "one request only"
    );
    let (s, _rep) = r.w.take().unwrap();
    assert_eq!(s.session_id, 0xa2);
    // Right after a create the churn guard holds the next one back.
    assert!(!r.w.status().retry_in.is_zero());
    assert_eq!(r.w.request(), State::Idle);
    assert!(m.no_more_requests());
}

// ---- 401: the dead token is never sent twice -----------------------------

#[test]
fn a_refused_token_is_never_sent_again_a_new_one_is_tried() {
    let m = Mock::start(vec![status(401), created(0xc1)]);
    let r = rig(&m);
    assert_eq!(r.w.request(), State::Fetching);
    assert_eq!(
        m.request().header("authorization"),
        Some(&*format!("Bearer {TOKEN}"))
    );
    let st = wait_state(&r.w, State::Unauthorized);
    assert_eq!((st.failure, st.http_status), (Failure::Unauthorized, 401));
    assert_eq!(r.tokens.forgot.load(Ordering::SeqCst), 1);

    // The same token: unauthorized at once, no HTTP, no new log line.
    for _ in 0..3 {
        // Counted before the request: the worker may read the token at
        // once.
        let loads = r.tokens.loads.load(Ordering::SeqCst);
        request_when_allowed(&r.w);
        wait_state(&r.w, State::Unauthorized);
        wait_for("the token read", || {
            r.tokens.loads.load(Ordering::SeqCst) > loads
        });
        assert!(m.no_more_requests(), "the dead token is not sent");
    }
    assert_eq!(r.log.count("plugin token refused (401)"), 1);
    assert_eq!(r.log.count("plugin session requested"), 1);

    // A new token in the file: tried, and it works.
    *r.tokens.token.lock().unwrap() = TOKEN_B;
    request_when_allowed(&r.w);
    assert_eq!(
        m.request().header("authorization"),
        Some(&*format!("Bearer {TOKEN_B}"))
    );
    let (s, _rep) = take(&r.w);
    assert_eq!(s.session_id, 0xc1);
    r.log.assert_clean();
}

// ---- the churn guard ------------------------------------------------------

#[test]
fn sessions_that_die_young_are_spaced_and_a_healthy_one_resets() {
    let ids: Vec<u64> = (1..=8).map(|k| 0xd0 + k).collect();
    let m = Mock::start(ids.iter().map(|&id| created(id)).collect());
    let r = rig(&m);
    let mut gaps = Vec::new();
    let mut reps = Vec::new();
    for _ in 0..6 {
        request_when_allowed(&r.w);
        let asked = Instant::now();
        let (_s, rep) = take(&r.w);
        // Its client never connects: lost after a while, then stopped.
        rep.not_connected();
        rep.stopped();
        let st = r.w.status();
        gaps.push((st.retry_in, asked.elapsed()));
        reps.push(rep);
    }
    // 50, 100, 200, 400, 600 (capped), 600 ms in this timing (5, 10, 20,
    // 40, 60, 60 s in the real one). Each was set at the answer, which came
    // after `asked`.
    for ((left, since_ask), want) in gaps.iter().zip([50u64, 100, 200, 400, 600, 600]) {
        let want = Duration::from_millis(want);
        assert!(
            *left <= want && *left + *since_ask >= want,
            "{gaps:?} (want {want:?})"
        );
    }

    // The next one is healthy: connected for healthy_after (300 ms). Then
    // the next request may go at once, and the guard starts again at 50.
    request_when_allowed(&r.w);
    let (_s, rep) = take(&r.w);
    assert!(!r.w.status().retry_in.is_zero());
    rep.connected();
    wait_for("the guard to end", || r.w.status().retry_in.is_zero());
    let asked = Instant::now();
    assert_eq!(r.w.request(), State::Fetching);
    let (_s, _rep) = take(&r.w);
    let left = r.w.status().retry_in;
    assert!(
        left <= 50 * MS && left + asked.elapsed() >= 50 * MS,
        "{left:?}"
    );
    r.log.assert_clean();
}

#[test]
fn a_client_connected_for_healthy_after_stays_healthy_when_lost() {
    let m = Mock::start(vec![created(0xe1), created(0xe2), created(0xe3)]);
    // Gaps much longer than healthy_after, so only the healthy mark can
    // end the second one early.
    let mut t = fast();
    t.healthy_after = Duration::from_millis(100);
    t.churn_gap_first = Duration::from_millis(300);
    t.churn_gap_max = Duration::from_secs(5);
    let r = rig_with(&m.url(), t);
    request_when_allowed(&r.w);
    let (_s, rep) = take(&r.w);
    rep.not_connected(); // never connected: young
    request_when_allowed(&r.w);
    let (_s, rep) = take(&r.w);
    // streak 1: 600 ms.
    assert!(r.w.status().retry_in > 300 * MS);
    rep.connected();
    wait_for("healthy", || r.w.status().retry_in.is_zero());
    rep.not_connected();
    request_when_allowed(&r.w);
    let (_s, _rep) = take(&r.w);
    // Back to the first gap (300 ms), not streak 2 (1200 ms).
    assert!(r.w.status().retry_in <= 300 * MS, "{:?}", r.w.status());
}

// ---- configuration --------------------------------------------------------

#[test]
fn not_configured_starts_no_thread() {
    let log = Arc::new(Log::default());
    let start = |c: Config| {
        let cell = cell();
        let e = Worker::start(c, Timing::default(), log.sink(), cell).unwrap_err();
        assert_eq!(cell.load().state, State::NotConfigured);
        e
    };
    let p = std::path::Path::new("/run/secrets/plugin-token");
    assert_eq!(
        start(Config::new(None, false, Some(p))),
        StartError::Config(Error::NotConfigured("SWL_API_URL"))
    );
    assert_eq!(
        start(Config::new(Some("https://api.example"), false, None)),
        StartError::Config(Error::NotConfigured("SWL_PLUGIN_TOKEN_FILE"))
    );
    assert_eq!(
        start(Config::new(None, false, None)),
        StartError::Config(Error::NotConfigured("SWL_API_URL"))
    );
    let e = start(Config::new(Some("http://192.0.2.1"), false, Some(p)));
    assert_eq!(e, StartError::Config(Error::InsecureUrl));
    assert_eq!(
        e.to_string(),
        "plain http is only allowed to a loopback address"
    );
    assert_eq!(
        start(Config::new(Some("ftp://x"), false, Some(p))),
        StartError::Config(Error::BadUrl)
    );
    assert_eq!(
        StartError::Config(Error::NotConfigured("SWL_API_URL")).to_string(),
        "not configured: SWL_API_URL is not set"
    );
    assert!(log.lines().is_empty());
}

#[test]
fn the_plain_http_warning_goes_to_the_log_once() {
    let log = Arc::new(Log::default());
    let w = Worker::start(
        Config::new(
            Some("http://192.0.2.1:7100"),
            true,
            Some(std::path::Path::new("/nonexistent/token")),
        ),
        fast(),
        log.sink(),
        cell(),
    )
    .unwrap();
    assert_eq!(w.status().state, State::Idle);
    let lines = log.0.lock().unwrap().clone();
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert_eq!(lines[0].0, LogLevel::Warning);
    assert!(
        lines[0]
            .1
            .starts_with("plain http to the rest-api is allowed")
    );
    assert!(w.stop());
}
