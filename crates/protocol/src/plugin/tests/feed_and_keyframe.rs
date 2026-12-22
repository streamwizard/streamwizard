// SPDX-License-Identifier: MIT
use super::*;

// ---------- FEED_STATE ----------

fn st(slot: u8, state: SlotState) -> SlotStatus {
    SlotStatus { slot, state }
}

fn decode_fs(payload: &[u8]) -> Result<FeedState, DecodeError> {
    FeedState::decode(&ctl(CMD_FEED_STATE, payload))
}

#[test]
fn golden_feed_state() {
    let fs = FeedState {
        version: 0x0A0B_0C0D,
        slots: vec![
            st(0, SlotState::Live),
            st(1, SlotState::Offline),
            st(9, SlotState::UnknownKey),
        ],
    };
    let mut buf = [0u8; 64];
    let len = fs.encode(&mut buf).unwrap();
    assert_eq!(len, fs.encoded_len());
    assert_eq!(&buf[..len], &[0x0A, 0x0B, 0x0C, 0x0D, 3, 0, 1, 1, 2, 9, 3]);
    assert_eq!(decode_fs(&buf[..len]), Ok(fs));
    // Nothing applied yet.
    let none = FeedState {
        version: 0,
        slots: vec![],
    };
    let len = none.encode(&mut buf).unwrap();
    assert_eq!(&buf[..len], &[0, 0, 0, 0, 0]);
    assert_eq!(decode_fs(&buf[..len]), Ok(none));
}

#[test]
fn largest_feed_state_round_trips() {
    let fs = FeedState {
        version: u32::MAX,
        slots: (0..MAX_SUBSCRIPTIONS as u8)
            .map(|i| st(i * 4, SlotState::ALL[usize::from(i) % SlotState::ALL.len()]))
            .collect(),
    };
    let mut buf = [0u8; MAX_CONTROL_PAYLOAD];
    let len = fs.encode(&mut buf).unwrap();
    assert_eq!(len, 5 + 2 * MAX_SUBSCRIPTIONS);
    assert_eq!(decode_fs(&buf[..len]), Ok(fs));
}

#[test]
fn feed_state_rules() {
    let inv = |e: Invalid| Err(DecodeError::Invalid(e));
    let ok = [0, 0, 0, 1, 2, 0, 1, 4, 2];
    assert!(decode_fs(&ok).is_ok());
    for state in [0u8, 7, 255] {
        assert_eq!(
            decode_fs(&[0, 0, 0, 1, 1, 0, state]),
            Err(DecodeError::UnknownSlotState(state))
        );
    }
    assert_eq!(
        decode_fs(&[0, 0, 0, 1, 2, 4, 1, 4, 2]),
        inv(Invalid::SlotOrder)
    );
    assert_eq!(
        decode_fs(&[0, 0, 0, 1, 2, 4, 1, 3, 2]),
        inv(Invalid::SlotOrder)
    );
    assert_eq!(
        decode_fs(&[0, 0, 0, 1, 65]),
        inv(Invalid::TooManySubscriptions { count: 65, max: 64 })
    );
    let mut trailing = ok.to_vec();
    trailing.push(1);
    assert_eq!(decode_fs(&trailing), Err(DecodeError::TrailingBytes(1)));
    for len in 0..ok.len() {
        assert!(
            matches!(decode_fs(&ok[..len]), Err(DecodeError::Truncated { .. })),
            "prefix {len}"
        );
    }
    assert_eq!(
        FeedState::decode(&ctl(CMD_SUBSCRIBE_SET, &ok)),
        Err(DecodeError::UnexpectedCommand(CMD_SUBSCRIBE_SET))
    );
    assert!(matches!(
        decode_fs(&vec![0u8; MAX_CONTROL_PAYLOAD + 1]),
        Err(DecodeError::Invalid(Invalid::BodyTooLarge { .. }))
    ));

    // The encoder rejects the same.
    let mut buf = [0u8; MAX_CONTROL_PAYLOAD];
    let mut enc = |slots| FeedState { version: 1, slots }.encode(&mut buf);
    assert_eq!(
        enc(vec![st(2, SlotState::Live), st(2, SlotState::Live)]),
        Err(EncodeError::Invalid(Invalid::SlotOrder))
    );
    assert_eq!(
        enc((0..=64).map(|i| st(i, SlotState::Live)).collect()),
        Err(EncodeError::Invalid(Invalid::TooManySubscriptions {
            count: 65,
            max: 64
        }))
    );
    let fs = FeedState {
        version: 1,
        slots: vec![st(0, SlotState::Live)],
    };
    assert_eq!(
        fs.encode(&mut buf[..6]),
        Err(EncodeError::BufferTooSmall {
            needed: 7,
            available: 6
        })
    );
}

