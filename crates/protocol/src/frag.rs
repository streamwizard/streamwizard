// SPDX-License-Identifier: MIT
//! Fragmentation of encoded frames into media packets, and reassembly.

use std::collections::{HashMap, HashSet, VecDeque};

use crate::error::FragmentError;
use crate::media::{FrameType, MediaHeader, MediaPacket, PTS_OFFSET_LEN};
use crate::{MAX_FRAG_COUNT, MAX_FRAGMENT_PAYLOAD, MAX_FRAME_SIZE};

/// Per-frame fields copied into every fragment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct FrameInfo {
    pub feed_id: u8,
    pub frame_seq: u32,
    /// Capture time in microseconds on the shared server clock.
    pub capture_ts: u64,
    pub frame_type: FrameType,
    pub priority: u8,
    /// Presentation time − `capture_ts`, µs (0: none, [`MediaHeader`]).
    pub pts_offset: u32,
}

impl FrameInfo {
    /// Most media bytes per fragment: [`MAX_FRAGMENT_PAYLOAD`], less
    /// [`PTS_OFFSET_LEN`] with a `pts_offset`.
    pub fn max_payload(&self) -> usize {
        MAX_FRAGMENT_PAYLOAD
            - if self.pts_offset != 0 {
                PTS_OFFSET_LEN
            } else {
                0
            }
    }
}

/// Splits `frame` into fragments of [`FrameInfo::max_payload`] bytes (the
/// last one may be shorter).
///
/// Fragment `i` gets `seq = *next_seq + i` (wrapping); `*next_seq` is
/// advanced past the frame. The fragments borrow from `frame`.
pub fn fragment<'a>(
    info: FrameInfo,
    frame: &'a [u8],
    next_seq: &mut u32,
) -> Result<Fragments<'a>, FragmentError> {
    fragment_with_size(info, frame, next_seq, info.max_payload())
}

/// Like [`fragment`], with at most `max_payload` media bytes per fragment
/// (`1..=info.max_payload()`), e.g. for a smaller path MTU.
pub fn fragment_with_size<'a>(
    info: FrameInfo,
    frame: &'a [u8],
    next_seq: &mut u32,
    max_payload: usize,
) -> Result<Fragments<'a>, FragmentError> {
    if max_payload == 0 || max_payload > info.max_payload() {
        return Err(FragmentError::InvalidFragmentSize(max_payload));
    }
    if frame.is_empty() {
        return Err(FragmentError::EmptyFrame);
    }
    if frame.len() > MAX_FRAME_SIZE {
        return Err(FragmentError::FrameTooLarge {
            len: frame.len(),
            max: MAX_FRAME_SIZE,
        });
    }
    let count = frame.len().div_ceil(max_payload);
    if count > usize::from(MAX_FRAG_COUNT) {
        return Err(FragmentError::TooManyFragments(count));
    }
    let count = count as u16; // <= MAX_FRAG_COUNT
    let first_seq = *next_seq;
    *next_seq = next_seq.wrapping_add(u32::from(count));
    Ok(Fragments {
        info,
        chunks: frame.chunks(max_payload),
        first_seq,
        next_index: 0,
        frag_count: count,
    })
}

/// Iterator over the fragments of one frame.
#[derive(Debug, Clone)]
pub struct Fragments<'a> {
    info: FrameInfo,
    chunks: std::slice::Chunks<'a, u8>,
    first_seq: u32,
    next_index: u16,
    frag_count: u16,
}

impl Fragments<'_> {
    pub fn frag_count(&self) -> u16 {
        self.frag_count
    }

    pub fn first_seq(&self) -> u32 {
        self.first_seq
    }
}

impl<'a> Iterator for Fragments<'a> {
    type Item = MediaPacket<'a>;

    fn next(&mut self) -> Option<MediaPacket<'a>> {
        let payload = self.chunks.next()?;
        let frag_index = self.next_index;
        self.next_index += 1;
        Some(MediaPacket {
            header: MediaHeader {
                seq: self.first_seq.wrapping_add(u32::from(frag_index)),
                feed_id: self.info.feed_id,
                capture_ts: self.info.capture_ts,
                frame_type: self.info.frame_type,
                priority: self.info.priority,
                frame_seq: self.info.frame_seq,
                frag_index,
                frag_count: self.frag_count,
                pts_offset: self.info.pts_offset,
            },
            payload,
        })
    }

    fn size_hint(&self) -> (usize, Option<usize>) {
        self.chunks.size_hint()
    }
}

