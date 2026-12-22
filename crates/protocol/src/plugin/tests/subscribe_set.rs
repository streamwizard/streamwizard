// SPDX-License-Identifier: MIT
use super::*;

// ---------- SUBSCRIBE_SET ----------

#[test]
fn golden_subscribe_set() {
    let set = SubscribeSet {
        caps: 0,
        version: 0x0102_0304,
        entries: vec![sub(0, "ab"), sub(7, "out-1")],
    };
    let parts = set.encode_parts().unwrap();
    assert_eq!(
        parts,
        [vec![
            1, 2, 3, 4, // version
            0, 1, // part 0 of 1
            2, // count
            0, 2, b'a', b'b', // slot 0, "ab"
            7, 5, b'o', b'u', b't', b'-', b'1', // slot 7, "out-1"
        ]]
    );
    // It rides in a CONTROL body like any command.
    let mut buf = [0u8; MAX_BODY_LEN];
    let body = Body::Control(ctl(CMD_SUBSCRIBE_SET, &parts[0]));
    let len = body.encode(&mut buf).unwrap();
    assert_eq!(&buf[..2], &[0x01, 0x01]);
    let Body::Control(c) = Body::decode(PacketType::Control, &buf[..len]).unwrap() else {
        panic!("not a control");
    };
    assert_eq!(
        assemble(&set),
        Assembled::Complete(set.clone()),
        "single part completes at once"
    );
    assert_eq!(
        SubscribePart::decode(&c).unwrap(),
        SubscribePart {
            caps: 0,
            version: 0x0102_0304,
            part: 0,
            part_count: 1,
            entries: set.entries,
        }
    );
}

#[test]
fn empty_set_is_one_empty_part() {
    let set = SubscribeSet {
        caps: 0,
        version: 9,
        entries: vec![],
    };
    let parts = set.encode_parts().unwrap();
    assert_eq!(parts, [vec![0, 0, 0, 9, 0, 1, 0]]);
    assert_eq!(assemble(&set), Assembled::Complete(set));
}

#[test]
fn realistic_sets_fit_one_part() {
    // 17 hex keys of 64 characters: 7 + 17 × 66 = 1129 B.
    let entries: Vec<_> = (0..17).map(|i| sub(i, HEX_KEY)).collect();
    let set = SubscribeSet {
        caps: 0,
        version: 1,
        entries,
    };
    assert_eq!(set.encode_parts().unwrap().len(), 1);
    let mut entries = set.entries.clone();
    entries.push(sub(17, HEX_KEY));
    let set = SubscribeSet {
        caps: 0,
        version: 1,
        entries,
    };
    assert_eq!(set.encode_parts().unwrap().len(), 2);
}

#[test]
fn largest_set_needs_all_parts_and_round_trips() {
    let entries: Vec<_> = (0..MAX_SUBSCRIPTIONS as u8)
        .map(|i| sub(i * 3, &long_key(i, MAX_OUTPUT_KEY_LEN)))
        .collect();
    let set = SubscribeSet {
        caps: 0,
        version: 77,
        entries,
    };
    let payloads = set.encode_parts().unwrap();
    assert_eq!(payloads.len(), usize::from(MAX_SUBSCRIBE_PARTS));
    for p in &payloads {
        assert!(p.len() <= MAX_CONTROL_PAYLOAD);
        // Each part is a valid CONTROL body.
        let mut buf = [0u8; MAX_BODY_LEN];
        Body::Control(ctl(CMD_SUBSCRIBE_SET, p))
            .encode(&mut buf)
            .unwrap();
    }
    assert_eq!(assemble(&set), Assembled::Complete(set));
}

#[test]
fn subscribe_set_rules() {
    let bad = |version, entries| {
        SubscribeSet {
            caps: 0,
            version,
            entries,
        }
        .encode_parts()
    };
    assert_eq!(
        bad(0, vec![]),
        Err(EncodeError::Invalid(Invalid::SubscribeVersionZero))
    );
    assert_eq!(
        bad(1, vec![sub(2, "a"), sub(1, "b")]),
        Err(EncodeError::Invalid(Invalid::SlotOrder))
    );
    assert_eq!(
        bad(1, vec![sub(2, "a"), sub(2, "b")]),
        Err(EncodeError::Invalid(Invalid::SlotOrder))
    );
    assert_eq!(
        bad(1, (0..=64).map(|i| sub(i, "a")).collect()),
        Err(EncodeError::Invalid(Invalid::TooManySubscriptions {
            count: 65,
            max: 64
        }))
    );
    // The same key in two slots is fine.
    assert!(bad(1, vec![sub(0, "a"), sub(1, "a")]).is_ok());
}

