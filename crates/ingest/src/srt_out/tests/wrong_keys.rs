//! The per-source budget of wrong output keys in the handshake (SWIRL-503).

use super::super::key_budget::REFUSED_LIMIT;
use super::*;

/// A burst of wrong keys is answered "not found"; one more, and then even
/// the right key, are rejected as overload before any route lookup.
#[test]
fn a_source_with_too_many_wrong_keys_is_rejected_before_the_lookup() {
    let _timing = timing();
    let out = output();
    let (_reg, _rx) = out.register(sid(503), &keys(&[K]));
    // Tokens refill while the handshakes run: count until the first 1402.
    let start = Instant::now();
    let mut not_found = 0u32;
    loop {
        let e = connect(&out, &format!("wrong-{not_found}")).unwrap_err();
        match e.reject_reason() {
            Some(1404) => not_found += 1,
            Some(1402) => break,
            other => panic!("wrong key {not_found}: {other:?} {e}"),
        }
        assert!(not_found < 10 * REFUSED_LIMIT.burst, "never over budget");
    }
    let refill = start.elapsed().as_secs_f64() * REFUSED_LIMIT.per_second;
    assert!(
        f64::from(not_found) >= f64::from(REFUSED_LIMIT.burst)
            && f64::from(not_found) <= f64::from(REFUSED_LIMIT.burst) + refill + 1.0,
        "{not_found} not found in {:?}",
        start.elapsed()
    );
    // Right after: the right key is rejected too (one token takes 200 ms).
    let at = Instant::now();
    let r = connect(&out, K);
    if at.elapsed() < Duration::from_millis(100) {
        let e = r.expect_err("no lookup while over budget");
        assert_eq!(e.reject_reason(), Some(1402), "{e}");
    }
}

/// Two OBS containers behind one address: one keeps asking for a key
/// without a live session, the other gets in at once (SW-806).
#[test]
fn a_dead_key_does_not_hold_up_another_caller_of_the_address() {
    let _timing = timing();
    let out = output();
    let (_reg, _rx) = out.register(sid(806), &keys(&[K]));
    for i in 0..2 * REFUSED_LIMIT.burst {
        let e = connect(&out, "dead").unwrap_err();
        assert_eq!(e.reject_reason(), Some(1404), "try {i}: {e}");
    }
    connect(&out, K).expect("the other caller is not held up");
}

/// A key that got in before is let in while new keys from its address are
/// turned away.
#[test]
fn a_key_used_before_gets_in_while_its_address_is_over_budget() {
    let _timing = timing();
    let out = output();
    let (_reg, _rx) = out.register(sid(807), &keys(&[K]));
    drop(connect(&out, K).expect("first call"));
    let mut tried = 0u32;
    while connect(&out, &format!("wrong-{tried}"))
        .unwrap_err()
        .reject_reason()
        != Some(1402)
    {
        tried += 1;
        assert!(tried < 10 * REFUSED_LIMIT.burst, "never over budget");
    }
    connect(&out, K).expect("used before");
}