impl ExactSizeIterator for Fragments<'_> {}

/// Limits for a [`Reassembler`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReassemblerConfig {
    /// Incomplete frames held at once (default 512; the reliability
    /// receiver scales it with its max frame age). A new frame beyond this
    /// evicts the oldest one.
    pub max_frames_in_flight: usize,
    /// Largest frame accepted (sum of fragment payloads).
    pub max_frame_size: usize,
    /// Largest `frag_count` accepted.
    pub max_frag_count: u16,
    /// Bytes held across all incomplete frames (payloads plus per-fragment
    /// slot overhead). Oldest frames are evicted to stay under it.
    pub max_buffered_bytes: usize,
    /// Incomplete frames older than this (since their first fragment) are
    /// evicted. Should be at least the session latency budget.
    pub max_frame_age_us: u64,
    /// How many finished (completed, dropped or evicted) frame keys are
    /// remembered, so late or duplicate fragments don't restart them.
    pub finished_history: usize,
}

impl Default for ReassemblerConfig {
    fn default() -> Self {
        Self {
            max_frames_in_flight: 512,
            max_frame_size: MAX_FRAME_SIZE,
            max_frag_count: MAX_FRAG_COUNT,
            max_buffered_bytes: 16 * 1024 * 1024,
            max_frame_age_us: 5_000_000,
            finished_history: 4096,
        }
    }
}

/// A reassembled frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub feed_id: u8,
    pub frame_seq: u32,
    /// The frame's time (µs); with a `pts_offset`, its decode time.
    pub capture_ts: u64,
    pub frame_type: FrameType,
    pub priority: u8,
    /// Presentation time − `capture_ts`, µs: 0 but for video of a stream
    /// with B-frames (SWIRL-174, an SRT input's plugin feed).
    pub pts_offset: u32,
    pub data: Vec<u8>,
}

/// An incomplete frame removed by [`Reassembler::evict_captured_before`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct EvictedFrame {
    pub feed_id: u8,
    pub frame_seq: u32,
    pub frame_type: FrameType,
    pub capture_ts: u64,
}

/// Why a fragment or frame was dropped.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DropReason {
    /// The fragment itself is invalid (index out of range, `frag_count` 0
    /// or over the limit, empty payload). Only the fragment is dropped.
    InvalidFragment,
    /// A fragment disagrees with earlier ones on `frag_count`. The whole
    /// frame is dropped.
    InconsistentFragCount,
    /// A fragment disagrees with earlier ones on frame type, capture time,
    /// priority or `pts_offset`. The whole frame is dropped.
    InconsistentHeader,
    /// The frame grew past `max_frame_size`. The whole frame is dropped.
    FrameTooLarge,
    /// The frame does not fit within the memory limits even after evicting
    /// every other frame. The whole frame is dropped.
    BufferFull,
}

/// Result of [`Reassembler::push`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PushOutcome {
    /// This fragment completed the frame.
    Complete(Frame),
    /// Stored; the frame is still incomplete.
    Pending,
    /// This fragment was already held.
    Duplicate,
    /// The frame was already completed, dropped or evicted.
    AlreadyFinished,
    Dropped(DropReason),
}

/// Counters since creation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ReassemblerStats {
    pub completed: u64,
    pub duplicates: u64,
    pub already_finished: u64,
    pub dropped: u64,
    pub evicted: u64,
}

type FrameKey = (u8, u32);

const SLOT_SIZE: usize = std::mem::size_of::<Option<Box<[u8]>>>();

#[derive(Debug)]
struct Partial {
    frag_count: u16,
    frame_type: FrameType,
    capture_ts: u64,
    priority: u8,
    pts_offset: u32,
    first_seen_us: u64,
    order: u64,
    received: u16,
    payload_bytes: usize,
    slots: Vec<Option<Box<[u8]>>>,
}

impl Partial {
    fn mem(&self) -> usize {
        self.payload_bytes + self.slots.len() * SLOT_SIZE
    }
}

