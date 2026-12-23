//! Stream health (§17.4): what should be on air.
//!
//! The state is confirmed on arrival (timers in seconds, bad time leaks
//! away slowly) and reaches [`Health::screen`] when that moment is on
//! screen: a transition carries the time it takes effect.
//!
//! - Poor: at once when drops or frame rate (measured at release) are bad;
//!   else when the first bad arrival is on screen (onset + budget).
//! - Good: first good video at *t* gives *t + max(time needed, budget + 0.5 s)*.
//! - Gone: last video at *t* gives *t + budget + offline_grace_s*; a session
//!   the streamer stopped skips the grace. Missing video never makes
//!   `POOR`, so a total outage is one switch (§17.7).
//! - Absent: `feed_state` down or a zero rate (no video, never poor video).
//! - Blind: the feed is down or came back less than 3 s ago with no sample
//!   since (also after earlier proof), or no samples for 3 s; no opinion,
//!   timers stop. 15 s after the last sample on a healthy feed is `GONE`
//!   (not blind: once gone, silence changes nothing), but without `proof`.
//!   With no sample since the feed came back it is 45 s after that: the
//!   ingest finds its own way back to ws-server. The same 45 s when every
//!   stream of the ingest node went quiet ([`NodePath`]): then the node's
//!   way to ws-server is gone, not this stream. Missing video from before
//!   the feed went down waits for them too.
//!
//! Every time is reduced by the measured command delay. Times are ms.

use serde::Serialize;

use crate::settings::{Settings, ms};
use crate::signals::{Sample, Signals};

/// The window one sample reports on.
const SAMPLE_MS: u64 = 1_000;
pub(crate) const BLIND_AFTER_MS: u64 = 3_000;
const BLIND_GONE_MS: u64 = 15_000;
/// Silence allowed after the feed came back: over the ingest's longest wait
/// for ws-server (its `RETRY_MAX` 30 s and `DIAL_TIMEOUT` 10 s).
const INGEST_BACK_MS: u64 = 45_000;
/// A fallback this soon after a recovery grows the flap factor: going back
/// was too early. A drop later than this is a new one (a tunnel a minute
/// later made viewers wait 24 s for a good picture at 60 s here).
const QUICK_FALLBACK_MS: u64 = 20_000;
const CALM_MS: u64 = 120_000;
const BACK_EXTRA_MS: u64 = 500;

/// When the samples of an ingest node arrived, of all its streams.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NodePath {
    /// Since when they keep coming, without a gap of [`NodePath::GAP_MS`].
    pub since: u64,
    pub last: u64,
}

impl NodePath {
    /// Every stream of a node sends one sample a second, so this long
    /// without any means nothing of the node arrives.
    pub const GAP_MS: u64 = BLIND_AFTER_MS;

