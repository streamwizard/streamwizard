// SPDX-License-Identifier: MIT
//! Forward error correction (§4.5, SWIRL-45 §6): the `FEC_REPAIR` body and
//! the sans-IO encoder.
//!
//! A block protects `k` consecutive `DATA` bodies (one frame, at most
//! [`MAX_FEC_BLOCK`] packets) with `m` Reed-Solomon repair shards over
//! GF(2^16) (`reed-solomon-simd`). Each protected body becomes one shard:
//! its length as `u16`, the body, zero padding up to `shard_len` (even).
//! Protected frames are fragmented at [`FEC_FRAGMENT_PAYLOAD`] so a full
//! repair body still fits in [`MAX_BODY_LEN`].

use crate::error::{DecodeError, Invalid};
use crate::media::{FrameType, PTS_OFFSET_LEN};
use crate::wire::{Reader, Writer};
use crate::{MAX_BODY_LEN, MAX_FRAG_COUNT, MAX_FRAGMENT_PAYLOAD, MEDIA_HEADER_LEN};

/// Most `DATA` packets in one FEC block (`count`, k).
pub const MAX_FEC_BLOCK: u16 = 64;
/// Most repair packets for one block (`parity_count`, m).
pub const MAX_FEC_PARITY: u8 = 64;
/// Fixed part of a `FEC_REPAIR` body.
pub const FEC_REPAIR_HEADER_LEN: usize = 12;
/// Length prefix in front of each protected body inside a shard.
const SHARD_PREFIX: usize = 2;
/// Media bytes per fragment of a protected frame.
pub const FEC_FRAGMENT_PAYLOAD: usize = MAX_FRAGMENT_PAYLOAD - FEC_REPAIR_HEADER_LEN - SHARD_PREFIX;
/// Longest `DATA` body a block can protect.
pub const FEC_MAX_PROTECTED_BODY: usize = MEDIA_HEADER_LEN + FEC_FRAGMENT_PAYLOAD;
/// The only scheme in v1: RS over GF(2^16), Leopard layout of `reed-solomon-simd`.
const SCHEME_RS16: u8 = 1;

// A full shard (2 + 23 + 1127 = 1152) gives a repair body of exactly MAX_BODY_LEN.
const _: () = assert!(FEC_FRAGMENT_PAYLOAD == 1127);
const _: () =
    assert!(FEC_REPAIR_HEADER_LEN + SHARD_PREFIX + FEC_MAX_PROTECTED_BODY == MAX_BODY_LEN);

/// `FEC_REPAIR` body (phone to server): `first_seq u32 | count u16 |
/// index u8 | parity_count u8 | scheme u8 | shard_len u16 | flags u8 |
/// shard`. `scheme` is always 1 and `flags` always 0 in v1; `shard_len` is
/// `shard.len()`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct FecRepair<'a> {
    /// First protected media `seq`; the block is `first_seq..first_seq + count`.
    pub first_seq: u32,
    /// k, 1..=[`MAX_FEC_BLOCK`].
    pub count: u16,
    /// This repair's index, below `parity_count`.
    pub index: u8,
    /// m, 1..=[`MAX_FEC_PARITY`].
    pub parity_count: u8,
    /// Even, at least 2 bytes.
    pub shard: &'a [u8],
}

impl<'a> FecRepair<'a> {
    pub(crate) fn encoded_len(&self) -> usize {
        FEC_REPAIR_HEADER_LEN + self.shard.len()
    }

    pub(crate) fn validate(&self) -> Result<(), Invalid> {
        if self.count == 0 || self.count > MAX_FEC_BLOCK {
            return Err(Invalid::FecCount(self.count));
        }
        if self.parity_count == 0 || self.parity_count > MAX_FEC_PARITY {
            return Err(Invalid::FecParityCount(self.parity_count));
        }
        if self.index >= self.parity_count {
            return Err(Invalid::FecIndex {
                index: self.index,
                count: self.parity_count,
            });
        }
        let len = self.shard.len();
        if len < SHARD_PREFIX || !len.is_multiple_of(2) || len > usize::from(u16::MAX) {
            return Err(Invalid::FecShardLen(len));
        }
        Ok(())
    }

    pub(crate) fn write(&self, w: &mut Writer<'_>) {
        w.u32(self.first_seq);
        w.u16(self.count);
        w.u8(self.index);
        w.u8(self.parity_count);
        w.u8(SCHEME_RS16);
        // validate() bounds it to u16
        w.u16(self.shard.len() as u16);
        w.u8(0);
        w.put(self.shard);
    }

    pub(crate) fn read(r: &mut Reader<'a>) -> Result<Self, DecodeError> {
        let first_seq = r.u32()?;
        let count = r.u16()?;
        let index = r.u8()?;
        let parity_count = r.u8()?;
        let scheme = r.u8()?;
        if scheme != SCHEME_RS16 {
            return Err(DecodeError::UnknownFecScheme(scheme));
        }
        let shard_len = usize::from(r.u16()?);
        let flags = r.u8()?;
        if flags != 0 {
            return Err(DecodeError::UnknownFecFlags(flags));
        }
        let repair = Self {
            first_seq,
            count,
            index,
            parity_count,
            shard: r.take(shard_len)?,
        };
        repair.validate()?;
        Ok(repair)
    }
}

/// The repair shards of one block, from [`fec_encode`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FecBlock {
    pub first_seq: u32,
    pub count: u16,
    /// One per repair packet, in index order (m of them).
    pub shards: Vec<Vec<u8>>,
}

