// SPDX-License-Identifier: MIT
use super::*;

// ---------- CLOCK_MAP ----------

fn cm(slot: u8, valid_from: u64, ts_offset: i64, clock_offset: Option<i64>) -> ClockMapEntry {
    ClockMapEntry {
        slot,
        valid_from,
        ts_offset,
        clock_offset,
    }
}

fn decode_cm(payload: &[u8]) -> Result<ClockMap, DecodeError> {
    ClockMap::decode(&ctl(CMD_CLOCK_MAP, payload))
}

fn encode_cm(map: &ClockMap) -> Vec<u8> {
    let mut buf = vec![0u8; MAX_CONTROL_PAYLOAD];
    let len = map.encode(&mut buf).unwrap();
    assert_eq!(len, map.encoded_len());
    buf.truncate(len);
    buf
}

/// Hand-built entry bytes.
fn raw_cm_entry(
    slot: u8,
    flags: u8,
    valid_from: u64,
    ts_offset: i64,
    clock_offset: i64,
) -> Vec<u8> {
    let mut e = vec![slot, flags];
    e.extend(valid_from.to_be_bytes());
    e.extend(ts_offset.to_be_bytes());
    e.extend(clock_offset.to_be_bytes());
    e
}

fn raw_cm(entries: &[Vec<u8>]) -> Vec<u8> {
    let mut p = vec![entries.len() as u8];
    for e in entries {
        p.extend_from_slice(e);
    }
    p
}

#[test]
fn golden_clock_map() {
    let map = ClockMap {
        entries: vec![
            cm(0, 0x0102_0304_0506_0708, -2, Some(0x10)),
            cm(63, 5, 0x7F, None),
        ],
    };
    let bytes = encode_cm(&map);
    assert_eq!(
        bytes,
        [
            2, // count
            0, 1, // slot 0, clock_synced
            1, 2, 3, 4, 5, 6, 7, 8, // valid_from
            0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFE, // ts_offset −2
            0, 0, 0, 0, 0, 0, 0, 0x10, // clock_offset
            63, 0, // slot 63, not synced
            0, 0, 0, 0, 0, 0, 0, 5, // valid_from
            0, 0, 0, 0, 0, 0, 0, 0x7F, // ts_offset
            0, 0, 0, 0, 0, 0, 0, 0, // clock_offset 0
        ]
    );
    assert_eq!(bytes.len(), 1 + 2 * 26);
    assert_eq!(decode_cm(&bytes), Ok(map));
}

#[test]
fn clock_map_round_trips() {
    // One entry, synced with offset 0 (distinct from not synced).
    for e in [
        cm(7, 1_000_000, 123_456, Some(0)),
        cm(7, 1_000_000, 123_456, None),
        cm(0, 0, 0, None),
    ] {
        let map = ClockMap { entries: vec![e] };
        let bytes = encode_cm(&map);
        assert_eq!(bytes.len(), 27);
        assert_eq!(decode_cm(&bytes), Ok(map));
    }
    // Extreme and negative values.
    let extremes = [
        (u64::MAX, i64::MIN, Some(i64::MAX)),
        (u64::MAX, i64::MAX, Some(i64::MIN)),
        (0, -1, Some(-1)),
        (0, i64::MIN, None),
        (u64::MAX - 1, -86_400_000_000, Some(-3_600_000_000)),
    ];
    let map = ClockMap {
        entries: extremes
            .iter()
            .enumerate()
            .map(|(i, &(v, t, c))| cm(i as u8 * 10, v, t, c))
            .collect(),
    };
    assert_eq!(decode_cm(&encode_cm(&map)), Ok(map));
}

