use super::*;

const S: u64 = 1_000_000;
const DAY: Duration = Duration::from_secs(86_400);

fn secs(s: u64) -> Duration {
    Duration::from_secs(s)
}

/// A connected session answered at `t` with `expires_in`.
fn renewal(t: u64, expires_in: Duration) -> Renewal {
    let mut r = Renewal::new(RenewalConfig::default());
    r.session_started(t, expires_in);
    r.on_state(State::Connected);
    r
}

/// The first moment from `from` (stepping 100 ms) a request is allowed.
fn first_allowed(r: &Renewal, from: u64, limit: u64) -> Option<u64> {
    let mut t = from;
    while t <= limit {
        if r.should_request(t) {
            return Some(t);
        }
        t += 100_000;
    }
    None
}

#[test]
fn nothing_before_an_answer() {
    let mut r = Renewal::new(RenewalConfig::default());
    r.on_state(State::Connected);
    assert!(!r.should_request(1000 * S));
    assert_eq!(r.next_check_us(), None);
    assert_eq!(r.due_us(), None);
}

#[test]
fn a_day_long_session_renews_an_hour_before_the_end() {
    let t = 100 * S;
    let r = renewal(t, DAY);
    let due = t + 23 * 3600 * S;
    assert_eq!(r.due_us(), Some(due));
    assert_eq!(r.next_check_us(), Some(due));
    assert_eq!(r.expires_us(), t + 86_400 * S);
    assert!(!r.should_request(due - 1));
    assert!(r.should_request(due));
}

#[test]
fn a_twenty_second_session_renews_at_half_its_lifetime() {
    let r = renewal(5 * S, secs(20));
    assert_eq!(r.next_check_us(), Some(15 * S));
    assert!(!r.should_request(15 * S - 1));
    assert!(r.should_request(15 * S));
    // Odd microseconds: lead is half, rounded down.
    let r = renewal(0, Duration::from_micros(3));
    assert_eq!(r.due_us(), Some(2));
}

#[test]
fn success_reschedules_from_the_new_answer() {
    let mut r = renewal(0, secs(20));
    assert!(r.should_request(10 * S));
    let ticket = r.request_started();
    assert!(r.in_flight());
    assert!(!r.should_request(10 * S), "one request in flight");
    assert_eq!(r.next_check_us(), None);
    assert!(r.renewed(ticket, 10 * S + 50_000, secs(20)));
    assert!(!r.in_flight());
    assert_eq!(r.expires_us(), 30 * S + 50_000);
    assert_eq!(r.next_check_us(), Some(20 * S + 50_000));
    assert!(!r.should_request(20 * S));
    assert!(r.should_request(20 * S + 50_000));
    assert_eq!((r.requests(), r.renewals(), r.renew_failures()), (1, 1, 0));
}

#[test]
fn waits_while_not_connected_and_renews_once_connected() {
    let mut r = renewal(0, secs(20));
    r.on_state(State::Disconnected);
    for t in 10..15 {
        assert!(!r.should_request(t * S), "not connected at {t} s");
    }
    // The timer still says it is due: the caller checks on state changes.
    assert_eq!(r.next_check_us(), Some(10 * S));
    r.on_state(State::Connecting);
    assert!(!r.should_request(15 * S));
    r.on_state(State::Connected);
    assert!(r.should_request(15 * S));
}

#[test]
fn never_requests_at_or_after_the_expiry() {
    let mut r = renewal(0, secs(20));
    r.on_state(State::Disconnected);
    r.on_state(State::Connected);
    assert!(r.should_request(20 * S - 1));
    assert!(!r.should_request(20 * S));
    assert!(!r.should_request(100 * S));
    // A backoff that runs past the expiry: nothing more.
    let mut r = renewal(0, secs(20));
    let t = r.request_started();
    r.request_failed(t, 18 * S, None);
    assert_eq!(r.next_check_us(), None, "18 + 5 s is past the expiry");
    assert!(!r.should_request(19 * S));
    assert!(!r.should_request(23 * S));
}

#[test]
fn backoff_is_5_10_20_40_then_60_seconds_and_resets_on_success() {
    let mut r = renewal(0, DAY);
    let due = 23 * 3600 * S;
    let mut t = due;
    let mut waits = Vec::new();
    for _ in 0..7 {
        let at = first_allowed(&r, t, t + 120 * S).expect("allowed again");
        let ticket = r.request_started();
        r.request_failed(ticket, at, None);
        let next = first_allowed(&r, at, at + 120 * S).expect("allowed again");
        waits.push((next - at) / S);
        t = next;
    }
    assert_eq!(waits, [5, 10, 20, 40, 60, 60, 60]);
    assert_eq!(r.renew_failures(), 7);
    let ticket = r.request_started();
    assert!(r.renewed(ticket, t, DAY));
    // The next failure starts at 5 s again.
    let due = r.due_us().unwrap();
    let ticket = r.request_started();
    r.request_failed(ticket, due, None);
    assert_eq!(r.next_check_us(), Some(due + 5 * S));
}

