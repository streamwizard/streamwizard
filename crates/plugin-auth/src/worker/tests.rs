// SPDX-License-Identifier: MIT
use super::*;

#[test]
fn timing_rules() {
    let t = Timing::default();
    let s = Duration::from_secs;
    // The phone's rule: 1 h before the end of 24 h, half of a short one.
    assert_eq!(t.renew_after(s(86_400)), s(86_400 - 3600));
    assert_eq!(t.renew_after(s(7200)), s(3600));
    assert_eq!(t.renew_after(s(120)), s(60));
    assert_eq!(t.renew_after(s(1)), Duration::from_millis(500));
    // The churn guard: 5, 10, 20, 40, then 60 s.
    let gaps: Vec<u64> = (0..7).map(|k| t.churn_gap(k).as_secs()).collect();
    assert_eq!(gaps, [5, 10, 20, 40, 60, 60, 60]);
    assert_eq!(t.churn_gap(u32::MAX), s(60));
    // Server times scale, capped.
    let fast = Timing {
        server_second: Duration::from_millis(10),
        ..Timing::default()
    };
    assert_eq!(fast.server(s(30)), Duration::from_millis(300));
    assert_eq!(fast.renew_after(fast.server(s(86_400))), s(864 - 36));
    assert_eq!(t.server(Duration::MAX), MAX_WAIT);
}

#[test]
fn status_cell_round_trip() {
    let c = StatusCell::new();
    assert_eq!(c.load().state, State::NotConfigured);
    assert_eq!(c.load().retry_in, Duration::ZERO);
    c.store(
        State::Forbidden,
        Failure::Forbidden,
        403,
        Some(Instant::now() + Duration::from_secs(60)),
    );
    let st = c.load();
    assert_eq!(
        (st.state, st.failure, st.http_status),
        (State::Forbidden, Failure::Forbidden, 403)
    );
    assert!(st.retry_in > Duration::from_secs(59) && st.retry_in <= Duration::from_secs(60));
    c.store(State::Error, Failure::Transport, 0, Some(Instant::now()));
    assert_eq!(c.load().retry_in, Duration::ZERO, "a past time is now");
    c.set_not_configured();
    assert_eq!(c.load().state, State::NotConfigured);
    for v in 0..=7u8 {
        assert_eq!(Failure::from_u8(v) as u8, v);
    }
    for v in 0..=6u8 {
        assert_eq!(State::from_u8(v) as u8, v);
    }
}

struct Fixed(Mutex<&'static str>);
impl TokenSource for Fixed {
    fn load(&self) -> Result<Token, TokenError> {
        Token::parse(*lock(&self.0))
    }
}

#[test]
fn the_guard_refuses_only_the_dead_token() {
    let a = "swlp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let b = "swlp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    let src = Arc::new(Fixed(Mutex::new(a)));
    let g = TokenGuard::new(src.clone());
    assert!(g.check().is_ok());
    g.forget();
    assert_eq!(g.check(), Err(TokenError::Refused));
    assert_eq!(g.load().unwrap_err(), TokenError::Refused);
    *lock(&src.0) = b;
    assert!(g.check().is_ok(), "a new token goes through");
    *lock(&src.0) = a;
    assert_eq!(g.check(), Err(TokenError::Refused), "the dead one never");
    // The fingerprint is not the token.
    let fp = TokenGuard::fingerprint(&Token::parse(a).unwrap());
    assert!(!fp.windows(5).any(|w| w == b"swlp_"));
}
