// SPDX-License-Identifier: MIT
//! Receive side of FEC (§4.5, SWIRL-45 §6): the block buffer that rebuilds
//! lost `DATA` bodies from `FEC_REPAIR` shards.
//!
//! A block (keyed by its extended `first_seq`) exists once its first repair
//! arrived. `DATA` bodies are copied only while FEC is active (a repair
//! arrived in the last [`ACTIVE_HOLD_US`]), so a session without FEC pays
//! nothing. When stored bodies plus repairs reach `k`, the missing bodies
//! are rebuilt and handed back; the [`Receiver`](super::Receiver) decodes
//! them and passes them on as rebuilt `DATA`.
//!
//! Memory: at most [`MAX_BLOCKS`] blocks and [`MAX_STORED`] bodies, none
//! older than the latency budget. A repair that disagrees with an earlier
//! one of its block, or overlaps another block, is dropped and counted.

use std::collections::BTreeMap;

use crate::fec::{FecRepair, from_shard, shard_capacity, to_shard};
use crate::media::MediaPacket;
use crate::wire::Writer;

/// FEC counts as active this long after the last repair (the ingest's
/// off-hold time, §4.5).
const ACTIVE_HOLD_US: u64 = 5_000_000;
/// Blocks kept at once.
const MAX_BLOCKS: usize = 64;
/// `DATA` bodies kept for rebuilds at once (~2.4 MB).
const MAX_STORED: usize = 2048;

/// Counters since creation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FecRxStats {
    /// `FEC_REPAIR` packets handed in.
    pub repairs: u64,
    /// Repairs dropped: they disagree with an earlier repair of the same
    /// block, overlap another block, or arrived before any `DATA`.
    pub dropped_repairs: u64,
    /// Blocks whose rebuild failed (inconsistent shards); nothing handed on.
    pub failed_blocks: u64,
    /// Missing `DATA` rebuilt and handed on. They count as lost for
    /// congestion control (RFC 9265): they did not arrive.
    pub rebuilt: u64,
    /// Rebuilt bodies with a bad length prefix or that did not decode as
    /// `DATA` of their seq; dropped.
    pub bad_rebuilt: u64,
}

/// What the NACK logic needs to know about a missing seq's block.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FecHold {
    /// Extended `first_seq` of the block.
    pub first: u64,
    /// The block has settled at this time (0: already settled).
    pub settle_at: u64,
    /// How many of the block's missing seqs may be NACKed: the shards the
    /// code still lacks, `k − stored bodies − repairs`.
    pub allow: u64,
}

#[derive(Debug)]
struct Block {
    k: u64,
    m: u8,
    shard_len: usize,
    repairs: Vec<Option<Vec<u8>>>,
    received: u64,
    last_repair_counter: u64,
    last_packet_us: u64,
    created_us: u64,
    /// Rebuilt, fully received or failed: nothing more to do.
    done: bool,
}

#[derive(Debug)]
pub(crate) struct FecRx {
    blocks: BTreeMap<u64, Block>,
    /// Extended seq → (arrival, `DATA` body).
    stored: BTreeMap<u64, (u64, Vec<u8>)>,
    active_until_us: u64,
    /// The caller turned FEC on ([`Self::set_active`]).
    forced: bool,
    /// Highest `tx_counter` of any `DATA` or repair.
    max_counter: u64,
    keep_us: u64,
    stats: FecRxStats,
}

impl FecRx {
    pub(crate) fn new(latency_us: u64) -> Self {
        Self {
            blocks: BTreeMap::new(),
            stored: BTreeMap::new(),
            active_until_us: 0,
            forced: false,
            max_counter: 0,
            keep_us: latency_us,
            stats: FecRxStats::default(),
        }
    }

    pub(crate) fn stats(&self) -> FecRxStats {
        self.stats
    }

    /// The [`Receiver`](super::Receiver) handed a rebuilt body on (`true`)
    /// or dropped it because it did not decode as `DATA` of its seq.
    pub(crate) fn note_rebuilt(&mut self, ok: bool) {
        if ok {
            self.stats.rebuilt += 1;
        } else {
            self.stats.bad_rebuilt += 1;
        }
    }

    /// Stores `DATA` from now on (`true`), or only within 5 s of a repair.
    pub(crate) fn set_active(&mut self, on: bool) {
        self.forced = on;
    }

    /// A repair arrived before any `DATA`: nothing to extend its seq from.
    pub(crate) fn on_repair_without_data(&mut self) {
        self.stats.repairs += 1;
        self.stats.dropped_repairs += 1;
    }

    /// Some block still waits for shards: arrivals may settle it.
    pub(crate) fn has_pending(&self) -> bool {
        self.blocks.values().any(|b| !b.done)
    }

    /// A new `DATA` packet (not a duplicate) at extended seq `ext`.
    /// Returns the bodies it let the code rebuild.
    pub(crate) fn on_data(
        &mut self,
        ext: u64,
        packet: &MediaPacket<'_>,
        tx_counter: u64,
        now_us: u64,
    ) -> Vec<(u64, Vec<u8>)> {
        self.max_counter = self.max_counter.max(tx_counter);
        if !self.forced && now_us >= self.active_until_us {
            return Vec::new();
        }
        self.expire(now_us);
        if self.stored.contains_key(&ext) {
            return Vec::new();
        }
        let mut body = vec![0u8; packet.encoded_len()];
        packet.write(&mut Writer::new(&mut body));
        if self.stored.len() >= MAX_STORED {
            self.stored.pop_first();
        }
        self.stored.insert(ext, (now_us, body));
        let Some((&first, b)) = self.block_of_mut(ext) else {
            return Vec::new();
        };
        b.last_packet_us = now_us;
        self.try_rebuild(first)
    }

