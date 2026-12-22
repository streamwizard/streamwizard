// SPDX-License-Identifier: MIT
use super::*;

// ---- renewal --------------------------------------------------------------

/// Renewal timing: one server second is 20 ms, so `expires_in` 10 is
/// 200 ms and the renewal comes 100 ms after the answer (E - E/2).
fn renew_timing() -> Timing {
    Timing {
        server_second: Duration::from_millis(20),
        ..fast()
    }
}

fn created_short(id: u64, expires_in: u64) -> Reply {
    Reply::Bytes(json(201, &session_json(id, expires_in)))
}

#[test]
fn renewal_comes_on_time_and_the_next_from_the_new_expires_in() {
    let m = Mock::start(vec![
        created_short(0xf1, 10),
        renewed(0xf1, 20),
        renewed(0xf1, 10),
        status(404),
    ]);
    let r = rig_with(&m.url(), renew_timing());
    let asked = Instant::now();
    assert_eq!(r.w.request(), State::Fetching);
    m.request();
    let answered = Instant::now();
    let (_s, rep) = take(&r.w);
    rep.connected();

    let req = m.request();
    let first = Instant::now();
    assert_eq!(
        req.target,
        "/api/obs-plugin/sessions/00000000000000f1/renew"
    );
    assert!(
        first - asked >= 100 * MS,
        "due at E - E/2 = 100 ms, came after {:?}",
        first - asked
    );
    assert!(first - answered < 2000 * MS);
    // The new expires_in 20 (400 ms): the next one 200 ms after.
    m.request();
    let second = Instant::now();
    assert!(second - first >= 200 * MS, "{:?}", second - first);
    // expires_in 10 again: 100 ms after; it answers 404: renewal stops.
    m.request();
    let third = Instant::now();
    assert!(third - second >= 100 * MS, "{:?}", third - second);
    r.log.wait_count(
        "plugin session renewal stopped: session 00000000000000f1 is gone (404)",
        1,
    );
    assert!(m.no_request_within(400 * MS), "no renewal after a 404");
    assert_eq!(
        r.log
            .count("plugin session renewed: session 00000000000000f1, expires in "),
        2
    );
    // The session state itself is untouched by renewals.
    assert_eq!(r.w.status().state, State::Idle);
    r.log.assert_clean();
}

#[test]
fn renewal_waits_while_the_client_is_not_connected() {
    // expires_in 50: 1000 ms, renewal due 500 ms after the answer.
    let m = Mock::start(vec![created_short(0xf2, 50), renewed(0xf2, 50)]);
    let r = rig_with(&m.url(), renew_timing());
    assert_eq!(r.w.request(), State::Fetching);
    m.request();
    let (_s, rep) = take(&r.w);
    // Never connected: no renewal, even well past the due time.
    assert!(m.no_request_within(700 * MS));
    // Connected again: renewed at once.
    let at = Instant::now();
    rep.connected();
    let req = m.request();
    assert!(at.elapsed() < 200 * MS);
    assert_eq!(
        req.target,
        "/api/obs-plugin/sessions/00000000000000f2/renew"
    );
    // A client that was connected and then lost: no renewal either.
    rep.not_connected();
    assert!(m.no_request_within(300 * MS));
}

#[test]
fn a_failed_renewal_is_retried_with_a_growing_wait_never_past_the_expiry() {
    // expires_in 50: 1000 ms, due at 500 ms. 503, retry after 50 ms, 503,
    // retry after 100 ms, 200 with expires_in 10.
    let m = Mock::start(vec![
        created_short(0xf3, 50),
        status(503),
        status(503),
        renewed(0xf3, 10),
    ]);
    let r = rig_with(&m.url(), renew_timing());
    assert_eq!(r.w.request(), State::Fetching);
    m.request();
    let (_s, rep) = take(&r.w);
    rep.connected();
    m.request();
    let a = Instant::now();
    m.request();
    let b = Instant::now();
    assert!(b - a >= 50 * MS, "{:?}", b - a);
    m.request();
    let c = Instant::now();
    assert!(c - b >= 100 * MS, "{:?}", c - b);
    r.log.wait_count("plugin session renewed", 1);
    assert_eq!(
        r.log.count(
            "plugin session renewal failed: session 00000000000000f3: unexpected status 503"
        ),
        2
    );
    drop(r);

    // expires_in 10: 200 ms, due at 100 ms; a retry 150 ms later would be
    // past the expiry: renewal stops after the first failure.
    let m = Mock::start(vec![created_short(0xf4, 10), status(503), status(503)]);
    let mut t = renew_timing();
    t.renew_retry_first = 150 * MS;
    let r = rig_with(&m.url(), t);
    assert_eq!(r.w.request(), State::Fetching);
    m.request();
    let (_s, rep) = take(&r.w);
    rep.connected();
    m.request();
    r.log.wait_count(
        "plugin session renewal stopped: session 00000000000000f4: unexpected status 503; it \
         expires before the next try",
        1,
    );
    assert!(m.no_request_within(400 * MS));
}

#[test]
fn a_renewal_401_makes_the_state_unauthorized() {
    let m = Mock::start(vec![created_short(0xf5, 10), status(401)]);
    let r = rig_with(&m.url(), renew_timing());
    assert_eq!(r.w.request(), State::Fetching);
    m.request();
    let (_s, rep) = take(&r.w);
    rep.connected();
    m.request();
    let st = wait_state(&r.w, State::Unauthorized);
    assert_eq!(st.http_status, 401);
    r.log.wait_count("plugin token refused (401)", 1);
    // The retry has the dead token: no HTTP.
    assert!(m.no_request_within(300 * MS));
}
