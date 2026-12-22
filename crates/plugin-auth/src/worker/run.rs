// SPDX-License-Identifier: MIT
use super::*;

impl Run {
    pub(super) fn info(&self, msg: &str) {
        (self.log)(LogLevel::Info, msg);
    }

    pub(super) fn warn(&self, msg: &str) {
        (self.log)(LogLevel::Warning, msg);
    }

    pub(super) fn create_nb(&self) -> Option<Instant> {
        match (self.error_nb, self.churn_nb) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (a, b) => a.or(b),
        }
    }

    pub(super) fn publish(&self) {
        self.shared
            .publish(self.state, self.failure, self.http, self.create_nb());
    }

    pub(super) fn stopping(&self) -> bool {
        self.shared.stopping.load(Ordering::Acquire)
    }

    pub(super) fn run(mut self) {
        while !self.stopping() {
            let msg = match self.next_wake() {
                Some(w) => self
                    .rx
                    .recv_timeout(w.saturating_duration_since(Instant::now())),
                None => self.rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            match msg {
                Ok(Cmd::Stop) | Err(RecvTimeoutError::Disconnected) => break,
                Ok(Cmd::Request) => self.create(),
                Ok(Cmd::Feeds) => self.fetch_feeds(),
                Ok(Cmd::Taken(id)) => self.on_taken(id),
                Ok(Cmd::Conn {
                    session_id,
                    event,
                    at,
                }) => self.on_conn(session_id, event, at),
                Err(RecvTimeoutError::Timeout) => self.on_timer(),
            }
        }
        self.end_newest();
        *lock(&self.shared.done) = true;
        self.shared.done_cv.notify_all();
    }

    /// The next timer: the renewal (only while the client is connected)
    /// and the moment the client has been connected for `healthy_after`.
    pub(super) fn next_wake(&self) -> Option<Instant> {
        let cur = self.current.as_ref()?;
        let since = cur.connected_since?;
        let healthy = (!cur.healthy).then(|| since + self.timing.healthy_after);
        let renew = (!cur.renew_stopped).then_some(cur.renew_due);
        match (healthy, renew) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
    }

    pub(super) fn on_timer(&mut self) {
        let now = Instant::now();
        let Some(cur) = self.current.as_ref() else {
            return;
        };
        let Some(since) = cur.connected_since else {
            return;
        };
        if !cur.healthy && now >= since + self.timing.healthy_after {
            self.mark_healthy();
        }
        let due = self
            .current
            .as_ref()
            .is_some_and(|c| !c.renew_stopped && now >= c.renew_due);
        if due {
            self.renew();
        }
    }

    /// The current session's client was connected for `healthy_after`:
    /// the churn guard is over, the next request may go at once.
    pub(super) fn mark_healthy(&mut self) {
        if let Some(cur) = self.current.as_mut() {
            cur.healthy = true;
        }
        self.streak = 0;
        self.churn_nb = None;
        self.publish();
    }

    pub(super) fn on_taken(&mut self, id: u64) {
        let Some(p) = self.pending.take_if(|p| p.id == id) else {
            return;
        };
        let renew_after = self.timing.renew_after(p.expires_in);
        self.current = Some(Current {
            id,
            expiry: p.received_at + p.expires_in,
            renew_due: p.received_at + renew_after,
            renew_wait: self.timing.renew_retry_first,
            renew_stopped: false,
            connected_since: None,
            healthy: false,
        });
        self.state = State::Idle;
        self.publish();
    }

    pub(super) fn on_conn(&mut self, id: u64, event: ConnEvent, at: Instant) {
        let healthy_after = self.timing.healthy_after;
        let Some(cur) = self.current.as_mut().filter(|c| c.id == id) else {
            return;
        };
        let mut became_healthy = false;
        match event {
            ConnEvent::Connected => {
                cur.connected_since.get_or_insert(at);
            }
            ConnEvent::NotConnected | ConnEvent::Stopped => {
                if let Some(since) = cur.connected_since.take() {
                    became_healthy =
                        !cur.healthy && at.saturating_duration_since(since) >= healthy_after;
                }
            }
        }
        if became_healthy {
            self.mark_healthy();
        }
    }

    /// One session request (`Cmd::Request`).
    pub(super) fn create(&mut self) {
        let now = Instant::now();
        if self.stopping() {
            return;
        }
        if self.pending.is_some() || self.create_nb().is_some_and(|nb| now < nb) {
            // A session waits, or the not-before time has not passed (a
            // race with `request`): back to the state before.
            self.publish();
            return;
        }
        // The refused token is never sent again: checked without HTTP.
        if self.guard.check() == Err(TokenError::Refused) {
            self.on_unauthorized(now, false);
            return;
        }
        self.info("plugin session requested");
        let result = self.client.create_session();
        let now = Instant::now();
        match result {
            Ok(session) => self.on_session(session, now),
            Err(e) => self.on_create_error(e, now),
        }
    }

    pub(super) fn on_session(&mut self, session: Session, now: Instant) {
        self.error_wait = self.timing.error_wait_first;
        self.error_nb = None;
        // The previous session is revoked by this one: no renewal, no end.
        if let Some(prev) = self.current.take() {
            let healthy = prev.healthy
                || prev
                    .connected_since
                    .is_some_and(|t| now.saturating_duration_since(t) >= self.timing.healthy_after);
            self.streak = if healthy {
                0
            } else {
                self.streak.saturating_add(1)
            };
        }
        self.churn_nb = Some(now + self.timing.churn_gap(self.streak));
        let expires_in = self.timing.server(session.expires_in);
        let first = &session.ingest[0];
        let more = session.ingest.len() - 1;
        self.info(&format!(
            "plugin session received: session {:016x}, ingest {}:{}{}, latency {} ms, expires in \
             {} s",
            session.session_id,
            first.host,
            first.port,
            if more > 0 {
                format!(" (+{more} more)")
            } else {
                String::new()
            },
            session.latency_ms,
            session.expires_in.as_secs()
        ));
        self.pending = Some(Pending {
            id: session.session_id,
            received_at: now,
            expires_in,
        });
        self.state = State::Ready;
        self.failure = Failure::None;
        self.http = 0;
        let nb = self.create_nb();
        self.shared.put_ready(session, nb);
    }

    /// A 401 (`real`), or a request with the token a 401 refused before
    /// (no HTTP was made, nothing is logged).
    pub(super) fn on_unauthorized(&mut self, now: Instant, real: bool) {
        if real {
            self.warn(
                "plugin token refused (401): the token is unknown, revoked or expired; it is \
                 not sent again, a new token in SWL_PLUGIN_TOKEN_FILE is used by itself",
            );
        }
        self.state = State::Unauthorized;
        self.failure = Failure::Unauthorized;
        self.http = 401;
        self.error_nb = Some(now + self.timing.token_recheck_wait);
        self.publish();
    }

    /// The error wait, then doubled for the next error.
    pub(super) fn next_error_wait(&mut self) -> Duration {
        let w = self.error_wait;
        self.error_wait = (w * 2).min(self.timing.error_wait_max);
        w
    }

    pub(super) fn on_create_error(&mut self, e: Error, now: Instant) {
        let (state, failure, http, wait) = match e {
            Error::Unauthorized => return self.on_unauthorized(now, true),
            Error::Token(TokenError::Refused) => return self.on_unauthorized(now, false),
            Error::Forbidden => (
                State::Forbidden,
                Failure::Forbidden,
                403,
                self.timing.forbidden_wait,
            ),
            Error::RateLimited { retry_after } => (
                State::Error,
                Failure::RateLimited,
                429,
                retry_after.map_or(self.timing.rate_limited_wait, |d| self.timing.server(d)),
            ),
            Error::Token(_) => (State::Error, Failure::Token, 0, self.next_error_wait()),
            Error::Transport(_) => (State::Error, Failure::Transport, 0, self.next_error_wait()),
            Error::UnexpectedStatus(code) => {
                (State::Error, Failure::Status, code, self.next_error_wait())
            }
            // Retrying soon cannot help: only a new plugin or a lowered minimum does.
            Error::UpdateRequired => (
                State::Error,
                Failure::Status,
                426,
                self.timing.forbidden_wait,
            ),
            Error::BadAnswer(_) | Error::AnswerTooLarge => {
                (State::Error, Failure::BadAnswer, 0, self.next_error_wait())
            }
            Error::NotFound | Error::NotConfigured(_) | Error::InsecureUrl | Error::BadUrl => {
                (State::Error, Failure::Status, 0, self.next_error_wait())
            }
        };
        match failure {
            Failure::Forbidden => self.warn(&format!(
                "plugin session refused: the account has no access (403); the token is kept, \
                 next try in {:.1} s",
                secs(wait)
            )),
            _ => self.warn(&format!(
                "plugin session request failed: {e}{}; next try in {:.1} s",
                if matches!(
                    e,
                    Error::UnexpectedStatus(_) | Error::RateLimited { .. } | Error::UpdateRequired
                ) {
                    String::new()
                } else {
                    status_suffix(http)
                },
                secs(wait)
            )),
        }
        self.state = state;
        self.failure = failure;
        self.http = http;
        self.error_nb = Some(now + wait.min(MAX_WAIT));
        self.publish();
    }

    /// The current session's renewal is due and its client is connected.
    pub(super) fn renew(&mut self) {
        let now = Instant::now();
        let Some(cur) = self.current.as_ref() else {
            return;
        };
        let id = cur.id;
        if now >= cur.expiry {
            self.stop_renewing(&format!(
                "plugin session renewal stopped: session {id:016x} has expired"
            ));
            return;
        }
        let result = self.client.renew_session(id);
        let now = Instant::now();
        match result {
            Ok(r) => {
                let e = self.timing.server(r.expires_in);
                let after = self.timing.renew_after(e);
                let first = self.timing.renew_retry_first;
                if let Some(cur) = self.current.as_mut() {
                    cur.expiry = now + e;
                    cur.renew_due = now + after;
                    cur.renew_wait = first;
                }
                self.info(&format!(
                    "plugin session renewed: session {id:016x}, expires in {} s",
                    r.expires_in.as_secs()
                ));
            }
            Err(Error::NotFound) => self.stop_renewing(&format!(
                "plugin session renewal stopped: session {id:016x} is gone (404); the ingest \
                 ends its connection and a new session follows"
            )),
            Err(e) => {
                match e {
                    Error::Unauthorized => self.on_unauthorized(now, true),
                    Error::Token(TokenError::Refused) => self.on_unauthorized(now, false),
                    _ => {}
                }
                let max = self.timing.renew_retry_max;
                let retry_after = match e {
                    Error::RateLimited {
                        retry_after: Some(d),
                    } => self.timing.server(d),
                    _ => Duration::ZERO,
                };
                let Some(cur) = self.current.as_mut() else {
                    return;
                };
                let wait = cur.renew_wait.max(retry_after);
                cur.renew_wait = (cur.renew_wait * 2).min(max);
                let next = now + wait;
                let expiry = cur.expiry;
                let http = match e {
                    Error::UnexpectedStatus(c) => c,
                    Error::Unauthorized => 401,
                    Error::Forbidden => 403,
                    Error::RateLimited { .. } => 429,
                    _ => 0,
                };
                let suffix = if matches!(e, Error::UnexpectedStatus(_) | Error::RateLimited { .. })
                {
                    String::new()
                } else {
                    status_suffix(http)
                };
                if next >= expiry {
                    self.stop_renewing(&format!(
                        "plugin session renewal stopped: session {id:016x}: {e}{suffix}; it \
                         expires before the next try"
                    ));
                } else {
                    if let Some(cur) = self.current.as_mut() {
                        cur.renew_due = next;
                    }
                    self.warn(&format!(
                        "plugin session renewal failed: session {id:016x}: {e}{suffix}; next try \
                         in {:.1} s",
                        secs(wait)
                    ));
                }
            }
        }
    }

    pub(super) fn stop_renewing(&mut self, why: &str) {
        if let Some(cur) = self.current.as_mut() {
            cur.renew_stopped = true;
        }
        self.warn(why);
    }

    /// At stop: ends the newest session (a ready one not taken, else the
    /// current one). Older ones were revoked by the newest create.
    pub(super) fn end_newest(&mut self) {
        let ready = lock(&self.shared.ready).take().map(|s| s.session_id);
        let Some(id) = ready.or(self.current.as_ref().map(|c| c.id)) else {
            return;
        };
        match self.end_client.end_session(id) {
            Ok(()) => self.info(&format!("plugin session ended: session {id:016x}")),
            Err(Error::NotFound) => self.info(&format!(
                "plugin session was already over at the end: session {id:016x} (404)"
            )),
            Err(e) => self.warn(&format!("plugin session not ended: session {id:016x}: {e}")),
        }
    }
}
