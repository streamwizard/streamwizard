// SPDX-License-Identifier: MIT
use super::*;

// ---------- strategies ----------

pub(super) fn hdr() -> impl Strategy<Value = Hdr> {
    (any::<u8>(), any::<u64>(), any::<u64>()).prop_map(|(link_id, session_id, tx_counter)| Hdr {
        link_id,
        session_id,
        tx_counter,
    })
}

pub(super) fn frame_type() -> impl Strategy<Value = FrameType> {
    select(FrameType::ALL.to_vec())
}

/// Mostly none (v1's 23-byte header), else 1..=MAX (SWIRL-174).
pub(super) fn pts_offset() -> impl Strategy<Value = u32> {
    prop_oneof![
        2 => Just(0u32),
        1 => 1..=MAX_PTS_OFFSET_US,
        1 => select(vec![1, MAX_PTS_OFFSET_US]),
    ]
}

pub(super) fn media_header() -> impl Strategy<Value = MediaHeader> {
    let frag = (1..=MAX_FRAG_COUNT).prop_flat_map(|count| (0..count, Just(count)));
    (
        any::<u32>(),
        any::<u8>(),
        any::<u64>(),
        frame_type(),
        any::<u8>(),
        any::<u32>(),
        frag,
        pts_offset(),
    )
        .prop_map(
            |(
                seq,
                feed_id,
                capture_ts,
                frame_type,
                priority,
                frame_seq,
                (frag_index, frag_count),
                pts_offset,
            )| {
                MediaHeader {
                    pts_offset,
                    seq,
                    feed_id,
                    capture_ts,
                    frame_type,
                    priority,
                    frame_seq,
                    frag_index,
                    frag_count,
                }
            },
        )
}

pub(super) fn media_payload() -> impl Strategy<Value = Vec<u8>> {
    prop_oneof![
        vec(any::<u8>(), 1..=64),
        vec(any::<u8>(), 1..=MAX_FRAGMENT_PAYLOAD),
        vec(any::<u8>(), MAX_FRAGMENT_PAYLOAD..=MAX_FRAGMENT_PAYLOAD),
    ]
}

pub(super) fn link_hello() -> impl Strategy<Value = Spec> {
    (
        select(LinkKind::ALL.to_vec()),
        any::<(u16, u16, u16)>(),
        any::<u64>(),
        any::<u32>(),
    )
        .prop_map(|(link_kind, (major, minor, patch), send_ts, first_seq)| {
            Spec::LinkHello(LinkHello {
                link_kind,
                client_version: ClientVersion {
                    major,
                    minor,
                    patch,
                },
                send_ts,
                first_seq,
            })
        })
}

/// A payload cut to what fits next to `h` (a `pts_offset` takes 4 bytes).
fn fit(h: MediaHeader, mut p: Vec<u8>) -> (MediaHeader, Vec<u8>) {
    p.truncate(MAX_BODY_LEN - h.encoded_len());
    (h, p)
}

pub(super) fn data() -> impl Strategy<Value = Spec> {
    (media_header(), media_payload()).prop_map(|(h, p)| {
        let (h, p) = fit(h, p);
        Spec::Data(h, p)
    })
}

pub(super) fn return_data() -> impl Strategy<Value = Spec> {
    (media_header(), media_payload()).prop_map(|(h, p)| {
        let (h, p) = fit(h, p);
        Spec::ReturnData(h, p)
    })
}

pub(super) fn ack() -> impl Strategy<Value = Spec> {
    (
        any::<u32>(),
        vec((1u64..1000, 1..=u16::MAX), 0..=MAX_ACK_RANGES),
    )
        .prop_map(|(next_expected, gaps)| {
            // Offsets from next_expected: each range starts at least one
            // past the previous range's end + 1.
            let mut cursor = 0u64;
            let ranges = gaps
                .into_iter()
                .map(|(gap, count)| {
                    let start = cursor + gap;
                    cursor = start + u64::from(count);
                    SeqRange {
                        start: next_expected.wrapping_add(start as u32),
                        count,
                    }
                })
                .collect();
            Spec::Ack(Ack {
                next_expected,
                ranges,
            })
        })
}

pub(super) fn nack() -> impl Strategy<Value = Spec> {
    vec((any::<u32>(), 1..=u16::MAX), 1..=MAX_NACK_RANGES).prop_map(|r| {
        Spec::Nack(Nack {
            ranges: r
                .into_iter()
                .map(|(start, count)| SeqRange { start, count })
                .collect(),
        })
    })
}

pub(super) fn probe() -> impl Strategy<Value = Spec> {
    (any::<u32>(), any::<bool>(), any::<u64>(), any::<u64>()).prop_map(
        |(probe_id, is_reply, send_ts, echo_ts)| {
            Spec::Probe(Probe {
                probe_id,
                is_reply,
                send_ts,
                echo_ts,
            })
        },
    )
}

