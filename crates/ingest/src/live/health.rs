//! The session's outage state (SWIRL-40, [`crate::outage`]): fed by the
//! arrival of the phone's feed-0 video, polled on the session timer.

use super::*;
use crate::outage::Transition;

impl Live {
    /// An authentic `DATA` packet arrived: a video packet of feed 0 is
    /// video for the outage machine (at arrival, not at release, so a
    /// dead phone shows Down ≤ `down_after` + one tick after its last
    /// packet).
    pub(super) fn outage_on_data(&mut self, h: &protocol::MediaHeader, now: Instant) {
        let video = h.feed_id == 0
            && matches!(
                h.frame_type,
                protocol::FrameType::VideoKey | protocol::FrameType::VideoDelta
            );
        if video {
            self.outage_advance(now, true);
        }
    }

    /// On the session timer.
    pub(super) fn outage_advance(&mut self, now: Instant, video: bool) {
        // The drain after the phone's stop (SWIRL-137) is no outage.
        if self.drain_until.is_some() {
            return;
        }
        for t in self.outage.advance(now, video) {
            self.on_health(t);
        }
    }

    fn on_health(&mut self, t: Transition) {
        info!(
            session = %self.id,
            from = t.from.as_str(),
            to = t.to.as_str(),
            lasted_ms = t.lasted.as_millis() as u64,
            "feed state"
        );
        if let Some(feed) = self.plugin.as_ref() {
            feed.set_health(t.to);
        }
        self.sample_at_once();
        if let Some(hook) = &self.config.outage_hook {
            (hook.0)(self.id.get(), t);
        }
    }

    /// A re-check's thresholds (SWIRL-40): the state stays.
    pub(super) fn apply_outage_thresholds(&mut self, th: crate::outage::OutageThresholds) {
        if th != self.outage.thresholds() {
            info!(
                session = %self.id,
                degraded_ms = th.degraded_after.as_millis() as u64,
                down_ms = th.down_after.as_millis() as u64,
                back_ms = th.back_after.as_millis() as u64,
                "outage thresholds changed"
            );
            self.outage.set_thresholds(th);
        }
    }

    /// `feed_state` of the stats: `-` before the first video.
    pub(super) fn feed_state(&self) -> &'static str {
        self.outage.health().map_or("-", |h| h.as_str())
    }
}
