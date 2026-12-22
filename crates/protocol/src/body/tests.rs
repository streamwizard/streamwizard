// SPDX-License-Identifier: MIT
use super::*;
use crate::media::{FrameType, MediaHeader};
use crate::{MAX_FRAGMENT_PAYLOAD, MEDIA_HEADER_LEN};

fn media(payload: &[u8]) -> MediaPacket<'_> {
    MediaPacket {
        header: MediaHeader {
            pts_offset: 0,
            seq: 42,
            feed_id: 1,
            capture_ts: 123_456_789,
            frame_type: FrameType::VideoDelta,
            priority: 3,
            frame_seq: 7,
            frag_index: 1,
            frag_count: 4,
        },
        payload,
    }
}

/// One sample body per packet type.
fn samples(payload: &[u8]) -> Vec<Body<'_>> {
    vec![
        Body::LinkHello(LinkHello {
            link_kind: LinkKind::Cellular,
            client_version: ClientVersion {
                major: 1,
                minor: 2,
                patch: 3,
            },
            send_ts: 99,
            first_seq: 0xFFFF_FF00,
        }),
        Body::Data(media(payload)),
        Body::Ack(Ack {
            next_expected: 10,
            ranges: vec![
                SeqRange {
                    start: 12,
                    count: 3,
                },
                SeqRange {
                    start: 20,
                    count: 1,
                },
            ],
        }),
        Body::Nack(Nack {
            ranges: vec![SeqRange {
                start: 11,
                count: 1,
            }],
        }),
        Body::Probe(Probe {
            probe_id: 5,
            is_reply: true,
            send_ts: 1000,
            echo_ts: 900,
        }),
        Body::Feedback(Feedback {
            target_bitrate_kbps: 6000,
            keyframe_request: true,
            links: vec![LinkStats {
                link_id: 2,
                rtt_us: 45_000,
                loss_permyriad: 150,
                recv_rate_kbps: 3500,
            }],
            fec_parity_pct: Some(25),
            latency_ms: Some(4500),
        }),
        Body::Metadata(Metadata {
            feed_id: 0,
            capture_ts: 5,
            kind: metadata_kind::GPS,
            payload,
        }),
        Body::Control(Control {
            command: 0x0102,
            payload,
        }),
        Body::ReturnData(media(payload)),
        Body::FecRepair(FecRepair {
            first_seq: 40,
            count: 3,
            index: 1,
            parity_count: 2,
            shard: &[1, 2, 3, 4],
        }),
    ]
}

fn round_trip(body: &Body<'_>) {
    let mut buf = vec![0u8; MAX_BODY_LEN];
    let len = body.encode(&mut buf).unwrap();
    assert_eq!(len, body.encoded_len());
    assert_eq!(
        Body::decode(body.packet_type(), &buf[..len]).as_ref(),
        Ok(body)
    );
}

#[test]
fn every_type_round_trips() {
    let payload = [0xAB; 17];
    let bodies = samples(&payload);
    let types: Vec<_> = bodies.iter().map(Body::packet_type).collect();
    assert_eq!(types, PacketType::ALL);
    bodies.iter().for_each(round_trip);
}

#[test]
fn golden_link_hello() {
    let mut buf = [0u8; 64];
    let hello = Body::LinkHello(LinkHello {
        link_kind: LinkKind::Cellular,
        client_version: ClientVersion {
            major: 1,
            minor: 0x0203,
            patch: 4,
        },
        send_ts: 0x0102_0304_0506_0708,
        first_seq: 0xA0B0_C0D0,
    });
    let len = hello.encode(&mut buf).unwrap();
    assert_eq!(
        &buf[..len],
        &[
            2, 0, 1, 2, 3, 0, 4, 1, 2, 3, 4, 5, 6, 7, 8, 0xA0, 0xB0, 0xC0, 0xD0
        ]
    );
    assert_eq!(Body::decode(PacketType::LinkHello, &buf[..len]), Ok(hello));
}

#[test]
fn golden_probe_and_feedback() {
    let mut buf = [0u8; 64];
    let probe = Body::Probe(Probe {
        probe_id: 0x0102_0304,
        is_reply: true,
        send_ts: 0x0A,
        echo_ts: 0x0B,
    });
    let len = probe.encode(&mut buf).unwrap();
    assert_eq!(
        &buf[..len],
        &[
            1, 2, 3, 4, 1, 0, 0, 0, 0, 0, 0, 0, 0x0A, 0, 0, 0, 0, 0, 0, 0, 0x0B
        ]
    );
    let fb = Body::Feedback(Feedback {
        target_bitrate_kbps: 0x100,
        keyframe_request: true,
        links: vec![LinkStats {
            link_id: 9,
            rtt_us: 1,
            loss_permyriad: 2,
            recv_rate_kbps: 3,
        }],
        fec_parity_pct: None,
        latency_ms: None,
    });
    let len = fb.encode(&mut buf).unwrap();
    assert_eq!(
        &buf[..len],
        &[0, 0, 1, 0, 1, 1, 9, 0, 0, 0, 1, 0, 2, 0, 0, 0, 3]
    );
}

