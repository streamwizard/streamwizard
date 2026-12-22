use super::*;

const K2: &str = "key-two";

/// Time until the ingest closes `sock` (it only times out while open),
/// or `None` if it stays open for `wait`.
fn closed_within(sock: &SrtSocket, wait: Duration) -> Option<Duration> {
    let start = Instant::now();
    let mut buf = [0u8; 1500];
    while start.elapsed() < wait {
        match sock.recv(&mut buf) {
            Ok(_) => {}
            Err(e) if e.kind() == ErrorKind::Timeout => {}
            Err(_) => return Some(start.elapsed()),
        }
    }
    None
}

/// The registration id that gets new callers of `key`.
fn current(out: &SrtOutput, key: &str) -> Option<u64> {
    lock(&out.routes).current(key).map(|r| r.registration)
}

fn stack(out: &SrtOutput, key: &str) -> Vec<u64> {
    lock(&out.routes)
        .by_key
        .get(key)
        .map(|v| v.iter().map(|r| r.registration).collect())
        .unwrap_or_default()
}

/// (a) B ending first must not unroute A.
#[test]
fn newer_registration_ending_first_gives_the_key_back() {
    let out = output();
    let (a, mut a_rx) = out.register(sid(1), &keys(&[K]));
    let (b, b_rx) = out.register(sid(2), &keys(&[K]));
    assert_eq!(current(&out, K), Some(b.id));
    drop((b, b_rx));
    assert_eq!(current(&out, K), Some(a.id));

    let sock = connect(&out, K).expect("a live session still holds the key");
    let caller = handed(&mut a_rx).expect("the caller reaches A");
    assert_eq!(*caller.key.0, K);
    assert_eq!(
        format!("{:?}", caller.key),
        "CallerKey(redacted)",
        "Debug hides the key"
    );
    let mut session = SessionOutput::new(sid(1), 16, Arc::new(ServerStats::default()));
    assert!(session.attach(caller, &a));
    assert_eq!(session.callers(), 1);
    assert_eq!(closed_within(&sock, Duration::from_millis(300)), None);
}

/// (b) A ending keeps B's route.
#[test]
fn older_registration_ending_keeps_the_newer_route() {
    let out = output();
    let (a, a_rx) = out.register(sid(1), &keys(&[K]));
    let (b, mut b_rx) = out.register(sid(2), &keys(&[K]));
    drop((a, a_rx));
    assert_eq!(current(&out, K), Some(b.id));
    for _ in 0..2 {
        let _sock = connect(&out, K).expect("B still routes the key");
        assert!(handed(&mut b_rx).is_some(), "the caller reaches B");
    }
    drop((b, b_rx));
    let e = connect(&out, K).unwrap_err();
    assert_eq!(
        e.reject_reason(),
        Some(1404),
        "no session holds the key: {e}"
    );
}

/// (d) at the output level: only the callers of the key that moved are
/// closed; the session is woken for it.
#[test]
fn moving_one_key_closes_only_its_callers() {
    let out = output();
    let (a, mut a_rx) = out.register(sid(1), &keys(&[K, K2]));
    let moved = a.key_moved();
    let mut session = SessionOutput::new(sid(1), 16, Arc::new(ServerStats::default()));
    let on_k = connect(&out, K).unwrap();
    assert!(session.attach(handed(&mut a_rx).unwrap(), &a));
    let on_k2 = connect(&out, K2).unwrap();
    assert!(session.attach(handed(&mut a_rx).unwrap(), &a));
    assert_eq!(session.drop_moved(&a), 0, "nothing moved yet");
    assert!(!was_notified(&moved));
    // A libsrt caller misses a close in the first few ms after its
    // connect; OBS callers that get moved have been connected longer.
    std::thread::sleep(Duration::from_millis(100));

    let (b, mut b_rx) = out.register(sid(2), &keys(&[K]));
    assert!(was_notified(&moved), "A is told that a key moved");
    assert_eq!(session.drop_moved(&a), 1);
    assert_eq!(session.callers(), 1);
    let t = closed_within(&on_k, Duration::from_secs(2)).expect("the K caller is closed");
    assert!(t < Duration::from_secs(2), "{t:?}");
    assert_eq!(closed_within(&on_k2, Duration::from_millis(500)), None);

    // New callers: K goes to B, K2 still to A.
    let _k = connect(&out, K).unwrap();
    assert_eq!(*handed(&mut b_rx).unwrap().key.0, K);
    let _k2 = connect(&out, K2).unwrap();
    let c = handed(&mut a_rx).unwrap();
    assert!(session.attach(c, &a));
    assert_eq!(session.callers(), 2);
    drop(b);
}

