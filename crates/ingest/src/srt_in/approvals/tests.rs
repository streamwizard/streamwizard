use super::*;

const MINUTE: Duration = Duration::from_secs(60);

fn yes(user: &str) -> Approval {
    Approval {
        user_id: user.into(),
        output_keys: Zeroizing::new(vec!["out".into()]),
        srt_passphrase: None,
    }
}

fn user(a: &Approvals, id: &KeyId, now: Instant) -> Option<String> {
    a.get(id, now).map(|a| a.user_id)
}

#[test]
fn counts_for_ten_minutes_after_the_yes() {
    let (a, id, t) = (Approvals::new(), [1; 32], Instant::now());
    assert!(a.get(&id, t).is_none(), "never approved");
    a.approve(id, yes("u"), t);
    let last = t + KEEP - Duration::from_millis(1);
    assert_eq!(user(&a, &id, last).as_deref(), Some("u"));
    assert_eq!(user(&a, &id, t + KEEP), None);
    assert_eq!(user(&a, &[2; 32], t), None, "another key");
}

#[test]
fn a_running_stream_keeps_it_for_two_hours_at_most() {
    let (a, id, t) = (Approvals::new(), [1; 32], Instant::now());
    a.approve(id, yes("u"), t);
    let mut now = t;
    while now < t + KEEP_AT_MOST - MINUTE {
        now += MINUTE;
        a.used(&id, now);
        assert!(a.get(&id, now).is_some());
    }
    assert!(a.get(&id, t + KEEP_AT_MOST).is_none(), "used a minute ago");
}

#[test]
fn a_refusal_ends_it_until_a_new_yes() {
    let (a, id, t) = (Approvals::new(), [1; 32], Instant::now());
    a.approve(id, yes("u"), t);
    let asked = t + MINUTE;
    let refused = asked + Duration::from_secs(1);
    a.refuse(&id, refused);
    assert!(a.get(&id, refused).is_none());
    // Its answer came after the refusal, its question before.
    a.approve(id, yes("u"), asked);
    assert!(a.get(&id, refused).is_none());
    a.used(&id, refused);
    assert!(a.get(&id, refused).is_none(), "a stream that still runs");
    let again = refused + Duration::from_secs(1);
    a.approve(id, yes("u"), again);
    assert!(a.get(&id, again).is_some());
}

#[test]
fn room_is_bounded_and_refused_keys_take_none() {
    let (a, t) = (Approvals::with_cap(2), Instant::now());
    for n in 0..10 {
        a.refuse(&[n; 32], t);
    }
    assert!(lock(&a.keys).is_empty());
    for n in 1..=2 {
        a.approve([n; 32], yes("u"), t + Duration::from_secs(n.into()));
    }
    a.used(&[1; 32], t + MINUTE);
    a.approve([3; 32], yes("u"), t + MINUTE);
    let kept = |n: u8| a.get(&[n; 32], t + MINUTE).is_some();
    assert_eq!((kept(1), kept(2), kept(3)), (true, false, true));
    // What no longer counts goes with the next yes.
    a.approve([4; 32], yes("u"), t + MINUTE + KEEP);
    assert_eq!(lock(&a.keys).len(), 1);
}
