use super::*;

const OLD: &str = "10.0.0.1:5000";
const NEW: &str = "10.0.0.2:6000";
const OTHER: &str = "10.0.0.3:7000";

fn a(s: &str) -> SocketAddr {
    s.parse().unwrap()
}

fn phone_check() -> PathCheck {
    PathCheck::new((3 << 24) | 0x00F0_0000, 0x000F_FFFF)
}

#[test]
fn newer_packet_from_another_address_only_challenges_it() {
    let mut c = phone_check();
    let t = Instant::now();
    let id = c.on_newer(a(OLD), a(NEW), 20_000, t).expect("a challenge");
    assert_eq!(
        id, 0x03F0_0000,
        "the owner link's byte and the challenge bits"
    );
    assert_eq!(id >> 24, 3);
    // More packets from the candidate within the wait: no second challenge.
    assert_eq!(c.on_newer(a(OLD), a(NEW), 20_000, t), None);
}

#[test]
fn the_candidate_moves_on_its_reply_once() {
    let mut c = phone_check();
    let id = c.on_newer(a(OLD), a(NEW), 0, Instant::now()).unwrap();
    assert_eq!(c.on_reply(id + 1, a(NEW)), Reply::NotChallenge);
    assert_eq!(c.on_reply(id, a(NEW)), Reply::Move(a(NEW)));
    // A replayed reply moves nothing again (and is the prober's to ignore).
    assert_eq!(c.on_reply(id, a(NEW)), Reply::NotChallenge);
}

#[test]
fn a_reply_from_another_address_does_not_move() {
    let mut c = phone_check();
    let id = c.on_newer(a(OLD), a(NEW), 0, Instant::now()).unwrap();
    assert_eq!(c.on_reply(id, a(OLD)), Reply::WrongAddress);
    assert_eq!(c.on_reply(id, a(OTHER)), Reply::WrongAddress);
    // The real reply still counts.
    assert_eq!(c.on_reply(id, a(NEW)), Reply::Move(a(NEW)));
}

#[test]
fn a_newer_packet_from_the_current_address_drops_the_candidate() {
    let mut c = phone_check();
    let t = Instant::now();
    let id = c.on_newer(a(OLD), a(NEW), 0, t).unwrap();
    assert_eq!(c.on_newer(a(OLD), a(OLD), 0, t), None);
    assert_eq!(c.on_reply(id, a(NEW)), Reply::NotChallenge);
    // The next packet from the other address starts a new check at once.
    let id2 = c.on_newer(a(OLD), a(NEW), 0, t).unwrap();
    assert_ne!(id2, id);
}

#[test]
fn no_reply_within_the_wait_sends_a_new_challenge() {
    let mut c = phone_check();
    let t = Instant::now();
    let ms = Duration::from_millis;
    // SRTT 50 ms: the 200 ms floor applies.
    let id = c.on_newer(a(OLD), a(NEW), 50_000, t).unwrap();
    assert_eq!(c.on_newer(a(OLD), a(NEW), 50_000, t + ms(199)), None);
    // Another new address within the wait does not replace the candidate.
    assert_eq!(c.on_newer(a(OLD), a(OTHER), 50_000, t + ms(199)), None);
    // Sent again with the same id, so a late reply still counts. SRTT is
    // 300 ms now: 2 × SRTT applies.
    assert_eq!(c.on_newer(a(OLD), a(NEW), 300_000, t + ms(200)), Some(id));
    // Then another address replaces it.
    let t2 = t + ms(200);
    assert_eq!(c.on_newer(a(OLD), a(OTHER), 300_000, t2 + ms(599)), None);
    let id2 = c.on_newer(a(OLD), a(OTHER), 300_000, t2 + ms(600)).unwrap();
    assert_ne!(id2, id);
    assert_eq!(c.on_reply(id, a(NEW)), Reply::NotChallenge, "replaced");
    assert_eq!(c.on_reply(id2, a(OTHER)), Reply::Move(a(OTHER)));
}

#[test]
fn a_late_reply_moves_after_its_own_packet_sent_the_challenge_again() {
    let mut c = phone_check();
    let t = Instant::now();
    let id = c.on_newer(a(OLD), a(NEW), 0, t).unwrap();
    // The reply 1 s later: its packet is newer from the candidate first.
    let late = t + Duration::from_secs(1);
    assert_eq!(c.on_newer(a(OLD), a(NEW), 0, late), Some(id));
    assert_eq!(c.on_reply(id, a(NEW)), Reply::Move(a(NEW)));
}

#[test]
fn clear_forgets_the_candidate() {
    let mut c = PathCheck::new(0x8000_0000, 0x7FFF_FFFF);
    let id = c.on_newer(a(OLD), a(NEW), 0, Instant::now()).unwrap();
    assert_eq!(id, 0x8000_0000);
    c.clear();
    assert_eq!(c.on_reply(id, a(NEW)), Reply::NotChallenge);
}
