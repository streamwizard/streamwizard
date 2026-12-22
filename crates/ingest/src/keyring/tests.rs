use protocol::{Body, MAX_DATAGRAM, Packet, Probe};

use super::*;

const SECRET: [u8; 32] = [0x42; 32];
const USER: &str = "user-a";

fn id(n: u64) -> SessionId {
    SessionId::new(0x0128_0000_0000_0000 | n).unwrap()
}

fn secret() -> SecretBox<[u8; 32]> {
    SecretBox::new(Box::new(SECRET))
}

fn t0() -> OffsetDateTime {
    OffsetDateTime::from_unix_timestamp(1_800_000_000).unwrap()
}

fn hours(h: u64) -> Duration {
    Duration::from_secs(h * 3600)
}

fn probe(sid: u64) -> Packet<'static> {
    Packet {
        link_id: 0,
        session_id: sid,
        tx_counter: 0,
        body: Body::Probe(Probe {
            probe_id: 1,
            is_reply: false,
            send_ts: 1,
            echo_ts: 0,
        }),
    }
}

/// Seals one packet with the lease and returns its counter.
fn seal(lease: &SessionLease) -> u64 {
    let mut buf = vec![0u8; MAX_DATAGRAM];
    lease
        .sealer()
        .seal(&probe(lease.id().get()), &mut buf)
        .unwrap()
        .tx_counter
}

/// A phone datagram for `sid`, sealed with the phone keys.
fn phone_datagram(phone: &SessionKeys) -> Vec<u8> {
    let mut buf = vec![0u8; MAX_DATAGRAM];
    let s = phone
        .sealer
        .seal(&probe(phone.sealer.session_id()), &mut buf)
        .unwrap();
    buf.truncate(s.len);
    buf
}

#[test]
fn idle_park_resumes_with_counter_and_window() {
    let mut ring = KeyRing::new(16, 16, 4, t0());
    let a = id(1);
    let exp = t0() + hours(2);
    let (mut lease, how) = ring
        .checkout(a, USER, secret(), Some(t0()), exp, t0())
        .unwrap();
    assert_eq!(how, Checkout::Derived);
    let phone = SessionKeys::derive(&SECRET, a.get(), Role::Phone);
    let captured: Vec<_> = (0..20).map(|_| phone_datagram(&phone)).collect();
    for d in &captured {
        lease.opener().open(&mut d.clone()).unwrap();
    }
    let before: Vec<u64> = (0..100).map(|_| seal(&lease)).collect();
    assert_eq!(
        ring.check_in(lease, true, exp, t0()),
        CheckIn::Parked { evicted: None }
    );
    assert_eq!(ring.status(a), KeyStatus::Parked);

    let (mut lease, how) = ring
        .checkout(a, USER, secret(), Some(t0()), exp, t0())
        .unwrap();
    assert_eq!(how, Checkout::Resumed);
    assert_eq!(ring.status(a), KeyStatus::Out);
    let after = seal(&lease);
    assert_eq!(after, before.last().unwrap() + 1, "counter continues");
    for d in &captured {
        assert!(
            lease.opener().open(&mut d.clone()).is_err(),
            "replay rejected after resume"
        );
    }
    lease
        .opener()
        .open(&mut phone_datagram(&phone))
        .expect("new phone packets still open");
}

#[test]
fn never_derives_twice() {
    let mut ring = KeyRing::new(16, 16, 4, t0());
    let a = id(2);
    let exp = t0() + hours(2);
    let (lease, _) = ring
        .checkout(a, USER, secret(), Some(t0()), exp, t0())
        .unwrap();
    // A second checkout while the keys are out is refused.
    assert_eq!(
        ring.checkout(a, USER, secret(), Some(t0()), exp, t0())
            .unwrap_err(),
        Refused::Out
    );
    // Ended for any reason but idle: spent, never derived again.
    assert_eq!(ring.check_in(lease, false, exp, t0()), CheckIn::Dropped);
    assert_eq!(ring.status(a), KeyStatus::Spent);
    assert_eq!(
        ring.checkout(a, USER, secret(), Some(t0()), exp, t0())
            .unwrap_err(),
        Refused::Spent
    );
    // Lost with a failed task: spent too.
    let b = id(3);
    let (lease, _) = ring
        .checkout(b, USER, secret(), Some(t0()), exp, t0())
        .unwrap();
    ring.lost(b, t0());
    assert_eq!(ring.status(b), KeyStatus::Spent);
    assert_eq!(ring.check_in(lease, true, exp, t0()), CheckIn::Dropped);
    assert_eq!(ring.status(b), KeyStatus::Spent);
}

