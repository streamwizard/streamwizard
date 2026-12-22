//! Per-stream-key SRT passphrases (SWIRL-502, module docs of
//! [`srt_in`](super), "Passphrase"): the handshake filter sets the cached
//! passphrase of the caller's stream key on the new socket, without ever
//! waiting on rest-api; misses and stale entries are looked up in the
//! background (`POST /api/ingest-nodes/srt-passphrase`).
//!
//! The cache is keyed by SHA-256 of the stream key, so it holds no raw
//! keys; passphrases live in `SecretString`s and are never logged.

use std::collections::HashSet;

use secrecy::ExposeSecret;
use sha2::{Digest as _, Sha256};

use super::*;

/// A cached passphrase older than this is still used, and refreshed in
/// the background.
pub(super) const REFRESH_AFTER: Duration = Duration::from_secs(60);
/// A handshake's record that `accept_loop` did not take within this
/// (libsrt refused the caller after the filter) is dropped.
const RECORD_TTL: Duration = Duration::from_secs(30);
/// Stream keys cached at most; the oldest goes.
const MAX_CACHED: usize = 4096;
/// Handshake records at most; the oldest goes.
const MAX_RECORDS: usize = 1024;

/// SHA-256 of a stream key.
pub(super) type KeyId = [u8; 32];

pub(super) fn key_id(key: &str) -> KeyId {
    Sha256::digest(key.as_bytes()).into()
}

/// Both none, or the same passphrase.
pub(super) fn same(a: &Option<SecretString>, b: &Option<SecretString>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => a.expose_secret() == b.expose_secret(),
        _ => false,
    }
}

/// How a passphrase changed, for logs (never the value).
pub(super) fn change(was: &Option<SecretString>, now: &Option<SecretString>) -> &'static str {
    match (was, now) {
        (None, Some(_)) => "passphrase turned on",
        (Some(_), None) => "passphrase turned off",
        _ => "passphrase changed",
    }
}

/// The passphrase a session runs with, and its stream key's cache id.
pub(super) struct InUse {
    pub(super) id: KeyId,
    pub(super) pass: Option<SecretString>,
}

struct Entry {
    pass: Option<SecretString>,
    fetched: Instant,
}

pub(super) struct Passphrases {
    cache: Mutex<HashMap<KeyId, Entry>>,
    /// Lookups running.
    in_flight: Mutex<HashSet<KeyId>>,
    /// What each handshake set, by libsrt socket id, until `accept_loop`
    /// takes it.
    used: Mutex<HashMap<i32, (Instant, Option<SecretString>)>>,
    max_cached: usize,
    max_in_flight: usize,
}

impl Passphrases {
    pub(super) fn new(max_in_flight: usize) -> Self {
        Self::with_caps(MAX_CACHED, max_in_flight)
    }

    fn with_caps(max_cached: usize, max_in_flight: usize) -> Self {
        Self {
            cache: Mutex::new(HashMap::new()),
            in_flight: Mutex::new(HashSet::new()),
            used: Mutex::new(HashMap::new()),
            max_cached,
            max_in_flight,
        }
    }

    /// The passphrase a handshake for `id` uses (`None` on a miss: the
    /// authorize enforces it), and whether to look it up (a miss, or an
    /// entry older than [`REFRESH_AFTER`]).
    pub(super) fn handshake(&self, id: &KeyId, now: Instant) -> (Option<SecretString>, bool) {
        match lock(&self.cache).get(id) {
            Some(e) => (
                e.pass.clone(),
                now.saturating_duration_since(e.fetched) >= REFRESH_AFTER,
            ),
            None => (None, true),
        }
    }

    /// Caches `pass` as `id`'s, the oldest entry going when full.
    pub(super) fn store(&self, id: KeyId, pass: Option<SecretString>, now: Instant) {
        self.store_unless_newer(id, pass, now, now);
    }