#[test]
fn largest_clock_map_round_trips_in_a_control_body() {
    let map = ClockMap {
        entries: (0..MAX_CLOCK_MAP_ENTRIES as u8)
            .map(|i| {
                let synced = (i % 2 == 0).then_some(-i64::from(i) * 1000);
                // Slots 21, 27, ..., 255: any u8.
                cm(i * 6 + 21, u64::from(i) << 40, i64::from(i) - 20, synced)
            })
            .collect(),
    };
    assert_eq!(map.entries.last().unwrap().slot, 255);
    let payload = encode_cm(&map);
    assert_eq!(payload.len(), 1041);
    // It rides in a CONTROL body like any command.
    let mut buf = [0u8; MAX_BODY_LEN];
    let len = Body::Control(ctl(CMD_CLOCK_MAP, &payload))
        .encode(&mut buf)
        .unwrap();
    assert_eq!(&buf[..2], &[0x01, 0x04]);
    let Body::Control(c) = Body::decode(PacketType::Control, &buf[..len]).unwrap() else {
        panic!("not a control");
    };
    assert_eq!(c.command, CMD_CLOCK_MAP);
    assert_eq!(ClockMap::decode(&c), Ok(map));
}

#[test]
fn clock_map_decode_rules() {
    let inv = |e: Invalid| Err(DecodeError::Invalid(e));
    let e = |slot| raw_cm_entry(slot, 1, 10, -5, 7);
    let ok = raw_cm(&[e(1), e(2), e(63)]);
    // Slots are any u8.
    assert_eq!(
        decode_cm(&raw_cm(&[e(0), e(64), e(200), e(255)]))
            .unwrap()
            .entries
            .iter()
            .map(|x| x.slot)
            .collect::<Vec<_>>(),
        [0, 64, 200, 255]
    );
    assert!(decode_cm(&ok).is_ok());

    assert_eq!(decode_cm(&[0]), inv(Invalid::EmptyClockMap));
    // Count above the maximum is rejected before reading entries.
    for count in [41u8, 64, 255] {
        assert_eq!(
            decode_cm(&[count]),
            inv(Invalid::TooManyClockMapEntries {
                count: usize::from(count),
                max: 40
            })
        );
    }
    // 41 well-formed entries are rejected too (slots stay ascending).
    let many: Vec<_> = (0..41).map(e).collect();
    assert_eq!(
        decode_cm(&raw_cm(&many)),
        inv(Invalid::TooManyClockMapEntries { count: 41, max: 40 })
    );
    assert_eq!(
        decode_cm(&raw_cm(&[e(255), e(0)])),
        inv(Invalid::SlotOrder),
        "wraps"
    );
    assert_eq!(
        decode_cm(&raw_cm(&[e(255), e(255)])),
        inv(Invalid::SlotOrder),
        "duplicate 255"
    );
    assert_eq!(
        decode_cm(&raw_cm(&[e(3), e(1)])),
        inv(Invalid::SlotOrder),
        "not ascending"
    );
    assert_eq!(
        decode_cm(&raw_cm(&[e(3), e(3)])),
        inv(Invalid::SlotOrder),
        "duplicate"
    );
    for flags in [0x02u8, 0x03, 0x80, 0xFF] {
        assert_eq!(
            decode_cm(&raw_cm(&[raw_cm_entry(0, flags, 0, 0, 0)])),
            Err(DecodeError::UnknownClockMapFlags(flags))
        );
    }
    for offset in [1i64, -1, i64::MIN, i64::MAX] {
        assert_eq!(
            decode_cm(&raw_cm(&[raw_cm_entry(0, 0, 0, 0, offset)])),
            Err(DecodeError::ClockOffsetWithoutSync)
        );
    }
    // Not synced with offset 0 is fine; synced with any offset too.
    assert_eq!(
        decode_cm(&raw_cm(&[raw_cm_entry(0, 0, 0, 0, 0)])),
        Ok(ClockMap {
            entries: vec![cm(0, 0, 0, None)]
        })
    );
    // Trailing and missing bytes.
    let mut trailing = ok.clone();
    trailing.push(0);
    assert_eq!(decode_cm(&trailing), Err(DecodeError::TrailingBytes(1)));
    assert_eq!(decode_cm(&[0, 0]), Err(DecodeError::TrailingBytes(1)));
    for len in 0..ok.len() {
        assert!(
            matches!(decode_cm(&ok[..len]), Err(DecodeError::Truncated { .. })),
            "prefix {len}"
        );
    }
    // Oversized payload.
    assert!(matches!(
        decode_cm(&vec![0u8; MAX_CONTROL_PAYLOAD + 1]),
        Err(DecodeError::Invalid(Invalid::BodyTooLarge { .. }))
    ));
    // Wrong command.
    assert_eq!(
        ClockMap::decode(&ctl(CMD_KEYFRAME_REQUEST, &ok)),
        Err(DecodeError::UnexpectedCommand(CMD_KEYFRAME_REQUEST))
    );
}