    /// A sample of the node arrived at `now`.
    pub fn heard(before: Option<Self>, now: u64) -> Self {
        let since = before
            .filter(|p| now < p.last + Self::GAP_MS)
            .map_or(now, |p| p.since);
        Self { since, last: now }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum State {
    NoStream,
    Checking,
    Good,
    Poor,
    Gone,
}

/// What the status calls the health; `null` before the first sample.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    Good,
    Poor,
    Gone,
    Checking,
    Blind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Toward {
    Fallback,
    Offline,
    Recover,
}

/// How far the next health change is.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Progress {
    pub toward: Option<Toward>,
    pub elapsed_ms: u64,
    pub needed_ms: u64,
}

#[derive(Debug, Clone)]
pub(crate) struct Health {
    /// Confirmed on arrival.
    pub state: State,
    /// On screen now.
    pub screen: State,
    pending: Option<(State, u64)>,
    /// `CHECKING` after `GONE` is a recovery: it needs `recover_after_s`.
    from_gone: bool,
    pub bad_ms: u64,
    good_ms: u64,
    bad_onset: u64,
    good_onset: u64,
    last_sample: Option<u64>,
    /// The last 1 s sample.
    last_window: Option<u64>,
    last_present: Option<u64>,
    /// While video is missing: (last video, when the screen runs dry).
    absent: Option<(u64, u64)>,
    /// The watched session ended; no samples are expected.
    ended: bool,
    /// ... because the streamer pressed stop.
    pub stopped: bool,
    /// `GONE` rests on evidence (no video in samples, or a session end),
    /// not on silence alone. Auto stop needs it.
    pub proof: bool,
    feed_up_since: Option<u64>,
    /// The watched stream's node; `None`: not known.
    pub node: Option<NodePath>,
    budget_ms: u64,
    /// The streamer pressed stop: the next samples are a new stream.
    was_stopped: bool,
    flap: f64,
    last_recover: Option<u64>,
    last_fallback: Option<u64>,
}

impl Health {
    pub fn new(now: u64) -> Self {
        Self {
            state: State::NoStream,
            screen: State::NoStream,
            pending: None,
            from_gone: false,
            bad_ms: 0,
            good_ms: 0,
            bad_onset: 0,
            good_onset: 0,
            last_sample: None,
            last_window: None,
            last_present: None,
            absent: None,
            ended: false,
            stopped: false,
            proof: false,
            feed_up_since: Some(now),
            node: None,
            budget_ms: 0,
            was_stopped: false,
            flap: 1.0,
            last_recover: None,
            last_fallback: None,
        }
    }

    /// Another camera: all but the feed's state.
    pub fn reset(&mut self) {
        let feed = self.feed_up_since;
        *self = Self::new(0);
        self.feed_up_since = feed;
    }

    /// The stream was gone when the last run of the switcher stopped, on
    /// proof (see [`crate::Outage`]).
    pub fn resume_gone(&mut self) {
        self.state = State::Gone;
        self.screen = State::Gone;
        self.proof = true;
    }

    pub fn feed(&mut self, up: bool, now: u64) {
        self.feed_up_since = if up {
            self.feed_up_since.or(Some(now))
        } else {
            None
        };
    }

    /// No opinion: the feed is down or came back less than 3 s ago with no
    /// sample since (also after earlier proof), or no samples for 3 s while
    /// the stream is not known to be gone or ended.
    pub fn blind(&self, now: u64) -> bool {
        if self.state == State::NoStream {
            return false;
        }
        let Some(up) = self.feed_up_since else {
            return true;
        };
        if now < up + BLIND_AFTER_MS && self.last_sample.is_none_or(|t| t < up) {
            return true;
        }
        if self.state == State::Gone || self.ended {
            return false;
        }
        self.last_sample.is_none_or(|t| now >= t + BLIND_AFTER_MS)
    }

    /// Since the feed came back a sample arrived, or the ingest had the time
    /// to send one. Before that, `GONE` can be older than the stream's return.
    pub fn up_to_date(&self, now: u64) -> bool {
        self.feed_up_since
            .is_some_and(|up| self.last_sample >= Some(up) || now >= up + INGEST_BACK_MS)
    }

    /// Video is missing and the stream is not gone yet.
    pub fn absent(&self) -> bool {
        self.absent.is_some()
    }

    pub fn verdict(&self, now: u64) -> Option<Verdict> {
        if self.blind(now) {
            return Some(Verdict::Blind);
        }
        match self.screen {
            State::NoStream => None,
            State::Checking => Some(Verdict::Checking),
            State::Good => Some(Verdict::Good),
            State::Poor => Some(Verdict::Poor),
            State::Gone => Some(Verdict::Gone),
        }
    }

