//! When a phone session asks its phone for a keyframe (SWIRL-144,
//! architecture §5.3). Pure: every time comes in as a parameter, nothing
//! reads a clock, so the rules are tested with simulated time.
//!
//! A *wish* for a keyframe comes from loss repair (the receiver's
//! `KeyframeNeeded`, a plugin's `KEYFRAME_REQUEST`, the SRT output's video
//! outage and filler cases, an output hand-over) or from a *join* (a new SRT
//! caller, a new plugin subscriber). The session holds the wishes (its
//! pending flags); this module decides when a pending wish becomes a
//! `FEEDBACK` keyframe request:
//!
//! - **Interval estimate.** The session's regular keyframe interval is
//!   measured on the release times of feed 0's keyframes (the main video;
//!   `FEEDBACK` has no feed id, so the request and its limit are per
//!   session). A gap counts only when nothing could have shortened or
//!   stretched it: it does not end at a keyframe we asked for (one
//!   released within the expected window after a request, [`Lag`]), no
//!   feed-0 video was lost or late in it, video never paused for
//!   [`VIDEO_PAUSE`] in it, and it is [`MIN_GAP`]..=[`MAX_INTERVAL`]. A
//!   gap that starts at a requested keyframe counts (with an encoder that
//!   restarts its GOP there it is the interval; with one that does not, it
//!   is shorter and the maximum below ignores it). The estimate is the
//!   largest of the last [`GAPS`] gaps that count, so an extra keyframe
//!   (the phone's own, or one we caused) does not shrink it. Unknown until
//!   one gap counted.
//! - **One request per interval.** At most one request per
//!   `max(estimate, min_interval)` per session, all sources together;
//!   `min_interval` (`keyframe_request_interval`, 1 s) is also the limit
//!   while the estimate is unknown.
//! - **In flight.** After a request, wishes wait until its keyframe could
//!   have been released (the end of its expected window): that keyframe
//!   serves them. Any released keyframe ends the wait.
//! - **Regular keyframe due.** No request when the next regular keyframe
//!   (last keyframe + estimate) is released before the requested one could
//!   be (now + the session's budget + the RTT, [`Lag::shows_after`]): the wish is
//!   held. Once the regular keyframe is overdue by [`overdue_grace`] (it
//!   did not come: lost too, or the encoder changed) the prediction is void
//!   and the held wish goes out. Only for wishes on feed 0 (a wish for
//!   another feed is not served by feed 0's schedule). A held wish is not
//!   dropped here: the session drops it when a keyframe is released.
//! - **Join budget.** A join costs a token of its output key's bucket
//!   (`join_burst`, refilled one per `join_refill`); a join over budget
//!   raises no wish: that caller or subscriber starts at the next regular
//!   keyframe. Repair never costs a token (it still obeys the rules above).
//!
//! A held wish is due again at the instant [`KeyframePolicy::due`] gives
//! (the session's timer): never earlier than the rules allow, so a session
//! never spins on a held wish.

use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

/// Longest keyframe interval a measured gap may show; longer gaps (an
/// outage without loss, a paused encoder) are not measured.
pub const MAX_INTERVAL: Duration = Duration::from_secs(10);
/// Shorter gaps (two keyframes back to back) are not measured.
pub const MIN_GAP: Duration = Duration::from_millis(100);
/// Gaps that count, kept for the estimate (their maximum).
pub const GAPS: usize = 4;
/// Feed-0 video that pauses this long between two released frames makes
/// the gap around it unmeasured.
pub const VIDEO_PAUSE: Duration = Duration::from_millis(500);
/// A requested keyframe is expected from `sent + budget - ATTRIBUTION_EARLY`
/// (frames already in the encoder when the request came) to
/// `sent + budget + RTT + ATTRIBUTION_SLACK` (encoder delay, a frame
/// interval, release jitter): it is released a budget after its capture,
/// which is after the request reached the phone.
pub const ATTRIBUTION_EARLY: Duration = Duration::from_millis(150);
pub const ATTRIBUTION_SLACK: Duration = Duration::from_millis(300);

/// From a request to the release of the keyframe it asks for: the
/// session's latency budget plus the RTT.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Lag {
    pub budget: Duration,
    pub rtt: Duration,
}