#[test]
fn parked_keys_drop_at_expiry_and_revocation() {
    let mut ring = KeyRing::new(16, 16, 4, t0());
    let (a, b) = (id(4), id(5));
    let exp_a = t0() + hours(1);
    let exp_b = t0() + hours(3);
    let (la, _) = ring
        .checkout(a, USER, secret(), Some(t0()), exp_a, t0())
        .unwrap();
    let (lb, _) = ring
        .checkout(b, USER, secret(), Some(t0()), exp_b, t0())
        .unwrap();
    ring.check_in(la, true, exp_a, t0());
    ring.check_in(lb, true, exp_b, t0());
    assert_eq!(ring.parked(), 2);

    assert_eq!(ring.prune(exp_a - Duration::from_secs(1)), 0);
    assert_eq!(ring.prune(exp_a), 1, "a's parked keys dropped at expiry");
    assert_eq!(ring.status(a), KeyStatus::Spent);
    assert_eq!(ring.parked(), 1);

    assert!(
        ring.revoke(b, exp_a),
        "b's parked keys dropped on revocation"
    );
    assert!(!ring.revoke(b, exp_a));
    assert_eq!(ring.status(b), KeyStatus::Spent);
    assert_eq!(ring.parked(), 0);

    // An idle end after expiry is not parked.
    let c = id(6);
    let (lc, _) = ring
        .checkout(c, USER, secret(), Some(t0()), exp_a, t0())
        .unwrap();
    assert_eq!(ring.check_in(lc, true, exp_a, exp_a), CheckIn::Dropped);
}

#[test]
fn spent_ids_are_forgotten_only_after_the_session_lifetime() {
    let mut ring = KeyRing::new(16, 16, 4, t0());
    let a = id(7);
    let exp = t0() + hours(1);
    let (la, _) = ring
        .checkout(a, USER, secret(), Some(t0()), exp, t0())
        .unwrap();
    ring.check_in(la, false, exp, t0());
    ring.prune(exp + hours(1));
    assert_eq!(ring.status(a), KeyStatus::Spent, "kept past expires_at");
    ring.prune(t0() + MAX_SESSION_LIFETIME);
    assert_eq!(ring.status(a), KeyStatus::Spent);
    // Spent at t0: kept until t0 + 24 h + the margin.
    ring.prune(t0() + MAX_SESSION_LIFETIME + SPENT_MARGIN - Duration::from_secs(1));
    assert_eq!(ring.status(a), KeyStatus::Spent);
    ring.prune(t0() + MAX_SESSION_LIFETIME + SPENT_MARGIN);
    assert_eq!(ring.status(a), KeyStatus::New);
    assert_eq!(ring.len(), 0);

    // An expiry later than the lifetime (re-check moved it) keeps it
    // until then.
    let b = id(8);
    let late = t0() + MAX_SESSION_LIFETIME + hours(2);
    let (lb, _) = ring
        .checkout(b, USER, secret(), Some(t0()), exp, t0())
        .unwrap();
    ring.check_in(lb, false, late, t0());
    ring.prune(t0() + MAX_SESSION_LIFETIME + hours(1));
    assert_eq!(ring.status(b), KeyStatus::Spent);
    ring.prune(late);
    assert_eq!(ring.status(b), KeyStatus::New);
}

fn minutes(m: u64) -> Duration {
    Duration::from_secs(m * 60)
}

