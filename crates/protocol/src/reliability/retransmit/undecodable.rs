// SPDX-License-Identifier: MIT
//! Broken video chains on the phone (SWIRL-182).
//!
//! After an outage longer than the budget the phone no longer holds the
//! head of the gap. A delta frame is only decodable if every video frame
//! since the keyframe it depends on arrived, so resending the held tail of
//! a chain whose head is gone wastes the link right when it comes back.
//!
//! The buffer keeps a tombstone for every packet it dropped un-ACKed
//! (expired or over the byte cap; an ACKed packet arrived). When a NACK
//! asks for a video tombstone `g`, the chain is broken from `g` until the
//! next keyframe: a held video packet of frame `f` of the same feed is not
//! resent if `K(f) <= g <= f`, with `K(f)` the newest keyframe sent at or
//! before `f` (sent, not held: an ACKed keyframe still starts a chain).
//! Audio is always resent. The break is remembered, so a later NACK without
//! `g` (the receiver gave it up) does not resend the chain either. A break
//! in the current chain also asks for a keyframe, at most once until the
//! next keyframe of that feed is sent.

use std::collections::{BTreeMap, HashMap, VecDeque};

use crate::media::{FrameType, MediaHeader};

use super::super::seq::{extend, first_ext};

/// Tombstones are kept until their capture time is this much more than
/// the budget in the past (breaks also until the next keyframe is). The NACK that matters asks for the
/// newest tombstones (just before the oldest held packet) within a round
/// trip after the outage, so a second is plenty. Bound: the packets sent
/// in `latency + MARGIN_US` (about 3600 at 6 Mbit/s and a 2 s budget).
const MARGIN_US: u64 = 1_000_000;

#[derive(Debug, Clone, Copy)]
struct Tombstone {
    feed_id: u8,
    /// Extended `frame_seq`.
    frame: u64,
    video: bool,
    capture_ts: u64,
}

#[derive(Debug, Default)]
struct Feed {
    /// Newest extended `frame_seq`, the reference for extending.
    frame_ref: Option<u64>,
    /// Keyframes sent `(extended frame_seq, capture_ts)`, oldest first.
    /// The newest one older than the horizon stays: held frames may still
    /// depend on it.
    keyframes: VecDeque<(u64, u64)>,
    /// NACKed video tombstones: extended frame → capture_ts.
    broken: BTreeMap<u64, u64>,
    /// A keyframe was asked for and none was sent since.
    keyframe_asked: bool,
}

#[derive(Debug, Default)]
pub(super) struct Chains {
    feeds: HashMap<u8, Feed>,
    /// By extended seq.
    tombstones: BTreeMap<u64, Tombstone>,
    keyframe_needed: VecDeque<u8>,
}

impl Chains {
    /// A packet is stored: returns its extended `frame_seq` and records a
    /// keyframe.
    pub(super) fn on_insert(&mut self, h: &MediaHeader) -> u64 {
        let feed = self.feeds.entry(h.feed_id).or_default();
        let frame = feed
            .frame_ref
            .map_or_else(|| first_ext(h.frame_seq), |r| extend(h.frame_seq, r));
        feed.frame_ref = Some(feed.frame_ref.map_or(frame, |r| r.max(frame)));
        if h.frame_type == FrameType::VideoKey
            && feed.keyframes.back().is_none_or(|&(k, _)| k < frame)
        {
            feed.keyframes.push_back((frame, h.capture_ts));
            feed.keyframe_asked = false;
        }
        frame
    }

    /// A packet left the buffer un-ACKed.
    pub(super) fn bury(&mut self, seq: u64, h: &MediaHeader, frame: u64) {
        self.tombstones.insert(
            seq,
            Tombstone {
                feed_id: h.feed_id,
                frame,
                video: h.frame_type.is_video(),
                capture_ts: h.capture_ts,
            },
        );
    }

    /// A NACK asked for the extended seqs `start..end`: marks the chains of
    /// the video tombstones among them broken.
    pub(super) fn on_nacked(&mut self, start: u64, end: u64) {
        for t in self.tombstones.range(start..end).map(|(_, t)| t) {
            if !t.video {
                continue;
            }
            let feed = self.feeds.entry(t.feed_id).or_default();
            feed.broken.insert(t.frame, t.capture_ts);
            // The current chain is broken: no keyframe was sent after `g`.
            if !feed.keyframe_asked && feed.keyframes.back().is_none_or(|&(k, _)| k <= t.frame) {
                feed.keyframe_asked = true;
                // At most one entry per feed, even if nobody takes them.
                if !self.keyframe_needed.contains(&t.feed_id) {
                    self.keyframe_needed.push_back(t.feed_id);
                }
            }
        }
    }

    /// The extended seqs in `start..end` that left the buffer un-ACKed.
    pub(super) fn tombstoned(&self, start: u64, end: u64) -> impl Iterator<Item = u64> + '_ {
        self.tombstones.range(start..end).map(|(&s, _)| s)
    }

    /// Whether a held packet belongs to a broken chain (never for audio).
    pub(super) fn undecodable(&self, h: &MediaHeader, frame: u64) -> bool {
        if !h.frame_type.is_video() {
            return false;
        }
        let Some(feed) = self.feeds.get(&h.feed_id) else {
            return false;
        };
        let key = feed
            .keyframes
            .iter()
            .rev()
            .find(|&&(k, _)| k <= frame)
            .map_or(0, |&(k, _)| k);
        feed.broken.range(key..=frame).next().is_some()
    }

    /// Drops what is older than the budget plus [`MARGIN_US`].
    pub(super) fn prune(&mut self, now_us: u64, latency_us: u64) {
        let horizon = now_us.saturating_sub(latency_us.saturating_add(MARGIN_US));
        // Capture times rise with seq within a feed; a straggler goes later.
        while let Some(e) = self.tombstones.first_entry() {
            if e.get().capture_ts >= horizon {
                break;
            }
            e.remove();
        }
        for feed in self.feeds.values_mut() {
            // A break stays while frames of its chain can still be held:
            // until a later keyframe was captured before the horizon.
            let keys = &feed.keyframes;
            feed.broken.retain(|&g, &mut ts| {
                ts >= horizon || !keys.iter().any(|&(k, kts)| k > g && kts < horizon)
            });
            while feed.keyframes.get(1).is_some_and(|&(_, ts)| ts < horizon) {
                feed.keyframes.pop_front();
            }
        }
    }

    /// A feed whose chain broke: its encoder should make a keyframe.
    pub(super) fn take_keyframe_needed(&mut self) -> Option<u8> {
        self.keyframe_needed.pop_front()
    }

    #[cfg(test)]
    pub(super) fn tombstones(&self) -> usize {
        self.tombstones.len()
    }
}
