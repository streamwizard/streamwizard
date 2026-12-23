use super::*;
use reqwest::StatusCode;

fn pass(s: &str) -> Option<SecretString> {
    Some(SecretString::from(s))
}

fn shown(p: &Option<SecretString>) -> Option<&str> {
    p.as_ref().map(|p| p.expose_secret())
}

#[test]
fn key_id_is_sha256_not_the_key() {
    let id = key_id("live_abc");
    assert_eq!(id, key_id("live_abc"));
    assert_ne!(id, key_id("live_abd"));
    assert!(!id.windows(8).any(|w| w == b"live_abc"));
}

#[test]
fn hit_miss_and_stale_refresh() {
    let p = Passphrases::new(4);
    let t0 = Instant::now();
    let (a, b) = (key_id("a"), key_id("b"));
    // Miss: plain, look it up.
    let (got, fetch) = p.handshake(&a, t0);
    assert_eq!((shown(&got), fetch), (None, true));
    p.store(a, pass("correct-horse-battery"), t0);
    p.store(b, None, t0);
    // Hit: the cached one, no lookup.
    let (got, fetch) = p.handshake(&a, t0 + Duration::from_secs(59));
    assert_eq!((shown(&got), fetch), (Some("correct-horse-battery"), false));
    let (got, fetch) = p.handshake(&b, t0);
    assert_eq!((shown(&got), fetch), (None, false), "cached as none");
    // Stale: still used, and refreshed.
    let (got, fetch) = p.handshake(&a, t0 + REFRESH_AFTER);
    assert_eq!((shown(&got), fetch), (Some("correct-horse-battery"), true));
}

#[test]
fn lookups_are_deduplicated_and_capped() {
    let p = Passphrases::with_caps(16, 2);
    let (a, b, c) = (key_id("a"), key_id("b"), key_id("c"));
    assert!(p.begin(a));
    assert!(!p.begin(a), "one lookup per key");
    assert!(p.begin(b));
    assert!(!p.begin(c), "at the cap");
    assert!(!p.finish(&a, Ok(None), Instant::now(), Instant::now()));
    assert!(p.begin(c), "room again");
    assert!(!p.begin(a), "b and c fill the cap");
}

#[test]
fn cache_is_capped_oldest_goes() {
    let p = Passphrases::with_caps(2, 4);
    let t0 = Instant::now();
    let ids: Vec<_> = ["a", "b", "c"].iter().map(|k| key_id(k)).collect();
    for (i, id) in ids.iter().enumerate() {
        p.store(
            *id,
            pass("correct-horse-battery"),
            t0 + Duration::from_secs(i as u64),
        );
    }
    assert!(p.handshake(&ids[0], t0).1, "the oldest was evicted");
    assert!(!p.handshake(&ids[1], t0).1);
    assert!(!p.handshake(&ids[2], t0).1);
    // Storing a cached key again evicts nothing.
    p.store(ids[1], None, t0);
    assert!(!p.handshake(&ids[2], t0).1);
}

#[test]
fn only_a_200_is_cached_and_only_a_wrong_key_charges() {
    let p = Passphrases::new(4);
    let now = Instant::now();
    let id = key_id("k");
    for e in [
        ControlError::BadRequest,
        ControlError::UnexpectedStatus(StatusCode::SERVICE_UNAVAILABLE),
        ControlError::InvalidBody,
    ] {
        assert!(p.begin(id));
        assert!(!p.finish(&id, Err(e), now, now), "not charged");
        assert!(p.handshake(&id, now).1, "nothing cached");
    }
    for wrong_key in [ControlError::Refused, ControlError::RateLimited] {
        assert!(p.begin(id));
        assert!(p.finish(&id, Err(wrong_key), now, now), "charged");
        assert!(p.handshake(&id, now).1, "nothing cached");
    }
    assert!(p.begin(id));
    assert!(!p.finish(&id, Ok(pass("correct-horse-battery")), now, now));
    let (got, fetch) = p.handshake(&id, now);
    assert_eq!((shown(&got), fetch), (Some("correct-horse-battery"), false));
}

/// A lookup asked at t0 that answers after an authorize or re-check
/// stored newer data at t1 does not overwrite it.
#[test]
fn a_late_lookup_does_not_overwrite_newer_data() {
    let p = Passphrases::new(4);
    let t0 = Instant::now();
    let (t1, t2) = (t0 + Duration::from_secs(1), t0 + Duration::from_secs(2));
    let id = key_id("k");
    assert!(p.begin(id));
    p.store(id, pass("new-passphrase-1"), t1);
    assert!(!p.finish(&id, Ok(pass("old-passphrase-0")), t0, t2));
    let (got, _) = p.handshake(&id, t2);
    assert_eq!(shown(&got), Some("new-passphrase-1"));
    // Its age is still t1's: stale at t1 + REFRESH_AFTER, not t2's.
    assert!(p.handshake(&id, t1 + REFRESH_AFTER).1);
    // A lookup asked after the store does replace it.
    assert!(p.begin(id));
    assert!(!p.finish(&id, Ok(None), t2, t2));
    assert_eq!(shown(&p.handshake(&id, t2).0), None);
}

#[test]
fn handshake_records_are_taken_once_and_pruned() {
    let p = Passphrases::new(4);
    let t0 = Instant::now();
    p.record(7, pass("correct-horse-battery"), t0);
    p.record(8, None, t0);
    assert_eq!(shown(&p.take(7)), Some("correct-horse-battery"));
    assert!(p.take(7).is_none(), "taken once");
    // A refused handshake's record goes after RECORD_TTL.
    p.record(9, pass("correct-horse-battery"), t0 + RECORD_TTL);
    assert!(!p.used.lock().unwrap().contains_key(&8));
    assert!(p.used.lock().unwrap().contains_key(&9));
}

#[test]
fn compare_rule() {
    let a = pass("correct-horse-battery");
    assert!(same(&None, &None));
    assert!(same(&a, &pass("correct-horse-battery")));
    assert!(!same(&a, &pass("correct-horse-batterz")));
    assert!(!same(&a, &None));
    assert!(!same(&None, &a));
    assert_eq!(change(&None, &a), "passphrase turned on");
    assert_eq!(change(&a, &None), "passphrase turned off");
    assert_eq!(change(&a, &pass("x")), "passphrase changed");
}
