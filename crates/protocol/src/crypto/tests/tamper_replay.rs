// SPDX-License-Identifier: MIT
use super::*;

// ---------- round trip ----------

#[test]
fn both_directions_round_trip() {
    let phone = phone();
    let mut server = server();
    let (mut up, c0) = seal_vec(&phone.sealer, &data_packet(1, b"frame bytes"));
    let (mut up2, c1) = seal_vec(&phone.sealer, &probe_packet(3));
    assert_eq!((c0, c1), (0, 1));
    assert_eq!(up.len(), CLEAR_HEADER_LEN + 23 + 11 + TAG_LEN);
    let got = server.opener.open(&mut up).unwrap();
    assert_eq!(
        got,
        Packet {
            tx_counter: 0,
            ..data_packet(1, b"frame bytes")
        }
    );
    assert_eq!(server.opener.open(&mut up2).unwrap().tx_counter, 1);

    // The server's own counter is independent of the phone's.
    let mut phone_opener = phone.opener;
    let (mut down, c) = seal_vec(&server.sealer, &probe_packet(1));
    assert_eq!(c, 0);
    assert_eq!(
        phone_opener.open(&mut down).unwrap(),
        Packet {
            tx_counter: 0,
            ..probe_packet(1)
        }
    );
}

#[test]
fn body_is_encrypted() {
    let payload = b"this media payload must not be readable on the wire";
    let (dg, _) = seal_vec(&phone().sealer, &data_packet(1, payload));
    assert!(
        !dg.windows(8).any(|w| payload.windows(8).any(|p| p == w)),
        "plaintext visible in sealed datagram"
    );
}

#[test]
fn unknown_flag_bits_from_sender_are_authenticated_and_ignored() {
    let (p2s, _) = phone_keys(&SECRET, SID);
    let mut header = probe_packet(4).header().to_bytes();
    header[3] = 0x80;
    let mut body = [0u8; 21];
    probe_packet(4).body.encode(&mut body).unwrap();
    let mut dg = seal_raw(&p2s, header, &body);
    let mut opener = server().opener;
    assert_eq!(opener.open(&mut dg.clone()).map(|p| p.link_id), Ok(4));
    // Clearing the flag bit (as a re-encoded header would) breaks the tag.
    dg[3] = 0;
    let mut fresh = server().opener;
    assert_eq!(fresh.open(&mut dg), Err(OpenError::AuthFailed));
}

// ---------- tampering ----------

#[test]
fn every_tampered_byte_is_rejected() {
    let payload: Vec<u8> = (0..100u8).collect();
    let (dg, _) = seal_vec(&phone().sealer, &data_packet(5, &payload));
    let mut opener = server().opener;
    let tag_start = dg.len() - TAG_LEN;
    for i in 0..dg.len() {
        for mask in [0x01u8, 0x80, 0xFF] {
            let mut t = dg.clone();
            t[i] ^= mask;
            let result = opener.open(&mut t).map(|p| p.tx_counter);
            match i {
                0 => assert!(
                    matches!(
                        result,
                        Err(OpenError::Malformed(DecodeError::UnsupportedVersion(_)))
                    ),
                    "byte {i} mask {mask:#x}: {result:?}"
                ),
                // A flipped type is either unknown or another valid type
                // whose tag then fails.
                1 => assert!(
                    matches!(
                        result,
                        Err(OpenError::Malformed(DecodeError::UnknownPacketType(_))
                            | OpenError::AuthFailed)
                    ),
                    "byte {i} mask {mask:#x}: {result:?}"
                ),
                4..12 => assert_eq!(
                    result,
                    Err(OpenError::WrongSession),
                    "byte {i} mask {mask:#x}"
                ),
                // link_id, flags, counter, body, tag: only the tag can tell.
                _ => assert_eq!(
                    result,
                    Err(OpenError::AuthFailed),
                    "byte {i} mask {mask:#x} (tag starts at {tag_start})"
                ),
            }
        }
    }
    // None of the forgeries touched the window: the original still opens.
    assert_eq!(opener.highest_counter(), None);
    assert_eq!(opener.open(&mut dg.clone()).map(|p| p.link_id), Ok(5));
}

#[test]
fn truncated_and_extended_datagrams_are_rejected() {
    let (dg, _) = seal_vec(&phone().sealer, &data_packet(1, b"0123456789"));
    let mut opener = server().opener;
    for len in 0..dg.len() {
        let mut t = dg[..len].to_vec();
        let result = opener.open(&mut t);
        assert!(result.is_err(), "prefix of {len} bytes opened");
        if (CLEAR_HEADER_LEN..CLEAR_HEADER_LEN + TAG_LEN).contains(&len) {
            assert!(matches!(
                result,
                Err(OpenError::Malformed(DecodeError::Truncated { .. }))
            ));
        }
    }
    let mut longer = dg.clone();
    longer.push(0);
    assert_eq!(opener.open(&mut longer), Err(OpenError::AuthFailed));
    assert_eq!(opener.highest_counter(), None);
    assert!(opener.open(&mut dg.clone()).is_ok());
}

