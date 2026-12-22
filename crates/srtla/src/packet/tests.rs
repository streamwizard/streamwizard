use super::*;
use proptest::prelude::*;

fn id(b: u8) -> GroupId {
    GroupId([b; ID_LEN])
}

#[test]
fn first_two_bytes_match_wire_notes() {
    let cases = [
        (Message::Keepalive, [0x90, 0x00]),
        (Message::Ack([0; 10]), [0x91, 0x00]),
        (Message::Reg1(id(1)), [0x92, 0x00]),
        (Message::Reg2(id(1)), [0x92, 0x01]),
        (Message::Reg3, [0x92, 0x02]),
        (Message::RegErr, [0x92, 0x10]),
        (Message::RegNgp, [0x92, 0x11]),
        (Message::RegNak, [0x92, 0x12]),
    ];
    for (m, head) in cases {
        let b = m.encode();
        assert_eq!(b[..2], head, "{m:?}");
        assert_eq!(Message::parse(&b), Some(m));
    }
}

/// Hand-written wire bytes from the notes (B1 to B3), parse direction.
#[test]
fn wire_note_vectors_parse() {
    let mut reg = vec![0x92, 0x00];
    reg.extend([0x5A; 256]);
    assert_eq!(classify(&reg), Datagram::Srtla(Message::Reg1(id(0x5A))));
    reg[1] = 0x01;
    assert_eq!(classify(&reg), Datagram::Srtla(Message::Reg2(id(0x5A))));
    let short = [
        ([0x90, 0x00], Message::Keepalive),
        ([0x92, 0x02], Message::Reg3),
        ([0x92, 0x10], Message::RegErr),
        ([0x92, 0x11], Message::RegNgp),
        ([0x92, 0x12], Message::RegNak),
    ];
    for (b, m) in short {
        assert_eq!(Message::parse(&b), Some(m));
    }
    // SRTLA ACK: 91 00, two zero bytes, ten big-endian sequence numbers.
    let ack: Vec<u8> = [0x91, 0x00, 0x00, 0x00]
        .into_iter()
        .chain((1u32..=10).flat_map(u32::to_be_bytes))
        .collect();
    assert_eq!(
        Message::parse(&ack),
        Some(Message::Ack([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))
    );
}

#[test]
fn exact_lengths() {
    assert_eq!(Message::Reg1(id(0)).encode().len(), 258);
    assert_eq!(Message::Reg2(id(0)).encode().len(), 258);
    assert_eq!(Message::Ack([0; 10]).encode().len(), 44);
    for m in [
        Message::Keepalive,
        Message::Reg3,
        Message::RegErr,
        Message::RegNgp,
        Message::RegNak,
    ] {
        assert_eq!(m.encode().len(), 2);
    }
}

#[test]
fn wrong_length_is_not_that_message() {
    for m in [
        Message::Reg1(id(7)),
        Message::Reg2(id(7)),
        Message::Ack([1; 10]),
    ] {
        let b = m.encode();
        let mut long = b.clone();
        long.push(0);
        assert_eq!(Message::parse(&b[..b.len() - 1]), None);
        assert_eq!(Message::parse(&long), None);
        assert_eq!(classify(&b[..b.len() - 1]), Datagram::Garbage);
        assert_eq!(classify(&long), Datagram::Garbage);
    }
    for m in [
        Message::Reg3,
        Message::RegErr,
        Message::RegNgp,
        Message::RegNak,
    ] {
        let mut b = m.encode();
        b.push(0);
        assert_eq!(Message::parse(&b), None);
        assert_eq!(Message::parse(&b[..1]), None);
    }
}

#[test]
fn keepalive_takes_any_payload() {
    for len in [2, 10, 102, 1500] {
        let mut b = vec![0; len];
        b[0] = 0x90;
        assert_eq!(classify(&b), Datagram::Srtla(Message::Keepalive));
    }
    assert_eq!(classify(&[0x90]), Datagram::Garbage);
}

#[test]
fn ack_layout() {
    let seqs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0x7FFF_FFFF];
    let b = encode_ack(&seqs);
    assert_eq!(b[..4], [0x91, 0x00, 0, 0]);
    assert_eq!(b[4..8], [0, 0, 0, 1]);
    assert_eq!(b[40..44], [0x7F, 0xFF, 0xFF, 0xFF]);
    assert_eq!(Message::parse(&b), Some(Message::Ack(seqs)));
}

#[test]
fn classify_srt_and_garbage() {
    let mut data = [0u8; 16];
    data[3] = 5;
    assert_eq!(classify(&data), Datagram::SrtData);
    assert_eq!(classify(&data[..15]), Datagram::Garbage);
    let mut ctrl = [0u8; 16];
    ctrl[0] = 0x80; // handshake
    ctrl[1] = 0x00;
    assert_eq!(classify(&ctrl), Datagram::SrtControl);
    ctrl[..2].copy_from_slice(&[0xFF, 0xFF]); // SRT user type 0x7FFF
    assert_eq!(classify(&ctrl), Datagram::SrtControl);
    assert_eq!(classify(&ctrl[..4]), Datagram::Garbage);
    // Unknown type in the SRTLA range, also when long enough for SRT.
    let mut unknown = [0u8; 16];
    unknown[..2].copy_from_slice(&[0x93, 0x00]);
    assert_eq!(classify(&unknown), Datagram::Garbage);
    assert_eq!(classify(&[]), Datagram::Garbage);
    assert_eq!(classify(&vec![0; 1501]), Datagram::Garbage);
    assert_eq!(classify(&vec![0; 1500]), Datagram::SrtData);
}

#[test]
fn debug_hides_group_id() {
    let s = format!("{:?}", Message::Reg2(id(0xAB)));
    assert!(
        !s.contains("171") && !s.contains("ab") && !s.contains("AB"),
        "{s}"
    );
}

fn any_message() -> impl Strategy<Value = Message> {
    let idb = proptest::collection::vec(any::<u8>(), ID_LEN).prop_map(|v| {
        let mut a = [0; ID_LEN];
        a.copy_from_slice(&v);
        GroupId(a)
    });
    prop_oneof![
        Just(Message::Keepalive),
        any::<[u32; 10]>().prop_map(Message::Ack),
        idb.clone().prop_map(Message::Reg1),
        idb.prop_map(Message::Reg2),
        Just(Message::Reg3),
        Just(Message::RegErr),
        Just(Message::RegNgp),
        Just(Message::RegNak),
    ]
}

proptest! {
    #[test]
    fn round_trip(m in any_message()) {
        prop_assert_eq!(Message::parse(&m.encode()), Some(m));
    }

    #[test]
    fn any_bytes_never_panic(b in proptest::collection::vec(any::<u8>(), 0..1600)) {
        let _ = classify(&b);
        if let Some(m) = Message::parse(&b) {
            // Re-encodes to the same bytes, except the free keepalive payload
            // and the ACK's two unread bytes.
            if !matches!(m, Message::Keepalive | Message::Ack(_)) {
                prop_assert_eq!(m.encode(), b);
            }
        }
    }
}
