// SPDX-License-Identifier: MIT
//! Jitter buffer: releases complete frames per feed, in order, at their
//! release time.
//!
//! Frames are released per feed in `frame_seq` order, each at
//! `capture_ts + offset + latency` (see [`PlayoutClock`](super::PlayoutClock)).
//! The sender assigns `frame_seq` in capture order per feed, so this is
//! capture order. (A sender that mixes audio and video in one feed must
//! hand frames to the protocol in capture order, like a muxer interleaves
//! them. If it does not, a frame may wait for an earlier-numbered frame
//! with a later capture time.)
//!
//! Rules:
//!
//! - A frame is never released twice, and never after a later frame of the
//!   same feed. Releasing a frame gives up every earlier one still
//!   missing.
//! - A frame that completes after its release time is dropped
//!   ([`ReceiverEvent::Late`]).
//! - A frame still incomplete at its release time is dropped
//!   ([`ReceiverEvent::Lost`] with its frame type). Frame numbers of which
//!   nothing arrived are reported as lost when a later frame is released or
//!   dropped (frame type unknown).
//! - After a dropped video frame (or a drop of unknown type in a feed that
//!   carries video) the feed needs a keyframe:
//!   [`ReceiverEvent::KeyframeNeeded`] is emitted once and the flag stays
//!   set until a keyframe is released or the caller clears it. Sending the
//!   request (`FEEDBACK`) is SWIRL-19.
//! - Held frames are bounded per feed (`max_held_frames`) and in payload
//!   bytes over all feeds (`max_held_bytes`); a frame over either limit is
//!   dropped like an overflow. At most `max_feeds` feeds get state
//!   (SWIRL-454).

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use crate::frag::Frame;
use crate::media::FrameType;

use super::seq::{extend, first_ext};

/// Output of the receiver, in the order it happened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReceiverEvent {
    /// A complete frame at its release time.
    Frame(Frame),
    /// The frame completed after its release time and was dropped.
    Late {
        feed_id: u8,
        frame_seq: u32,
        frame_type: FrameType,
    },
    /// Frames that did not complete before their release time.
    /// `frame_type` is known when some fragment of the frame arrived (then
    /// `count` is 1); `None` for frame numbers of which nothing arrived.
    Lost {
        feed_id: u8,
        first_frame_seq: u32,
        count: u32,
        frame_type: Option<FrameType>,
    },
    /// The feed lost video and its decoder needs a keyframe.
    KeyframeNeeded { feed_id: u8 },
}

/// Counters since creation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PlayoutStats {
    pub released: u64,
    pub late: u64,
    /// Frames counted in `Lost` events.
    pub lost: u64,
    /// A complete frame that was already held.
    pub duplicates: u64,
    /// A complete frame for a number already released, lost or late.
    pub stale: u64,
    /// Frames dropped because `max_held_frames` or `max_held_bytes` was
    /// reached.
    pub overflow: u64,
    /// Frames (and incomplete-frame reports) dropped because their feed
    /// would be past `max_feeds`.
    pub feed_limit: u64,
    pub keyframe_requests: u64,
}

#[derive(Debug)]
struct Feed {
    /// Extended `frame_seq` of the next frame to release.
    cursor: u64,
    /// Something was released or reported; the cursor no longer moves
    /// back.
    started: bool,
    held: BTreeMap<u64, Frame>,
    /// Frames at or after the cursor already reported late or lost.
    done: BTreeSet<u64>,
    has_video: bool,
    keyframe_needed: bool,
}

/// See the module docs.
#[derive(Debug)]
pub struct Playout {
    max_held: usize,
    max_held_bytes: usize,
    max_feeds: usize,
    /// Payload bytes held over all feeds.
    held_bytes: usize,
    feeds: BTreeMap<u8, Feed>,
    events: VecDeque<ReceiverEvent>,
    stats: PlayoutStats,
}

impl Playout {
    pub fn new(max_held_frames: usize, max_held_bytes: usize, max_feeds: usize) -> Self {
        Self {
            max_held: max_held_frames.max(1),
            max_held_bytes,
            max_feeds: max_feeds.max(1),
            held_bytes: 0,
            feeds: BTreeMap::new(),
            events: VecDeque::new(),
            stats: PlayoutStats::default(),
        }
    }

    pub fn stats(&self) -> PlayoutStats {
        self.stats
    }

