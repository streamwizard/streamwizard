//! The session re-check of an SRT input session (SWIRL-457, module docs
//! of [`srt_in`](super), "Re-check"): every `recheck_interval` the relay
//! thread starts a lookup on the runtime and polls its answer, never
//! waiting on it. A session that rest-api did not open yet
//! ([`late_open`](super::late_open)) is looked up as soon as it did.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, TryRecvError, channel};

use super::approvals::Approval;
use super::late_open::LateOpen;
use super::passphrase::{InUse, change, same};
use super::*;
use crate::control::Authorization;
use crate::session::{LookupError, SessionLookup};
use crate::srt_out::unique_keys;
use tracing::Instrument;

type Answer = Result<Option<SessionLookup>, LookupError>;

/// The session at rest-api.
pub(super) enum Link {
    /// Its `ingest_sessions` row id.
    Open(String),
    Opening(LateOpen),
}

/// What an answered re-check asks of the relay.
pub(super) enum Change {
    /// rest-api answered 404, or another SRT passphrase (SWIRL-502), or
    /// refused to open the session late: it ends.
    Revoked,
    /// rest-api opened the session late: it is reported from now on.
    Opened(Authorization),
    /// The output keys changed to these (unique, non-empty). Secrets.
    Keys(Zeroizing<Vec<String>>),
}

pub(super) struct Recheck {
    link: Link,
    /// The output keys in effect (unique, non-empty). Secrets.
    keys: Zeroizing<Vec<String>>,
    next: Instant,
    /// The lookup in flight, and when it was started.
    pending: Option<(Receiver<Answer>, Instant)>,
    /// The plugin feed's [`recheck_wanted`](crate::plugin::PluginFeed::recheck_wanted)
    /// flag: a plugin connection lost one of our keys, re-check now
    /// (SWIRL-474). `None` without a plugin feed.
    early: Option<Arc<AtomicBool>>,
    /// The SRT passphrase the session runs with (SWIRL-502).
    pass: InUse,
}

impl Recheck {
    pub(super) fn new(
        link: Link,
        keys: &[String],
        interval: Duration,
        early: Option<Arc<AtomicBool>>,
        pass: InUse,
    ) -> Self {
        Self {
            link,
            keys: Zeroizing::new(unique_keys(keys)),
            next: Instant::now() + interval,
            pending: None,
            early,
            pass,
        }
    }

