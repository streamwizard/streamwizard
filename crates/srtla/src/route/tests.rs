use super::*;

use std::time::Instant;

const A: LinkId = LinkId(1);
const B: LinkId = LinkId(2);
const C: LinkId = LinkId(3);

/// Registered links in the given order (freshest first).
fn links(ids: &[LinkId]) -> Vec<Link> {
    let now = Instant::now();
    ids.iter()
        .map(|&id| Link {
            id,
            addr: ([10, 0, 0, 1], 1000 + id.0 as u16).into(),
            registered_at: now,
            last_seen: now,
            packets: 0,
            bytes: 0,
        })
        .collect()
}

fn ctrl(ty: u16) -> Vec<u8> {
    let mut v = (0x8000 | ty).to_be_bytes().to_vec();
    v.extend([0; 14]);
    v
}

fn data(seq: u32) -> Vec<u8> {
    let mut v = seq.to_be_bytes().to_vec();
    v.extend([0; 12]);
    v
}

#[test]
fn ack_goes_on_fresh_links() {
    let mut r = ReturnPath::default();
    r.on_incoming(A, &data(1));
    assert_eq!(r.route(&ctrl(ACK), &links(&[A, B])), Route::Fresh);
}

#[test]
fn nak_follows_policy() {
    let ab = links(&[A, B]);
    let mut r = ReturnPath::default();
    r.on_incoming(A, &data(1));
    r.on_incoming(B, &data(2));
    assert_eq!(r.route(&ctrl(NAK), &ab), Route::One(B));
    r.nak = NakPolicy::All;
    assert_eq!(r.route(&ctrl(NAK), &ab), Route::Fresh);
}

#[test]
fn handshake_answer_goes_where_the_handshake_came_from() {
    let ab = links(&[A, B]);
    let mut r = ReturnPath::new(NakPolicy::LastDelivering);
    r.on_incoming(A, &ctrl(HANDSHAKE));
    r.on_incoming(B, &data(1));
    assert_eq!(r.route(&ctrl(HANDSHAKE), &ab), Route::One(A));
    // Before any handshake: the last link.
    let mut r = ReturnPath::default();
    r.on_incoming(B, &data(1));
    assert_eq!(r.route(&ctrl(HANDSHAKE), &ab), Route::One(B));
}

#[test]
fn other_packets_go_on_the_last_link() {
    let mut r = ReturnPath::default();
    r.on_incoming(B, &data(1));
    r.on_incoming(A, &ctrl(6)); // ACKACK
    for p in [ctrl(1), ctrl(5), ctrl(7), data(9)] {
        assert_eq!(r.route(&p, &links(&[B, A])), Route::One(A));
    }
}

#[test]
fn handshake_link_gone_falls_back_to_last_then_freshest() {
    let mut r = ReturnPath::default();
    r.on_incoming(A, &ctrl(HANDSHAKE));
    r.on_incoming(B, &data(1));
    assert_eq!(r.route(&ctrl(HANDSHAKE), &links(&[C, B])), Route::One(B));
    assert_eq!(r.route(&ctrl(HANDSHAKE), &links(&[C])), Route::One(C));
}

#[test]
fn gone_or_unknown_link_falls_back_to_freshest_never_all() {
    // Nothing delivered yet: the freshest link.
    let r = ReturnPath::default();
    assert_eq!(r.route(&ctrl(1), &links(&[B, A])), Route::One(B));
    assert_eq!(r.route(&ctrl(NAK), &links(&[B, A])), Route::One(B));
    // The last delivering link was removed.
    let mut r = ReturnPath::default();
    r.on_incoming(LinkId(9), &data(1));
    assert_eq!(r.route(&ctrl(NAK), &links(&[A, B])), Route::One(A));
    assert_eq!(r.route(&ctrl(1), &links(&[C, A])), Route::One(C));
    assert_eq!(r.route(&ctrl(1), &[]), Route::None);
    assert_eq!(r.route(&ctrl(ACK), &[]), Route::None);
}