/// Hand-built part payload.
fn raw_part(version: u32, part: u8, part_count: u8, entries: &[(u8, &[u8])]) -> Vec<u8> {
    let mut p = version.to_be_bytes().to_vec();
    p.extend([part, part_count, entries.len() as u8]);
    for (slot, k) in entries {
        p.extend([*slot, k.len() as u8]);
        p.extend_from_slice(k);
    }
    p
}

fn decode_part(payload: &[u8]) -> Result<SubscribePart, DecodeError> {
    SubscribePart::decode(&ctl(CMD_SUBSCRIBE_SET, payload))
}

#[test]
fn subscribe_part_decode_rules() {
    let ok = raw_part(1, 0, 1, &[(0, b"a"), (5, b"bc")]);
    assert!(decode_part(&ok).is_ok());

    let inv = |e: Invalid| Err(DecodeError::Invalid(e));
    assert_eq!(
        decode_part(&raw_part(0, 0, 1, &[])),
        inv(Invalid::SubscribeVersionZero)
    );
    assert_eq!(
        decode_part(&raw_part(1, 0, 0, &[])),
        inv(Invalid::SubscribePartCount(0))
    );
    assert_eq!(
        decode_part(&raw_part(1, 0, 9, &[(0, b"a")])),
        inv(Invalid::SubscribePartCount(9))
    );
    assert_eq!(
        decode_part(&raw_part(1, 2, 2, &[(0, b"a")])),
        inv(Invalid::SubscribePartIndex { index: 2, count: 2 })
    );
    assert_eq!(
        decode_part(&raw_part(1, 1, 2, &[])),
        inv(Invalid::EmptySubscribePart)
    );
    assert_eq!(
        decode_part(&raw_part(1, 0, 1, &[(3, b"a"), (3, b"b")])),
        inv(Invalid::SlotOrder)
    );
    assert_eq!(
        decode_part(&raw_part(1, 0, 1, &[(3, b"a"), (1, b"b")])),
        inv(Invalid::SlotOrder)
    );
    assert_eq!(
        decode_part(&raw_part(1, 0, 1, &[(0, b"")])),
        inv(Invalid::OutputKeyLength(0))
    );
    assert_eq!(
        decode_part(&raw_part(1, 0, 1, &[(0, &[b'x'; 129])])),
        inv(Invalid::OutputKeyLength(129))
    );
    for byte in [b' ', 0, 0x7f, 0x80, 0xff] {
        assert_eq!(
            decode_part(&raw_part(1, 0, 1, &[(0, &[b'a', byte])])),
            inv(Invalid::OutputKeyCharset)
        );
    }
    // Count above the maximum is rejected before reading entries.
    let mut many = raw_part(1, 0, 1, &[]);
    many[6] = 65;
    assert_eq!(
        decode_part(&many),
        inv(Invalid::TooManySubscriptions { count: 65, max: 64 })
    );
    // Trailing and missing bytes. One byte after the entries is the caps
    // (SWIRL-174), never 0; anything after it is trailing.
    let mut trailing = ok.clone();
    trailing.push(0);
    assert_eq!(decode_part(&trailing), inv(Invalid::SubscribeCapsZero));
    trailing[ok.len()] = CAP_PTS_OFFSET;
    assert_eq!(decode_part(&trailing).unwrap().caps, CAP_PTS_OFFSET);
    trailing.push(0);
    assert_eq!(decode_part(&trailing), Err(DecodeError::TrailingBytes(1)));
    for len in 0..ok.len() {
        assert!(
            matches!(decode_part(&ok[..len]), Err(DecodeError::Truncated { .. })),
            "prefix {len}"
        );
    }
    // Oversized payload.
    let big = vec![0u8; MAX_CONTROL_PAYLOAD + 1];
    assert!(matches!(
        decode_part(&big),
        Err(DecodeError::Invalid(Invalid::BodyTooLarge { .. }))
    ));
    // Wrong command.
    assert_eq!(
        SubscribePart::decode(&ctl(CMD_FEED_STATE, &ok)),
        Err(DecodeError::UnexpectedCommand(CMD_FEED_STATE))
    );
}

