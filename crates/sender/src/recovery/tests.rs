use super::*;

const S: u64 = 1_000_000;

fn rec(now: u64) -> Recovery {
    // Network usable long before.
    Recovery::new(RecoveryConfig::default(), now, Some(0))
}

#[test]
fn connected_never_requests() {
    let mut r = rec(100 * S);
    r.on_state(State::Connected, 100 * S);
    assert!(!r.should_request(1000 * S));
    assert_eq!(r.next_check_us(), None);
}

#[test]
fn disconnected_after_a_connected_session_waits_ten_seconds_of_silence() {
    // The last answer at 100 s: connected until the 3 s idle timeout.
    let mut r = rec(100 * S);
    r.on_state(State::Connected, 103 * S);
    r.on_state(State::Disconnected, 103 * S);
    assert!(!r.should_request(103 * S));
    assert!(!r.should_request(109 * S + 500_000));
    assert_eq!(r.next_check_us(), Some(110 * S));
    assert!(r.should_request(110 * S));
    r.request_started();
    assert!(!r.should_request(110 * S), "one request in flight");
    assert!(r.in_flight());
    assert_eq!(r.next_check_us(), None);
}

#[test]
fn connecting_waits_three_seconds() {
    let r = rec(100 * S);
    assert!(!r.should_request(102 * S));
    assert!(!r.should_request(103 * S - 1));
    assert!(r.should_request(103 * S));
    assert_eq!(r.next_check_us(), Some(103 * S));
}

#[test]
fn network_outage_never_switches_when_the_old_session_answers() {
    let mut r = rec(0);
    r.on_state(State::Connected, 0);
    // 10 s outage: the sender goes disconnected after 3 s.
    r.on_network(false, 50 * S);
    r.on_state(State::Disconnected, 0);
    for t in 50..60 {
        assert!(!r.should_request(t * S), "no network at {t} s");
    }
    assert_eq!(r.next_check_us(), None, "waits for the network");
    // Back at 60 s; the old session answers within one hello (1 s).
    r.on_network(true, 60 * S);
    assert_eq!(r.next_check_us(), Some(63 * S));
    assert!(!r.should_request(61 * S));
    r.on_state(State::Connected, 0);
    assert!(!r.should_request(70 * S));
    assert_eq!(r.requests(), 0);
}

#[test]
fn network_must_be_stable_without_a_break() {
    let mut r = rec(0);
    r.on_state(State::Disconnected, 0);
    r.on_network(false, 10 * S);
    r.on_network(true, 11 * S);
    r.on_network(true, 12 * S); // repeated: no reset
    r.on_network(false, 13 * S);
    r.on_network(true, 13 * S + 500_000);
    assert!(!r.should_request(16 * S));
    assert!(r.should_request(16 * S + 500_000));
    // Never usable: no request.
    let mut r = Recovery::new(RecoveryConfig::default(), 0, None);
    r.on_state(State::Disconnected, 0);
    assert!(!r.should_request(1000 * S));
}

#[test]
fn backoff_doubles_up_to_thirty_seconds_and_resets_on_an_answer() {
    let mut r = rec(0);
    r.on_state(State::Disconnected, 0);
    let mut t = 10 * S;
    let mut waits = Vec::new();
    for _ in 0..7 {
        // Find the first moment a request is allowed.
        while !r.should_request(t) {
            t += 100_000;
        }
        r.request_started();
        r.request_failed(t, None);
        let start = t;
        t += 100_000;
        while !r.should_request(t) {
            t += 100_000;
        }
        waits.push((t - start) / S);
    }
    assert_eq!(waits, [3, 6, 12, 24, 30, 30, 30]);

    r.on_state(State::Connected, t);
    assert_eq!(r.attempts(), 0);
    r.on_state(State::Disconnected, t);
    assert!(!r.should_request(t), "stall grace after an answer");
    assert!(r.should_request(t + 7 * S), "an answer resets the backoff");
}

#[test]
fn a_new_session_without_an_answer_backs_off_too() {
    let mut r = rec(0);
    r.on_state(State::Disconnected, 0);
    assert!(r.should_request(10 * S));
    r.request_started();
    r.session_started(10 * S + 50_000);
    // Connecting: 3 s without an answer, and the backoff (3 s).
    assert!(!r.should_request(13 * S));
    assert!(r.should_request(13 * S + 50_000));
    r.request_started();
    r.session_started(13 * S + 100_000);
    // Second attempt: 6 s backoff, more than the 3 s no-answer time.
    assert!(!r.should_request(19 * S));
    assert!(r.should_request(19 * S + 100_000));
    // The new session answers: done.
    r.on_state(State::Connected, 0);
    assert!(!r.should_request(100 * S));
    assert_eq!(r.requests(), 2);
}