/// A caller accepted for A while the key moves to B is handed on to B
/// when A's session gets to it, and B keeps it.
#[test]
fn caller_in_flight_when_the_key_moves_goes_to_the_new_session() {
    let out = output();
    let (a, mut a_rx) = out.register(sid(1), &keys(&[K]));
    let sock = connect(&out, K).unwrap();
    let caller = handed(&mut a_rx).unwrap();
    let (b, mut b_rx) = out.register(sid(2), &keys(&[K]));
    let stats = Arc::new(ServerStats::default());
    let mut session_a = SessionOutput::new(sid(1), 16, stats.clone());
    assert!(!session_a.attach(caller, &a));
    assert_eq!(session_a.callers(), 0);
    let Ok(Incoming::Caller(caller)) = b_rx.try_recv() else {
        panic!("handed on to B");
    };
    let mut session_b = SessionOutput::new(sid(2), 16, stats.clone());
    assert!(session_b.attach(caller, &b));
    assert_eq!(closed_within(&sock, Duration::from_millis(500)), None);
    assert_eq!(stats.snapshot().srt_rejected, 0);
}

/// (e) Three registrations, interleaved drops: the newest one still
/// registered is current, and nothing is left behind.
#[test]
fn route_stacks_stay_consistent() {
    let out = output();
    let (a, _a_rx) = out.register(sid(1), &keys(&[K, K2, K, ""]));
    assert_eq!(*a.keys, keys(&[K, K2]), "duplicates and empty keys dropped");
    let (b, _b_rx) = out.register(sid(2), &keys(&[K]));
    assert!(was_notified(&a.moved));
    let (c, _c_rx) = out.register(sid(3), &keys(&[K, K2]));
    assert!(was_notified(&b.moved));
    assert!(was_notified(&a.moved), "A loses K2 to C");
    assert_eq!(stack(&out, K), vec![a.id, b.id, c.id]);
    assert_eq!(stack(&out, K2), vec![a.id, c.id]);

    // Middle first: the top stays.
    let (a_id, b_id) = (a.id, b.id);
    drop(b);
    assert_eq!(stack(&out, K), vec![a_id, c.id]);
    assert_eq!(current(&out, K), Some(c.id));
    assert!(!was_notified(&a.moved), "a drop moves nothing");
    // Then the top: the oldest is current again for both keys.
    drop(c);
    assert_eq!(current(&out, K), Some(a_id));
    assert_eq!(current(&out, K2), Some(a_id));
    // A newer one on top of the survivor, then the survivor ends.
    let (d, _d_rx) = out.register(sid(4), &keys(&[K2]));
    assert!(was_notified(&a.moved));
    drop(a);
    assert_eq!(stack(&out, K), Vec::<u64>::new());
    assert_eq!(stack(&out, K2), vec![d.id]);
    drop(d);
    assert!(lock(&out.routes).by_key.is_empty(), "no entry left behind");
    assert_ne!(a_id, b_id);
}

const K3: &str = "key-three";