impl Lag {
    /// When a keyframe requested now is released, at the earliest.
    pub fn shows_after(&self) -> Duration {
        self.budget + self.rtt
    }

    /// Where a keyframe requested at `sent` is expected.
    fn window(&self, sent: Instant) -> (Instant, Instant) {
        (
            sent + self.budget.saturating_sub(ATTRIBUTION_EARLY),
            sent + self.budget + self.rtt + ATTRIBUTION_SLACK,
        )
    }
}
/// Output keys whose join buckets are tracked; more prune the full ones.
const MAX_JOIN_KEYS: usize = 64;

/// How late a predicted regular keyframe may be before the prediction is
/// void: an eighth of the interval, 100..=500 ms (a frame or two of
/// encoder jitter at 30 fps is well inside).
pub fn overdue_grace(interval: Duration) -> Duration {
    (interval / 8).clamp(Duration::from_millis(100), Duration::from_millis(500))
}

/// Settings ([`crate::config::ServerConfig`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PolicyConfig {
    /// Floor of the request interval, and the interval while the regular
    /// one is unknown (`keyframe_request_interval`).
    pub min_interval: Duration,
    /// Joins per output key in a burst (0: joins never ask).
    pub join_burst: u32,
    /// One more join per this long, per output key (0: no join limit).
    pub join_refill: Duration,
}

impl Default for PolicyConfig {
    fn default() -> Self {
        Self {
            min_interval: Duration::from_secs(1),
            join_burst: 3,
            join_refill: Duration::from_secs(20),
        }
    }
}

/// Counters of one session.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct PolicyStats {
    /// Wishes held because the regular keyframe was due, which a released
    /// keyframe then served without a request.
    pub skipped: u64,
    /// Joins within their key's budget (they raised a wish).
    pub joins: u64,
    /// Joins over their key's budget (no wish).
    pub joins_over_budget: u64,
}

#[derive(Debug, Clone, Copy)]
struct Bucket {
    tokens: u32,
    /// Refills count from here.
    since: Instant,
}

impl Bucket {
    /// Tokens at `now`, with `since` moved to the last refill.
    fn refill(&mut self, now: Instant, burst: u32, every: Duration) {
        if self.tokens >= burst {
            self.tokens = burst;
            self.since = now;
            return;
        }
        let elapsed = now.saturating_duration_since(self.since);
        let n = (elapsed.as_nanos() / every.as_nanos().max(1)).min(u128::from(burst)) as u32;
        self.tokens = (self.tokens + n).min(burst);
        self.since = if self.tokens >= burst {
            now
        } else {
            self.since + every * n
        };
    }
}

/// See the module docs.
pub struct KeyframePolicy {
    cfg: PolicyConfig,
    /// Release time of the last feed-0 keyframe.
    last_key: Option<Instant>,
    last_video: Option<Instant>,
    /// No loss or pause since `last_key`.
    clean: bool,
    gaps: VecDeque<Duration>,
    last_request: Option<Instant>,
    /// Where the last request's keyframe is expected.
    expect: Option<(Instant, Instant)>,
    /// A request went out and no keyframe came since: wishes wait until
    /// this instant.
    in_flight: Option<Instant>,
    /// The last poll held a wish because the regular keyframe was due.
    held: bool,
    /// Join buckets per output key (a secret: never logged, see `Debug`).
    joins: HashMap<String, Bucket>,
    stats: PolicyStats,
}

impl std::fmt::Debug for KeyframePolicy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("KeyframePolicy")
            .field("estimate", &self.estimate())
            .field("last_request", &self.last_request)
            .field("join_keys", &self.joins.len())
            .field("stats", &self.stats)
            .finish_non_exhaustive()
    }
}

impl KeyframePolicy {
    pub fn new(cfg: PolicyConfig) -> Self {
        Self {
            cfg,
            last_key: None,
            last_video: None,
            clean: false,
            gaps: VecDeque::with_capacity(GAPS),
            last_request: None,
            expect: None,
            in_flight: None,
            held: false,
            joins: HashMap::new(),
            stats: PolicyStats::default(),
        }
    }

    pub fn stats(&self) -> PolicyStats {
        self.stats
    }

    /// The measured regular keyframe interval, if known.
    pub fn estimate(&self) -> Option<Duration> {
        self.gaps.iter().max().copied()
    }

