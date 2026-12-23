//! Stream keys rest-api approved a short time ago (SW-829): while it does
//! not answer, a sender whose connection dropped gets in again on them.
//!
//! What is remembered, by SHA-256 of the stream key (never the key itself):
//! the account, the output keys and the SRT passphrase of rest-api's last
//! yes, an open's 201 or a re-check's 200. In memory only, so a restarted
//! ingest knows no key. An approval counts for [`KEEP`] after that yes, or
//! after the last re-check that got no answer while a stream ran on the key,
//! and never longer than [`KEEP_AT_MOST`] after the yes.
//!
//! Any refusal by rest-api ends it: an open or a passphrase lookup that it
//! refuses, a re-check that says the session is revoked. A yes it was asked
//! for before that refusal does not bring the approval back. Turning a key
//! off takes effect with rest-api's next answer, which also ends a running
//! stream ([`late_open`](super::late_open)), or when the approval ends.

use super::passphrase::KeyId;
use super::*;
use crate::control::Authorization;

/// The session of an accepted sender.
pub(super) enum Session {
    /// rest-api opened it.
    Open(Authorization),
    /// rest-api did not answer and the stream key's approval still counts:
    /// the open to ask again.
    Remembered(Approval, AuthorizeRequest),
}

impl Session {
    pub(super) fn id(&self) -> Option<&str> {
        match self {
            Session::Open(a) => Some(&a.session_id),
            Session::Remembered(..) => None,
        }
    }

    pub(super) fn user_id(&self) -> &str {
        match self {
            Session::Open(a) => &a.user_id,
            Session::Remembered(a, _) => &a.user_id,
        }
    }

    pub(super) fn output_keys(&self) -> &[String] {
        match self {
            Session::Open(a) => &a.output_keys,
            Session::Remembered(a, _) => &a.output_keys,
        }
    }

    pub(super) fn take_passphrase(&mut self) -> Option<Option<SecretString>> {
        match self {
            Session::Open(a) => a.srt_passphrase.take(),
            Session::Remembered(a, _) => a.srt_passphrase.take(),
        }
    }

    /// Ends a session that never streamed. Needs a tokio runtime.
    pub(super) fn end(self, control: &StatsBridge, protocol: Protocol) {
        if let Session::Open(auth) = self {
            control.authorized(auth, protocol).end(None, None);
        }
    }
}

/// How long an approval counts after rest-api's yes or a stream on the key.
pub(super) const KEEP: Duration = Duration::from_secs(10 * 60);
/// How long at most after rest-api's yes, however long a stream runs.
pub(super) const KEEP_AT_MOST: Duration = Duration::from_secs(2 * 60 * 60);
/// Keys remembered at most; the one unused for longest goes.
const MAX_KEYS: usize = 4096;

/// What rest-api answered for an approved stream key.
#[derive(Clone)]
pub(super) struct Approval {
    pub(super) user_id: String,
    /// Secrets.
    pub(super) output_keys: Zeroizing<Vec<String>>,
    /// As [`Authorization::srt_passphrase`].
    pub(super) srt_passphrase: Option<Option<SecretString>>,
}

impl From<&Authorization> for Approval {
    fn from(a: &Authorization) -> Self {
        Self {
            user_id: a.user_id.clone(),
            output_keys: a.output_keys.clone(),
            srt_passphrase: a.srt_passphrase.clone(),
        }
    }
}

struct Entry {
    /// When rest-api was asked for its last yes, or refused the key.
    at: Instant,
    /// When a stream last ran on it (at least `at`).
    used: Instant,
    /// `None`: refused at `at`.
    approval: Option<Approval>,
}

impl Entry {
    fn counts(&self, now: Instant) -> bool {
        now.saturating_duration_since(self.used) < KEEP
            && now.saturating_duration_since(self.at) < KEEP_AT_MOST
    }
}

pub(super) struct Approvals {
    keys: Mutex<HashMap<KeyId, Entry>>,
    max_keys: usize,
}

impl Approvals {
    pub(super) fn new() -> Self {
        Self::with_cap(MAX_KEYS)
    }

    fn with_cap(max_keys: usize) -> Self {
        Self {
            keys: Mutex::new(HashMap::new()),
            max_keys,
        }
    }

    /// rest-api's yes to a question asked at `asked`.
    pub(super) fn approve(&self, id: KeyId, approval: Approval, asked: Instant) {
        let mut keys = lock(&self.keys);
        keys.retain(|_, e| e.counts(asked));
        if keys
            .get(&id)
            .is_some_and(|e| e.approval.is_none() && e.at > asked)
        {
            return;
        }
        if keys.len() >= self.max_keys
            && !keys.contains_key(&id)
            && let Some(old) = keys.iter().min_by_key(|(_, e)| e.used).map(|(k, _)| *k)
        {
            keys.remove(&old);
        }
        let entry = Entry {
            at: asked,
            used: asked,
            approval: Some(approval),
        };
        keys.insert(id, entry);
    }

    /// rest-api refused the key, now. Only a key that was approved needs
    /// remembering, so wrong keys take no room.
    pub(super) fn refuse(&self, id: &KeyId, now: Instant) {
        if let Some(e) = lock(&self.keys).get_mut(id) {
            *e = Entry {
                at: now,
                used: now,
                approval: None,
            };
        }
    }

    /// A stream runs on the key and rest-api did not answer about it.
    pub(super) fn used(&self, id: &KeyId, now: Instant) {
        if let Some(e) = lock(&self.keys).get_mut(id) {
            e.used = e.used.max(now);
        }
    }

    /// The approval of a key, while it counts.
    pub(super) fn get(&self, id: &KeyId, now: Instant) -> Option<Approval> {
        let keys = lock(&self.keys);
        let entry = keys.get(id).filter(|e| e.counts(now))?;
        entry.approval.clone()
    }
}

#[cfg(test)]
mod tests;
