// SPDX-License-Identifier: MIT
//! Property tests for FEC (SWIRL-281): `FEC_REPAIR` bodies round-trip,
//! random and mutated bodies never panic the decoder, and random mixes of
//! `DATA`, valid, mutated and junk repairs never panic the receiver's
//! block buffer and never hand on a wrong body.

use proptest::collection::vec;
use proptest::prelude::*;
use protocol::*;

fn repair_spec() -> impl Strategy<Value = (u32, u16, u8, u8, Vec<u8>)> {
    (1u16..=MAX_FEC_BLOCK, 1u8..=MAX_FEC_PARITY).prop_flat_map(|(k, m)| {
        (
            any::<u32>(),
            Just(k),
            0..m,
            Just(m),
            (1usize..=(FEC_MAX_PROTECTED_BODY + 2) / 2)
                .prop_flat_map(|half| vec(any::<u8>(), half * 2)),
        )
    })
}

fn encode(body: &Body<'_>) -> Vec<u8> {
    let mut buf = vec![0u8; MAX_BODY_LEN];
    let n = body.encode(&mut buf).expect("valid body encodes");
    buf.truncate(n);
    buf
}

proptest! {
    #[test]
    fn repair_round_trips((first_seq, count, index, parity_count, shard) in repair_spec()) {
        let body = Body::FecRepair(FecRepair { first_seq, count, index, parity_count, shard: &shard });
        let bytes = encode(&body);
        prop_assert_eq!(Body::decode(PacketType::FecRepair, &bytes), Ok(body));
    }

    #[test]
    fn arbitrary_repair_bytes_never_panic(bytes in vec(any::<u8>(), 0..=MAX_BODY_LEN + 20)) {
        if let Ok(b) = Body::decode(PacketType::FecRepair, &bytes) {
            // Whatever decodes re-encodes to the same bytes.
            prop_assert_eq!(encode(&b), bytes);
        }
    }

    #[test]
    fn mutated_repairs_never_panic(
        (first_seq, count, index, parity_count, shard) in repair_spec(),
        flips in vec((any::<usize>(), any::<u8>()), 1..8),
        cut in any::<usize>(),
    ) {
        let body = Body::FecRepair(FecRepair { first_seq, count, index, parity_count, shard: &shard });
        let mut bytes = encode(&body);
        for (pos, x) in flips {
            let i = pos % bytes.len();
            bytes[i] ^= x;
        }
        bytes.truncate(cut % (bytes.len() + 1));
        if let Ok(b) = Body::decode(PacketType::FecRepair, &bytes) {
            prop_assert_eq!(encode(&b), bytes);
        }
    }
}

/// What the receiver gets in one step.
#[derive(Debug, Clone)]
enum Step {
    /// Deliver fragment `i` of the frame (if it exists).
    Data(usize),
    /// Deliver repair `i` as encoded.
    Repair(usize),
    /// Deliver repair `i` with fields changed.
    BadRepair(usize, u16, u8, u8, u32),
    /// A junk shard for the frame's block.
    Junk(u8, u8, Vec<u8>),
    Poll(u64),
}

fn step() -> impl Strategy<Value = Step> {
    prop_oneof![
        4 => (0usize..64).prop_map(Step::Data),
        3 => (0usize..64).prop_map(Step::Repair),
        1 => (0usize..64, any::<u16>(), any::<u8>(), any::<u8>(), 0u32..80)
            .prop_map(|(i, k, m, idx, s)| Step::BadRepair(i, k, m, idx, s)),
        1 => (0u8..8, 1u8..8, (1usize..80).prop_map(|h| vec![0xA5u8; h * 2]))
            .prop_map(|(i, m, s)| Step::Junk(i, m, s)),
        1 => (0u64..50_000).prop_map(Step::Poll),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(128))]

    #[test]
    fn receiver_block_buffer_never_panics(
        k in 1usize..=24,
        m in 1u8..=8,
        frag in 50usize..=FEC_FRAGMENT_PAYLOAD,
        steps in vec(step(), 1..150),
    ) {
        let mut r = Receiver::new(ReliabilityConfig::with_latency(1_000_000)).unwrap();
        let data: Vec<u8> = (0..k * frag).map(|i| (i * 13) as u8).collect();
        let info = FrameInfo {
            pts_offset: 0,
            feed_id: 0,
            frame_seq: 0,
            capture_ts: 0,
            frame_type: FrameType::VideoDelta,
            priority: 0,
        };
        let mut seq = 10;
        let packets: Vec<MediaPacket<'_>> =
            fragment_with_size(info, &data, &mut seq, frag).unwrap().collect();
        let bodies: Vec<Vec<u8>> = packets.iter().map(|p| encode(&Body::Data(*p))).collect();
        let refs: Vec<&[u8]> = bodies.iter().map(Vec::as_slice).collect();
        let block = fec_encode(10, &refs, m).unwrap();
        let repairs: Vec<FecRepair<'_>> = block.repairs().collect();
        // A repair first so the buffer is active, then the steps.
        r.on_data(&packets[0], 0, 0);
        r.on_fec_repair(&repairs[0], 1, 0);
        let mut now = 0;
        let mut tx = 2;
        for s in steps {
            tx += 1;
            match s {
                Step::Data(i) => if let Some(p) = packets.get(i) { r.on_data(p, tx, now) },
                Step::Repair(i) => r.on_fec_repair(&repairs[i % repairs.len()], tx, now),
                Step::BadRepair(i, count, parity_count, index, first) => {
                    let base = repairs[i % repairs.len()];
                    let bad = FecRepair { first_seq: first, count, parity_count, index, ..base };
                    // Only what the decoder accepts reaches the receiver.
                    let bytes = encode_lossy(&bad);
                    if let Some(Ok(Body::FecRepair(b))) = bytes.as_deref().map(|b| Body::decode(PacketType::FecRepair, b)) {
                        r.on_fec_repair(&b, tx, now);
                    }
                }
                Step::Junk(index, parity_count, shard) => {
                    let junk = FecRepair { first_seq: 10, count: k as u16, index: index % parity_count, parity_count, shard: &shard };
                    r.on_fec_repair(&junk, tx, now);
                }
                Step::Poll(dt) => {
                    now += dt;
                    r.poll(now);
                    while r.poll_transmit().is_some() {}
                }
            }
        }
        r.poll(now + 3_000_000);
        // Every frame that comes out is the real one.
        while let Some(e) = r.poll_event() {
            if let ReceiverEvent::Frame(f) = e {
                prop_assert_eq!(&f.data, &data);
            }
        }
        let s = r.stats().fec;
        prop_assert!(s.rebuilt <= k as u64);
    }
}

fn encode_lossy(r: &FecRepair<'_>) -> Option<Vec<u8>> {
    let body = Body::FecRepair(*r);
    let mut buf = vec![0u8; MAX_BODY_LEN];
    body.encode(&mut buf).ok().map(|n| buf[..n].to_vec())
}
