//! When to ask rest-api for a new session (architecture §6, SWIRL-132).
//!
//! A session the ingest no longer serves (it restarted and refuses
//! sessions older than itself, or the session is spent, revoked, expired
//! or evicted) gets no answer at all. The phone then needs a new session.
//! [`Recovery`] is the decision, sans-IO: the caller reports the sender's
//! connection state and whether the network is usable, asks
//! [`Recovery::should_request`], and does the HTTP request itself.
//!
//! Policy:
//!
//! - Request a new session when the ingest has given **no authentic
//!   answer** and **the network has been usable continuously for at least
//!   3 s** ([`RecoveryConfig::network_stable`]). No answer means:
//!   [`State::Disconnected`] (the sender's `idle_timeout`, 3 s) once
//!   [`RecoveryConfig::no_answer_after_connected`] (7 s) have passed since
//!   the last [`State::Connected`] report of this session (about 10 s after
//!   the last answer: the 3 s idle timeout comes first), at once if it
//!   never connected; [`State::Connecting`] for [`RecoveryConfig::no_answer`]
//!   (3 s) since the session's sender started, because a session refused
//!   from the start never connects; or [`State::Failed`] at once.
//!   The network condition keeps a network outage from causing a switch:
//!   when the network comes back, the old session (still live or parked on
//!   the ingest) normally answers within one hello (1 s). This grace of 10 s of silence
//!   covers a cellular stall the phone cannot see (the network stays
//!   "usable" while no data moves, field test, SWIRL-496): a new
//!   session would throw away the ingest's fast resume.
//! - Never more than one request in flight. Once one is made, the phone
//!   commits to it (creating a session revokes the old one at rest-api),
//!   even if the old session answers meanwhile.
//! - Back off between attempts: 3 s, 6 s, 12 s, 24 s, then every 30 s,
//!   counted from the end of the previous attempt, whether it failed or
//!   gave a session that does not answer either (so a down ingest does
//!   not get a new session every 3 s). A `Retry-After` from the session
//!   endpoint is waited out if it is longer. A connected sender (an
//!   authentic answer) resets the backoff. The network becoming usable
//!   again clears the wait (not the attempt count), so a request is not
//!   held up to 30 s after the network returns; at most once per attempt
//!   that waited its full backoff, so a flapping network does not bypass
//!   the backoff. A `Retry-After` is never cleared that way.
//! - A request whose outcome is unknown (network error, timeout, 5xx, bad
//!   body: rest-api may have created a session and revoked ours,
//!   [`Recovery::request_unknown`]) keeps the phone committed: the next
//!   request goes out after the backoff even if the old sender connects
//!   again, until a new session is started.
//! - "Not signed in" (the access token was refused) pauses recovery until
//!   the login is refreshed ([`Recovery::pause`], [`Recovery::resume`]).
//! - "Live on another phone" ([`Recovery::live_elsewhere`]: another stream
//!   has the stream key's open session, SW-882) ends recovery. Asking again
//!   would only take the stream from the other phone, which would then take
//!   it back, and so on. In the app a person can still take the stream over
//!   with a button; this copy of the policy has no such call.
//!
//! The switch itself (the caller's job): get the new session (id, secret,
//! ingest address) exactly as at stream start, stop the old sender (its
//! secret is dropped, never reused, §4.3), start a sender on the new
//! session, call [`Recovery::session_started`] and ask the encoder for a
//! keyframe at once. Capture and encoding keep running; frames produced
//! during the switch are dropped, not queued.
//!
//! Times are microseconds on any monotonic clock (the sender's clock is
//! fine).

use std::time::Duration;

use crate::State;

/// Timers of [`Recovery`]. The defaults are the policy above.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RecoveryConfig {
    /// No answer for this long while connecting counts as no answer. Keep
    /// it equal to the sender's `idle_timeout` (3 s), which decides
    /// [`State::Disconnected`].
    pub no_answer: Duration,
    /// A disconnected sender counts as no answer only this long after the
    /// session's last [`State::Connected`] report (cellular stalls): 7 s,
    /// about 10 s after the last answer (the sender's 3 s idle timeout
    /// comes first).
    pub no_answer_after_connected: Duration,
    /// The network must have been usable this long without a break.
    pub network_stable: Duration,
    /// Wait after the first attempt; doubles per attempt.
    pub backoff_initial: Duration,
    pub backoff_max: Duration,
}