#[test]
fn oversized_datagram_is_malformed_before_crypto() {
    let header = probe_packet(1).header().to_bytes();
    let mut dg = header.to_vec();
    dg.resize(MAX_DATAGRAM + 1, 0);
    assert_eq!(
        server().opener.open(&mut dg),
        Err(OpenError::Malformed(DecodeError::Invalid(
            Invalid::BodyTooLarge {
                len: MAX_BODY_LEN + 1,
                max: MAX_BODY_LEN
            }
        )))
    );
}

#[test]
fn authentic_but_undecodable_body_is_decode_error_and_counts() {
    let (p2s, _) = phone_keys(&SECRET, SID);
    let header = ClearHeader {
        packet_type: PacketType::Probe,
        link_id: 1,
        session_id: SID,
        tx_counter: 7,
    }
    .to_bytes();
    let mut opener = server().opener;
    let mut dg = seal_raw(&p2s, header, &[1, 2, 3]);
    assert!(matches!(
        opener.open(&mut dg.clone()),
        Err(OpenError::Decode(DecodeError::Truncated { .. }))
    ));
    // The tag was valid, so the counter is used up.
    assert_eq!(opener.highest_counter(), Some(7));
    assert_eq!(opener.open(&mut dg), Err(OpenError::Replayed));
}

// ---------- replay ----------

#[test]
fn same_datagram_twice_is_replayed() {
    let (dg, _) = seal_vec(&phone().sealer, &probe_packet(1));
    let mut opener = server().opener;
    assert!(opener.open(&mut dg.clone()).is_ok());
    assert_eq!(opener.open(&mut dg.clone()), Err(OpenError::Replayed));
    assert_eq!(opener.open(&mut dg.clone()), Err(OpenError::Replayed));
}

#[test]
fn counter_older_than_window_is_too_old() {
    let sealer = phone().sealer;
    let mut opener = server().opener;
    let (old, c_old) = seal_vec(&sealer, &probe_packet(1));
    sealer.set_next_counter(REPLAY_WINDOW);
    let (new, c_new) = seal_vec(&sealer, &probe_packet(1));
    assert_eq!((c_old, c_new), (0, REPLAY_WINDOW));
    assert!(opener.open(&mut new.clone()).is_ok());
    assert_eq!(opener.open(&mut old.clone()), Err(OpenError::TooOld));
}

#[test]
fn out_of_order_inside_window_is_accepted() {
    let sealer = phone().sealer;
    let mut dgs: Vec<_> = (0..50)
        .map(|_| seal_vec(&sealer, &probe_packet(1)).0)
        .collect();
    dgs.reverse();
    dgs.swap(3, 40);
    let mut opener = server().opener;
    for (i, dg) in dgs.iter().enumerate() {
        assert!(opener.open(&mut dg.clone()).is_ok(), "datagram {i}");
    }
    for dg in &dgs {
        assert_eq!(opener.open(&mut dg.clone()), Err(OpenError::Replayed));
    }
}

#[test]
fn forged_high_counter_does_not_move_window() {
    let sealer = phone().sealer;
    let mut opener = server().opener;
    let (first, _) = seal_vec(&sealer, &probe_packet(1));
    let (second, _) = seal_vec(&sealer, &probe_packet(1));
    assert!(opener.open(&mut first.clone()).is_ok());

    // Rewrite the counter of a real datagram to far ahead, and send a
    // datagram with the maximum counter and a junk tag.
    let mut forged = second.clone();
    forged[12..20].copy_from_slice(&(REPLAY_WINDOW * 10).to_be_bytes());
    assert_eq!(opener.open(&mut forged), Err(OpenError::AuthFailed));
    let mut junk = second.clone();
    junk[12..20].copy_from_slice(&u64::MAX.to_be_bytes());
    let n = junk.len();
    junk[n - TAG_LEN..].fill(0xAA);
    assert_eq!(opener.open(&mut junk), Err(OpenError::AuthFailed));

    assert_eq!(opener.highest_counter(), Some(0));
    // The real counter 1 is still accepted.
    assert_eq!(
        opener.open(&mut second.clone()).map(|p| p.tx_counter),
        Ok(1)
    );
}