#[test]
fn commits_to_a_request_even_if_the_old_session_answers() {
    let mut r = rec(0);
    r.on_state(State::Disconnected, 0);
    r.request_started();
    r.on_state(State::Connected, 0);
    assert!(r.in_flight(), "the caller still switches");
    r.session_started(5 * S);
    assert!(!r.should_request(7 * S));
    assert!(r.should_request(8 * S));
}

#[test]
fn retry_after_is_waited_out_and_not_signed_in_pauses() {
    let mut r = rec(0);
    r.on_state(State::Disconnected, 0);
    r.request_started();
    r.request_failed(10 * S, Some(Duration::from_secs(20)));
    assert!(!r.should_request(29 * S));
    assert!(r.should_request(30 * S));
    // A shorter Retry-After than the backoff: the backoff wins.
    r.request_started();
    r.request_failed(30 * S, Some(Duration::from_secs(1)));
    assert!(!r.should_request(35 * S));
    assert!(r.should_request(36 * S));
    r.request_started();
    r.pause();
    assert!(r.paused());
    assert!(!r.should_request(1000 * S));
    assert_eq!(r.next_check_us(), None);
    r.resume();
    assert!(r.should_request(1000 * S));
}

#[test]
fn failed_sender_needs_a_new_session_stopped_does_not() {
    let mut r = rec(0);
    r.on_state(State::Failed, 0);
    assert!(r.should_request(10 * S));
    r.on_state(State::Stopped, 0);
    assert!(!r.should_request(10 * S));
}

#[test]
fn a_session_that_never_connected_or_failed_keeps_the_short_times() {
    // Never connected: 3 s after the sender started.
    let r = rec(100 * S);
    assert!(!r.should_request(103 * S - 1));
    assert!(r.should_request(103 * S));
    // Never connected, disconnected: at once.
    let mut r = rec(100 * S);
    r.on_state(State::Disconnected, 100 * S);
    assert!(r.should_request(100 * S));
    // Failed after an answer: at once.
    let mut r = rec(100 * S);
    r.on_state(State::Connected, 100 * S);
    r.on_state(State::Failed, 100 * S + 1);
    assert!(r.should_request(100 * S + 1));
}

#[test]
fn a_new_session_needs_its_own_answer_for_the_grace() {
    let mut r = rec(0);
    r.on_state(State::Connected, 0);
    r.on_state(State::Disconnected, 20 * S);
    assert!(r.should_request(20 * S));
    r.request_started();
    // The old sender answers once more while the request runs.
    r.on_state(State::Connected, 20 * S + 900_000);
    r.session_started(21 * S);
    // The old session's answer does not count for the new one: lost at
    // once after the 3 s backoff, not 7 s after 20.9 s.
    r.on_state(State::Disconnected, 24 * S + 500_000);
    assert!(r.should_request(25 * S));
}

#[test]
fn network_return_clears_the_wait_but_keeps_the_count() {
    let mut r = rec(0);
    r.on_state(State::Disconnected, 0);
    for _ in 0..4 {
        r.request_started();
        r.request_failed(10 * S, None);
    }
    assert_eq!(r.attempts(), 4);
    assert!(!r.should_request(15 * S), "24 s wait");
    r.on_network(false, 15 * S);
    r.on_network(true, 16 * S);
    assert!(
        !r.should_request(18 * S + 900_000),
        "network not stable yet"
    );
    assert!(r.should_request(19 * S), "wait cleared, not 34 s");
    // Still usable: a repeated report changes nothing.
    r.request_started();
    r.request_failed(19 * S, None);
    r.on_network(true, 20 * S);
    assert_eq!(r.attempts(), 5);
    assert!(!r.should_request(48 * S + 900_000), "fifth attempt: 30 s");
    assert!(r.should_request(49 * S));
}

#[test]
fn retry_after_survives_a_network_return() {
    let mut r = rec(0);
    r.on_state(State::Disconnected, 0);
    r.request_started();
    r.request_failed(10 * S, Some(Duration::from_secs(60)));
    r.on_network(false, 12 * S);
    r.on_network(true, 13 * S);
    assert!(!r.should_request(69 * S + 900_000));
    assert_eq!(r.next_check_us(), Some(70 * S));
    assert!(r.should_request(70 * S));
}