/// SWIRL-140: a renewed session can be valid at rest-api long after its
/// derivation + 24 h and its old `expires_at`. Spent just before that
/// old expiry, it is kept until spend time + 24 h + the margin.
#[test]
fn a_spent_renewed_session_is_kept_a_lifetime_after_the_spend() {
    let mut ring = KeyRing::new(16, 16, 4, t0());
    let a = id(50);
    let old_exp = t0() + hours(24);
    let (la, _) = ring
        .checkout(a, USER, secret(), Some(t0()), old_exp, t0())
        .unwrap();
    let spent = t0() + hours(23) + minutes(59);
    assert_eq!(ring.check_in(la, false, old_exp, spent), CheckIn::Dropped);
    let forget = spent + MAX_SESSION_LIFETIME + SPENT_MARGIN;
    for t in [old_exp, t0() + hours(25), t0() + hours(47)] {
        ring.prune(t);
        assert_eq!(ring.status(a), KeyStatus::Spent, "at {t}");
    }
    ring.prune(forget - Duration::from_secs(1));
    assert_eq!(ring.status(a), KeyStatus::Spent);
    assert_eq!(
        ring.checkout(
            a,
            USER,
            secret(),
            Some(t0()),
            forget + hours(1),
            spent + hours(30)
        )
        .unwrap_err(),
        Refused::Spent,
        "a lookup that still finds it valid gets no new keys"
    );
    ring.prune(forget);
    assert_eq!(ring.status(a), KeyStatus::New);
}

/// The same rule for every other way into spent: parked keys dropped at
/// a stale expiry, an eviction from the park, a revocation and a lost
/// task.
#[test]
fn every_spend_keeps_the_id_a_lifetime_after_the_spend() {
    let mut ring = KeyRing::new(16, 16, 1, t0());
    let old_exp = t0() + hours(24);
    let check = |ring: &mut KeyRing, a: SessionId, spent: OffsetDateTime| {
        let forget = spent + MAX_SESSION_LIFETIME + SPENT_MARGIN;
        ring.prune(spent + hours(23));
        assert_eq!(ring.status(a), KeyStatus::Spent, "{a}");
        ring.prune(forget - Duration::from_secs(1));
        assert_eq!(ring.status(a), KeyStatus::Spent, "{a}");
        ring.prune(forget);
        assert_eq!(ring.status(a), KeyStatus::New, "{a}");
    };

    // Parked at 23 h, dropped at the old expiry by the housekeeping.
    let a = id(51);
    let (la, _) = ring
        .checkout(a, USER, secret(), Some(t0()), old_exp, t0())
        .unwrap();
    ring.check_in(la, true, old_exp, t0() + hours(23));
    assert_eq!(ring.prune(old_exp), 1, "parked keys dropped at expiry");
    assert_eq!(ring.status(a), KeyStatus::Spent);
    check(&mut ring, a, old_exp);

    // Evicted from a full park at 23 h 30 min.
    let (b, c) = (id(52), id(53));
    let (lb, _) = ring
        .checkout(b, USER, secret(), Some(t0()), old_exp, t0())
        .unwrap();
    let (lc, _) = ring
        .checkout(c, USER, secret(), Some(t0()), old_exp, t0())
        .unwrap();
    let evict_at = t0() + hours(23) + minutes(30);
    ring.check_in(lb, true, old_exp, evict_at);
    assert_eq!(
        ring.check_in(lc, true, old_exp, evict_at),
        CheckIn::Parked { evicted: Some(b) }
    );
    // Only b: c's parked keys drop at the old expiry inside `check`.
    let forget = evict_at + MAX_SESSION_LIFETIME + SPENT_MARGIN;
    ring.prune(t0() + hours(47));
    assert_eq!(ring.status(b), KeyStatus::Spent);
    ring.prune(forget - Duration::from_secs(1));
    assert_eq!(ring.status(b), KeyStatus::Spent);
    ring.prune(forget);
    assert_eq!(ring.status(b), KeyStatus::New);

    // Revoked while parked, and lost with a failed task.
    let mut ring = KeyRing::new(16, 16, 4, t0());
    let (d, e) = (id(54), id(55));
    let (ld, _) = ring
        .checkout(d, USER, secret(), Some(t0()), old_exp, t0())
        .unwrap();
    ring.check_in(ld, true, old_exp, t0() + hours(23));
    let revoked = t0() + hours(23) + minutes(50);
    assert!(ring.revoke(d, revoked));
    check(&mut ring, d, revoked);
    let (_le, _) = ring
        .checkout(e, USER, secret(), Some(t0()), old_exp, t0())
        .unwrap();
    let lost = t0() + hours(23) + minutes(55);
    ring.lost(e, lost);
    check(&mut ring, e, lost);
}