#[test]
fn slot_state_values() {
    for s in SlotState::ALL {
        assert_eq!(SlotState::try_from(s as u8), Ok(s));
    }
    assert_eq!(
        SlotState::ALL.map(|s| s as u8),
        [1, 2, 3, 4, 5, 6],
        "1 live, 2 offline, 3 unknown key, 4 degraded, 5 down, 6 recovering"
    );
    let with_session: Vec<_> = SlotState::ALL
        .into_iter()
        .filter(|s| s.has_session())
        .collect();
    assert_eq!(
        with_session,
        [
            SlotState::Live,
            SlotState::Degraded,
            SlotState::Down,
            SlotState::Recovering
        ]
    );
}

// ---------- KEYFRAME_REQUEST ----------

fn decode_kr(payload: &[u8]) -> Result<KeyframeRequest, DecodeError> {
    KeyframeRequest::decode(&ctl(CMD_KEYFRAME_REQUEST, payload))
}

#[test]
fn golden_keyframe_request() {
    let kr = KeyframeRequest {
        slots: vec![0, 5, 63],
    };
    let mut buf = [0u8; 16];
    let len = kr.encode(&mut buf).unwrap();
    assert_eq!(len, kr.encoded_len());
    assert_eq!(&buf[..len], &[3, 0, 5, 63]);
    assert_eq!(decode_kr(&buf[..len]), Ok(kr));
    let one = KeyframeRequest { slots: vec![255] };
    let len = one.encode(&mut buf).unwrap();
    assert_eq!(&buf[..len], &[1, 255]);
    assert_eq!(decode_kr(&buf[..len]), Ok(one));
}

#[test]
fn largest_keyframe_request_round_trips() {
    let kr = KeyframeRequest {
        slots: (0..MAX_SUBSCRIPTIONS as u8).map(|i| i * 4 + 1).collect(),
    };
    let mut buf = [0u8; MAX_CONTROL_PAYLOAD];
    let len = kr.encode(&mut buf).unwrap();
    assert_eq!(len, 1 + MAX_SUBSCRIPTIONS);
    assert_eq!(decode_kr(&buf[..len]), Ok(kr));
}

#[test]
fn keyframe_request_rules() {
    let inv = |e: Invalid| Err(DecodeError::Invalid(e));
    let ok = [3, 1, 2, 9];
    assert!(decode_kr(&ok).is_ok());
    assert_eq!(decode_kr(&[0]), inv(Invalid::NoSlots));
    assert_eq!(decode_kr(&[2, 4, 4]), inv(Invalid::SlotOrder));
    assert_eq!(decode_kr(&[2, 4, 3]), inv(Invalid::SlotOrder));
    assert_eq!(
        decode_kr(&[65]),
        inv(Invalid::TooManySubscriptions { count: 65, max: 64 })
    );
    assert_eq!(
        decode_kr(&[255]),
        inv(Invalid::TooManySubscriptions {
            count: 255,
            max: 64
        })
    );
    let mut trailing = ok.to_vec();
    trailing.push(10);
    assert_eq!(decode_kr(&trailing), Err(DecodeError::TrailingBytes(1)));
    for len in 0..ok.len() {
        assert!(
            matches!(decode_kr(&ok[..len]), Err(DecodeError::Truncated { .. })),
            "prefix {len}"
        );
    }
    assert_eq!(
        KeyframeRequest::decode(&ctl(CMD_FEED_STATE, &ok)),
        Err(DecodeError::UnexpectedCommand(CMD_FEED_STATE))
    );
    assert!(matches!(
        decode_kr(&vec![0u8; MAX_CONTROL_PAYLOAD + 1]),
        Err(DecodeError::Invalid(Invalid::BodyTooLarge { .. }))
    ));
    // Every payload of up to 3 bytes: decode never panics, and what
    // decodes encodes back to the same bytes.
    for a in 0..=255u8 {
        for b in 0..=255u8 {
            for p in [vec![a], vec![a, b], vec![a, b, b.wrapping_add(1)]] {
                if let Ok(kr) = decode_kr(&p) {
                    let mut buf = [0u8; 8];
                    let n = kr.encode(&mut buf).unwrap();
                    assert_eq!(&buf[..n], &p[..]);
                }
            }
        }
    }

    // The encoder rejects the same.
    let mut buf = [0u8; MAX_CONTROL_PAYLOAD];
    let mut enc = |slots| KeyframeRequest { slots }.encode(&mut buf);
    assert_eq!(enc(vec![]), Err(EncodeError::Invalid(Invalid::NoSlots)));
    assert_eq!(
        enc(vec![2, 2]),
        Err(EncodeError::Invalid(Invalid::SlotOrder))
    );
    assert_eq!(
        enc(vec![3, 2]),
        Err(EncodeError::Invalid(Invalid::SlotOrder))
    );
    assert_eq!(
        enc((0..=64).collect()),
        Err(EncodeError::Invalid(Invalid::TooManySubscriptions {
            count: 65,
            max: 64
        }))
    );
    let kr = KeyframeRequest { slots: vec![0, 1] };
    assert_eq!(
        kr.encode(&mut buf[..2]),
        Err(EncodeError::BufferTooSmall {
            needed: 3,
            available: 2
        })
    );
}