/// A removed key stops routing at once and its caller is closed; an
/// added key routes at once; the caller of the kept key stays.
#[test]
fn set_keys_removes_and_adds_and_keeps_the_rest() {
    let _timing = timing();
    let out = output();
    let (mut a, mut a_rx) = out.register(sid(1), &keys(&[K, K2]));
    let moved = a.key_moved();
    let mut session = SessionOutput::new(sid(1), 16, Arc::new(ServerStats::default()));
    let on_k = connect(&out, K).unwrap();
    assert!(session.attach(handed(&mut a_rx).unwrap(), &a));
    let on_k2 = connect(&out, K2).unwrap();
    assert!(session.attach(handed(&mut a_rx).unwrap(), &a));
    std::thread::sleep(Duration::from_millis(100));

    assert_eq!(a.set_keys(&keys(&[K2, K3])), change(1, 1));
    assert_eq!(a.keys(), keys(&[K2, K3]).as_slice());
    assert!(!was_notified(&moved), "nobody else held the keys");
    assert_eq!(current(&out, K), None);
    assert_eq!(current(&out, K3), Some(a.id));
    assert_eq!(stack(&out, K2), vec![a.id], "the kept key is untouched");
    assert_eq!(session.drop_removed(&a), 1);
    assert_eq!(session.callers(), 1);
    assert!(
        closed_within(&on_k, Duration::from_secs(2)).is_some(),
        "the removed key's caller is closed"
    );
    assert_eq!(
        closed_within(&on_k2, Duration::from_millis(500)),
        None,
        "the kept key's caller stays"
    );

    // New callers: the removed key is unknown, the added one routes.
    let e = connect(&out, K).unwrap_err();
    assert_eq!(e.reject_reason(), Some(1404));
    let _k3 = connect(&out, K3).unwrap();
    let c = handed(&mut a_rx).expect("the added key's caller reaches A");
    assert!(session.attach(c, &a));
    assert_eq!(session.callers(), 2);
    assert_eq!(session.drop_removed(&a), 0, "nothing more to close");
}

/// The same set in another order, with duplicates and empty keys, is no
/// change: no route moves, nobody is told, no caller closed.
#[test]
fn set_keys_with_the_same_set_changes_nothing() {
    let _timing = timing();
    let out = output();
    let (a, _a_rx) = out.register(sid(1), &keys(&[K]));
    let (mut b, mut b_rx) = out.register(sid(2), &keys(&[K, K2]));
    assert!(was_notified(&a.moved));
    let mut session = SessionOutput::new(sid(2), 16, Arc::new(ServerStats::default()));
    let on_k = connect(&out, K).unwrap();
    assert!(session.attach(handed(&mut b_rx).unwrap(), &b));
    std::thread::sleep(Duration::from_millis(100));

    assert!(b.set_keys(&keys(&[K2, K, K, ""])).is_empty());
    assert_eq!(b.keys(), keys(&[K, K2]).as_slice(), "order kept");
    assert_eq!(stack(&out, K), vec![a.id, b.id]);
    assert_eq!(stack(&out, K2), vec![b.id]);
    assert!(!was_notified(&a.moved) && !was_notified(&b.moved));
    assert_eq!(session.drop_removed(&b), 0);
    assert_eq!(closed_within(&on_k, Duration::from_millis(300)), None);
}

/// A kept key keeps its place in its stack (no re-registration on
/// top); an added key goes into its stack in registration order, so the
/// newest registration wins also over a re-check of an older one
/// (SWIRL-137; before, the older one took the key over); a removed one
/// leaves the others in place.
#[test]
fn set_keys_keeps_stack_places_and_newest_wins_for_added_keys() {
    let _timing = timing();
    let out = output();
    let (mut a, _a_rx) = out.register(sid(1), &keys(&[K]));
    let (b, mut b_rx) = out.register(sid(2), &keys(&[K, K2]));
    assert!(was_notified(&a.moved));

    // A keeps K (below B) and adds K2, below B too: B keeps both.
    assert_eq!(a.set_keys(&keys(&[K, K2])), change(1, 0));
    assert_eq!(stack(&out, K), vec![a.id, b.id], "K is still B's");
    assert_eq!(stack(&out, K2), vec![a.id, b.id], "K2 is still B's");
    assert!(!was_notified(&b.moved), "B lost nothing");
    assert!(!was_notified(&a.moved));
    let mut session_b = SessionOutput::new(sid(2), 16, Arc::new(ServerStats::default()));
    let _on_k = connect(&out, K).unwrap();
    assert!(session_b.attach(handed(&mut b_rx).unwrap(), &b));

    // A drops K2: B stays current.
    assert_eq!(a.set_keys(&keys(&[K])), change(0, 1));
    assert_eq!(current(&out, K2), Some(b.id));
    let _on_k2 = connect(&out, K2).unwrap();
    assert!(handed(&mut b_rx).is_some(), "the K2 caller reaches B");
    assert_eq!(session_b.callers(), 1);
}