#[test]
fn clock_map_encode_rejects_what_decode_rejects() {
    let mut buf = [0u8; MAX_CONTROL_PAYLOAD];
    let mut enc = |entries| ClockMap { entries }.encode(&mut buf);
    let e = |slot| cm(slot, 0, 0, None);
    assert_eq!(
        enc(vec![]),
        Err(EncodeError::Invalid(Invalid::EmptyClockMap))
    );
    assert_eq!(
        enc((0..41).map(e).collect()),
        Err(EncodeError::Invalid(Invalid::TooManyClockMapEntries {
            count: 41,
            max: 40
        }))
    );
    assert_eq!(
        enc(vec![e(2), e(2)]),
        Err(EncodeError::Invalid(Invalid::SlotOrder))
    );
    assert_eq!(
        enc(vec![e(3), e(2)]),
        Err(EncodeError::Invalid(Invalid::SlotOrder))
    );
    let map = ClockMap {
        entries: vec![e(0)],
    };
    assert_eq!(
        map.encode(&mut buf[..26]),
        Err(EncodeError::BufferTooSmall {
            needed: 27,
            available: 26
        })
    );
}

#[test]
fn clock_map_entry_original_capture_ts() {
    let e = cm(0, 1_000, -400, None);
    assert_eq!(e.original_capture_ts(999), None, "before valid_from");
    assert_eq!(e.original_capture_ts(1_000), Some(600));
    assert_eq!(e.original_capture_ts(5_000), Some(4_600));
    // Positive offset; up to u64::MAX exactly.
    let e = cm(0, 0, 10, None);
    assert_eq!(e.original_capture_ts(u64::MAX - 10), Some(u64::MAX));
    assert_eq!(e.original_capture_ts(u64::MAX - 9), None, "overflow");
    // Underflow below 0.
    let e = cm(0, 0, -10, None);
    assert_eq!(e.original_capture_ts(10), Some(0));
    assert_eq!(e.original_capture_ts(9), None, "underflow");
    // Extremes never panic.
    let e = cm(0, 0, i64::MIN, None);
    assert_eq!(e.original_capture_ts(0), None);
    assert_eq!(
        e.original_capture_ts(u64::MAX),
        Some(u64::MAX - (1u64 << 63))
    );
    let e = cm(0, 0, i64::MAX, None);
    assert_eq!(e.original_capture_ts(0), Some(i64::MAX as u64));
    assert_eq!(e.original_capture_ts(u64::MAX), None);
    let e = cm(0, u64::MAX, 0, Some(0));
    assert_eq!(e.original_capture_ts(u64::MAX - 1), None);
    assert_eq!(e.original_capture_ts(u64::MAX), Some(u64::MAX));
}

#[test]
fn clock_map_entry_capture_to_release() {
    // A frame captured at phone time 10 s, the phone clock 3 s ahead of
    // the connection clock (capture at 7 s there), released at 7.8 s on
    // the connection clock.
    let restamped = 7_800_000u64;
    let original = 10_000_000u64;
    let e = cm(0, 0, original as i64 - restamped as i64, Some(3_000_000));
    assert_eq!(e.original_capture_ts(restamped), Some(original));
    assert_eq!(e.capture_to_release_us(), Some(800_000));
    // Phone clock behind the connection clock.
    let e = cm(0, 0, -9_000_000, Some(-8_200_000));
    assert_eq!(e.capture_to_release_us(), Some(800_000));
    // Without clock sync there is no age.
    assert_eq!(cm(0, 0, 5, None).capture_to_release_us(), None);
    // Overflow is None, not a panic.
    assert_eq!(cm(0, 0, -1, Some(i64::MAX)).capture_to_release_us(), None);
    assert_eq!(cm(0, 0, 1, Some(i64::MIN)).capture_to_release_us(), None);
    assert_eq!(
        cm(0, 0, i64::MIN + 1, Some(0)).capture_to_release_us(),
        Some(i64::MAX)
    );
    assert_eq!(cm(0, 0, i64::MIN, Some(0)).capture_to_release_us(), None);
    assert_eq!(
        cm(0, 0, i64::MAX, Some(i64::MAX)).capture_to_release_us(),
        Some(0)
    );
}