#[test]
fn subscribe_part_encode_rejects_what_decode_rejects() {
    let part = |part, part_count, entries| SubscribePart {
        caps: 0,
        version: 1,
        part,
        part_count,
        entries,
    };
    let mut buf = [0u8; MAX_CONTROL_PAYLOAD];
    for (p, e) in [
        (part(0, 0, vec![]), Invalid::SubscribePartCount(0)),
        (
            part(1, 1, vec![]),
            Invalid::SubscribePartIndex { index: 1, count: 1 },
        ),
        (part(0, 2, vec![]), Invalid::EmptySubscribePart),
        (
            part(0, 1, (0..9).map(|i| sub(i, &long_key(i, 128))).collect()),
            Invalid::BodyTooLarge {
                len: 2 + 7 + 9 * 130,
                max: MAX_BODY_LEN,
            },
        ),
    ] {
        assert_eq!(p.encode(&mut buf), Err(EncodeError::Invalid(e)));
    }
    let p = part(0, 1, vec![sub(0, "abc")]);
    assert_eq!(p.encoded_len(), 12);
    assert_eq!(
        p.encode(&mut buf[..11]),
        Err(EncodeError::BufferTooSmall {
            needed: 12,
            available: 11
        })
    );
    let len = p.encode(&mut buf).unwrap();
    assert_eq!(decode_part(&buf[..len]), Ok(p));
}

// ---------- assembler ----------

fn big_set(version: u32) -> SubscribeSet {
    SubscribeSet {
        caps: 0,
        version,
        entries: (0..20)
            .map(|i| sub(i, &long_key(i, MAX_OUTPUT_KEY_LEN)))
            .collect(),
    }
}

#[test]
fn assembler_out_of_order_and_duplicates() {
    let set = big_set(3);
    let parts = parts_of(&set);
    assert_eq!(parts.len(), 3);
    let mut a = SubscribeAssembler::new();
    assert_eq!(a.applied_version(), 0);
    assert_eq!(a.push(parts[2].clone()), Ok(Assembled::Incomplete));
    assert_eq!(a.push(parts[2].clone()), Ok(Assembled::Incomplete));
    assert_eq!(a.push(parts[0].clone()), Ok(Assembled::Incomplete));
    assert_eq!(a.applied_version(), 0);
    assert_eq!(
        a.push(parts[1].clone()),
        Ok(Assembled::Complete(set.clone()))
    );
    assert_eq!(a.applied_version(), 3);
    // Resends of the applied version are stale.
    for p in &parts {
        assert_eq!(a.push(p.clone()), Ok(Assembled::Stale));
    }
}

#[test]
fn assembler_never_rolls_back() {
    let mut a = SubscribeAssembler::new();
    let v5 = SubscribeSet {
        caps: 0,
        version: 5,
        entries: vec![sub(0, "a")],
    };
    let v4 = SubscribeSet {
        caps: 0,
        version: 4,
        entries: vec![sub(1, "b")],
    };
    assert_eq!(
        a.push(parts_of(&v5).remove(0)),
        Ok(Assembled::Complete(v5.clone()))
    );
    assert_eq!(a.push(parts_of(&v4).remove(0)), Ok(Assembled::Stale));
    assert_eq!(a.applied_version(), 5);

    // A newer version in progress makes parts of an older one stale...
    let v7 = big_set(7);
    let v6 = big_set(6);
    let p7 = parts_of(&v7);
    let p6 = parts_of(&v6);
    assert_eq!(a.push(p7[0].clone()), Ok(Assembled::Incomplete));
    assert_eq!(a.push(p6[1].clone()), Ok(Assembled::Stale));
    // ...and an even newer one replaces it.
    let v8 = big_set(8);
    let p8 = parts_of(&v8);
    assert_eq!(a.push(p8[0].clone()), Ok(Assembled::Incomplete));
    assert_eq!(a.push(p7[1].clone()), Ok(Assembled::Stale));
    assert_eq!(a.push(p8[2].clone()), Ok(Assembled::Incomplete));
    assert_eq!(a.push(p8[1].clone()), Ok(Assembled::Complete(v8)));
    assert_eq!(a.applied_version(), 8);
}