    /// [`Self::store`], unless the entry was stored after `asked` (an
    /// authorize or re-check answered while this lookup ran: newer data).
    fn store_unless_newer(
        &self,
        id: KeyId,
        pass: Option<SecretString>,
        asked: Instant,
        now: Instant,
    ) {
        let mut c = lock(&self.cache);
        if c.get(&id).is_some_and(|e| e.fetched > asked) {
            return;
        }
        if c.len() >= self.max_cached
            && !c.contains_key(&id)
            && let Some(old) = c.iter().min_by_key(|(_, e)| e.fetched).map(|(k, _)| *k)
        {
            c.remove(&old);
        }
        c.insert(id, Entry { pass, fetched: now });
    }

    /// Marks a lookup of `id` running: false when one already is, or at
    /// the cap.
    fn begin(&self, id: KeyId) -> bool {
        let mut f = lock(&self.in_flight);
        f.len() < self.max_in_flight && f.insert(id)
    }

    /// A lookup's answer (asked at `asked`): a 200 is cached unless newer
    /// data came meanwhile, nothing else. Returns whether the sender's
    /// address is charged (403, an invalid key).
    fn finish(
        &self,
        id: &KeyId,
        answer: Result<Option<SecretString>, ControlError>,
        asked: Instant,
        now: Instant,
    ) -> bool {
        lock(&self.in_flight).remove(id);
        match answer {
            Ok(pass) => {
                self.store_unless_newer(*id, pass, asked, now);
                false
            }
            Err(ControlError::Refused) => true,
            Err(_) => false,
        }
    }

    /// Records what the handshake of libsrt socket `socket` set.
    pub(super) fn record(&self, socket: i32, pass: Option<SecretString>, now: Instant) {
        let mut u = lock(&self.used);
        u.retain(|_, (at, _)| now.saturating_duration_since(*at) < RECORD_TTL);
        if u.len() >= MAX_RECORDS
            && let Some(old) = u.iter().min_by_key(|(_, (at, _))| *at).map(|(k, _)| *k)
        {
            u.remove(&old);
        }
        u.insert(socket, (now, pass));
    }

    /// What the handshake of the accepted socket `socket` set.
    pub(super) fn take(&self, socket: i32) -> Option<SecretString> {
        lock(&self.used).remove(&socket).and_then(|(_, p)| p)
    }
}

/// The authorize's passphrase `pass` (cached now) against the one the
/// handshake set: false (counted, logged) when they differ, and the
/// sender is closed before it publishes. `None` (the field is missing, an
/// older rest-api): accepted as before, nothing compared or cached.
pub(super) fn authorized(
    shared: &Shared,
    id: KeyId,
    used: &Option<SecretString>,
    pass: Option<&Option<SecretString>>,
    owner: RouteOwner,
    peer: Option<SocketAddr>,
) -> bool {
    let Some(pass) = pass else {
        return true;
    };
    shared.passphrases.store(id, pass.clone(), Instant::now());
    if same(used, pass) {
        return true;
    }
    inc(&shared.stats.srt_in_rejected_passphrase);
    if shared.log_allowed() {
        info!(session = %owner, peer = ?peer, reason = change(used, pass), "SRT input: SRT passphrase differs from the handshake's; sender closed");
    }
    false
}

/// Looks `key`'s passphrase up in the background (one lookup per key, at
/// most `max_pending` at once); a 403 charges `charged` in the
/// refused-key budget, as a refused authorize does.
pub(super) fn fetch(shared: &Arc<Shared>, id: KeyId, key: &str, charged: Option<SocketAddr>) {
    if !shared.passphrases.begin(id) {
        return;
    }
    let key = SecretString::from(key);
    let client = shared.control.client();
    let s = shared.clone();
    let asked = Instant::now();
    shared.runtime.spawn(async move {
        let answer = client.srt_passphrase(&key).await;
        drop(key);
        if let Err(e) = &answer
            && s.log_allowed()
        {
            debug!(peer = ?charged, error = %error_chain(e), "SRT input: passphrase lookup failed; nothing cached");
        }
        if s.passphrases.finish(&id, answer, asked, Instant::now())
            && let Some(p) = charged
        {
            lock(&s.refused).charge(p.ip(), Instant::now());
        }
    });
}

#[cfg(test)]
mod tests;