    /// One sample. `window`: a 1 s sample, whose time counts as good or bad;
    /// a sample sent at once on a `feed_state` change only updates presence,
    /// buffer, budget and the time of the last sample (the next 1 s sample
    /// covers its time again).
    pub fn sample(
        &mut self,
        now: u64,
        s: &Sample,
        sig: &Signals,
        set: &Settings,
        delay: u64,
        window: bool,
    ) {
        if let Some(l) = s.latency_ms.filter(|l| *l > 0.0) {
            self.budget_ms = l as u64;
        }
        let dt = if window {
            let dt = self
                .last_window
                .map_or(SAMPLE_MS, |t| now.saturating_sub(t).min(SAMPLE_MS));
            self.last_window = Some(now);
            dt
        } else {
            0
        };
        self.last_sample = Some(now);
        self.ended = false;
        self.stopped = false;
        let present = s.present();
        match self.state {
            State::NoStream => self.enter(State::Checking, now, false),
            // After a stop it is a new stream, not one that came back.
            State::Gone if present => {
                let back = !std::mem::take(&mut self.was_stopped);
                self.enter(State::Checking, now, back);
            }
            _ => {}
        }
        if !present {
            self.proof |= self.state == State::Gone;
            if self.state != State::Gone && self.absent.is_none() {
                let last = self.last_present.unwrap_or(now);
                let mut dry = last + self.budget_ms;
                if let Some(b) = s.ms_rcv_buf {
                    dry = dry.min(now + b.max(0.0) as u64);
                }
                self.absent = Some((last, dry));
            }
            self.tick(now, set, delay);
            return;
        }
        self.last_present = Some(now);
        self.absent = None;
        if sig.poor() {
            if self.bad_ms == 0 {
                self.bad_onset = now - dt.min(now);
            }
            self.bad_ms += dt;
            self.good_ms = self.good_ms.saturating_sub(2 * dt);
        } else {
            if self.good_ms == 0 {
                self.good_onset = now - dt.min(now);
            }
            self.good_ms += dt;
            self.bad_ms = self.bad_ms.saturating_sub(dt / 2);
        }
        let worse_ok = matches!(self.state, State::Checking | State::Good);
        let better_ok = matches!(self.state, State::Checking | State::Poor);
        if worse_ok && self.bad_ms >= ms(set.fallback_after_s) {
            let at = if sig.at_release() {
                now
            } else {
                (self.bad_onset + self.budget_ms).saturating_sub(delay)
            };
            if self.state == State::Good {
                self.fell_back(now, set);
            }
            self.enter(State::Poor, now, false);
            self.confirm(State::Poor, at, now);
        } else if better_ok && self.good_ms >= self.needed(set) {
            let at = (self.good_onset + self.budget_ms + BACK_EXTRA_MS).saturating_sub(delay);
            if self.state == State::Poor || self.from_gone {
                self.last_recover = Some(now);
            }
            self.enter(State::Good, now, false);
            self.confirm(State::Good, at, now);
        }
        self.tick(now, set, delay);
    }

    /// The watched session ended (not `replaced`).
    pub fn ended(&mut self, now: u64, stopped: bool, set: &Settings, delay: u64) {
        self.ended = true;
        self.proof |= self.state == State::Gone;
        if stopped {
            self.was_stopped = true;
            self.flap = 1.0;
            self.last_recover = None;
        }
        if matches!(self.state, State::NoStream | State::Gone) {
            return;
        }
        self.stopped = stopped;
        if self.absent.is_none() {
            let last = self.last_present.unwrap_or(now);
            self.absent = Some((last, last + self.budget_ms));
        }
        self.tick(now, set, delay);
    }

    pub fn tick(&mut self, now: u64, set: &Settings, delay: u64) {
        if self.flap > 1.0 && self.last_fallback.is_some_and(|f| now >= f + CALM_MS) {
            self.flap = 1.0;
        }
        if self.gone_at(set, delay).is_some_and(|at| now >= at) {
            if self.state == State::Good {
                self.fell_back(now, set);
            }
            self.proof = self.absent.is_some();
            self.absent = None;
            self.enter(State::Gone, now, false);
            self.confirm(State::Gone, now, now);
        }
        if let Some((s, at)) = self.pending
            && now >= at
        {
            self.screen = s;
            self.pending = None;
        }
    }

