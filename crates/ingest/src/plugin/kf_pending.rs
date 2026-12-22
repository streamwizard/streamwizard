//! Dedupe of plugin keyframe requests per feed (pure, time is a
//! parameter; architecture §5.3).
//!
//! A plugin repeats `KEYFRAME_REQUEST` every second until a keyframe
//! arrives, but a keyframe takes the phone's latency budget plus the
//! plugin's to come back, often more than a second. Without a dedupe every
//! repeat would become another `FEEDBACK`, and the phone would send a
//! keyframe (a bitrate spike) per repeat.
//!
//! - A request that goes to the phone makes the feed **pending**.
//! - While pending, further plugin requests for the feed are deduped.
//! - The next keyframe the feed **releases** to plugins (playout side)
//!   starts the end of pending: requests stay deduped for `hold` after the
//!   release, the time that keyframe needs to reach the requesting plugin
//!   (its latency budget plus RTT). A request sent before the plugin could
//!   have the keyframe crossed it; one after that means the plugin lost it
//!   again, and goes through.
//! - Pending without a release ends after `timeout` (the feed's phone
//!   session's latency budget + 1 s, given per request), so it can never
//!   stick.
//!
//! Plugin joins and SRT callers do not pass through here.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use super::registry::FeedHandle;

#[derive(Debug, Clone, Copy)]
enum State {
    /// Asked the phone; no keyframe released since. Ends at this deadline.
    Asked { until: Instant },
    /// A keyframe was released at this instant after the request.
    Released { at: Instant },
}

#[derive(Debug, Default)]
pub(crate) struct KeyframePending {
    feeds: HashMap<FeedHandle, State>,
}

impl KeyframePending {
    /// A plugin asks for a keyframe on `feed`. `true`: ask the phone (the
    /// feed is pending from now, at most `timeout`); `false`: deduped.
    /// `hold` is how long a released keyframe needs to reach this plugin.
    pub(crate) fn request(
        &mut self,
        feed: FeedHandle,
        now: Instant,
        hold: Duration,
        timeout: Duration,
    ) -> bool {
        let deduped = match self.feeds.get(&feed) {
            Some(State::Asked { until }) => now < *until,
            Some(State::Released { at }) => now < *at + hold,
            None => false,
        };
        if !deduped {
            self.feeds.insert(
                feed,
                State::Asked {
                    until: now + timeout,
                },
            );
        }
        !deduped
    }

    /// `feed` released a keyframe to plugins.
    pub(crate) fn released(&mut self, feed: FeedHandle, now: Instant) {
        if let Some(s) = self.feeds.get_mut(&feed) {
            *s = State::Released { at: now };
        }
    }

    /// The feed's budget grew by `by`: a pending request waits that much
    /// longer, its keyframe now takes that much longer to arrive.
    pub(crate) fn extend(&mut self, feed: FeedHandle, by: Duration) {
        if let Some(State::Asked { until }) = self.feeds.get_mut(&feed) {
            *until += by;
        }
    }

    /// The feed's session ended.
    pub(crate) fn remove(&mut self, feed: FeedHandle) {
        self.feeds.remove(&feed);
    }

    #[cfg(test)]
    fn is_tracked(&self, feed: FeedHandle) -> bool {
        self.feeds.contains_key(&feed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: Duration = Duration::from_millis(1);
    /// Phone budget 2 s + 1 s.
    const T: Duration = Duration::from_secs(3);

    #[test]
    fn pending_until_release_plus_hold() {
        let t0 = Instant::now();
        let hold = 350 * MS;
        let mut p = KeyframePending::default();
        assert!(p.request(1, t0, hold, T), "the first request goes through");
        assert!(
            !p.request(1, t0 + 1000 * MS, hold, T),
            "repeat while pending"
        );
        // Released at 2.1 s: a repeat that crossed it in flight is deduped.
        p.released(1, t0 + 2100 * MS);
        assert!(!p.request(1, t0 + 2400 * MS, hold, T));
        // After the hold the plugin must have lost it: a new request.
        assert!(p.request(1, t0 + 2450 * MS, hold, T));
        assert!(!p.request(1, t0 + 3000 * MS, hold, T), "pending again");
        // Other feeds are independent.
        assert!(p.request(2, t0 + 3000 * MS, hold, T));
    }

    #[test]
    fn pending_times_out_without_a_keyframe() {
        let t0 = Instant::now();
        let hold = 350 * MS;
        let mut p = KeyframePending::default();
        assert!(p.request(1, t0, hold, T));
        assert!(!p.request(1, t0 + 2999 * MS, hold, T));
        assert!(p.request(1, t0 + 3000 * MS, hold, T), "never sticks");
        assert!(!p.request(1, t0 + 4000 * MS, hold, T));
    }

    #[test]
    fn the_timeout_is_per_request() {
        let t0 = Instant::now();
        let hold = 350 * MS;
        let mut p = KeyframePending::default();
        // Feed 1's session has a 5 s budget, feed 2's 800 ms.
        assert!(p.request(1, t0, hold, 6000 * MS));
        assert!(p.request(2, t0, hold, 1800 * MS));
        assert!(!p.request(1, t0 + 5999 * MS, hold, 6000 * MS));
        assert!(p.request(2, t0 + 1800 * MS, hold, 1800 * MS));
        assert!(p.request(1, t0 + 6000 * MS, hold, 6000 * MS));
    }

    #[test]
    fn keyframes_without_a_request_change_nothing() {
        let t0 = Instant::now();
        let mut p = KeyframePending::default();
        p.released(1, t0);
        assert!(!p.is_tracked(1));
        assert!(p.request(1, t0 + 10 * MS, 350 * MS, T));
        // A second release while held extends the hold (that keyframe is
        // on its way too).
        p.released(1, t0 + 500 * MS);
        p.released(1, t0 + 800 * MS);
        assert!(!p.request(1, t0 + 1100 * MS, 350 * MS, T));
        assert!(p.request(1, t0 + 1150 * MS, 350 * MS, T));
        p.remove(1);
        assert!(!p.is_tracked(1));
    }
}
