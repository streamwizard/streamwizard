//! Was a lost frame of unknown type video? (architecture §5.3, SWIRL-97)
//!
//! The receiver reports frame numbers of which nothing arrived as lost
//! without a type (`ReceiverEvent::Lost` with `frame_type: None`). In a
//! feed that carries audio and video, treating every such loss as video
//! would skip video until the next keyframe for every lost audio frame.
//! Instead the decision waits for the next released video frame:
//! `frame_seq` follows capture order, so a lost video frame lies between
//! the last released video frame and the next one, and shows as a longer
//! video interval.
//!
//! - **Untyped loss** ([`VideoContinuity::unknown_loss`]): marked pending,
//!   nothing skipped yet.
//! - **Next video frame** ([`VideoContinuity::on_video`]): if its capture
//!   time is at most 1.5 video frame intervals after the last video
//!   frame's, no video frame was lost ([`VideoVerdict::NotVideo`]). Otherwise,
//!   or while the interval is unknown (fewer than [`MIN_INTERVALS`]
//!   intervals measured, e.g. at stream start), it counts as a video loss
//!   ([`VideoVerdict::Video`]), as before.
//! - **Interval**: the median of the last [`INTERVALS`] intervals between
//!   consecutive released video frames; intervals across a loss are not
//!   measured.
//! - **Typed video loss** ([`VideoContinuity::video_loss`]): the caller
//!   handles it right away; it is remembered until the next keyframe, so
//!   a later [`VideoVerdict::NotVideo`] does not cancel that keyframe need.

use std::collections::VecDeque;

/// Intervals the median is taken over.
pub const INTERVALS: usize = 15;
/// Intervals needed before an untyped loss can be judged not video.
pub const MIN_INTERVALS: usize = 3;

/// The decision for a released video frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoVerdict {
    /// No untyped loss pending.
    Clean,
    /// The pending untyped loss was not video: no skip, no keyframe.
    NotVideo,
    /// The pending untyped loss may have been video: skip deltas until the
    /// next keyframe and ask for one.
    Video,
}

/// Video continuity of one feed. See the module docs.
#[derive(Debug, Default)]
pub struct VideoContinuity {
    /// Capture time of the last released video frame.
    last_us: Option<u64>,
    intervals: VecDeque<u64>,
    /// An untyped loss since the last released video frame.
    pending: bool,
    /// A typed video loss since the last released video frame.
    lost_since_last: bool,
    /// A video loss (typed or judged) since the last keyframe.
    lost_since_keyframe: bool,
}

impl VideoContinuity {
    pub fn new() -> Self {
        Self::default()
    }

    /// Frames of unknown type were lost.
    pub fn unknown_loss(&mut self) {
        self.pending = true;
    }

    /// A video frame (or video config) was lost or late; the caller
    /// handles it right away.
    pub fn video_loss(&mut self) {
        self.lost_since_last = true;
        self.lost_since_keyframe = true;
    }

    /// An untyped loss waits for the next video frame.
    pub fn pending(&self) -> bool {
        self.pending
    }

    /// A video loss since the last keyframe: the feed really needs one.
    pub fn needs_keyframe(&self) -> bool {
        self.lost_since_keyframe
    }

    /// The median video frame interval, once enough are measured.
    pub fn interval_us(&self) -> Option<u64> {
        if self.intervals.len() < MIN_INTERVALS {
            return None;
        }
        let mut v: Vec<u64> = self.intervals.iter().copied().collect();
        v.sort_unstable();
        Some(v[v.len() / 2])
    }