/// From no keys to some and back to none: routing follows, and nothing
/// is left behind.
#[test]
fn set_keys_from_empty_and_to_empty() {
    let _timing = timing();
    let out = output();
    let (mut a, mut a_rx) = out.register(sid(1), &[]);
    assert!(a.keys().is_empty());
    let e = connect(&out, K).unwrap_err();
    assert_eq!(e.reject_reason(), Some(1404));

    assert_eq!(a.set_keys(&keys(&[K])), change(1, 0));
    let mut session = SessionOutput::new(sid(1), 16, Arc::new(ServerStats::default()));
    let on_k = connect(&out, K).unwrap();
    assert!(session.attach(handed(&mut a_rx).unwrap(), &a));
    std::thread::sleep(Duration::from_millis(100));

    assert_eq!(a.set_keys(&[]), change(0, 1));
    assert!(lock(&out.routes).by_key.is_empty(), "no entry left behind");
    assert_eq!(session.drop_removed(&a), 1);
    assert!(closed_within(&on_k, Duration::from_secs(2)).is_some());
    let e = connect(&out, K).unwrap_err();
    assert_eq!(e.reject_reason(), Some(1404));
    drop(a);
    assert!(lock(&out.routes).by_key.is_empty());
}

/// SWIRL-137: B (keys K, K2) releases its first frame and supersedes A
/// (keys K, K3) on the shared key K only. After B ends, K has no route
/// (callers rejected, no fall back to A), A keeps routing K3, and B's K2
/// is gone with B. A key B adds later supersedes A there too.
#[test]
fn supersede_older_takes_shared_keys_only_for_good() {
    let out = output();
    let (a, a_rx) = out.register(sid(1), &keys(&[K, K3]));
    let (mut b, b_rx) = out.register(sid(2), &keys(&[K, K2]));
    assert_eq!(stack(&out, K), [a.id, b.id]);
    assert!(!a.is_superseded() && !b.is_superseded());
    b.supersede_older();
    assert_eq!(stack(&out, K), [b.id]);
    // SWIRL-485: A's end reason becomes `replaced`.
    assert!(a.is_superseded() && !b.is_superseded());
    assert_eq!(stack(&out, K3), [a.id], "the untouched key");
    // A key B adds while live: A is superseded there too.
    b.set_keys(&keys(&[K, K2, K3]));
    assert_eq!(stack(&out, K3), [b.id]);
    b.set_keys(&keys(&[K, K2]));
    assert_eq!(
        stack(&out, K3),
        Vec::<u64>::new(),
        "no fall back on K3 either"
    );
    drop((b, b_rx));
    let e = connect(&out, K).unwrap_err();
    assert_eq!(e.reject_reason(), Some(1404), "no fall back to A: {e}");
    assert!(connect(&out, K2).is_err());
    drop((a, a_rx));
    assert!(lock(&out.routes).by_key.is_empty());
}

/// A key A keeps on its own still routes to A after B superseded it on
/// another key.
#[test]
fn supersede_older_keeps_the_older_on_its_other_keys() {
    let out = output();
    let (a, mut a_rx) = out.register(sid(1), &keys(&[K, K3]));
    let (mut b, b_rx) = out.register(sid(2), &keys(&[K]));
    b.supersede_older();
    drop((b, b_rx));
    let _sock = connect(&out, K3).expect("A still routes K3");
    assert!(handed(&mut a_rx).is_some());
    assert!(connect(&out, K).is_err());
    drop(a);
}

/// SWIRL-137: an older registration that adds (re-check) a key a newer one
/// holds goes below it in the stack: the newer stays current, keeps its
/// callers and is not told that a key moved.
#[test]
fn an_older_registration_adding_a_newer_ones_key_goes_below_it() {
    let out = output();
    let (mut a, a_rx) = out.register(sid(1), &keys(&[K3]));
    let (b, mut b_rx) = out.register(sid(2), &keys(&[K]));
    let moved = b.key_moved();
    a.set_keys(&keys(&[K3, K]));
    assert_eq!(stack(&out, K), [a.id, b.id]);
    assert!(!was_notified(&moved), "B keeps its callers");
    let _sock = connect(&out, K).unwrap();
    assert!(handed(&mut b_rx).is_some(), "new callers still go to B");
    drop((b, b_rx));
    assert_eq!(current(&out, K), Some(a.id), "A below takes it back");
    drop((a, a_rx));
}
