// SPDX-License-Identifier: MIT
use super::*;

// ---- failures and their not-before times ---------------------------------

/// The state after one failing request, and the request count.
fn fail_once(reply: Reply) -> (Status, Arc<Tokens>, Arc<Log>) {
    let m = Mock::start(vec![reply]);
    let r = rig_with(&m.url(), Timing::default());
    let started = Instant::now();
    assert_eq!(r.w.request(), State::Fetching);
    m.request();
    let mut st = r.w.status();
    wait_for("the failure", || {
        st = r.w.status();
        st.state != State::Fetching
    });
    // Nothing goes out before the not-before time.
    assert!(!st.retry_in.is_zero());
    assert_eq!(r.w.request(), st.state, "a no-op while waiting");
    assert!(m.no_more_requests());
    st.retry_in += started.elapsed(); // as seen right at the answer, at most
    r.log.assert_clean();
    (st, r.tokens, r.log)
}

fn assert_wait(st: &Status, want: Duration) {
    assert!(
        st.retry_in >= want.saturating_sub(Duration::from_millis(50))
            && st.retry_in <= want + Duration::from_millis(500),
        "retry_in {:?}, want about {want:?}",
        st.retry_in
    );
}

#[test]
fn each_failure_kind_has_its_not_before_time() {
    let s = Duration::from_secs;
    let (st, _, log) = fail_once(status(503));
    assert_eq!(
        (st.state, st.failure, st.http_status),
        (State::Error, Failure::Status, 503)
    );
    assert_wait(&st, s(2));
    assert_eq!(
        log.count("plugin session request failed: unexpected status 503; next try in 2.0 s"),
        1
    );

    let (st, _, _) = fail_once(Reply::Bytes(json(201, "{\"session_id\":1}")));
    assert_eq!(
        (st.state, st.failure, st.http_status),
        (State::Error, Failure::BadAnswer, 0)
    );
    assert_wait(&st, s(2));

    let (st, _, log) = fail_once(Reply::Bytes(response(429, &[("Retry-After", "7")], b"")));
    assert_eq!(
        (st.state, st.failure, st.http_status),
        (State::Error, Failure::RateLimited, 429)
    );
    assert_wait(&st, s(7));
    assert_eq!(
        log.count("plugin session request failed: rate limited (429)"),
        1
    );

    let (st, _, _) = fail_once(status(429));
    assert_eq!(st.failure, Failure::RateLimited);
    assert_wait(&st, s(10));

    let (st, tokens, log) = fail_once(status(403));
    assert_eq!(
        (st.state, st.failure, st.http_status),
        (State::Forbidden, Failure::Forbidden, 403)
    );
    assert_wait(&st, s(60));
    assert_eq!(tokens.forgot.load(Ordering::SeqCst), 0, "the token is kept");
    assert_eq!(
        log.count("plugin session refused: the account has no access (403)"),
        1
    );

    let (st, tokens, log) = fail_once(status(401));
    assert_eq!(
        (st.state, st.failure, st.http_status),
        (State::Unauthorized, Failure::Unauthorized, 401)
    );
    assert_wait(&st, s(10));
    assert_eq!(tokens.forgot.load(Ordering::SeqCst), 1);
    assert_eq!(log.count("plugin token refused (401)"), 1);

    // SWIRL-149: below the rest-api's minimum. The OBS log says to update;
    // the token is kept and the next try waits as long as after a 403.
    let (st, tokens, log) = fail_once(status(426));
    assert_eq!(
        (st.state, st.failure, st.http_status),
        (State::Error, Failure::Status, 426)
    );
    assert_wait(&st, s(60));
    assert_eq!(tokens.forgot.load(Ordering::SeqCst), 0, "the token is kept");
    assert_eq!(
        log.count(
            "plugin session request failed: this plugin version is no longer supported (426); \
             please update the plugin (a new cloud OBS image); next try in 60.0 s"
        ),
        1
    );
}

#[test]
fn transport_errors_back_off_doubling_and_reset_on_success() {
    // A port that closes every connection: transport errors. Then a
    // server that answers.
    let dead = Mock::dead();
    let r = rig_with(&dead.url(), fast());
    let mut waits = Vec::new();
    for _ in 0..6 {
        waits.push(error_wait(&r.w, Failure::Transport));
    }
    // 20, 40, 80, 160, 300, 300 ms.
    for ((left, since_ask), want) in waits.iter().zip([20u64, 40, 80, 160, 300, 300]) {
        let want = Duration::from_millis(want);
        assert!(*left <= want && *left + *since_ask >= want, "{waits:?}");
    }
    r.log.assert_clean();

    // A success resets the error wait.
    let m = Mock::start(vec![status(503), status(503), created(0xb1), status(503)]);
    let r = rig(&m);
    let first = error_wait(&r.w, Failure::Status);
    let second = error_wait(&r.w, Failure::Status);
    assert!(
        first.0 <= 20 * MS && second.0 > 20 * MS,
        "{first:?} {second:?}"
    );
    request_when_allowed(&r.w);
    let (_s, rep) = take(&r.w);
    // A healthy client ends the churn guard, so the next request goes now.
    rep.connected();
    let after = error_wait(&r.w, Failure::Status);
    assert!(after.0 <= 20 * MS, "back to the first wait: {after:?}");
}

/// Sends a request once allowed and waits for its error: the time left
/// then, and the time since the request (the wait is between the two).
fn error_wait(w: &Worker, want: Failure) -> (Duration, Duration) {
    request_when_allowed(w);
    let asked = Instant::now();
    let mut st = w.status();
    wait_for("an error", || {
        st = w.status();
        st.state == State::Error
    });
    assert_eq!(st.failure, want);
    (st.retry_in, asked.elapsed())
}

#[test]
fn token_errors_are_failures_without_http() {
    struct Missing;
    impl TokenSource for Missing {
        fn load(&self) -> Result<Token, TokenError> {
            Err(TokenError::MissingFile)
        }
    }
    let m = Mock::start(vec![]);
    let log = Arc::new(Log::default());
    let w = Worker::with_token_source(
        Config::new(Some(&m.url()), false, None),
        Arc::new(Missing),
        fast(),
        log.sink(),
        cell(),
    )
    .unwrap();
    assert_eq!(w.request(), State::Fetching);
    let st = wait_state(&w, State::Error);
    assert_eq!((st.failure, st.http_status), (Failure::Token, 0));
    assert!(m.no_more_requests());
    assert_eq!(
        log.count(
            "plugin session request failed: the plugin token file does not exist; next try in"
        ),
        1
    );
}