#[test]
fn empty_payloads() {
    // Metadata and control may be empty; media may not.
    for body in samples(&[]) {
        let mut buf = vec![0u8; MAX_BODY_LEN];
        match body.packet_type() {
            PacketType::Data | PacketType::ReturnData => assert_eq!(
                body.encode(&mut buf),
                Err(EncodeError::Invalid(Invalid::EmptyPayload))
            ),
            _ => round_trip(&body),
        }
    }
    let bytes = [0u8; MEDIA_HEADER_LEN];
    let mut bytes = bytes;
    bytes[13] = FrameType::Audio.as_u8();
    bytes[22] = 1; // frag_count
    assert_eq!(
        Body::decode(PacketType::Data, &bytes),
        Err(DecodeError::Invalid(Invalid::EmptyPayload))
    );
}

#[test]
fn size_limits() {
    let big = vec![1u8; MAX_FRAGMENT_PAYLOAD];
    round_trip(&Body::Data(media(&big)));
    let too_big = vec![1u8; MAX_FRAGMENT_PAYLOAD + 1];
    let mut buf = vec![0u8; 2 * MAX_BODY_LEN];
    assert!(matches!(
        Body::Data(media(&too_big)).encode(&mut buf),
        Err(EncodeError::Invalid(Invalid::BodyTooLarge { .. }))
    ));
    let ctl = vec![0u8; MAX_BODY_LEN - 2];
    round_trip(&Body::Control(Control {
        command: 1,
        payload: &ctl,
    }));
    let ctl = vec![0u8; MAX_BODY_LEN - 1];
    assert!(matches!(
        Body::Control(Control {
            command: 1,
            payload: &ctl
        })
        .encode(&mut buf),
        Err(EncodeError::Invalid(Invalid::BodyTooLarge { .. }))
    ));
    // Oversized input is rejected before parsing.
    let junk = vec![0u8; MAX_BODY_LEN + 1];
    for t in PacketType::ALL {
        assert!(matches!(
            Body::decode(t, &junk),
            Err(DecodeError::Invalid(Invalid::BodyTooLarge { .. }))
        ));
    }
}

#[test]
fn buffer_too_small() {
    let body = Body::Probe(Probe {
        probe_id: 1,
        is_reply: false,
        send_ts: 0,
        echo_ts: 0,
    });
    let mut buf = [0u8; 20];
    assert_eq!(
        body.encode(&mut buf),
        Err(EncodeError::BufferTooSmall {
            needed: 21,
            available: 20
        })
    );
}

#[test]
fn ack_range_rules() {
    let ack = |next_expected, ranges: &[(u32, u16)]| Ack {
        next_expected,
        ranges: ranges
            .iter()
            .map(|&(start, count)| SeqRange { start, count })
            .collect(),
    };
    assert!(ack(10, &[]).validate().is_ok());
    assert!(ack(10, &[(11, 2), (14, 1)]).validate().is_ok());
    // Wraps around u32::MAX.
    assert!(
        ack(u32::MAX - 1, &[(u32::MAX, 3), (5, 1)])
            .validate()
            .is_ok()
    );
    // Starts at next_expected (which by definition is missing).
    assert_eq!(ack(10, &[(10, 1)]).validate(), Err(Invalid::AckRangeOrder));
    // Adjacent ranges must be merged.
    assert_eq!(
        ack(10, &[(11, 2), (13, 1)]).validate(),
        Err(Invalid::AckRangeOrder)
    );
    // Descending.
    assert_eq!(
        ack(10, &[(20, 1), (12, 1)]).validate(),
        Err(Invalid::AckRangeOrder)
    );
    // Behind next_expected (offset >= 2^31).
    assert_eq!(ack(10, &[(5, 1)]).validate(), Err(Invalid::AckRangeOrder));
    assert_eq!(ack(10, &[(11, 0)]).validate(), Err(Invalid::EmptyRange));
    let many: Vec<(u32, u16)> = (0..=MAX_ACK_RANGES as u32)
        .map(|i| (11 + 2 * i, 1))
        .collect();
    assert_eq!(
        ack(10, &many).validate(),
        Err(Invalid::TooManyRanges {
            count: MAX_ACK_RANGES + 1,
            max: MAX_ACK_RANGES
        })
    );
    // Decoder enforces the same.
    let bytes = [0, 0, 0, 10, 1, 0, 0, 0, 10, 0, 1];
    assert_eq!(
        Body::decode(PacketType::Ack, &bytes),
        Err(DecodeError::Invalid(Invalid::AckRangeOrder))
    );
}

