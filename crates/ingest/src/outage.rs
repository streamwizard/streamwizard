//! Outage state of one phone feed on the ingest (SWIRL-40, architecture
//! §6 "On the ingest"). Sans-IO: the session task feeds it the arrival
//! of the phone's video and polls it on its timer.
//!
//! - It starts [`FeedHealth::Live`] at the first video frame; before that
//!   it has no state and reports nothing.
//! - Live: no video for `degraded_after` → Degraded.
//! - Degraded: video → Live (a short dropout). No video for `down_after`
//!   since the last video → Down.
//! - Down: video → Recovering (with `back_after` 0: Live at once).
//! - Recovering: `back_after` of video without a gap of `degraded_after`
//!   → Live; such a gap → Down (not Degraded), so a flapping link gives
//!   the auto switcher one Down … Live pair.
//!
//! [`FeedOutage::advance`] runs the timers before a video frame, so the
//! machine is up to date when video arrives.

use std::time::{Duration, Instant};

/// A feed's health as the outputs see it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FeedHealth {
    Live,
    Degraded,
    Down,
    Recovering,
}

impl FeedHealth {
    pub fn as_str(self) -> &'static str {
        match self {
            FeedHealth::Live => "live",
            FeedHealth::Degraded => "degraded",
            FeedHealth::Down => "down",
            FeedHealth::Recovering => "recovering",
        }
    }
}

/// When the machine moves (per streamer from the session lookup, else
/// [`OutageThresholds::default`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OutageThresholds {
    pub degraded_after: Duration,
    pub down_after: Duration,
    pub back_after: Duration,
}

impl Default for OutageThresholds {
    fn default() -> Self {
        OutageThresholds {
            degraded_after: Duration::from_millis(500),
            down_after: Duration::from_millis(3000),
            back_after: Duration::from_millis(2000),
        }
    }
}

impl OutageThresholds {
    /// The lookup's values (ms), checked: degraded 100..=10000, down above
    /// degraded and at most 60000, back 0..=60000. `None` for all three
    /// absent: the defaults. `Err` when one is out of range (the caller
    /// warns and takes the defaults).
    pub fn from_lookup(
        degraded_ms: Option<u32>,
        down_ms: Option<u32>,
        back_ms: Option<u32>,
    ) -> Result<Self, String> {
        let d = Self::default();
        let ms = |v: Option<u32>, def: Duration| v.map_or(def, |v| Duration::from_millis(v.into()));
        let t = OutageThresholds {
            degraded_after: ms(degraded_ms, d.degraded_after),
            down_after: ms(down_ms, d.down_after),
            back_after: ms(back_ms, d.back_after),
        };
        let (deg, down, back) = (
            t.degraded_after.as_millis(),
            t.down_after.as_millis(),
            t.back_after.as_millis(),
        );
        if !(100..=10_000).contains(&deg) || down <= deg || down > 60_000 || back > 60_000 {
            return Err(format!(
                "outage thresholds out of range (degraded {deg} ms, down {down} ms, back {back} ms)"
            ));
        }
        Ok(t)
    }
}

/// One state change. `lasted`: on a change to Degraded or Down, the time
/// since the last video frame; to Live from Degraded or to Recovering (or
/// Live with `back_after` 0) from Down, the gap that just ended; from
/// Recovering to Live, how long the recovery took.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Transition {
    pub from: FeedHealth,
    pub to: FeedHealth,
    pub lasted: Duration,
}

/// Tests only: sees every [`Transition`] of every session, with its id.
#[derive(Clone)]
pub struct OutageHook(pub std::sync::Arc<dyn Fn(u64, Transition) + Send + Sync>);

impl std::fmt::Debug for OutageHook {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("OutageHook")
    }
}

#[derive(Debug, Clone)]
pub struct FeedOutage {
    th: OutageThresholds,
    /// `None` before the first video frame.
    state: Option<FeedHealth>,
    last_video: Instant,
    /// When Recovering began.
    recovering_since: Instant,
}

impl FeedOutage {
    pub fn new(th: OutageThresholds) -> Self {
        let now = Instant::now();
        FeedOutage {
            th,
            state: None,
            last_video: now,
            recovering_since: now,
        }
    }

    pub fn health(&self) -> Option<FeedHealth> {
        self.state
    }

    pub fn thresholds(&self) -> OutageThresholds {
        self.th
    }

    /// New thresholds; the state stays.
    pub fn set_thresholds(&mut self, th: OutageThresholds) {
        self.th = th;
    }

    /// When [`Self::poll`] has a change due, if video does not come first.
    pub fn next_due(&self) -> Option<Instant> {
        let th = &self.th;
        Some(match self.state? {
            FeedHealth::Live => self.last_video + th.degraded_after,
            FeedHealth::Degraded => self.last_video + th.down_after,
            FeedHealth::Down => return None,
            FeedHealth::Recovering => {
                (self.recovering_since + th.back_after).min(self.last_video + th.degraded_after)
            }
        })
    }

    /// The change due at `now`, if any (one per call).
    pub fn poll(&mut self, now: Instant) -> Option<Transition> {
        let due = self.next_due()?;
        if now < due {
            return None;
        }
        let from = self.state?;
        let gap = due.saturating_duration_since(self.last_video);
        let (to, lasted) = match from {
            FeedHealth::Live => (FeedHealth::Degraded, gap),
            FeedHealth::Degraded => (FeedHealth::Down, gap),
            FeedHealth::Down => return None,
            // The earlier of the two deadlines decides.
            FeedHealth::Recovering => {
                if self.recovering_since + self.th.back_after
                    <= self.last_video + self.th.degraded_after
                {
                    (
                        FeedHealth::Live,
                        due.saturating_duration_since(self.recovering_since),
                    )
                } else {
                    (FeedHealth::Down, gap)
                }
            }
        };
        self.state = Some(to);
        Some(Transition { from, to, lasted })
    }

    /// A video frame of the feed arrived at `now`. The first one starts
    /// the machine at Live (no transition).
    pub fn on_video(&mut self, now: Instant) -> Option<Transition> {
        let gap = now.saturating_duration_since(self.last_video);
        self.last_video = now;
        let Some(from) = self.state else {
            self.state = Some(FeedHealth::Live);
            return None;
        };
        let to = match from {
            FeedHealth::Live | FeedHealth::Recovering => return None,
            FeedHealth::Degraded => FeedHealth::Live,
            FeedHealth::Down if self.th.back_after.is_zero() => FeedHealth::Live,
            FeedHealth::Down => {
                self.recovering_since = now;
                FeedHealth::Recovering
            }
        };
        self.state = Some(to);
        Some(Transition {
            from,
            to,
            lasted: gap,
        })
    }

    /// Every change due at `now`, then the video frame (if `video`).
    pub fn advance(&mut self, now: Instant, video: bool) -> Vec<Transition> {
        let mut out = Vec::new();
        while let Some(t) = self.poll(now) {
            out.push(t);
        }
        if video {
            out.extend(self.on_video(now));
        }
        out
    }
}

#[cfg(test)]
mod tests;