#[test]
fn control_commands_are_told_apart() {
    let map = ClockMap {
        entries: vec![cm(1, 2, 3, Some(4))],
    };
    let payload = encode_cm(&map);
    // Each decoder takes only its own command.
    assert_eq!(
        SubscribePart::decode(&ctl(CMD_CLOCK_MAP, &payload)),
        Err(DecodeError::UnexpectedCommand(CMD_CLOCK_MAP))
    );
    assert_eq!(
        FeedState::decode(&ctl(CMD_CLOCK_MAP, &payload)),
        Err(DecodeError::UnexpectedCommand(CMD_CLOCK_MAP))
    );
    assert_eq!(
        KeyframeRequest::decode(&ctl(CMD_CLOCK_MAP, &payload)),
        Err(DecodeError::UnexpectedCommand(CMD_CLOCK_MAP))
    );
    for other in [CMD_SUBSCRIBE_SET, CMD_FEED_STATE, CMD_KEYFRAME_REQUEST] {
        assert_eq!(
            ClockMap::decode(&ctl(other, &payload)),
            Err(DecodeError::UnexpectedCommand(other))
        );
    }
    assert_eq!(ClockMap::decode(&ctl(CMD_CLOCK_MAP, &payload)), Ok(map));
    // Unknown commands are unchanged: the CONTROL body carries any command
    // and payload, and every plugin decoder rejects them, so receivers
    // that dispatch on the command ignore them.
    for unknown in [0x0000u16, 0x0001, 0x0100, 0x0105, 0x01FF, 0xFFFF] {
        let mut buf = [0u8; MAX_BODY_LEN];
        let len = Body::Control(ctl(unknown, &payload))
            .encode(&mut buf)
            .unwrap();
        let Body::Control(c) = Body::decode(PacketType::Control, &buf[..len]).unwrap() else {
            panic!("not a control");
        };
        assert_eq!(c, ctl(unknown, &payload));
        let err = DecodeError::UnexpectedCommand(unknown);
        assert_eq!(SubscribePart::decode(&c).unwrap_err(), err);
        assert_eq!(FeedState::decode(&c).unwrap_err(), err);
        assert_eq!(KeyframeRequest::decode(&c).unwrap_err(), err);
        assert_eq!(ClockMap::decode(&c).unwrap_err(), err);
    }
}

#[test]
fn clock_map_entry_supersedes() {
    let current = cm(5, 1_000, -400, None);
    // Newer start replaces; equal start replaces (repeat or refinement).
    assert!(cm(5, 1_001, -390, None).supersedes(&current));
    assert!(cm(5, 1_000, -400, None).supersedes(&current), "repeat");
    assert!(cm(5, 1_000, -400, Some(3)).supersedes(&current), "refined");
    assert!(current.supersedes(&current));
    // A reordered older message does not.
    assert!(!cm(5, 999, -400, Some(3)).supersedes(&current));
    assert!(!cm(5, 0, 0, None).supersedes(&current));
    // Another slot never does, whatever its start.
    assert!(!cm(6, 1_001, -400, None).supersedes(&current));
    assert!(!cm(4, u64::MAX, -400, None).supersedes(&current));
    // Extremes.
    let max = cm(255, u64::MAX, 0, None);
    assert!(max.supersedes(&max));
    assert!(!cm(255, u64::MAX - 1, 0, None).supersedes(&max));
    assert!(max.supersedes(&cm(255, 0, 0, None)));
}