#[test]
fn nack_rules() {
    assert_eq!(
        Body::decode(PacketType::Nack, &[0]),
        Err(DecodeError::Invalid(Invalid::NoRanges))
    );
    assert_eq!(
        Body::decode(PacketType::Nack, &[1, 0, 0, 0, 1, 0, 0]),
        Err(DecodeError::Invalid(Invalid::EmptyRange))
    );
    assert_eq!(
        Body::decode(PacketType::Nack, &[(MAX_NACK_RANGES + 1) as u8]),
        Err(DecodeError::Invalid(Invalid::TooManyRanges {
            count: MAX_NACK_RANGES + 1,
            max: MAX_NACK_RANGES
        }))
    );
    // Count says 3 ranges but only one is present.
    assert!(matches!(
        Body::decode(PacketType::Nack, &[3, 0, 0, 0, 1, 0, 1]),
        Err(DecodeError::Truncated { .. })
    ));
}

#[test]
fn feedback_rules() {
    // Flag bits 1 (FEC, SWIRL-281) and 2 (latency, SWIRL-391) are defined, so 0xF8.
    let mut bytes = vec![0, 0, 0, 1, 0xF8, 1, 1, 0, 0, 0, 1, 0x27, 0x11, 0, 0, 0, 1];
    // loss 0x2711 = 10001
    assert_eq!(
        Body::decode(PacketType::Feedback, &bytes),
        Err(DecodeError::Invalid(Invalid::LossOutOfRange(10_001)))
    );
    // Unknown flag bits (0xF8) are ignored; bit 0 is clear.
    bytes[12] = 0x10;
    match Body::decode(PacketType::Feedback, &bytes).unwrap() {
        Body::Feedback(f) => assert!(!f.keyframe_request),
        other => panic!("{other:?}"),
    }
    assert_eq!(
        Body::decode(PacketType::Feedback, &[0, 0, 0, 1, 0, 17]),
        Err(DecodeError::Invalid(Invalid::TooManyLinks {
            count: 17,
            max: MAX_FEEDBACK_LINKS
        }))
    );
}

#[test]
fn strict_fields() {
    // is_reply must be 0 or 1.
    let mut probe = [0u8; 21];
    probe[4] = 2;
    assert_eq!(
        Body::decode(PacketType::Probe, &probe),
        Err(DecodeError::InvalidBool(2))
    );
    // Unknown link kind.
    let mut hello = [0u8; 19];
    hello[0] = 9;
    assert_eq!(
        Body::decode(PacketType::LinkHello, &hello),
        Err(DecodeError::UnknownLinkKind(9))
    );
    for k in LinkKind::ALL {
        hello[0] = k as u8;
        assert!(Body::decode(PacketType::LinkHello, &hello).is_ok());
    }
    // Trailing bytes on a fixed-size body.
    let mut hello20 = [0u8; 20];
    hello20[0] = 1;
    assert_eq!(
        Body::decode(PacketType::LinkHello, &hello20),
        Err(DecodeError::TrailingBytes(1))
    );
    // The 15 B body of the first v1 draft (no first_seq) is truncated.
    assert!(Body::decode(PacketType::LinkHello, &hello20[..15]).is_err());
}

#[test]
fn decode_borrows_payload() {
    let payload = [7u8; 33];
    let body = Body::Metadata(Metadata {
        feed_id: 1,
        capture_ts: 2,
        kind: 3,
        payload: &payload,
    });
    let mut buf = vec![0u8; 64];
    let len = body.encode(&mut buf).unwrap();
    let decoded = Body::decode(PacketType::Metadata, &buf[..len]).unwrap();
    let Body::Metadata(m) = decoded else { panic!() };
    assert_eq!(m.payload.as_ptr(), buf[Metadata::FIXED_LEN..].as_ptr());
}

#[test]
fn session_end_control_round_trips() {
    let end = Body::Control(Control {
        command: CMD_SESSION_END,
        payload: &[],
    });
    round_trip(&end);
    assert_eq!(end.encoded_len(), 2);
}