#[test]
fn assembler_rejects_inconsistent_parts() {
    let set = big_set(2);
    let parts = parts_of(&set);

    // Another part count for the same version.
    let mut a = SubscribeAssembler::new();
    a.push(parts[0].clone()).unwrap();
    let other_count = SubscribePart {
        part_count: 2,
        part: 1,
        ..parts[1].clone()
    };
    assert_eq!(a.push(other_count), Err(Invalid::SubscribePartMismatch));
    // The version in progress was dropped: all parts are needed again.
    assert_eq!(a.push(parts[1].clone()), Ok(Assembled::Incomplete));
    assert_eq!(a.push(parts[2].clone()), Ok(Assembled::Incomplete));
    assert_eq!(a.push(parts[0].clone()), Ok(Assembled::Complete(set)));

    // A repeated part with other entries.
    let mut a = SubscribeAssembler::new();
    let p0 = parts_of(&big_set(3)).remove(0);
    a.push(p0.clone()).unwrap();
    let mut changed = p0.clone();
    changed.entries.pop();
    assert_eq!(a.push(changed), Err(Invalid::SubscribePartMismatch));

    // Parts of one version with other caps.
    let mut a = SubscribeAssembler::new();
    let p = parts_of(&big_set(4));
    a.push(p[0].clone()).unwrap();
    let other_caps = SubscribePart {
        caps: CAP_PTS_OFFSET,
        ..p[1].clone()
    };
    assert_eq!(a.push(other_caps), Err(Invalid::SubscribePartMismatch));

    // Slots not ascending across parts.
    let mut a = SubscribeAssembler::new();
    let first = SubscribePart {
        caps: 0,
        version: 1,
        part: 0,
        part_count: 2,
        entries: vec![sub(5, "a")],
    };
    let second = SubscribePart {
        part: 1,
        entries: vec![sub(5, "b")],
        ..first.clone()
    };
    a.push(first.clone()).unwrap();
    assert_eq!(a.push(second), Err(Invalid::SlotOrder));
    assert_eq!(a.applied_version(), 0);

    // More than MAX_SUBSCRIPTIONS in total.
    let mut a = SubscribeAssembler::new();
    let half = |part: u8| SubscribePart {
        caps: 0,
        version: 1,
        part,
        part_count: 2,
        entries: (0..33).map(|i| sub(part * 100 + i, "k")).collect(),
    };
    a.push(half(0)).unwrap();
    assert_eq!(
        a.push(half(1)),
        Err(Invalid::TooManySubscriptions { count: 66, max: 64 })
    );

    // Invalid parts are rejected outright.
    let mut a = SubscribeAssembler::new();
    assert_eq!(
        a.push(SubscribePart { part: 3, ..first }),
        Err(Invalid::SubscribePartIndex { index: 3, count: 2 })
    );
}

// ---------- caps (SWIRL-174) ----------

#[test]
fn caps_ride_in_every_part() {
    // Golden: the caps byte after the entries.
    let set = SubscribeSet {
        version: 0x0102_0304,
        entries: vec![sub(0, "ab")],
        caps: CAP_PTS_OFFSET,
    };
    assert_eq!(
        set.encode_parts().unwrap(),
        [vec![1, 2, 3, 4, 0, 1, 1, 0, 2, b'a', b'b', 0x01]]
    );
    assert_eq!(assemble(&set), Assembled::Complete(set));
    // A set of a plugin before SWIRL-174 has no byte and decodes as 0.
    let old = [0, 0, 0, 9, 0, 1, 1, 3, 2, b'x', b'y'];
    let part = decode_part(&old).unwrap();
    assert_eq!(part.caps, 0);
    // Unknown bits are kept (the ingest ignores them).
    let mut any = old.to_vec();
    any.push(0xFE);
    assert_eq!(decode_part(&any).unwrap().caps, 0xFE);
    // The largest set still fits MAX_SUBSCRIBE_PARTS with the byte in every
    // part, each within a CONTROL body.
    let entries: Vec<_> = (0..MAX_SUBSCRIPTIONS as u8)
        .map(|i| sub(i * 3, &long_key(i, MAX_OUTPUT_KEY_LEN)))
        .collect();
    let set = SubscribeSet {
        version: 5,
        entries,
        caps: CAP_PTS_OFFSET,
    };
    let payloads = set.encode_parts().unwrap();
    assert_eq!(payloads.len(), usize::from(MAX_SUBSCRIBE_PARTS));
    for p in &payloads {
        assert!(p.len() <= MAX_CONTROL_PAYLOAD);
        assert_eq!(p.last(), Some(&CAP_PTS_OFFSET));
    }
    assert_eq!(assemble(&set), Assembled::Complete(set));
    // Entries of exactly PART_CAPACITY (8 × 130 B + one of 114 B) and the
    // byte make a full CONTROL payload; one byte more takes a second part.
    let set_of = |last_key: usize| SubscribeSet {
        version: 1,
        entries: (0..9u8)
            .map(|i| {
                let len = if i == 8 { last_key } else { MAX_OUTPUT_KEY_LEN };
                sub(i, &long_key(i, len))
            })
            .collect(),
        caps: CAP_PTS_OFFSET,
    };
    let full = set_of(PART_CAPACITY - 8 * MAX_ENTRY_LEN - 2)
        .encode_parts()
        .unwrap();
    assert_eq!(full.len(), 1);
    assert_eq!(full[0].len(), MAX_CONTROL_PAYLOAD);
    let over = set_of(PART_CAPACITY - 8 * MAX_ENTRY_LEN - 1)
        .encode_parts()
        .unwrap();
    assert_eq!(over.len(), 2);
}