    /// The request interval: the estimate, at least `min_interval`.
    pub fn interval(&self) -> Duration {
        self.estimate()
            .map_or(self.cfg.min_interval, |e| e.max(self.cfg.min_interval))
    }

    /// A feed-0 video frame (`key`: a keyframe) was released at `now`.
    pub fn video_frame(&mut self, now: Instant, key: bool) {
        if self
            .last_video
            .is_some_and(|t| now.saturating_duration_since(t) > VIDEO_PAUSE)
        {
            self.clean = false;
        }
        self.last_video = Some(now);
        if key {
            self.keyframe(now);
        }
    }

    fn keyframe(&mut self, now: Instant) {
        let requested = self
            .expect
            .is_some_and(|(from, to)| from <= now && now <= to);
        if let Some(last) = self.last_key
            && self.clean
            && !requested
        {
            let gap = now.saturating_duration_since(last);
            if (MIN_GAP..=MAX_INTERVAL).contains(&gap) {
                if self.gaps.len() == GAPS {
                    self.gaps.pop_front();
                }
                self.gaps.push_back(gap);
            }
        }
        self.last_key = Some(now);
        self.clean = true;
        self.in_flight = None;
        if self.held {
            self.held = false;
            self.stats.skipped += 1;
        }
    }

    /// A feed-0 video frame was lost or late: the gap it is in may miss a
    /// keyframe, so it is not measured.
    pub fn video_loss(&mut self) {
        self.clean = false;
    }

    /// A join on `key` at `now`: whether it may raise a wish (it costs one
    /// of the key's tokens).
    pub fn join(&mut self, key: &str, now: Instant) -> bool {
        let PolicyConfig {
            join_burst: burst,
            join_refill: every,
            ..
        } = self.cfg;
        if every.is_zero() {
            self.stats.joins += 1;
            return true;
        }
        if !self.joins.contains_key(key) && self.joins.len() >= MAX_JOIN_KEYS {
            // A full bucket is the same as none.
            self.joins.retain(|_, b| {
                b.refill(now, burst, every);
                b.tokens < burst
            });
        }
        let b = self.joins.entry(key.to_owned()).or_insert(Bucket {
            tokens: burst,
            since: now,
        });
        b.refill(now, burst, every);
        if b.tokens == 0 {
            self.stats.joins_over_budget += 1;
            return false;
        }
        b.tokens -= 1;
        self.stats.joins += 1;
        true
    }

    /// The predicted next regular keyframe and when it is overdue.
    fn regular(&self) -> Option<(Instant, Instant)> {
        let est = self.estimate()?;
        let at = self.last_key? + est;
        Some((at, at + overdue_grace(est)))
    }

    /// The earliest instant from `now` on at which a pending wish may go
    /// out, and whether the regular keyframe holds it. `main_only`: every
    /// pending wish is for feed 0.
    fn plan(&self, now: Instant, lag: Lag, main_only: bool) -> (Instant, bool) {
        let mut t = now;
        if let Some(r) = self.last_request {
            t = t.max(r + self.interval());
        }
        if let Some(until) = self.in_flight {
            t = t.max(until);
        }
        if main_only
            && let Some((at, overdue)) = self.regular()
            && t + lag.shows_after() >= at
            && t < overdue
        {
            return (overdue, true);
        }
        (t, false)
    }

    /// When a pending wish may go out ([`Self::poll`] sends it then): the
    /// session's timer. At most `now` when it may go out now.
    pub fn due(&self, now: Instant, lag: Lag, main_only: bool) -> Instant {
        self.plan(now, lag, main_only).0
    }

    /// Called at every step: `wanted`, a wish is pending (`main_only`: all
    /// for feed 0). Returns whether a request goes out now; then the
    /// session clears the wishes it served and sends it.
    pub fn poll(&mut self, now: Instant, wanted: bool, main_only: bool, lag: Lag) -> bool {
        if !wanted {
            self.held = false;
            return false;
        }
        let (due, held) = self.plan(now, lag, main_only);
        if due > now {
            self.held = held;
            return false;
        }
        self.held = false;
        self.last_request = Some(now);
        let window = lag.window(now);
        self.expect = Some(window);
        self.in_flight = Some(window.1);
        true
    }
}

#[cfg(test)]
mod tests;