    /// Next output, oldest first.
    pub fn pop_event(&mut self) -> Option<ReceiverEvent> {
        self.events.pop_front()
    }

    pub fn keyframe_needed(&self, feed_id: u8) -> bool {
        self.feeds.get(&feed_id).is_some_and(|f| f.keyframe_needed)
    }

    /// Clears the keyframe flag (for example after the request was sent
    /// and a keyframe is on its way). The next video drop raises it again.
    pub fn clear_keyframe_needed(&mut self, feed_id: u8) {
        if let Some(f) = self.feeds.get_mut(&feed_id) {
            f.keyframe_needed = false;
        }
    }

    /// Complete frames held for release.
    pub fn held(&self) -> usize {
        self.feeds.values().map(|f| f.held.len()).sum()
    }

    /// Payload bytes of the complete frames held.
    pub fn held_bytes(&self) -> usize {
        self.held_bytes
    }

    /// Feeds seen (each keeps its state for the session).
    pub fn feeds(&self) -> usize {
        self.feeds.len()
    }

    /// Adds a complete frame whose release time is `release_at_us`.
    pub fn insert(&mut self, frame: Frame, release_at_us: u64, now_us: u64) {
        let max_held = self.max_held;
        let feed_id = frame.feed_id;
        let Some(feed) = feed_entry(&mut self.feeds, self.max_feeds, feed_id, frame.frame_seq)
        else {
            self.stats.feed_limit += 1;
            return;
        };
        let video = frame.frame_type.is_video();
        feed.has_video |= video;
        let ext = extend(frame.frame_seq, feed.cursor);
        if ext < feed.cursor {
            // Before the cursor. Before any output the cursor may move back
            // to a frame that is still in time (startup reordering).
            if feed.started || now_us > release_at_us || feed.cursor - ext > max_held as u64 {
                self.stats.stale += 1;
                return;
            }
            feed.cursor = ext;
        }
        if feed.held.contains_key(&ext) {
            self.stats.duplicates += 1;
            return;
        }
        if feed.done.contains(&ext) {
            self.stats.stale += 1;
            return;
        }
        if now_us > release_at_us {
            feed.done.insert(ext);
            feed.started = true;
            self.stats.late += 1;
            self.events.push_back(ReceiverEvent::Late {
                feed_id,
                frame_seq: frame.frame_seq,
                frame_type: frame.frame_type,
            });
            if video {
                need_keyframe(feed_id, feed, &mut self.events, &mut self.stats);
            }
            return;
        }
        if feed.held.len() >= max_held
            || self.held_bytes.saturating_add(frame.data.len()) > self.max_held_bytes
        {
            // Reported as lost (unknown type) when the cursor passes it.
            self.stats.overflow += 1;
            if video {
                need_keyframe(feed_id, feed, &mut self.events, &mut self.stats);
            }
            return;
        }
        self.held_bytes += frame.data.len();
        feed.held.insert(ext, frame);
    }

    /// Reports a frame that was still incomplete at its release time.
    pub fn lost_incomplete(&mut self, feed_id: u8, frame_seq: u32, frame_type: FrameType) {
        let Some(feed) = feed_entry(&mut self.feeds, self.max_feeds, feed_id, frame_seq) else {
            self.stats.feed_limit += 1;
            return;
        };
        let video = frame_type.is_video();
        feed.has_video |= video;
        let ext = extend(frame_seq, feed.cursor);
        if ext < feed.cursor || feed.held.contains_key(&ext) || !feed.done.insert(ext) {
            return;
        }
        feed.started = true;
        self.stats.lost += 1;
        self.events.push_back(ReceiverEvent::Lost {
            feed_id,
            first_frame_seq: frame_seq,
            count: 1,
            frame_type: Some(frame_type),
        });
        if video {
            need_keyframe(feed_id, feed, &mut self.events, &mut self.stats);
        }
    }

