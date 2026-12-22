// SPDX-License-Identifier: MIT
//! The feed list on the worker thread (SWIRL-229).
use super::*;
use plugin_auth::FeedsState;

fn feeds(body: &str) -> Reply {
    Reply::Bytes(json(200, body))
}

/// Waits until `generation` finished fetches.
fn wait_generation(w: &Worker, n: u32) -> plugin_auth::FeedList {
    wait_for("a feed list", || w.with_feeds(|f| f.generation >= n));
    w.with_feeds(Clone::clone)
}

#[test]
fn a_feed_request_loads_the_list_once_while_fresh() {
    let m = Mock::start(vec![
        feeds(r#"{"feeds":[{"id":"f-1","name":"Cam"}]}"#),
        feeds(r#"{"feeds":[]}"#),
    ]);
    let r = rig(&m);
    assert_eq!(r.w.with_feeds(|f| f.state), FeedsState::None);
    assert!(m.no_more_requests(), "nothing is sent before a request");
    assert_eq!(r.w.request_feeds(Duration::ZERO), FeedsState::Fetching);
    let f = wait_generation(&r.w, 1);
    assert_eq!((f.state, f.http_status), (FeedsState::Ready, 0));
    assert_eq!(f.feeds.len(), 1);
    assert_eq!(
        (f.feeds[0].id.as_str(), f.feeds[0].name.as_str()),
        ("f-1", "Cam")
    );
    assert_eq!(m.request().target, "/api/obs-plugin/feeds");
    // Fresh: no new fetch.
    assert_eq!(
        r.w.request_feeds(Duration::from_secs(60)),
        FeedsState::Ready
    );
    assert!(m.no_request_within(50 * MS));
    // max_age 0 (the Refresh button): fetched again.
    assert_eq!(r.w.request_feeds(Duration::ZERO), FeedsState::Fetching);
    let f = wait_generation(&r.w, 2);
    assert_eq!((f.state, f.feeds.len()), (FeedsState::Ready, 0));
    // The session status is not touched.
    assert_eq!(r.w.status().state, State::Idle);
    assert_eq!(r.log.count("plugin feed list loaded"), 2);
    r.log.assert_clean();
}

#[test]
fn feed_failures_have_their_own_states() {
    let m = Mock::start(vec![
        status(403),
        Reply::Bytes(response(429, &[("Retry-After", "1")], b"")),
        feeds("not json"),
        status(401),
    ]);
    let r = rig(&m);
    r.w.request_feeds(Duration::ZERO);
    let f = wait_generation(&r.w, 1);
    assert_eq!((f.state, f.http_status), (FeedsState::Forbidden, 403));

    r.w.request_feeds(Duration::ZERO);
    let f = wait_generation(&r.w, 2);
    assert_eq!((f.state, f.http_status), (FeedsState::Error, 429));
    m.request();
    m.request();
    // During Retry-After a request is a no-op.
    assert_eq!(r.w.request_feeds(Duration::ZERO), FeedsState::Error);
    assert!(m.no_request_within(100 * MS));
    wait_for("retry-after", || {
        r.w.request_feeds(Duration::ZERO) == FeedsState::Fetching
    });
    let f = wait_generation(&r.w, 3);
    assert_eq!(
        (f.state, f.http_status),
        (FeedsState::Error, 0),
        "bad answer"
    );

    r.w.request_feeds(Duration::ZERO);
    let f = wait_generation(&r.w, 4);
    assert_eq!((f.state, f.http_status), (FeedsState::NotLoggedIn, 401));
    assert_eq!(r.tokens.forgot.load(Ordering::SeqCst), 1);
    m.request();
    m.request();
    // The refused token is not sent again, neither for feeds nor sessions.
    r.w.request_feeds(Duration::ZERO);
    let f = wait_generation(&r.w, 5);
    assert_eq!((f.state, f.http_status), (FeedsState::NotLoggedIn, 0));
    r.w.request();
    wait_state(&r.w, State::Unauthorized);
    assert!(m.no_request_within(50 * MS));
    r.log.assert_clean();
}
