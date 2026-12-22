//! When to renew the session at rest-api (architecture §6 "Session
//! renewal", SWIRL-140).
//!
//! A session expires 24 h after it was created or last renewed, so a
//! running stream extends it in place with
//! `POST /api/live/sessions/:session_id/renew`: same id, secret, sender and
//! keys; nothing changes on the wire. [`Renewal`] is the decision, sans-IO:
//! the caller reports each answer's `expires_in` and the sender's
//! connection state, asks [`Renewal::should_request`], and does the HTTP
//! request itself (10 s timeout; a timeout is a failure).
//!
//! Policy:
//!
//! - **When:** the latest answer (create or renew) gives `expires_in` = E
//!   at monotonic time t. The renewal is due at t + E − min(1 h, E/2)
//!   ([`RenewalConfig::lead_max`]), so with 24 h it comes 1 h before the
//!   end and with 20 s after 10 s. The phone's wall clock does not matter.
//! - **Only while connected:** the sender must be [`State::Connected`] (an
//!   authentic answer within its 3 s idle timeout, the notion
//!   [`crate::Recovery`] uses). A session the ingest no longer answers is
//!   never renewed (recovery replaces it); §4.3 relies on that. A renewal
//!   due while not connected waits until the sender is connected again.
//!   None is requested at or after the expiry.
//! - At most one request in flight. A failure (network, 5xx, timeout) is
//!   retried after 5, 10, 20, 40, then every 60 s, counted from the
//!   failure; a 429 waits out `Retry-After` if that is longer. Success
//!   resets the backoff and schedules the next renewal from the new
//!   `expires_in`.
//! - **404** (ended, revoked, key rotated, plan lost): stop renewing this
//!   session ([`Renewal::gone`]). The ingest ends it at its expiry and
//!   recovery takes over.
//! - **401** ([`Renewal::not_signed_in`]): pause until the token has
//!   changed ([`Renewal::resume`]); it counts as a failure for the
//!   backoff, so a refreshed token does not lead to a burst of requests.
//! - A new session (recovery switch) starts the policy again:
//!   [`Renewal::session_started`] resets the schedule, backoff and pause.
//!   An outcome of a request made for the old session is ignored: every
//!   request gets a [`RenewTicket`], and outcomes with a ticket from before
//!   the reset change nothing.
//!
//! Times are microseconds on any monotonic clock (the sender's clock is
//! fine).

use std::time::Duration;

use crate::State;

/// Timers of [`Renewal`]. The defaults are the policy above.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RenewalConfig {
    /// Renew this long before the expiry, or half the lifetime when that
    /// is shorter.
    pub lead_max: Duration,
    /// Wait after the first failure; doubles per failure.
    pub backoff_initial: Duration,
    pub backoff_max: Duration,
}

impl Default for RenewalConfig {
    fn default() -> Self {
        Self {
            lead_max: Duration::from_secs(60 * 60),
            backoff_initial: Duration::from_secs(5),
            backoff_max: Duration::from_secs(60),
        }
    }
}

/// Names one renewal request (see [`Renewal::request_started`]). An
/// outcome reported with a ticket from before [`Renewal::session_started`]
/// is ignored.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RenewTicket(u64);

/// See the module docs.
#[derive(Debug, Clone)]
pub struct Renewal {
    config: RenewalConfig,
    /// Bumped by [`Renewal::session_started`]; tickets carry it.
    generation: u64,
    /// When the next renewal is due; `None` before any answer.
    due_us: Option<u64>,
    /// The current expiry on this clock.
    expires_us: u64,
    connected: bool,
    in_flight: bool,
    /// Failures since the last success (or session start).
    failures: u32,
    /// No request before this (backoff, `Retry-After`).
    next_attempt_us: u64,
    /// 401: no requests until [`Renewal::resume`].
    paused: bool,
    /// 404: no more requests for this session.
    gone: bool,
    requests: u64,
    renewals: u64,
    renew_failures: u64,
}

fn us(d: Duration) -> u64 {
    u64::try_from(d.as_micros()).unwrap_or(u64::MAX)
}

impl Renewal {
    /// Nothing is scheduled until [`Renewal::session_started`].
    pub fn new(config: RenewalConfig) -> Self {
        Self {
            config,
            generation: 0,
            due_us: None,
            expires_us: 0,
            connected: false,
            in_flight: false,
            failures: 0,
            next_attempt_us: 0,
            paused: false,
            gone: false,
            requests: 0,
            renewals: 0,
            renew_failures: 0,
        }
    }

    /// A session was answered (create or a recovery switch) at
    /// `answered_us` with `expires_in`: the policy starts again for it. The
    /// new session's sender has not answered yet, so it counts as not
    /// connected until [`Renewal::on_state`] says otherwise. A request in
    /// flight for the old session is forgotten (its outcome is ignored).
    pub fn session_started(&mut self, answered_us: u64, expires_in: Duration) {
        self.generation += 1;
        self.connected = false;
        self.in_flight = false;
        self.failures = 0;
        self.next_attempt_us = 0;
        self.paused = false;
        self.gone = false;
        self.schedule(answered_us, expires_in);
    }