impl Default for RecoveryConfig {
    fn default() -> Self {
        Self {
            no_answer: Duration::from_secs(3),
            no_answer_after_connected: Duration::from_secs(7),
            network_stable: Duration::from_secs(3),
            backoff_initial: Duration::from_secs(3),
            backoff_max: Duration::from_secs(30),
        }
    }
}

/// See the module docs.
#[derive(Debug, Clone)]
pub struct Recovery {
    config: RecoveryConfig,
    /// The current session's sender state, as last reported.
    state: State,
    /// When the current session's sender started.
    session_started_us: u64,
    /// Last [`State::Connected`] report of the current session.
    connected_us: Option<u64>,
    /// Usable without a break since then; `None` while not usable.
    network_since_us: Option<u64>,
    in_flight: bool,
    /// Requests since the last authentic answer.
    attempts: u32,
    /// No request before this (the backoff).
    next_attempt_us: u64,
    /// No request before this either (a `Retry-After`; the network never
    /// clears it).
    retry_after_until_us: u64,
    /// The next network return may clear the backoff wait.
    clear_armed: bool,
    /// The wait was cleared by the network: the attempt it allows does not
    /// arm another clear.
    early: bool,
    /// Total requests started.
    requests: u64,
    /// Not signed in: no requests until [`Recovery::resume`].
    paused: bool,
    /// A request's outcome is unknown (our session may be revoked): request
    /// again even if the old sender answers, until a session is started.
    committed: bool,
    /// Another stream has the key's open session: no more requests.
    elsewhere: bool,
}

fn us(d: Duration) -> u64 {
    u64::try_from(d.as_micros()).unwrap_or(u64::MAX)
}

impl Recovery {
    /// For a session whose sender starts at `now_us`. `network_usable_since_us`
    /// is when the network last became usable (`None`: not usable now).
    pub fn new(config: RecoveryConfig, now_us: u64, network_usable_since_us: Option<u64>) -> Self {
        Self {
            config,
            state: State::Connecting,
            session_started_us: now_us,
            connected_us: None,
            network_since_us: network_usable_since_us,
            in_flight: false,
            attempts: 0,
            next_attempt_us: 0,
            retry_after_until_us: 0,
            clear_armed: false,
            early: false,
            requests: 0,
            paused: false,
            committed: false,
            elsewhere: false,
        }
    }

    /// The current sender's state at `now_us` (from its state callback or
    /// stats). A [`State::Connected`] means an authentic answer: it resets
    /// the backoff, unless a request is in flight or the phone is committed
    /// to a new session.
    pub fn on_state(&mut self, state: State, now_us: u64) {
        if state == State::Connected {
            self.connected_us = Some(now_us);
            if !self.in_flight && !self.committed {
                self.attempts = 0;
                self.next_attempt_us = 0;
                self.early = false;
            }
        }
        self.state = state;
    }

    /// Whether the network is usable now (any network the sender can use).
    /// Repeated reports of the same value change nothing. Becoming usable
    /// clears the backoff wait (the attempt count stays), once per attempt
    /// that waited its full backoff.
    pub fn on_network(&mut self, usable: bool, now_us: u64) {
        match (usable, self.network_since_us) {
            (true, None) => {
                self.network_since_us = Some(now_us);
                if self.clear_armed {
                    self.clear_armed = false;
                    self.early = true;
                    self.next_attempt_us = 0;
                }
            }
            (false, Some(_)) => self.network_since_us = None,
            _ => {}
        }
    }

    /// No authentic answer for the policy's time.
    pub fn no_answer(&self, now_us: u64) -> bool {
        match self.state {
            State::Connected | State::Stopped => false,
            // The sender's idle timeout (3 s) has passed, and the grace for
            // a stall since the last answer.
            State::Disconnected => self.connected_us.is_none_or(|t| {
                now_us.saturating_sub(t) >= us(self.config.no_answer_after_connected)
            }),
            // E.g. counter exhausted: needs a new session at once.
            State::Failed => true,
            State::Connecting => {
                now_us.saturating_sub(self.session_started_us) >= us(self.config.no_answer)
            }
        }
    }

    /// The network has been usable without a break for the policy's time.
    pub fn network_stable(&self, now_us: u64) -> bool {
        self.network_since_us
            .is_some_and(|t| now_us.saturating_sub(t) >= us(self.config.network_stable))
    }