    /// Call for each released video frame (key or delta), before it goes
    /// to the outputs.
    pub fn on_video(&mut self, capture_us: u64, keyframe: bool) -> VideoVerdict {
        let delta = self.last_us.and_then(|l| capture_us.checked_sub(l));
        let verdict = if !self.pending {
            VideoVerdict::Clean
        } else {
            // delta <= 1.5 x interval, in integers.
            let continuous = delta
                .zip(self.interval_us())
                .is_some_and(|(d, i)| 2 * u128::from(d) <= 3 * u128::from(i));
            if continuous {
                VideoVerdict::NotVideo
            } else {
                VideoVerdict::Video
            }
        };
        let measured = !self.lost_since_last && verdict != VideoVerdict::Video;
        if let Some(d) = delta.filter(|&d| d > 0 && measured) {
            if self.intervals.len() == INTERVALS {
                self.intervals.pop_front();
            }
            self.intervals.push_back(d);
        }
        if verdict == VideoVerdict::Video {
            self.lost_since_keyframe = true;
        }
        if keyframe {
            self.lost_since_keyframe = false;
        }
        self.last_us = Some(capture_us);
        self.pending = false;
        self.lost_since_last = false;
        verdict
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 30 fps capture times as the phone stamps them (rounded µs).
    fn t(i: u64) -> u64 {
        5_000_000 + (i * 1_000_000 + 15) / 30
    }

    fn warm(c: &mut VideoContinuity, frames: u64) {
        for i in 0..frames {
            assert_eq!(c.on_video(t(i), i == 0), VideoVerdict::Clean);
        }
    }

    #[test]
    fn audio_only_loss_is_not_video() {
        let mut c = VideoContinuity::new();
        warm(&mut c, 10);
        assert_eq!(c.interval_us(), Some(33_333));
        // An audio frame between video frames 9 and 10 was lost.
        c.unknown_loss();
        assert!(c.pending());
        assert_eq!(c.on_video(t(10), false), VideoVerdict::NotVideo);
        assert!(!c.pending() && !c.needs_keyframe());
        // Several in a row, each between two video frames.
        for i in 11..20 {
            c.unknown_loss();
            assert_eq!(c.on_video(t(i), false), VideoVerdict::NotVideo);
        }
        // Capture jitter up to 1.5 intervals is still continuous.
        c.unknown_loss();
        assert_eq!(c.on_video(t(20) + 16_000, false), VideoVerdict::NotVideo);
    }

    #[test]
    fn missing_video_frame_is_video() {
        let mut c = VideoContinuity::new();
        warm(&mut c, 10);
        // Video frame 10 (and maybe audio) lost: the interval doubles.
        c.unknown_loss();
        assert_eq!(c.on_video(t(11), false), VideoVerdict::Video);
        assert!(c.needs_keyframe());
        // An audio-only loss later in the GOP does not cancel the need.
        c.unknown_loss();
        assert_eq!(c.on_video(t(12), false), VideoVerdict::NotVideo);
        assert!(c.needs_keyframe());
        // The doubled interval was not measured.
        assert_eq!(c.interval_us(), Some(33_333));
        // A keyframe ends the need.
        assert_eq!(c.on_video(t(13), true), VideoVerdict::Clean);
        assert!(!c.needs_keyframe());
    }

    #[test]
    fn unknown_interval_is_conservative() {
        // Loss before any video, or with too few intervals: video.
        let mut c = VideoContinuity::new();
        c.unknown_loss();
        assert_eq!(c.on_video(t(0), true), VideoVerdict::Video);
        let mut c = VideoContinuity::new();
        warm(&mut c, MIN_INTERVALS as u64); // MIN_INTERVALS - 1 intervals
        assert_eq!(c.interval_us(), None);
        c.unknown_loss();
        assert_eq!(
            c.on_video(t(MIN_INTERVALS as u64), false),
            VideoVerdict::Video
        );
    }

    #[test]
    fn typed_loss_is_remembered_and_not_measured() {
        let mut c = VideoContinuity::new();
        warm(&mut c, 10);
        c.video_loss();
        assert!(c.needs_keyframe());
        // The interval across the typed loss is not measured, and an
        // untyped loss in the same window is judged by the interval.
        c.unknown_loss();
        assert_eq!(c.on_video(t(12), false), VideoVerdict::Video);
        assert_eq!(c.interval_us(), Some(33_333));
        // Backwards or equal timestamps don't break anything.
        assert_eq!(c.on_video(t(12), false), VideoVerdict::Clean);
        assert_eq!(c.on_video(t(11), true), VideoVerdict::Clean);
        assert!(!c.needs_keyframe());
    }

    #[test]
    fn median_ignores_outliers() {
        let mut c = VideoContinuity::new();
        let mut ts = 0;
        for (i, d) in [33_333, 33_334, 120_000, 33_333, 33_333, 1_000]
            .iter()
            .enumerate()
        {
            ts += d;
            c.on_video(ts, i == 0);
        }
        assert_eq!(c.interval_us(), Some(33_333));
        // The window keeps the last INTERVALS.
        for _ in 0..INTERVALS {
            ts += 66_667;
            c.on_video(ts, false);
        }
        assert_eq!(c.interval_us(), Some(66_667));
    }
}