    /// A `FEC_REPAIR` whose `first_seq` extends to `first`. Returns the
    /// bodies it let the code rebuild.
    pub(crate) fn on_repair(
        &mut self,
        first: u64,
        r: &FecRepair<'_>,
        tx_counter: u64,
        now_us: u64,
    ) -> Vec<(u64, Vec<u8>)> {
        self.stats.repairs += 1;
        self.max_counter = self.max_counter.max(tx_counter);
        self.active_until_us = now_us.saturating_add(ACTIVE_HOLD_US);
        self.expire(now_us);
        let k = u64::from(r.count);
        if !self.blocks.contains_key(&first) {
            let overlaps = self
                .blocks
                .range(..first)
                .next_back()
                .is_some_and(|(&f, b)| f + b.k > first)
                || self
                    .blocks
                    .range(first..)
                    .next()
                    .is_some_and(|(&f, _)| f < first + k);
            if overlaps {
                self.stats.dropped_repairs += 1;
                return Vec::new();
            }
            if self.blocks.len() >= MAX_BLOCKS {
                self.blocks.pop_first();
            }
            self.blocks.insert(
                first,
                Block {
                    k,
                    m: r.parity_count,
                    shard_len: r.shard.len(),
                    repairs: vec![None; usize::from(r.parity_count)],
                    received: 0,
                    last_repair_counter: 0,
                    last_packet_us: now_us,
                    created_us: now_us,
                    done: false,
                },
            );
        }
        let Some(b) = self.blocks.get_mut(&first) else {
            return Vec::new();
        };
        if b.k != k || b.m != r.parity_count || b.shard_len != r.shard.len() {
            self.stats.dropped_repairs += 1;
            return Vec::new();
        }
        b.last_repair_counter = b.last_repair_counter.max(tx_counter);
        b.last_packet_us = now_us;
        // A done block has freed its shards.
        if b.done {
            return Vec::new();
        }
        let Some(slot @ None) = b.repairs.get_mut(usize::from(r.index)) else {
            return Vec::new();
        };
        *slot = Some(r.shard.to_vec());
        b.received += 1;
        self.try_rebuild(first)
    }

    /// NACK view of the block that protects `ext`, if one is still open.
    /// `window_us` is the reorder window: a block settles that long after
    /// its last packet, or at once when a packet sealed after its last
    /// repair has arrived.
    pub(crate) fn hold(&self, ext: u64, window_us: u64) -> Option<FecHold> {
        let (&first, b) = self.blocks.range(..=ext).next_back()?;
        if b.done || ext >= first + b.k {
            return None;
        }
        let settle_at = if self.max_counter > b.last_repair_counter {
            0
        } else {
            b.last_packet_us.saturating_add(window_us)
        };
        Some(FecHold {
            first,
            settle_at,
            // Counted now: bodies evicted by age or the cap no longer help.
            allow: b
                .k
                .saturating_sub(self.stored.range(first..first + b.k).count() as u64 + b.received),
        })
    }

    /// Drops blocks and bodies older than the latency budget.
    pub(crate) fn expire(&mut self, now_us: u64) {
        let keep = self.keep_us;
        self.blocks
            .retain(|_, b| b.created_us.saturating_add(keep) >= now_us);
        while let Some(e) = self.stored.first_entry() {
            if e.get().0.saturating_add(keep) >= now_us {
                break;
            }
            e.remove();
        }
    }

    fn block_of_mut(&mut self, ext: u64) -> Option<(&u64, &mut Block)> {
        self.blocks
            .range_mut(..=ext)
            .next_back()
            .filter(|(f, b)| !b.done && ext < **f + b.k)
    }

    /// Rebuilds the block's missing bodies once enough shards are in.
    fn try_rebuild(&mut self, first: u64) -> Vec<(u64, Vec<u8>)> {
        let Some(b) = self.blocks.get_mut(&first) else {
            return Vec::new();
        };
        let present: Vec<(usize, &Vec<u8>)> = self
            .stored
            .range(first..first + b.k)
            .map(|(&e, (_, body))| ((e - first) as usize, body))
            .collect();
        let k = b.k as usize;
        if present.len() == k {
            b.done = true;
            return Vec::new();
        }
        if (present.len() as u64) + b.received < b.k {
            return Vec::new();
        }
        b.done = true;
        let cap = shard_capacity(b.shard_len);
        if present.iter().any(|(_, body)| body.len() > cap) {
            self.stats.failed_blocks += 1;
            return Vec::new();
        }
        let originals = present
            .iter()
            .map(|(i, body)| (*i, to_shard(body, b.shard_len)));
        let recovery = b
            .repairs
            .iter()
            .enumerate()
            .filter_map(|(j, r)| r.as_ref().map(|r| (j, r)));
        let Ok(restored) = reed_solomon_simd::decode(k, usize::from(b.m), originals, recovery)
        else {
            self.stats.failed_blocks += 1;
            return Vec::new();
        };
        b.repairs.clear();
        let mut out = Vec::with_capacity(restored.len());
        for (i, shard) in restored {
            match from_shard(&shard) {
                Some(body) => out.push((first + i as u64, body.to_vec())),
                None => self.stats.bad_rebuilt += 1,
            }
        }
        out
    }
}

// Tests: `receiver/fec_tests.rs` (through the Receiver).