/// Reassembles frames per `(feed_id, frame_seq)` from fragments that may
/// arrive out of order, duplicated (e.g. sent on two links) or not at all.
///
/// Use one reassembler per session and direction. Memory is bounded by
/// [`ReassemblerConfig`]. Time is passed in by the caller (`now_us`, any
/// monotonic microsecond clock); there is no wall-clock dependency.
#[derive(Debug)]
pub struct Reassembler {
    config: ReassemblerConfig,
    partials: HashMap<FrameKey, Partial>,
    finished: HashSet<FrameKey>,
    finished_order: VecDeque<FrameKey>,
    buffered: usize,
    next_order: u64,
    stats: ReassemblerStats,
}

impl Default for Reassembler {
    fn default() -> Self {
        Self::new(ReassemblerConfig::default())
    }
}

impl Reassembler {
    pub fn new(config: ReassemblerConfig) -> Self {
        Self {
            config,
            partials: HashMap::new(),
            finished: HashSet::new(),
            finished_order: VecDeque::new(),
            buffered: 0,
            next_order: 0,
            stats: ReassemblerStats::default(),
        }
    }

    pub fn config(&self) -> &ReassemblerConfig {
        &self.config
    }

    pub fn stats(&self) -> ReassemblerStats {
        self.stats
    }

    /// Incomplete frames currently held.
    pub fn frames_in_flight(&self) -> usize {
        self.partials.len()
    }

    /// Bytes currently held for incomplete frames.
    pub fn buffered_bytes(&self) -> usize {
        self.buffered
    }

    /// Adds one fragment. `now_us` also drives age-based eviction.
    pub fn push(&mut self, header: &MediaHeader, payload: &[u8], now_us: u64) -> PushOutcome {
        self.evict_expired(now_us);
        let key = (header.feed_id, header.frame_seq);
        if self.finished.contains(&key) {
            self.stats.already_finished += 1;
            return PushOutcome::AlreadyFinished;
        }
        if header.frag_count == 0
            || header.frag_count > self.config.max_frag_count
            || header.frag_index >= header.frag_count
            || payload.is_empty()
        {
            self.stats.dropped += 1;
            return PushOutcome::Dropped(DropReason::InvalidFragment);
        }
        let index = usize::from(header.frag_index);

        let is_new = match self.partials.get(&key) {
            Some(p) => {
                if p.frag_count != header.frag_count {
                    return self.drop_frame(key, DropReason::InconsistentFragCount);
                }
                if p.frame_type != header.frame_type
                    || p.capture_ts != header.capture_ts
                    || p.priority != header.priority
                    || p.pts_offset != header.pts_offset
                {
                    return self.drop_frame(key, DropReason::InconsistentHeader);
                }
                if p.slots[index].is_some() {
                    self.stats.duplicates += 1;
                    return PushOutcome::Duplicate;
                }
                if p.payload_bytes + payload.len() > self.config.max_frame_size {
                    return self.drop_frame(key, DropReason::FrameTooLarge);
                }
                false
            }
            None => {
                if payload.len() > self.config.max_frame_size {
                    return self.drop_frame(key, DropReason::FrameTooLarge);
                }
                if header.frag_count == 1 {
                    // Single-fragment frame: nothing to buffer.
                    self.mark_finished(key);
                    self.stats.completed += 1;
                    return PushOutcome::Complete(Frame {
                        feed_id: header.feed_id,
                        frame_seq: header.frame_seq,
                        capture_ts: header.capture_ts,
                        frame_type: header.frame_type,
                        priority: header.priority,
                        pts_offset: header.pts_offset,
                        data: payload.to_vec(),
                    });
                }
                true
            }
        };

        let mut needed = payload.len();
        if is_new {
            needed += usize::from(header.frag_count) * SLOT_SIZE;
            while self.partials.len() >= self.config.max_frames_in_flight {
                if !self.evict_oldest(key) {
                    return self.drop_frame(key, DropReason::BufferFull);
                }
            }
        }
        while self.buffered + needed > self.config.max_buffered_bytes {
            if !self.evict_oldest(key) {
                return self.drop_frame(key, DropReason::BufferFull);
            }
        }

        let order = self.next_order;
        let p = self.partials.entry(key).or_insert_with(|| Partial {
            frag_count: header.frag_count,
            frame_type: header.frame_type,
            capture_ts: header.capture_ts,
            priority: header.priority,
            pts_offset: header.pts_offset,
            first_seen_us: now_us,
            order,
            received: 0,
            payload_bytes: 0,
            slots: vec![None; usize::from(header.frag_count)],
        });
        if is_new {
            self.next_order += 1;
        }
        p.slots[index] = Some(payload.into());
        p.received += 1;
        p.payload_bytes += payload.len();
        self.buffered += needed;

        if p.received < p.frag_count {
            return PushOutcome::Pending;
        }
        let Some(p) = self.partials.remove(&key) else {
            return PushOutcome::Pending;
        };
        self.buffered -= p.mem();
        self.mark_finished(key);
        self.stats.completed += 1;
        let mut data = Vec::with_capacity(p.payload_bytes);
        for slot in p.slots.iter().flatten() {
            data.extend_from_slice(slot);
        }
        PushOutcome::Complete(Frame {
            feed_id: header.feed_id,
            frame_seq: header.frame_seq,
            capture_ts: p.capture_ts,
            frame_type: p.frame_type,
            priority: p.priority,
            pts_offset: p.pts_offset,
            data,
        })
    }