    /// Releases every frame that is due and moves past dropped ones.
    /// `release_at(capture_ts)` gives a frame's release time.
    pub fn poll(&mut self, now_us: u64, release_at: impl Fn(u64) -> Option<u64>) {
        for (&feed_id, feed) in self.feeds.iter_mut() {
            loop {
                let head = feed.held.first_key_value().map(|(&k, f)| (k, f.capture_ts));
                let done = feed.done.first().copied();
                if let Some(d) = done
                    && head.is_none_or(|(h, _)| d < h)
                {
                    // A dropped frame was due, so everything before it is
                    // too.
                    skip_to(feed_id, feed, d, &mut self.events, &mut self.stats);
                    feed.done.remove(&d);
                    feed.cursor = d + 1;
                    continue;
                }
                let Some((h, capture_ts)) = head else {
                    break;
                };
                if release_at(capture_ts).is_none_or(|t| now_us < t) {
                    break;
                }
                skip_to(feed_id, feed, h, &mut self.events, &mut self.stats);
                let Some(frame) = feed.held.remove(&h) else {
                    break;
                };
                self.held_bytes -= frame.data.len();
                feed.cursor = h + 1;
                feed.started = true;
                if frame.frame_type == FrameType::VideoKey {
                    feed.keyframe_needed = false;
                }
                self.stats.released += 1;
                self.events.push_back(ReceiverEvent::Frame(frame));
            }
        }
    }

    /// Drops every held frame whose release time is before `now_us`, as if
    /// it had been incomplete then (a lowered budget, SWIRL-375: those
    /// frames are skipped, not released in a burst). Returns the count.
    pub fn drop_due(&mut self, now_us: u64, release_at: impl Fn(u64) -> Option<u64>) -> u64 {
        let mut due = Vec::new();
        let held_bytes = &mut self.held_bytes;
        for (&feed_id, feed) in self.feeds.iter_mut() {
            feed.held.retain(|_, f| {
                let keep = release_at(f.capture_ts).is_some_and(|t| t >= now_us);
                if !keep {
                    *held_bytes -= f.data.len();
                    due.push((feed_id, f.frame_seq, f.frame_type));
                }
                keep
            });
        }
        for &(feed_id, frame_seq, frame_type) in &due {
            self.lost_incomplete(feed_id, frame_seq, frame_type);
        }
        due.len() as u64
    }

    /// When [`Self::poll`] next has work: `Some(0)` if it has work now.
    pub fn next_due(&self, release_at: impl Fn(u64) -> Option<u64>) -> Option<u64> {
        let mut next: Option<u64> = None;
        for feed in self.feeds.values() {
            let head = feed.held.first_key_value();
            let due = match (feed.done.first(), head) {
                (Some(d), h) if h.is_none_or(|(k, _)| d < k) => Some(0),
                (_, Some((_, f))) => release_at(f.capture_ts),
                _ => None,
            };
            if let Some(t) = due {
                next = Some(next.map_or(t, |n| n.min(t)));
            }
        }
        next
    }
}

/// The feed's state; `None` for a new feed past `max_feeds` (a peer must
/// not grow the session's state with every `feed_id`, SWIRL-454).
fn feed_entry(
    feeds: &mut BTreeMap<u8, Feed>,
    max_feeds: usize,
    feed_id: u8,
    frame_seq: u32,
) -> Option<&mut Feed> {
    if !feeds.contains_key(&feed_id) && feeds.len() >= max_feeds {
        return None;
    }
    Some(feeds.entry(feed_id).or_insert_with(|| Feed {
        cursor: first_ext(frame_seq),
        started: false,
        held: BTreeMap::new(),
        done: BTreeSet::new(),
        has_video: false,
        keyframe_needed: false,
    }))
}

/// Reports the frames between the cursor and `to` (exclusive) as lost.
fn skip_to(
    feed_id: u8,
    feed: &mut Feed,
    to: u64,
    events: &mut VecDeque<ReceiverEvent>,
    stats: &mut PlayoutStats,
) {
    if to <= feed.cursor {
        return;
    }
    let count = to - feed.cursor;
    stats.lost += count;
    events.push_back(ReceiverEvent::Lost {
        feed_id,
        first_frame_seq: feed.cursor as u32,
        count: count.min(u64::from(u32::MAX)) as u32,
        frame_type: None,
    });
    feed.started = true;
    feed.cursor = to;
    if feed.has_video {
        need_keyframe(feed_id, feed, events, stats);
    }
}

fn need_keyframe(
    feed_id: u8,
    feed: &mut Feed,
    events: &mut VecDeque<ReceiverEvent>,
    stats: &mut PlayoutStats,
) {
    if !feed.keyframe_needed {
        feed.keyframe_needed = true;
        stats.keyframe_requests += 1;
        events.push_back(ReceiverEvent::KeyframeNeeded { feed_id });
    }
}

#[cfg(test)]
mod tests;
