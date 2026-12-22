// SPDX-License-Identifier: MIT
use super::*;
use crate::body::Body;
use crate::error::EncodeError;
use crate::header::PacketType;

fn decode(bytes: &[u8]) -> Result<Body<'_>, DecodeError> {
    Body::decode(PacketType::FecRepair, bytes)
}

#[test]
fn sizes() {
    assert_eq!(FEC_FRAGMENT_PAYLOAD, 1127);
    assert_eq!(FEC_MAX_PROTECTED_BODY + 2, 1152);
}

#[test]
fn golden_bytes() {
    let r = Body::FecRepair(FecRepair {
        first_seq: 0x0102_0304,
        count: 5,
        index: 1,
        parity_count: 2,
        shard: &[0xAA, 0xBB],
    });
    let mut buf = [0u8; 32];
    let len = r.encode(&mut buf).unwrap();
    assert_eq!(
        &buf[..len],
        &[1, 2, 3, 4, 0, 5, 1, 2, 1, 0, 2, 0, 0xAA, 0xBB]
    );
    assert_eq!(decode(&buf[..len]), Ok(r));
}

#[test]
fn strict_decode() {
    let good = [0, 0, 0, 9, 0, 5, 1, 2, 1, 0, 2, 0, 0xAA, 0xBB];
    assert!(decode(&good).is_ok());
    let with = |i: usize, v: u8| {
        let mut b = good;
        b[i] = v;
        decode(&b).map(|_| ())
    };
    assert_eq!(with(5, 0), Err(Invalid::FecCount(0).into()));
    assert_eq!(with(5, 65), Err(Invalid::FecCount(65).into()));
    assert_eq!(with(7, 0), Err(Invalid::FecParityCount(0).into()));
    assert_eq!(with(7, 65), Err(Invalid::FecParityCount(65).into()));
    assert_eq!(
        with(6, 2),
        Err(Invalid::FecIndex { index: 2, count: 2 }.into())
    );
    assert_eq!(with(8, 0), Err(DecodeError::UnknownFecScheme(0)));
    assert_eq!(with(8, 2), Err(DecodeError::UnknownFecScheme(2)));
    assert_eq!(with(11, 1), Err(DecodeError::UnknownFecFlags(1)));
    // shard_len 1 with one byte: odd.
    assert_eq!(
        decode(&[0, 0, 0, 9, 0, 5, 1, 2, 1, 0, 1, 0, 0xAA]),
        Err(Invalid::FecShardLen(1).into())
    );
    // shard_len 0: too short.
    assert_eq!(
        decode(&[0, 0, 0, 9, 0, 5, 1, 2, 1, 0, 0, 0]),
        Err(Invalid::FecShardLen(0).into())
    );
    // Length mismatch both ways.
    assert!(matches!(with(10, 4), Err(DecodeError::Truncated { .. })));
    let mut long = good.to_vec();
    long.push(0);
    assert_eq!(decode(&long), Err(DecodeError::TrailingBytes(1)));
    // Over MAX_BODY_LEN.
    let mut big = good.to_vec();
    big.resize(MAX_BODY_LEN + 2, 0);
    assert!(matches!(
        decode(&big),
        Err(DecodeError::Invalid(Invalid::BodyTooLarge { .. }))
    ));
}

#[test]
fn full_repair_body_fits() {
    let repair = |shard| {
        Body::FecRepair(FecRepair {
            first_seq: 1,
            count: 64,
            index: 63,
            parity_count: 64,
            shard,
        })
    };
    let shard = vec![7u8; FEC_MAX_PROTECTED_BODY + 2];
    assert_eq!(repair(&shard).encoded_len(), MAX_BODY_LEN);
    let mut buf = vec![0u8; MAX_BODY_LEN];
    repair(&shard).encode(&mut buf).unwrap();
    let shard = vec![7u8; FEC_MAX_PROTECTED_BODY + 4];
    assert!(matches!(
        repair(&shard).encode(&mut buf),
        Err(EncodeError::Invalid(Invalid::BodyTooLarge { .. }))
    ));
}

/// Bodies of different lengths (odd ones too), like a frame's fragments.
fn bodies(k: usize) -> Vec<Vec<u8>> {
    (0..k)
        .map(|i| {
            let len = if i + 1 == k {
                37
            } else {
                FEC_MAX_PROTECTED_BODY - i % 3
            };
            (0..len).map(|j| (i * 31 + j * 7) as u8).collect()
        })
        .collect()
}