#[test]
fn caps_evict_the_oldest_parked_and_refuse_new_ids() {
    let mut ring = KeyRing::new(3, 3, 2, t0());
    let exp = t0() + hours(2);
    let ids = [id(10), id(11), id(12)];
    let leases: Vec<_> = ids
        .iter()
        .map(|&i| {
            ring.checkout(i, USER, secret(), Some(t0()), exp, t0())
                .unwrap()
                .0
        })
        .collect();
    assert!(!ring.has_room(0));
    assert_eq!(
        ring.checkout(id(13), USER, secret(), Some(t0()), exp, t0())
            .unwrap_err(),
        Refused::Full
    );
    let mut results = Vec::new();
    for l in leases {
        results.push(ring.check_in(l, true, exp, t0()));
    }
    assert_eq!(
        results,
        [
            CheckIn::Parked { evicted: None },
            CheckIn::Parked { evicted: None },
            CheckIn::Parked {
                evicted: Some(ids[0])
            },
        ]
    );
    assert_eq!(ring.parked(), 2);
    assert_eq!(ring.status(ids[0]), KeyStatus::Spent);
    assert_eq!(
        ring.checkout(ids[0], USER, secret(), Some(t0()), exp, t0())
            .unwrap_err(),
        Refused::Spent,
        "an evicted session is refused, not derived again"
    );
    assert_eq!(
        ring.checkout(ids[2], USER, secret(), Some(t0()), exp, t0())
            .unwrap()
            .1,
        Checkout::Resumed
    );
    // Spent ids still count: no room for a new one until forgotten.
    assert!(!ring.has_room(0));
    ring.prune(t0() + MAX_SESSION_LIFETIME + SPENT_MARGIN);
    assert!(ring.has_room(0));
}

#[test]
fn sessions_older_than_the_process_are_never_derived() {
    let start = t0();
    let mut ring = KeyRing::new(16, 16, 4, start);
    let exp = start + hours(2);
    let before = start - Duration::from_millis(1);

    // Created a moment before this process started: refused, no margin.
    assert_eq!(
        ring.checkout(id(30), USER, secret(), Some(before), exp, start)
            .unwrap_err(),
        Refused::BeforeStart
    );
    assert_eq!(ring.status(id(30)), KeyStatus::Spent);
    // Even created later on a second lookup (cannot happen, but the id
    // stays spent): never derived.
    assert_eq!(
        ring.checkout(id(30), USER, secret(), Some(start), exp, start)
            .unwrap_err(),
        Refused::Spent
    );

    // No created_at (older rest-api): fails closed.
    assert_eq!(
        ring.checkout(id(31), USER, secret(), None, exp, start)
            .unwrap_err(),
        Refused::NoCreatedAt
    );
    assert_eq!(ring.status(id(31)), KeyStatus::Spent);

    // Created at or after the start: derived.
    for (n, created) in [(32, start), (33, start + Duration::from_secs(5))] {
        let (_, how) = ring
            .checkout(id(n), USER, secret(), Some(created), exp, start)
            .unwrap();
        assert_eq!(how, Checkout::Derived);
    }

    // Refused ids are forgotten at their expiry (nothing was derived).
    ring.prune(exp);
    assert_eq!(ring.status(id(30)), KeyStatus::New);
    assert_eq!(ring.status(id(31)), KeyStatus::New);
    assert_eq!(
        ring.checkout(id(30), USER, secret(), Some(before), exp, exp)
            .unwrap_err(),
        Refused::BeforeStart,
        "and refused again if they ever come back"
    );

    // A full ring refuses before the created_at check, recording nothing.
    let mut full = KeyRing::new(1, 1, 1, start);
    full.checkout(id(40), USER, secret(), Some(start), exp, start)
        .unwrap();
    assert_eq!(
        full.checkout(id(41), USER, secret(), Some(before), exp, start)
            .unwrap_err(),
        Refused::Full
    );
    assert_eq!(full.status(id(41)), KeyStatus::New);
}

#[test]
fn no_park_with_zero_cap() {
    let mut ring = KeyRing::new(4, 4, 0, t0());
    let exp = t0() + hours(2);
    let (l, _) = ring
        .checkout(id(20), USER, secret(), Some(t0()), exp, t0())
        .unwrap();
    assert_eq!(ring.check_in(l, true, exp, t0()), CheckIn::Dropped);
    assert_eq!(ring.status(id(20)), KeyStatus::Spent);
}