impl FecBlock {
    /// The `FEC_REPAIR` bodies, index 0 first.
    pub fn repairs(&self) -> impl Iterator<Item = FecRepair<'_>> {
        let m = self.shards.len() as u8;
        self.shards
            .iter()
            .enumerate()
            .map(move |(i, shard)| FecRepair {
                first_seq: self.first_seq,
                count: self.count,
                index: i as u8,
                parity_count: m,
                shard,
            })
    }
}

/// Encodes `parity_count` repair shards over `bodies`: the plaintext `DATA`
/// bodies of seqs `first_seq..first_seq + bodies.len()`, in seq order.
/// Sans-IO; the caller sends each [`FecBlock::repairs`] body as a
/// `FEC_REPAIR` after the block's last `DATA`.
pub fn fec_encode(first_seq: u32, bodies: &[&[u8]], parity_count: u8) -> Result<FecBlock, Invalid> {
    let k = bodies.len();
    if k == 0 || k > usize::from(MAX_FEC_BLOCK) {
        return Err(Invalid::FecCount(k.min(usize::from(u16::MAX)) as u16));
    }
    if parity_count == 0 || parity_count > MAX_FEC_PARITY {
        return Err(Invalid::FecParityCount(parity_count));
    }
    if let Some(b) = bodies
        .iter()
        .find(|b| b.is_empty() || b.len() > FEC_MAX_PROTECTED_BODY)
    {
        return Err(Invalid::FecProtectedLen(b.len()));
    }
    let longest = bodies.iter().map(|b| b.len()).max().unwrap_or(0);
    let shard_len = (SHARD_PREFIX + longest).next_multiple_of(2);
    let shards = bodies.iter().map(|b| to_shard(b, shard_len));
    let repairs = reed_solomon_simd::encode(k, usize::from(parity_count), shards)
        .map_err(|_| Invalid::FecShardLen(shard_len))?;
    Ok(FecBlock {
        first_seq,
        count: k as u16,
        shards: repairs,
    })
}

/// Media bytes per fragment for a new frame at `pct` % parity: video is
/// cut at [`FEC_FRAGMENT_PAYLOAD`] while FEC is on (unless that would need
/// more than `MAX_FRAG_COUNT` fragments), everything else at
/// [`MAX_FRAGMENT_PAYLOAD`]. A frame with a `pts_offset` (SWIRL-174) gets
/// [`PTS_OFFSET_LEN`] less, the room its header takes, so a protected
/// body still fits [`FEC_MAX_PROTECTED_BODY`].
pub fn fec_fragment_size(frame_type: FrameType, pts_offset: u32, len: usize, pct: u8) -> usize {
    let header_extra = if pts_offset != 0 { PTS_OFFSET_LEN } else { 0 };
    let protected_size = FEC_FRAGMENT_PAYLOAD - header_extra;
    let protected = pct > 0
        && matches!(frame_type, FrameType::VideoKey | FrameType::VideoDelta)
        && len <= usize::from(MAX_FRAG_COUNT) * protected_size;
    if protected {
        protected_size
    } else {
        MAX_FRAGMENT_PAYLOAD - header_extra
    }
}

/// Parity floor of the phone's fallback (§4.5): while its 1 s
/// no-`FEEDBACK` fallback runs, it protects with at least this much.
pub const FEC_FALLBACK_PCT: u8 = 20;

/// The parity the phone uses: the ingest's last value, at least
/// [`FEC_FALLBACK_PCT`] while the fallback runs.
pub fn fec_effective_pct(last_pct: u8, fallback: bool) -> u8 {
    if fallback {
        last_pct.max(FEC_FALLBACK_PCT)
    } else {
        last_pct
    }
}

/// Repairs for a block of `k` packets at `pct` % parity:
/// `ceil(k × pct / 100)`, 1..=[`MAX_FEC_PARITY`].
pub fn fec_parity_count(k: usize, pct: u8) -> u8 {
    (k * usize::from(pct))
        .div_ceil(100)
        .clamp(1, usize::from(MAX_FEC_PARITY)) as u8
}

/// The repair blocks of one frame: its encoded `DATA` bodies (seq order
/// from `first_seq`) in blocks of at most [`MAX_FEC_BLOCK`], each with
/// [`fec_parity_count`] repairs. A block that does not encode (bodies
/// larger than a protected fragment) is left out.
pub fn fec_encode_frame(first_seq: u32, bodies: &[&[u8]], pct: u8) -> Vec<FecBlock> {
    let mut seq = first_seq;
    bodies
        .chunks(usize::from(MAX_FEC_BLOCK))
        .filter_map(|chunk| {
            let block = fec_encode(seq, chunk, fec_parity_count(chunk.len(), pct)).ok();
            seq = seq.wrapping_add(chunk.len() as u32);
            block
        })
        .collect()
}

/// A protected body as a shard: `u16` length, the body, zero padding.
/// The caller checks `body.len() + 2 <= shard_len`.
pub(crate) fn to_shard(body: &[u8], shard_len: usize) -> Vec<u8> {
    let mut shard = vec![0u8; shard_len];
    shard[..SHARD_PREFIX].copy_from_slice(&(body.len() as u16).to_be_bytes());
    shard[SHARD_PREFIX..SHARD_PREFIX + body.len()].copy_from_slice(body);
    shard
}

/// The body inside a rebuilt shard; `None` if its length prefix is bad.
pub(crate) fn from_shard(shard: &[u8]) -> Option<&[u8]> {
    let len = usize::from(u16::from_be_bytes([*shard.first()?, *shard.get(1)?]));
    (len > 0).then_some(())?;
    shard.get(SHARD_PREFIX..SHARD_PREFIX + len)
}

/// Longest protected body a shard of `shard_len` bytes holds.
pub(crate) fn shard_capacity(shard_len: usize) -> usize {
    shard_len.saturating_sub(SHARD_PREFIX)
}

#[cfg(test)]
mod tests;