#[test]
fn encode_lose_m_rebuild_byte_exact() {
    for (k, m) in [(1usize, 1u8), (3, 1), (10, 3), (64, 26), (64, 64)] {
        let data = bodies(k);
        let refs: Vec<&[u8]> = data.iter().map(Vec::as_slice).collect();
        let block = fec_encode(100, &refs, m).unwrap();
        assert_eq!(block.shards.len(), usize::from(m));
        let reps: Vec<FecRepair<'_>> = block.repairs().collect();
        for r in &reps {
            assert!(r.validate().is_ok());
            assert!(r.encoded_len() <= MAX_BODY_LEN);
        }
        // Lose the first min(m, k) data bodies; keep all repairs.
        let lost = usize::from(m).min(k);
        let shard_len = reps[0].shard.len();
        let have: Vec<(usize, Vec<u8>)> = (lost..k)
            .map(|i| (i, to_shard(&data[i], shard_len)))
            .collect();
        let restored = reed_solomon_simd::decode(
            k,
            usize::from(m),
            have.iter().map(|(i, s)| (*i, s)),
            reps.iter().enumerate().map(|(i, r)| (i, r.shard)),
        )
        .unwrap();
        assert_eq!(restored.len(), lost);
        for (i, shard) in restored {
            assert_eq!(
                from_shard(&shard),
                Some(data[i].as_slice()),
                "k {k} m {m} i {i}"
            );
        }
    }
}

#[test]
fn encode_rejects_bad_input() {
    let ok = [1u8; 10];
    assert_eq!(fec_encode(0, &[], 1), Err(Invalid::FecCount(0)));
    assert_eq!(fec_encode(0, &[&ok[..]; 65], 1), Err(Invalid::FecCount(65)));
    assert_eq!(
        fec_encode(0, &[&ok[..]], 0),
        Err(Invalid::FecParityCount(0))
    );
    assert_eq!(
        fec_encode(0, &[&ok[..]], 65),
        Err(Invalid::FecParityCount(65))
    );
    assert_eq!(
        fec_encode(0, &[&[][..]], 1),
        Err(Invalid::FecProtectedLen(0))
    );
    let big = vec![0u8; FEC_MAX_PROTECTED_BODY + 1];
    assert_eq!(
        fec_encode(0, &[&big[..]], 1),
        Err(Invalid::FecProtectedLen(FEC_MAX_PROTECTED_BODY + 1))
    );
}

#[test]
fn shard_prefix() {
    assert_eq!(from_shard(&[0, 2, 9, 8, 0, 0]), Some(&[9, 8][..]));
    assert_eq!(from_shard(&[0, 0, 9, 8]), None);
    assert_eq!(from_shard(&[0, 5, 9, 8]), None);
    assert_eq!(from_shard(&[0]), None);
}

/// SWIRL-174: a frame with a `pts_offset` is cut 4 bytes shorter, so each
/// of its `DATA` bodies (27-byte header) still fits a protected shard and
/// the frame FEC-encodes; unprotected it fills a body exactly.
#[test]
fn offset_frames_fit_protected_bodies() {
    use crate::frag::{FrameInfo, fragment_with_size};
    use crate::media::MAX_PTS_OFFSET_US;
    let video = FrameType::VideoDelta;
    assert_eq!(
        fec_fragment_size(video, 0, 10_000, 20),
        FEC_FRAGMENT_PAYLOAD
    );
    assert_eq!(
        fec_fragment_size(video, 1, 10_000, 20),
        FEC_FRAGMENT_PAYLOAD - PTS_OFFSET_LEN
    );
    assert_eq!(
        fec_fragment_size(video, 1, 10_000, 0),
        MAX_FRAGMENT_PAYLOAD - PTS_OFFSET_LEN
    );
    // Past the protected fragment count: unprotected, still with the room.
    let big = usize::from(MAX_FRAG_COUNT) * (FEC_FRAGMENT_PAYLOAD - PTS_OFFSET_LEN) + 1;
    assert_eq!(
        fec_fragment_size(video, 1, big, 20),
        MAX_FRAGMENT_PAYLOAD - PTS_OFFSET_LEN
    );
    for (pct, want_blocks) in [(20u8, 1usize), (0, 0)] {
        let info = FrameInfo {
            feed_id: 0,
            frame_seq: 9,
            capture_ts: 1_000,
            frame_type: video,
            priority: 1,
            pts_offset: MAX_PTS_OFFSET_US,
        };
        let data: Vec<u8> = (0..5_000).map(|i| (i * 13) as u8).collect();
        let size = fec_fragment_size(video, info.pts_offset, data.len(), pct);
        let mut seq = 0;
        let bodies: Vec<Vec<u8>> = fragment_with_size(info, &data, &mut seq, size)
            .unwrap()
            .map(|p| {
                let mut buf = vec![0u8; MAX_BODY_LEN];
                let n = Body::Data(p).encode(&mut buf).unwrap();
                buf.truncate(n);
                buf
            })
            .collect();
        assert_eq!(bodies[0].len(), MEDIA_HEADER_LEN + PTS_OFFSET_LEN + size);
        if pct == 0 {
            assert_eq!(bodies[0].len(), MAX_BODY_LEN);
            continue;
        }
        assert!(bodies.iter().all(|b| b.len() <= FEC_MAX_PROTECTED_BODY));
        let refs: Vec<&[u8]> = bodies.iter().map(Vec::as_slice).collect();
        assert_eq!(fec_encode_frame(0, &refs, pct).len(), want_blocks);
    }
}
