//! The per-source budget of wrong output keys in the handshake (SWIRL-503).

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