    /// The current sender's state (from its state callback or stats).
    pub fn on_state(&mut self, state: State) {
        self.connected = state == State::Connected;
    }

    /// Time to renew now. Call [`Renewal::request_started`] when the
    /// request goes out.
    pub fn should_request(&self, now_us: u64) -> bool {
        self.connected
            && now_us < self.expires_us
            && self.next_check_us().is_some_and(|t| now_us >= t)
    }

    /// Earliest time [`Renewal::should_request`] can turn true (given a
    /// connected sender), for a timer; `None` while nothing is scheduled, a
    /// request is in flight, renewal is paused or gone, or the next attempt
    /// would come at or after the expiry.
    pub fn next_check_us(&self) -> Option<u64> {
        if self.in_flight || self.paused || self.gone {
            return None;
        }
        let at = self.due_us?.max(self.next_attempt_us);
        (at < self.expires_us).then_some(at)
    }

    /// The request goes out now. Report its outcome with the ticket.
    pub fn request_started(&mut self) -> RenewTicket {
        self.in_flight = true;
        self.requests += 1;
        RenewTicket(self.generation)
    }

    fn current(&self, ticket: RenewTicket) -> bool {
        ticket.0 == self.generation && self.in_flight
    }

    /// The renewal succeeded: answered at `answered_us` with the new
    /// `expires_in`. Resets the backoff and schedules the next one. Returns
    /// whether the outcome applied (false: a stale ticket, ignored).
    pub fn renewed(&mut self, ticket: RenewTicket, answered_us: u64, expires_in: Duration) -> bool {
        if !self.current(ticket) {
            return false;
        }
        self.in_flight = false;
        self.failures = 0;
        self.next_attempt_us = 0;
        self.renewals += 1;
        self.schedule(answered_us, expires_in);
        true
    }

    /// The request failed at `now_us` (network, 5xx, timeout, 429): retry
    /// after the backoff, or `retry_after` (a 429's `Retry-After`) if that
    /// is longer. Returns whether the outcome applied.
    pub fn request_failed(
        &mut self,
        ticket: RenewTicket,
        now_us: u64,
        retry_after: Option<Duration>,
    ) -> bool {
        if !self.current(ticket) {
            return false;
        }
        self.in_flight = false;
        self.fail(now_us, retry_after);
        true
    }

    /// 404: the session can no longer be renewed. No more requests until
    /// the next [`Renewal::session_started`]. Returns whether the outcome
    /// applied.
    pub fn gone(&mut self, ticket: RenewTicket) -> bool {
        if !self.current(ticket) {
            return false;
        }
        self.in_flight = false;
        self.gone = true;
        self.renew_failures += 1;
        true
    }

    /// 401 at `now_us`: the access token was refused. Paused until
    /// [`Renewal::resume`]; counts as a failure for the backoff. Returns
    /// whether the outcome applied.
    pub fn not_signed_in(&mut self, ticket: RenewTicket, now_us: u64) -> bool {
        if !self.current(ticket) {
            return false;
        }
        self.in_flight = false;
        self.paused = true;
        self.fail(now_us, None);
        true
    }

    /// The token was refreshed: requests may go out again once the backoff
    /// has passed.
    pub fn resume(&mut self) {
        self.paused = false;
    }

    pub fn paused(&self) -> bool {
        self.paused
    }

    /// A 404 ended renewal for this session.
    pub fn is_gone(&self) -> bool {
        self.gone
    }

    pub fn in_flight(&self) -> bool {
        self.in_flight
    }

    /// The current session's expiry on the caller's clock (0 before any
    /// answer).
    pub fn expires_us(&self) -> u64 {
        self.expires_us
    }

    /// When the next renewal is due, ignoring the backoff; `None` before
    /// any answer.
    pub fn due_us(&self) -> Option<u64> {
        self.due_us
    }

    /// Renewal requests started in total.
    pub fn requests(&self) -> u64 {
        self.requests
    }

    /// Successful renewals in total.
    pub fn renewals(&self) -> u64 {
        self.renewals
    }

    /// Failed renewal requests in total (any outcome but success).
    pub fn renew_failures(&self) -> u64 {
        self.renew_failures
    }

    fn fail(&mut self, now_us: u64, retry_after: Option<Duration>) {
        self.failures = self.failures.saturating_add(1);
        self.renew_failures += 1;
        let wait = self.backoff().max(retry_after.map_or(0, us));
        self.next_attempt_us = now_us.saturating_add(wait);
    }

    fn schedule(&mut self, answered_us: u64, expires_in: Duration) {
        let e = us(expires_in);
        let lead = us(self.config.lead_max).min(e / 2);
        self.expires_us = answered_us.saturating_add(e);
        self.due_us = Some(answered_us.saturating_add(e - lead));
    }

    /// Wait after the current failure: 0 before any, then 5, 10, 20, 40,
    /// 60 s.
    fn backoff(&self) -> u64 {
        if self.failures == 0 {
            return 0;
        }
        let initial = us(self.config.backoff_initial);
        let factor = 1u64 << (self.failures - 1).min(32);
        initial
            .saturating_mul(factor)
            .min(us(self.config.backoff_max))
    }
}

#[cfg(test)]
mod tests;