#[test]
fn retry_after_is_waited_out_when_longer() {
    let mut r = renewal(0, DAY);
    let due = r.due_us().unwrap();
    let ticket = r.request_started();
    r.request_failed(ticket, due, Some(secs(30)));
    assert_eq!(r.next_check_us(), Some(due + 30 * S));
    assert!(!r.should_request(due + 30 * S - 1));
    assert!(r.should_request(due + 30 * S));
    // Shorter than the backoff (10 s for the second failure): backoff.
    let ticket = r.request_started();
    r.request_failed(ticket, due + 30 * S, Some(secs(1)));
    assert_eq!(r.next_check_us(), Some(due + 40 * S));
}

#[test]
fn not_found_stops_renewing_this_session() {
    let mut r = renewal(0, secs(20));
    let ticket = r.request_started();
    assert!(r.gone(ticket));
    assert!(r.is_gone());
    assert_eq!(r.next_check_us(), None);
    for t in 10..20 {
        assert!(!r.should_request(t * S));
    }
    assert_eq!(r.renew_failures(), 1);
    // A new session renews again.
    r.session_started(30 * S, secs(20));
    r.on_state(State::Connected);
    assert!(!r.is_gone());
    assert!(r.should_request(40 * S));
}

#[test]
fn not_signed_in_pauses_and_counts_toward_the_backoff() {
    let mut r = renewal(0, DAY);
    let due = r.due_us().unwrap();
    let ticket = r.request_started();
    assert!(r.not_signed_in(ticket, due));
    assert!(r.paused());
    assert_eq!(r.next_check_us(), None);
    assert!(!r.should_request(due + 3600 * S));
    assert_eq!(r.renew_failures(), 1);
    // The token was refreshed right away: the backoff still applies.
    r.resume();
    assert!(!r.paused());
    assert_eq!(r.next_check_us(), Some(due + 5 * S));
    assert!(!r.should_request(due + S));
    assert!(r.should_request(due + 5 * S));
    // A second 401 doubles it.
    let ticket = r.request_started();
    r.not_signed_in(ticket, due + 5 * S);
    r.resume();
    assert_eq!(r.next_check_us(), Some(due + 15 * S));
}

#[test]
fn session_started_resets_schedule_backoff_and_pause() {
    let mut r = renewal(0, DAY);
    let due = r.due_us().unwrap();
    for n in 0..3 {
        let ticket = r.request_started();
        r.request_failed(ticket, due + n * 100 * S, None);
    }
    let ticket = r.request_started();
    r.not_signed_in(ticket, due + 400 * S);
    assert!(r.paused());
    // Recovery switched to a new session with a 20 s lifetime.
    let t = due + 500 * S;
    r.session_started(t, secs(20));
    assert!(!r.paused());
    assert_eq!(r.expires_us(), t + 20 * S);
    assert!(
        !r.should_request(t + 10 * S),
        "new sender not connected yet"
    );
    r.on_state(State::Connected);
    assert_eq!(r.next_check_us(), Some(t + 10 * S), "no backoff left");
    assert!(r.should_request(t + 10 * S));
    assert_eq!(r.renew_failures(), 4, "counters are kept");
}

#[test]
fn a_stale_outcome_after_a_reset_is_ignored() {
    let mut r = renewal(0, secs(20));
    let old = r.request_started();
    // Recovery switches while the renewal of the old session runs.
    r.session_started(12 * S, secs(20));
    r.on_state(State::Connected);
    assert!(!r.in_flight());
    // Its answer arrives later: ignored, whatever it says.
    assert!(!r.renewed(old, 13 * S, DAY));
    assert!(!r.request_failed(old, 13 * S, Some(secs(600))));
    assert!(!r.gone(old));
    assert!(!r.not_signed_in(old, 13 * S));
    assert_eq!(r.expires_us(), 32 * S);
    assert_eq!(r.next_check_us(), Some(22 * S));
    assert!(!r.paused());
    assert!(!r.is_gone());
    assert_eq!((r.renewals(), r.renew_failures()), (0, 0));
    // The new session's own request works as usual.
    assert!(r.should_request(22 * S));
    let ticket = r.request_started();
    assert_ne!(ticket, old);
    assert!(r.renewed(ticket, 22 * S, secs(20)));
    // An outcome reported twice applies once.
    assert!(!r.renewed(ticket, 22 * S, secs(20)));
    assert_eq!(r.renewals(), 1);
    assert_eq!(r.requests(), 2);
}
