//! The picture of a phone's feed 0 for the session samples (SWIRL-485,
//! architecture §17.3): frames shown, video frames lost, and the longest
//! time without a new picture. Sans-IO: the session task feeds it its
//! released video frames, its video losses and its video gaps.
//!
//! - **Shown**: a released key or delta frame the outputs show. After a
//!   video gap (the session's `video_gap`, which makes the outputs skip
//!   deltas) nothing is shown until the next keyframe, as in the outputs.
//!   Audio never counts.
//! - **Lost**, counted when it happens: a typed video loss (a key or delta
//!   frame lost or late) counts one. An untyped loss judged video at the
//!   next video frame counts the frames missing from the capture-time gap
//!   (gap / frame interval − 1, at least one, one when the interval is not
//!   known yet), less the typed ones already counted in it, and at most the
//!   frame numbers the untyped losses had. One judged not video counts
//!   nothing.
//! - **Freeze**: the longest gap between two shown frames that ended in the
//!   window, or the gap still running at the sample: a freeze keeps growing
//!   across windows until a picture comes.

use std::time::{Duration, Instant};

/// See the module docs.
#[derive(Debug, Default)]
pub struct VideoMeter {
    shown: u64,
    lost: u64,
    /// Since the last released video frame: typed video losses (already
    /// in `lost`) and frame numbers lost untyped.
    typed: u64,
    untyped: u64,
    /// The outputs skip deltas until the next keyframe.
    gap: bool,
    last_capture_us: Option<u64>,
    last_shown: Option<Instant>,
    /// Longest gap between shown frames that ended in this window.
    window_gap: Duration,
}

impl VideoMeter {
    /// A key or delta frame of feed 0 was lost or came late.
    pub fn typed_loss(&mut self) {
        self.lost += 1;
        self.typed += 1;
    }

    /// `count` frame numbers of feed 0 were lost without a type (audio or
    /// video, decided at the next video frame).
    pub fn untyped_loss(&mut self, count: u32) {
        self.untyped += u64::from(count);
    }

    /// Feed 0 had a video gap: the outputs skip deltas until a keyframe.
    pub fn video_gap(&mut self) {
        self.gap = true;
    }

    /// A released key or delta frame of feed 0 at `now`, after the
    /// session judged it (and called [`Self::video_gap`] if it found one).
    /// `untyped_video`: an untyped loss before it was judged video;
    /// `interval_us`: the feed's video frame interval, when known.
    pub fn frame(
        &mut self,
        now: Instant,
        capture_us: u64,
        key: bool,
        untyped_video: bool,
        interval_us: Option<u64>,
    ) {
        let (typed, untyped) = (
            std::mem::take(&mut self.typed),
            std::mem::take(&mut self.untyped),
        );
        if untyped_video {
            let gap = self
                .last_capture_us
                .and_then(|l| capture_us.checked_sub(l))
                .zip(interval_us.filter(|&i| i > 0))
                .map_or(1, |(d, i)| ((d + i / 2) / i).saturating_sub(1));
            self.lost += gap.max(1).saturating_sub(typed).min(untyped.max(1));
        }
        self.last_capture_us = Some(capture_us);
        self.gap &= !key;
        if !self.gap {
            self.shown += 1;
            if let Some(prev) = self.last_shown {
                self.window_gap = self.window_gap.max(now.saturating_duration_since(prev));
            }
            self.last_shown = Some(now);
        }
    }

    /// Totals since the start: frames shown, video frames lost.
    pub fn totals(&self) -> (u64, u64) {
        (self.shown, self.lost)
    }

    /// The longest time without a new picture in the window up to `now`;
    /// `None` before the first picture.
    pub fn freeze(&self, now: Instant) -> Option<Duration> {
        self.last_shown
            .map(|t| self.window_gap.max(now.saturating_duration_since(t)))
    }

    /// A sample closed the window.
    pub fn new_window(&mut self) {
        self.window_gap = Duration::ZERO;
    }
}

#[cfg(test)]
mod tests;
