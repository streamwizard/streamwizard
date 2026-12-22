// SPDX-License-Identifier: MIT
use super::*;

// ---- stop -----------------------------------------------------------------

#[test]
fn stop_ends_the_newest_session_only() {
    let m = Mock::start(vec![created(0x101), created(0x102), status(204)]);
    let r = rig(&m);
    request_when_allowed(&r.w);
    m.request();
    let (_a, rep_a) = take(&r.w);
    rep_a.connected();
    rep_a.not_connected();
    request_when_allowed(&r.w);
    m.request();
    let (_b, rep_b) = take(&r.w);
    rep_b.stopped();
    let t = Instant::now();
    assert!(r.w.stop());
    assert!(t.elapsed() < 1000 * MS);
    let end = m.request();
    assert_eq!(
        (end.method.as_str(), end.target.as_str()),
        ("POST", "/api/obs-plugin/sessions/0000000000000102/end")
    );
    assert!(m.no_more_requests(), "the replaced session is not ended");
    assert_eq!(
        r.log
            .count("plugin session ended: session 0000000000000102"),
        1
    );
    // A report after the stop goes nowhere.
    rep_b.connected();
}

#[test]
fn stop_ends_a_ready_session_nobody_took() {
    let m = Mock::start(vec![created(0x111), status(404)]);
    let r = rig(&m);
    assert_eq!(r.w.request(), State::Fetching);
    m.request();
    wait_state(&r.w, State::Ready);
    assert!(r.w.stop());
    assert_eq!(
        m.request().target,
        "/api/obs-plugin/sessions/0000000000000111/end"
    );
    assert_eq!(
        r.log
            .count("plugin session was already over at the end: session 0000000000000111 (404)"),
        1
    );
}

#[test]
fn stop_with_nothing_to_end_sends_nothing() {
    let m = Mock::start(vec![]);
    let r = rig(&m);
    let t = Instant::now();
    assert!(r.w.stop());
    assert!(t.elapsed() < 200 * MS);
    assert!(m.no_more_requests());
}

#[test]
fn stop_is_bounded_when_the_end_call_hangs() {
    // The real end timeouts (1 s) and stop bound (1.5 s).
    let m = Mock::start(vec![created(0x121), Reply::Hang]);
    let mut t = fast();
    t.end_connect_timeout = plugin_auth::END_CONNECT_TIMEOUT;
    t.end_total_timeout = plugin_auth::END_TOTAL_TIMEOUT;
    t.stop_wait = plugin_auth::STOP_WAIT;
    let r = rig_with(&m.url(), t);
    assert_eq!(r.w.request(), State::Fetching);
    m.request();
    let (_s, _rep) = take(&r.w);
    let started = Instant::now();
    let ended = r.w.stop();
    let took = started.elapsed();
    assert!(took < 1600 * MS, "stop took {took:?}");
    assert!(ended, "the 1 s end timeout lets the thread end in time");
    assert_eq!(
        m.request().target,
        "/api/obs-plugin/sessions/0000000000000121/end"
    );
    r.log
        .wait_count("plugin session not ended: session 0000000000000121", 1);
}

#[test]
fn stop_is_bounded_when_a_create_hangs() {
    let m = Mock::start(vec![Reply::Hang]);
    let mut t = fast();
    t.stop_wait = plugin_auth::STOP_WAIT;
    let r = rig_with(&m.url(), t);
    assert_eq!(r.w.request(), State::Fetching);
    m.request();
    let started = Instant::now();
    assert!(!r.w.stop(), "left behind in the hanging call");
    let took = started.elapsed();
    assert!(took >= 1400 * MS && took < 1700 * MS, "stop took {took:?}");
    assert_eq!(r.log.count("plugin session worker did not stop in time"), 1);
}

#[test]
fn a_worker_left_behind_never_writes_the_status_again() {
    let m = Mock::start(vec![Reply::After(
        Duration::from_millis(600),
        json(201, &session_json(0x131, 86_400)),
    )]);
    let c = cell();
    let mut t = fast();
    t.stop_wait = 100 * MS;
    let tokens = Tokens::new(TOKEN);
    let log = Arc::new(Log::default());
    let w = Worker::with_token_source(
        Config::new(Some(&m.url()), false, None),
        tokens,
        t,
        log.sink(),
        c,
    )
    .unwrap();
    assert_eq!(w.request(), State::Fetching);
    m.request();
    assert!(!w.stop());
    c.set_not_configured();
    // The create answers later; the old worker must not show it.
    wait_for("the late answer", || {
        log.count("plugin session received: session 0000000000000131") == 1
    });
    assert_eq!(c.load().state, State::NotConfigured);
}

#[test]
fn status_never_blocks_while_a_request_hangs() {
    let m = Mock::start(vec![Reply::Hang]);
    let r = rig(&m);
    assert_eq!(r.w.request(), State::Fetching);
    m.request();
    let mut worst = Duration::ZERO;
    for _ in 0..100_000 {
        let t = Instant::now();
        let st = r.w.status();
        let rq = r.w.request();
        worst = worst.max(t.elapsed());
        assert_eq!((st.state, rq), (State::Fetching, State::Fetching));
    }
    // The HTTP call hangs for 5 s; neither waits for it.
    assert!(worst < 500 * MS, "status/request took up to {worst:?}");
}