    /// Starts a re-check when one is due, and takes the answer of the one
    /// in flight, if it came.
    pub(super) fn poll(
        &mut self,
        shared: &Shared,
        owner: RouteOwner,
        now: Instant,
    ) -> Option<Change> {
        if let Link::Opening(open) = &mut self.link {
            let answer = open.poll();
            return self.opened(answer, shared, owner, now);
        }
        let Some((rx, asked)) = &self.pending else {
            let early = self
                .early
                .as_ref()
                .is_some_and(|f| f.swap(false, Ordering::Relaxed));
            if early || now >= self.next {
                self.start(shared, now);
            }
            return None;
        };
        let asked = *asked;
        let answer = match rx.try_recv() {
            Ok(a) => a,
            Err(TryRecvError::Empty) => return None,
            // The runtime is gone (process ending): try again later.
            Err(TryRecvError::Disconnected) => {
                self.pending = None;
                self.next = now + shared.settings.recheck_interval;
                return None;
            }
        };
        self.pending = None;
        self.next = now + shared.settings.recheck_interval;
        match answer {
            Ok(None) => {
                shared.approvals.refuse(&self.pass.id, now);
                inc(&shared.stats.srt_in_revoked);
                info!(session = %owner, ingest_session = self.session_id(), "SRT input: session no longer valid on rest-api (revoked); sender closed");
                Some(Change::Revoked)
            }
            Ok(Some(SessionLookup {
                output_keys: keys,
                srt_passphrase,
            })) => {
                let approval = Approval {
                    user_id: self.pass.user_id.clone(),
                    output_keys: keys.clone(),
                    srt_passphrase: srt_passphrase.clone(),
                };
                shared.approvals.approve(self.pass.id, approval, asked);
                // A missing field (an older rest-api): nothing to compare.
                if let Some(pass) = srt_passphrase {
                    let changed = !same(&self.pass.pass, &pass);
                    let why = change(&self.pass.pass, &pass);
                    shared.passphrases.store(self.pass.id, pass, now);
                    if changed {
                        inc(&shared.stats.srt_in_revoked);
                        info!(session = %owner, ingest_session = self.session_id(), reason = why, "SRT input: the stream key's SRT passphrase changed (revoked); sender closed");
                        return Some(Change::Revoked);
                    }
                }
                let new = Zeroizing::new(unique_keys(&keys));
                let added = new.iter().filter(|k| !self.keys.contains(k)).count();
                let removed = self.keys.iter().filter(|k| !new.contains(k)).count();
                if added == 0 && removed == 0 {
                    return None;
                }
                info!(session = %owner, added, removed, total = new.len(), "SRT input: session output keys changed");
                self.keys = new.clone();
                Some(Change::Keys(new))
            }
            // A transient rest-api problem doesn't end a live stream.
            Err(e) => {
                shared.approvals.used(&self.pass.id, now);
                inc(&shared.stats.srt_in_recheck_failures);
                // Node health, as a phone session's re-check counts it.
                if crate::health::lookup_error(&e) {
                    inc(&shared.stats.lookup_errors);
                }
                warn!(session = %owner, error = %e.log_text(), "SRT input: session re-check failed; session goes on");
                None
            }
        }
    }

    /// `answer`: of the open that is asked again until rest-api answers.
    fn opened(
        &mut self,
        answer: Option<Result<Authorization, ControlError>>,
        shared: &Shared,
        owner: RouteOwner,
        now: Instant,
    ) -> Option<Change> {
        match answer {
            None => {
                if now >= self.next {
                    self.next = now + shared.settings.recheck_interval;
                    shared.approvals.used(&self.pass.id, now);
                }
                None
            }
            Some(Ok(mut auth)) => {
                // The re-check below compares it; the report needs none.
                auth.srt_passphrase = None;
                tracing::Span::current().record("ingest_session", &auth.session_id);
                info!(session = %owner, "SRT input: rest-api answers again; session opened");
                self.link = Link::Open(auth.session_id.clone());
                // Its keys or passphrase may have changed since the approval.
                self.next = now;
                Some(Change::Opened(auth))
            }
            Some(Err(e)) => {
                shared.approvals.refuse(&self.pass.id, now);
                inc(&shared.stats.srt_in_revoked);
                info!(session = %owner, error = %error_chain(&e), "SRT input: rest-api answers again and refuses the session (revoked); sender closed");
                Some(Change::Revoked)
            }
        }
    }

    fn session_id(&self) -> Option<&str> {
        match &self.link {
            Link::Open(id) => Some(id),
            Link::Opening(_) => None,
        }
    }

    /// The session ends. One that rest-api opened meanwhile still needs its
    /// report and end.
    pub(super) fn stop(self) -> Option<Authorization> {
        match self.link {
            Link::Open(_) => None,
            Link::Opening(open) => open.stop(),
        }
    }

    fn start(&mut self, shared: &Shared, now: Instant) {
        let Some(id) = self.session_id().map(str::to_owned) else {
            return;
        };
        inc(&shared.stats.srt_in_rechecks);
        let (tx, rx) = channel();
        let client = shared.control.client();
        // The sender's span (its thread's): its lines name the user.
        let span = tracing::Span::current();
        shared.runtime.spawn(
            async move {
                let _ = tx.send(client.lookup_ingest_session(&id).await);
            }
            .instrument(span),
        );
        self.pending = Some((rx, now));
    }
}