#[test]
fn a_flapping_network_clears_the_wait_once() {
    let config = RecoveryConfig {
        backoff_initial: Duration::from_secs(20),
        backoff_max: Duration::from_secs(60),
        ..RecoveryConfig::default()
    };
    let mut r = Recovery::new(config, 0, Some(0));
    r.on_state(State::Disconnected, 0);
    r.request_started();
    r.request_failed(10 * S, None); // wait until 30 s
    let flaps = [12, 16, 20, 24, 28];
    let mut requests = Vec::new();
    let mut t = 10 * S;
    while t < 100 * S {
        t += 100_000;
        if flaps.iter().any(|&f| t == f * S) {
            r.on_network(false, t - 500_000);
            r.on_network(true, t);
        }
        if r.should_request(t) {
            requests.push(t / 100_000);
            r.request_started();
            r.request_failed(t, None); // the ingest is still down
        }
    }
    // One early request 3 s after the first return; then the 40 s backoff.
    assert_eq!(requests, [150, 550]);
}

#[test]
fn an_answer_during_a_request_keeps_the_backoff() {
    let mut r = rec(0);
    r.on_state(State::Disconnected, 0);
    assert!(r.should_request(10 * S));
    r.request_started();
    r.on_state(State::Connected, 10 * S + 500_000); // the old sender
    r.request_unknown(11 * S);
    assert!(!r.should_request(11 * S));
    assert!(!r.should_request(13 * S + 900_000), "3 s backoff");
    assert!(r.should_request(14 * S));
}

#[test]
fn unknown_outcome_stays_committed_when_the_old_sender_answers() {
    let mut r = rec(0);
    r.on_state(State::Failed, 10 * S);
    r.request_started();
    r.request_unknown(20 * S);
    assert!(r.committed());
    // The old sender answers again (its session is probably revoked).
    r.on_state(State::Connected, 21 * S);
    assert_eq!(r.attempts(), 1, "no reset while committed");
    assert!(!r.should_request(22 * S), "backoff");
    assert_eq!(r.next_check_us(), Some(23 * S));
    assert!(r.should_request(23 * S), "requests even though connected");
    r.request_started();
    r.session_started(24 * S);
    assert!(!r.committed(), "a new session clears it");
    r.on_state(State::Connected, 25 * S);
    assert!(!r.should_request(100 * S));
}

#[test]
fn definite_failure_then_connect_ends_recovery() {
    let mut r = rec(0);
    r.on_state(State::Failed, 10 * S);
    r.request_started();
    r.request_failed(20 * S, None);
    assert!(!r.committed());
    r.on_state(State::Connected, 21 * S);
    assert_eq!(r.attempts(), 0);
    assert!(!r.should_request(100 * S));
}

/// Field test (SWIRL-496): cellular stalls of 5–30 s with Android's network
/// unchanged and usable. Reports every 0.5 s like the driver loop; the
/// sender says disconnected 3 s after the stall starts.
#[test]
fn walk_cellular_stalls_keep_the_session_for_ten_seconds_of_silence() {
    let mut r = rec(0);
    let mut t = 0;
    let mut tick = |r: &mut Recovery, until: u64, state: State| {
        while t < until {
            r.on_state(state, t);
            assert!(!r.should_request(t), "request at {} ms", t / 1_000);
            t += 500_000;
        }
    };
    // A 5 s stall from 60 s: disconnected 63–65 s, no switch.
    tick(&mut r, 63 * S, State::Connected);
    tick(&mut r, 65 * S, State::Disconnected);
    // The long stall from 80 s (about 30 s): the last
    // connected report is at 82.5 s, disconnected from 83 s.
    // Request 7 s after that report: 9.5 s after the stall start here,
    // one 0.5 s report interval short of 10 s.
    tick(&mut r, 83 * S, State::Connected);
    tick(&mut r, 89 * S + 500_000, State::Disconnected);
    r.on_state(State::Disconnected, 89 * S + 500_000);
    assert!(
        r.should_request(89 * S + 500_000),
        "7 s after the last connected report"
    );
}

#[test]
fn live_elsewhere_ends_recovery() {
    let mut r = rec(0);
    r.on_state(State::Failed, 10 * S);
    r.request_started();
    // The first answer got lost: committed, so a request would go out even
    // with a connected sender.
    r.request_unknown(11 * S);
    r.request_started();
    r.live_elsewhere();
    assert!(r.is_live_elsewhere());
    assert!(!r.in_flight());
    assert!(!r.committed());
    for state in [State::Failed, State::Connected, State::Disconnected] {
        r.on_state(state, 20 * S);
        assert!(!r.should_request(1000 * S), "{state:?}");
        assert_eq!(r.next_check_us(), None, "{state:?}");
    }
    // Not the network coming back either.
    r.on_network(false, 1000 * S);
    r.on_network(true, 1001 * S);
    assert!(!r.should_request(2000 * S));
}