#[test]
fn gone_payload_round_trips_and_fits() {
    let r = |start, count| SeqRange { start, count };
    let gone = Nack {
        ranges: vec![r(u32::MAX, 3), r(10, 1)],
    };
    let payload = gone.gone_payload();
    assert_eq!(Nack::from_gone_payload(&payload), Some(gone));
    round_trip(&Body::Control(Control {
        command: CMD_GONE,
        payload: &payload,
    }));
    // More ranges than one packet holds: the first MAX_NACK_RANGES go.
    let many = Nack {
        ranges: (0..200).map(|i| r(i * 10, 2)).collect(),
    };
    let payload = many.gone_payload();
    let first = Nack::from_gone_payload(&payload).unwrap();
    assert_eq!(first.ranges[..], many.ranges[..MAX_NACK_RANGES]);
    let body = Body::Control(Control {
        command: CMD_GONE,
        payload: &payload,
    });
    assert!(body.validate().is_ok());
}

#[test]
fn malformed_gone_payload_is_ignored() {
    let ok = Nack {
        ranges: vec![SeqRange { start: 5, count: 2 }],
    }
    .gone_payload();
    let trailing = [ok.as_slice(), &[9]].concat();
    let bad: [&[u8]; 6] = [
        &[],
        &[0],                     // no ranges
        &[1, 0, 0, 0, 5, 0, 0],   // empty range
        &[2, 0, 0, 0, 5, 0, 2],   // truncated
        &[255, 0, 0, 0, 5, 0, 2], // too many ranges
        &trailing,
    ];
    for b in bad {
        assert_eq!(Nack::from_gone_payload(b), None, "{b:?}");
    }
    assert!(Nack { ranges: vec![] }.gone_payload().is_empty());
}

#[test]
fn feedback_fec_field() {
    let mut fb = Feedback {
        target_bitrate_kbps: 0x100,
        keyframe_request: false,
        links: Vec::new(),
        fec_parity_pct: None,
        latency_ms: None,
    };
    let mut buf = [0u8; 16];
    let len = Body::Feedback(fb.clone()).encode(&mut buf).unwrap();
    assert_eq!(&buf[..len], &[0, 0, 1, 0, 0, 0]);
    fb.fec_parity_pct = Some(30);
    let len = Body::Feedback(fb.clone()).encode(&mut buf).unwrap();
    assert_eq!(&buf[..len], &[0, 0, 1, 0, 2, 0, 30]);
    round_trip(&Body::Feedback(fb.clone()));
    fb.fec_parity_pct = Some(0);
    round_trip(&Body::Feedback(fb.clone()));
    fb.fec_parity_pct = Some(101);
    assert_eq!(
        Body::Feedback(fb).encode(&mut buf),
        Err(EncodeError::Invalid(Invalid::FecParityPct(101)))
    );
    assert_eq!(
        Body::decode(PacketType::Feedback, &[0, 0, 1, 0, 2, 0, 101]),
        Err(DecodeError::Invalid(Invalid::FecParityPct(101)))
    );
    // Bit 1 without the byte, or the byte without bit 1.
    assert!(matches!(
        Body::decode(PacketType::Feedback, &[0, 0, 1, 0, 2, 0]),
        Err(DecodeError::Truncated { .. })
    ));
    assert_eq!(
        Body::decode(PacketType::Feedback, &[0, 0, 1, 0, 0, 0, 30]),
        Err(DecodeError::TrailingBytes(1))
    );
}

#[test]
fn feedback_latency_field() {
    let mut fb = Feedback {
        target_bitrate_kbps: 0x100,
        keyframe_request: false,
        links: Vec::new(),
        fec_parity_pct: None,
        latency_ms: Some(0x1388),
    };
    let mut buf = [0u8; 16];
    let len = Body::Feedback(fb.clone()).encode(&mut buf).unwrap();
    assert_eq!(&buf[..len], &[0, 0, 1, 0, 4, 0, 0x13, 0x88]);
    round_trip(&Body::Feedback(fb.clone()));
    // After the FEC byte when both are present.
    fb.fec_parity_pct = Some(30);
    let len = Body::Feedback(fb.clone()).encode(&mut buf).unwrap();
    assert_eq!(&buf[..len], &[0, 0, 1, 0, 6, 0, 30, 0x13, 0x88]);
    round_trip(&Body::Feedback(fb));
    // Bit 2 with one byte short; the field without bit 2 (an old decoder's view).
    assert!(matches!(
        Body::decode(PacketType::Feedback, &[0, 0, 1, 0, 4, 0, 0x13]),
        Err(DecodeError::Truncated { .. })
    ));
    assert_eq!(
        Body::decode(PacketType::Feedback, &[0, 0, 1, 0, 2, 0, 30, 0x13, 0x88]),
        Err(DecodeError::TrailingBytes(2))
    );
}