    /// Time to request a new session now. Call [`Recovery::request_started`]
    /// when the request goes out.
    pub fn should_request(&self, now_us: u64) -> bool {
        !self.in_flight
            && !self.paused
            && !self.elsewhere
            && now_us >= self.next_attempt_us
            && now_us >= self.retry_after_until_us
            && (self.committed || self.no_answer(now_us))
            && self.network_stable(now_us)
    }

    /// Earliest time [`Recovery::should_request`] can turn true without a
    /// new report, for a timer; `None` while it waits for a report (a state
    /// or network change) or a request is in flight.
    pub fn next_check_us(&self) -> Option<u64> {
        if self.in_flight || self.paused || self.elsewhere {
            return None;
        }
        let answer_at = match self.state {
            _ if self.committed => 0,
            State::Connected | State::Stopped => return None,
            State::Disconnected => self
                .connected_us
                .map_or(0, |t| t + us(self.config.no_answer_after_connected)),
            State::Failed => 0,
            State::Connecting => self.session_started_us + us(self.config.no_answer),
        };
        let network_at = self.network_since_us? + us(self.config.network_stable);
        Some(
            answer_at
                .max(network_at)
                .max(self.next_attempt_us)
                .max(self.retry_after_until_us),
        )
    }

    pub fn request_started(&mut self) {
        self.in_flight = true;
        self.attempts = self.attempts.saturating_add(1);
        self.requests += 1;
    }

    /// The request failed (HTTP error, no network): the old session stays
    /// and the next attempt waits for the backoff, or for `retry_after`
    /// (the endpoint's `Retry-After`) if that is longer.
    pub fn request_failed(&mut self, now_us: u64, retry_after: Option<Duration>) {
        self.in_flight = false;
        self.next_attempt_us = now_us.saturating_add(self.backoff());
        self.retry_after_until_us = now_us.saturating_add(retry_after.map_or(0, us));
        self.attempt_ended();
    }

    /// An early attempt (its wait cleared by the network) arms no clear.
    fn attempt_ended(&mut self) {
        self.clear_armed = !self.early;
        self.early = false;
    }

    /// The request ended without a definite answer (network error, timeout,
    /// 5xx, bad body): rest-api may have created a session and revoked
    /// ours. Like [`Recovery::request_failed`], and the phone stays
    /// committed: the next request goes out after the wait even if the old
    /// sender answers again.
    pub fn request_unknown(&mut self, now_us: u64) {
        self.request_failed(now_us, None);
        self.committed = true;
    }

    pub fn committed(&self) -> bool {
        self.committed
    }

    /// The request failed because the login is no longer valid: no more
    /// requests until [`Recovery::resume`].
    pub fn pause(&mut self) {
        self.in_flight = false;
        self.paused = true;
    }

    /// The login was refreshed: requests may go out again (backoff kept).
    pub fn resume(&mut self) {
        self.paused = false;
    }

    pub fn paused(&self) -> bool {
        self.paused
    }

    /// The request was refused because another stream has the key's open
    /// session: no more requests, whatever the old sender reports.
    pub fn live_elsewhere(&mut self) {
        self.in_flight = false;
        self.committed = false;
        self.elsewhere = true;
    }

    pub fn is_live_elsewhere(&self) -> bool {
        self.elsewhere
    }

    /// The new session's sender started at `now_us` (the old one is
    /// stopped). If it gets no answer either, the next attempt waits for
    /// the backoff.
    pub fn session_started(&mut self, now_us: u64) {
        self.in_flight = false;
        self.committed = false;
        self.state = State::Connecting;
        self.session_started_us = now_us;
        self.connected_us = None;
        self.next_attempt_us = now_us.saturating_add(self.backoff());
        self.attempt_ended();
    }

    pub fn in_flight(&self) -> bool {
        self.in_flight
    }

    /// Requests since the last authentic answer.
    pub fn attempts(&self) -> u32 {
        self.attempts
    }

    /// Requests started in total.
    pub fn requests(&self) -> u64 {
        self.requests
    }

    /// Wait after the current attempt: 0 before any, then 3, 6, 12, 24,
    /// 30 s.
    fn backoff(&self) -> u64 {
        if self.attempts == 0 {
            return 0;
        }
        let initial = us(self.config.backoff_initial);
        let factor = 1u64 << (self.attempts - 1).min(32);
        initial
            .saturating_mul(factor)
            .min(us(self.config.backoff_max))
    }
}

#[cfg(test)]
mod tests;