pub(super) fn feedback() -> impl Strategy<Value = Spec> {
    let link = (any::<u8>(), any::<u32>(), 0..=10_000u16, any::<u32>()).prop_map(
        |(link_id, rtt_us, loss_permyriad, recv_rate_kbps)| LinkStats {
            link_id,
            rtt_us,
            loss_permyriad,
            recv_rate_kbps,
        },
    );
    (
        any::<u32>(),
        any::<bool>(),
        vec(link, 0..=MAX_FEEDBACK_LINKS),
        proptest::option::of(0u8..=100),
        proptest::option::of(any::<u16>()),
    )
        .prop_map(
            |(target_bitrate_kbps, keyframe_request, links, fec_parity_pct, latency_ms)| {
                Spec::Feedback(Feedback {
                    target_bitrate_kbps,
                    keyframe_request,
                    links,
                    fec_parity_pct,
                    latency_ms,
                })
            },
        )
}

pub(super) fn metadata() -> impl Strategy<Value = Spec> {
    (
        any::<u8>(),
        any::<u64>(),
        any::<u8>(),
        prop_oneof![
            vec(any::<u8>(), 0..=64),
            vec(any::<u8>(), 0..=MAX_BODY_LEN - 10)
        ],
    )
        .prop_map(|(f, ts, k, p)| Spec::Metadata(f, ts, k, p))
}

pub(super) fn control() -> impl Strategy<Value = Spec> {
    (
        any::<u16>(),
        prop_oneof![
            vec(any::<u8>(), 0..=64),
            vec(any::<u8>(), 0..=MAX_BODY_LEN - 2)
        ],
    )
        .prop_map(|(c, p)| Spec::Control(c, p))
}

pub(super) fn any_spec() -> impl Strategy<Value = Spec> {
    prop_oneof![
        link_hello(),
        data(),
        ack(),
        nack(),
        probe(),
        feedback(),
        metadata(),
        control(),
        return_data(),
    ]
}

pub(super) fn frame_info() -> impl Strategy<Value = FrameInfo> {
    (
        any::<u8>(),
        any::<u32>(),
        any::<u64>(),
        frame_type(),
        any::<u8>(),
        pts_offset(),
    )
        .prop_map(
            |(feed_id, frame_seq, capture_ts, frame_type, priority, pts_offset)| FrameInfo {
                feed_id,
                frame_seq,
                capture_ts,
                frame_type,
                priority,
                pts_offset,
            },
        )
}

pub(super) fn keys(secret: &[u8; 32], session_id: u64) -> (SessionKeys, SessionKeys) {
    (
        SessionKeys::derive(secret, session_id, Role::Phone),
        SessionKeys::derive(secret, session_id, Role::Server),
    )
}

pub(super) fn seal(sealer: &Sealer, hdr: &Hdr, spec: &Spec) -> Vec<u8> {
    let packet = hdr.packet(spec.body());
    let mut buf = vec![0u8; MAX_DATAGRAM];
    let sealed = sealer.seal(&packet, &mut buf).expect("valid spec seals");
    assert_eq!(sealed.len, packet.encoded_len() + TAG_LEN);
    assert!(sealed.len <= MAX_DATAGRAM);
    buf.truncate(sealed.len);
    buf
}

pub(super) fn output_key() -> impl Strategy<Value = OutputKey> {
    vec(0x21u8..=0x7E, 1..=MAX_OUTPUT_KEY_LEN)
        .prop_map(|b| OutputKey::new(String::from_utf8(b).unwrap()).unwrap())
}

pub(super) fn subscribe_set() -> impl Strategy<Value = SubscribeSet> {
    (
        1..=u32::MAX,
        proptest::collection::btree_map(any::<u8>(), output_key(), 0..=MAX_SUBSCRIPTIONS),
        // None (a plugin before SWIRL-174), CAP_PTS_OFFSET, or any bits.
        prop_oneof![Just(0u8), Just(CAP_PTS_OFFSET), any::<u8>()],
    )
        .prop_map(|(version, map, caps)| SubscribeSet {
            caps,
            version,
            entries: map
                .into_iter()
                .map(|(slot, key)| Subscription { slot, key })
                .collect(),
        })
}

pub(super) fn feed_state() -> impl Strategy<Value = FeedState> {
    (
        any::<u32>(),
        proptest::collection::btree_map(
            any::<u8>(),
            select(SlotState::ALL.to_vec()),
            0..=MAX_SUBSCRIPTIONS,
        ),
    )
        .prop_map(|(version, map)| FeedState {
            version,
            slots: map
                .into_iter()
                .map(|(slot, state)| SlotStatus { slot, state })
                .collect(),
        })
}

pub(super) fn keyframe_request() -> impl Strategy<Value = KeyframeRequest> {
    proptest::collection::btree_set(any::<u8>(), 1..=MAX_SUBSCRIPTIONS).prop_map(|slots| {
        KeyframeRequest {
            slots: slots.into_iter().collect(),
        }
    })
}

pub(super) fn clock_map() -> impl Strategy<Value = ClockMap> {
    proptest::collection::btree_map(
        any::<u8>(),
        (
            any::<u64>(),
            any::<i64>(),
            proptest::option::of(any::<i64>()),
        ),
        1..=MAX_CLOCK_MAP_ENTRIES,
    )
    .prop_map(|map| ClockMap {
        entries: map
            .into_iter()
            .map(
                |(slot, (valid_from, ts_offset, clock_offset))| ClockMapEntry {
                    slot,
                    valid_from,
                    ts_offset,
                    clock_offset,
                },
            )
            .collect(),
    })
}