    /// When the stream counts as gone if nothing changes.
    fn gone_at(&self, set: &Settings, delay: u64) -> Option<u64> {
        if matches!(self.state, State::NoStream | State::Gone) {
            return None;
        }
        let missing = self.absent.map(|(_, dry)| {
            let grace = if self.stopped {
                0
            } else {
                ms(set.offline_grace_s)
            };
            (dry + grace).saturating_sub(delay)
        });
        if self.ended {
            return missing;
        }
        let (last, up) = (self.last_sample?, self.feed_up_since?);
        // Nothing of the node since then: the way here, not the stream.
        let up = self.node.map_or(up, |n| up.max(n.since));
        if last < up {
            return Some(missing.unwrap_or(0).max(up + INGEST_BACK_MS));
        }
        let node_quiet = self.node.is_some_and(|n| n.last < last + NodePath::GAP_MS);
        missing.or(Some(if node_quiet {
            last + INGEST_BACK_MS
        } else {
            last + BLIND_GONE_MS
        }))
    }

    /// The next time after `now` that [`Health::tick`] can change something.
    pub fn deadline(&self, now: u64, set: &Settings, delay: u64) -> Option<u64> {
        let blind_from = (self.state != State::NoStream && !self.ended)
            .then(|| self.last_sample.map(|t| t + BLIND_AFTER_MS))
            .flatten();
        let feed_settled = self.feed_up_since.map(|t| t + BLIND_AFTER_MS);
        let up_to_date = self.feed_up_since.map(|t| t + INGEST_BACK_MS);
        // By then it shows whether the rest of the node still arrives.
        let node_known = self.node.and(self.last_sample).map(|t| t + BLIND_GONE_MS);
        [
            self.pending.map(|p| p.1),
            self.gone_at(set, delay),
            blind_from,
            feed_settled,
            up_to_date,
            node_known,
        ]
        .into_iter()
        .flatten()
        .filter(|&t| t > now)
        .min()
    }

    pub fn progress(&self, now: u64, set: &Settings, delay: u64) -> Progress {
        let p = |toward, elapsed: u64, needed: u64| Progress {
            toward: Some(toward),
            elapsed_ms: elapsed,
            needed_ms: needed,
        };
        if let (Some((since, _)), Some(at)) = (self.absent, self.gone_at(set, delay)) {
            return p(
                Toward::Offline,
                now.saturating_sub(since),
                at.saturating_sub(since),
            );
        }
        match self.state {
            State::Checking | State::Good if self.bad_ms > 0 => {
                p(Toward::Fallback, self.bad_ms, ms(set.fallback_after_s))
            }
            State::Checking | State::Poor => p(Toward::Recover, self.good_ms, self.needed(set)),
            _ => Progress::default(),
        }
    }

    fn needed(&self, set: &Settings) -> u64 {
        if self.state == State::Checking && !self.from_gone {
            ms(set.startup_after_s)
        } else {
            (ms(set.recover_after_s) as f64 * self.flap.min(set.flap_backoff_max)) as u64
        }
    }

    fn fell_back(&mut self, now: u64, set: &Settings) {
        if self
            .last_recover
            .is_some_and(|r| now <= r + QUICK_FALLBACK_MS)
        {
            self.flap = (self.flap * 2.0).min(set.flap_backoff_max);
        }
        self.last_fallback = Some(now);
    }

    fn enter(&mut self, state: State, now: u64, from_gone: bool) {
        self.state = state;
        self.from_gone = from_gone;
        self.bad_ms = 0;
        self.good_ms = 0;
        if state == State::Checking {
            self.confirm(State::Checking, now, now);
        }
    }

    fn confirm(&mut self, state: State, at: u64, now: u64) {
        if at <= now {
            self.screen = state;
            self.pending = None;
        } else if state == self.screen {
            self.pending = None;
        } else {
            self.pending = Some((state, at));
        }
    }
}
