//! The session re-check of an SRT input session (SWIRL-457, module docs
//! of [`srt_in`](super), "Re-check"): every `recheck_interval` the relay
//! thread starts a lookup on the runtime and polls its answer, never
//! waiting on it.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, TryRecvError, channel};

use super::passphrase::{InUse, change, same};
use super::*;
use crate::session::{LookupError, SessionLookup};
use crate::srt_out::unique_keys;
use tracing::Instrument;

type Answer = Result<Option<SessionLookup>, LookupError>;

/// What an answered re-check asks of the relay.
pub(super) enum Change {
    /// rest-api answered 404, or another SRT passphrase (SWIRL-502): the
    /// session ends.
    Revoked,
    /// The output keys changed to these (unique, non-empty). Secrets.
    Keys(Zeroizing<Vec<String>>),
}

pub(super) struct Recheck {
    /// The `ingest_sessions` row id.
    session_id: String,
    /// The output keys in effect (unique, non-empty). Secrets.
    keys: Zeroizing<Vec<String>>,
    next: Instant,
    pending: Option<Receiver<Answer>>,
    /// The plugin feed's [`recheck_wanted`](crate::plugin::PluginFeed::recheck_wanted)
    /// flag: a plugin connection lost one of our keys, re-check now
    /// (SWIRL-474). `None` without a plugin feed.
    early: Option<Arc<AtomicBool>>,
    /// The SRT passphrase the session runs with (SWIRL-502).
    pass: InUse,
}

impl Recheck {
    pub(super) fn new(
        session_id: String,
        keys: &[String],
        interval: Duration,
        early: Option<Arc<AtomicBool>>,
        pass: InUse,
    ) -> Self {
        Self {
            session_id,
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
        let Some(rx) = &self.pending else {
            let early = self
                .early
                .as_ref()
                .is_some_and(|f| f.swap(false, Ordering::Relaxed));
            if early || now >= self.next {
                self.start(shared);
            }
            return None;
        };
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
                inc(&shared.stats.srt_in_revoked);
                info!(session = %owner, ingest_session = %self.session_id, "SRT input: session no longer valid on rest-api (revoked); sender closed");
                Some(Change::Revoked)
            }
            Ok(Some(SessionLookup {
                output_keys: keys,
                srt_passphrase,
            })) => {
                // A missing field (an older rest-api): nothing to compare.
                if let Some(pass) = srt_passphrase {
                    let changed = !same(&self.pass.pass, &pass);
                    let why = change(&self.pass.pass, &pass);
                    shared.passphrases.store(self.pass.id, pass, now);
                    if changed {
                        inc(&shared.stats.srt_in_revoked);
                        info!(session = %owner, ingest_session = %self.session_id, reason = why, "SRT input: the stream key's SRT passphrase changed (revoked); sender closed");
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

    fn start(&mut self, shared: &Shared) {
        inc(&shared.stats.srt_in_rechecks);
        let (tx, rx) = channel();
        let client = shared.control.client();
        let id = self.session_id.clone();
        // The sender's span (its thread's): its lines name the user.
        let span = tracing::Span::current();
        shared.runtime.spawn(
            async move {
                let _ = tx.send(client.lookup_ingest_session(&id).await);
            }
            .instrument(span),
        );
        self.pending = Some(rx);
    }
}