    /// Evicts incomplete frames whose first fragment arrived more than
    /// `max_frame_age_us` before `now_us`. Called by [`Self::push`]; call
    /// it from a timer too if fragments may stop arriving.
    pub fn evict_expired(&mut self, now_us: u64) {
        let max_age = self.config.max_frame_age_us;
        let mut expired = Vec::new();
        self.partials.retain(|key, p| {
            let keep = now_us.saturating_sub(p.first_seen_us) <= max_age;
            if !keep {
                expired.push((*key, p.mem()));
            }
            keep
        });
        for (key, mem) in expired {
            self.buffered -= mem;
            self.stats.evicted += 1;
            self.mark_finished(key);
        }
    }

    /// Evicts incomplete frames captured before `cutoff_capture_ts` and
    /// returns them, oldest capture first. The receiver calls this with the
    /// capture time whose release time has passed, so frames are dropped
    /// at their deadline rather than only after `max_frame_age_us`.
    pub fn evict_captured_before(&mut self, cutoff_capture_ts: u64) -> Vec<EvictedFrame> {
        let mut out = Vec::new();
        let mut freed = 0;
        self.partials.retain(|&(feed_id, frame_seq), p| {
            let keep = p.capture_ts >= cutoff_capture_ts;
            if !keep {
                freed += p.mem();
                out.push(EvictedFrame {
                    feed_id,
                    frame_seq,
                    frame_type: p.frame_type,
                    capture_ts: p.capture_ts,
                });
            }
            keep
        });
        self.buffered -= freed;
        // HashMap order is random; sort so callers see a stable order.
        out.sort_by_key(|e| (e.capture_ts, e.feed_id, e.frame_seq));
        for e in &out {
            self.stats.evicted += 1;
            self.mark_finished((e.feed_id, e.frame_seq));
        }
        out
    }

    /// Earliest capture time among incomplete frames.
    pub fn oldest_incomplete_capture_ts(&self) -> Option<u64> {
        self.partials.values().map(|p| p.capture_ts).min()
    }

    /// Evicts the oldest incomplete frame other than `keep`. Returns false
    /// if there is none.
    fn evict_oldest(&mut self, keep: FrameKey) -> bool {
        let oldest = self
            .partials
            .iter()
            .filter(|(k, _)| **k != keep)
            .min_by_key(|(_, p)| p.order)
            .map(|(k, _)| *k);
        let Some(key) = oldest else {
            return false;
        };
        if let Some(p) = self.partials.remove(&key) {
            self.buffered -= p.mem();
        }
        self.stats.evicted += 1;
        self.mark_finished(key);
        true
    }

    fn drop_frame(&mut self, key: FrameKey, reason: DropReason) -> PushOutcome {
        if let Some(p) = self.partials.remove(&key) {
            self.buffered -= p.mem();
        }
        self.stats.dropped += 1;
        self.mark_finished(key);
        PushOutcome::Dropped(reason)
    }

    fn mark_finished(&mut self, key: FrameKey) {
        if self.finished.insert(key) {
            self.finished_order.push_back(key);
        }
        while self.finished_order.len() > self.config.finished_history {
            if let Some(old) = self.finished_order.pop_front() {
                self.finished.remove(&old);
            }
        }
    }
}

#[cfg(test)]
mod tests;