/// SWIRL-327: the phone's build is the first hello's, and a resumed
/// session keeps it.
#[test]
fn first_client_build_is_kept_over_a_park() {
    let v = |patch| protocol::ClientVersion {
        major: 0,
        minor: 1,
        patch,
    };
    let mut ring = KeyRing::new(16, 16, 4, t0());
    let a = id(1);
    let exp = t0() + hours(2);
    let (mut lease, _) = ring
        .checkout(a, USER, secret(), Some(t0()), exp, t0())
        .unwrap();
    assert_eq!(lease.client_build(), crate::features::UNKNOWN_BUILD);
    assert_eq!(lease.note_client(v(3)), (v(3), true));
    assert_eq!(
        lease.note_client(v(4)),
        (v(3), false),
        "a later hello does not change it"
    );
    ring.check_in(lease, true, exp, t0());
    let (lease, how) = ring
        .checkout(a, USER, secret(), Some(t0()), exp, t0())
        .unwrap();
    assert_eq!(how, Checkout::Resumed);
    assert_eq!(lease.client_build(), v(3));
}

/// SWIRL-460: one user at `max_per_user` gets no keys for a new id, while
/// another user is still admitted; ids already in the ring are unaffected.
#[test]
fn user_at_cap_is_refused_others_are_admitted() {
    let mut ring = KeyRing::new(16, 2, 4, t0());
    let exp = t0() + hours(2);
    let (lease, _) = ring
        .checkout(id(1), USER, secret(), Some(t0()), exp, t0())
        .unwrap();
    // A restart-refused id comes from a grant too: it counts.
    assert_eq!(
        ring.checkout(id(2), USER, secret(), None, exp, t0())
            .unwrap_err(),
        Refused::NoCreatedAt
    );
    assert_eq!(ring.per_user[USER], 2);
    assert_eq!(
        ring.checkout(id(3), USER, secret(), Some(t0()), exp, t0())
            .unwrap_err(),
        Refused::UserFull
    );
    assert_eq!(ring.status(id(3)), KeyStatus::New, "nothing recorded");
    let (_, how) = ring
        .checkout(id(4), "user-b", secret(), Some(t0()), exp, t0())
        .unwrap();
    assert_eq!(how, Checkout::Derived);
    // A's parked session still resumes at the cap.
    ring.check_in(lease, true, exp, t0());
    let (_, how) = ring
        .checkout(id(1), USER, secret(), Some(t0()), exp, t0())
        .unwrap();
    assert_eq!(how, Checkout::Resumed);
    assert_eq!(ring.per_user[USER], 2);
}

/// SWIRL-460: a spent id stays refused as spent (replay protection) and
/// counts once; the user's count frees only when its ids are forgotten.
#[test]
fn user_count_frees_when_ids_are_forgotten() {
    let mut ring = KeyRing::new(16, 1, 4, t0());
    let exp = t0() + hours(2);
    let (lease, _) = ring
        .checkout(id(1), USER, secret(), Some(t0()), exp, t0())
        .unwrap();
    assert_eq!(ring.check_in(lease, false, exp, t0()), CheckIn::Dropped);
    for _ in 0..3 {
        assert_eq!(
            ring.checkout(id(1), USER, secret(), Some(t0()), exp, t0())
                .unwrap_err(),
            Refused::Spent
        );
    }
    assert_eq!(ring.per_user[USER], 1);
    assert_eq!(
        ring.checkout(id(2), USER, secret(), Some(t0()), exp, t0())
            .unwrap_err(),
        Refused::UserFull
    );
    // Until forget_at the spent id holds the slot.
    let forget = t0() + MAX_SESSION_LIFETIME + SPENT_MARGIN;
    ring.prune(forget - Duration::from_secs(1));
    assert_eq!(ring.per_user[USER], 1);
    ring.prune(forget);
    assert_eq!(ring.status(id(1)), KeyStatus::New);
    assert!(!ring.per_user.contains_key(USER));
    let (_, how) = ring
        .checkout(id(2), USER, secret(), Some(t0()), forget + hours(2), forget)
        .unwrap();
    assert_eq!(how, Checkout::Derived);
}
