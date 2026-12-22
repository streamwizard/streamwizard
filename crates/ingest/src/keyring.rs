//! Key state of phone sessions for the life of the process (architecture
//! §4.3, §5.3, SWIRL-128).
//!
//! A session's server keys ([`SessionKeys`], `Role::Server`) hold the
//! server → phone transmit counter and the phone → server replay window.
//! Deriving them a second time from the same secret restarts the counter
//! at 0 (AEAD nonce reuse) and empties the window (every captured phone
//! datagram is accepted again), and the phone's own window then rejects
//! every server packet until the new counter passes the old one. So the
//! [`KeyRing`] is the **only place in the ingest that derives phone
//! session keys**, and it derives them at most once per `session_id` per
//! process:
//!
//! - **Out:** a session task holds the keys as a [`SessionLease`]. A lease
//!   can only be made here and goes back through [`KeyRing::check_in`]
//!   when the task ends.
//! - **Parked:** an idle session's keys, counter and window, kept until the
//!   session returns (re-authorised by a lookup first, as before), expires
//!   (`expires_at`), turns out to be revoked (its return lookup answers
//!   404 or expired), or is evicted because the park is full
//!   (`max_parked_sessions`, oldest first).
//! - **Spent:** the keys are gone (session expired, revoked, failed, shut
//!   down, evicted from the park). The id is never derived again: its
//!   packets are dropped without a lookup, and the phone has to request a
//!   new session. The id is forgotten only when the session can no longer
//!   be valid: after its latest known `expires_at`, at least
//!   [`MAX_SESSION_LIFETIME`] after the derivation, and at least
//!   [`MAX_SESSION_LIFETIME`] + [`SPENT_MARGIN`] after the keys went
//!   (session renewal, SWIRL-140: see [`SPENT_MARGIN`]).
//!
//! All states count against `max_known_sessions`. When the ring is full, a
//! new id gets no keys (its lookup is refused), the same fail-closed rule
//! as the negative cache; ids already in the ring are not affected.
//!
//! **Per user** (SWIRL-460). Each id also counts against its owner's
//! `max_known_sessions_per_user` (the lookup's `user_id`), in every state,
//! until it is forgotten. A user at the cap gets no keys for a new id
//! ([`Refused::UserFull`]), so one account churning sessions cannot fill
//! the ring for every other tenant. Nothing is evicted or forgotten early:
//! replay protection is unchanged.
//!
//! **Restarts** (SWIRL-132). An ingest restart loses all of this, while the
//! phone keeps sending on its session. So the ring derives only sessions
//! created at or after this process started ([`KeyRing::new`]'s
//! `not_before`, rest-api's `created_at`): a session created earlier may
//! have been used by an earlier process. Such a session, and one without a
//! `created_at`, is refused like a spent id and remembered as spent until
//! its `expires_at`; the phone requests a new session.
//!
//! No type here prints key material or a secret.

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::time::Duration;

use protocol::{ClientVersion, Opener, Role, SESSION_SECRET_LEN, Sealer, SessionKeys};
use secrecy::{ExposeSecret, SecretBox};
use time::OffsetDateTime;

use crate::session::SessionId;

/// Longest a session can live: rest-api caps sessions at 24 h (§4.2). An id
/// whose keys are gone is remembered at least this long after its
/// derivation, so it cannot come back with fresh keys while it may still be
/// valid.
pub const MAX_SESSION_LIFETIME: Duration = Duration::from_secs(24 * 60 * 60);

/// How long past [`MAX_SESSION_LIFETIME`] a spent id is remembered, counted
/// from when its keys went (SWIRL-140).
///
/// With session renewal a session can stay valid at rest-api long past
/// both its derivation + 24 h and the `expires_at` the ingest last saw: the
/// phone extends it in place (`POST /api/live/sessions/:id/renew`). So when
/// the keys go (an `Expired` end whose final re-check failed, parked keys
/// dropped at a stale `expires_at`, an eviction from the park, any end that
/// does not park), rest-api may still call the session valid, and
/// forgetting the id then would let the phone's next datagram get a fresh
/// lookup and the keys be derived again: server → phone nonce reuse and a
/// fresh replay window (§4.3).
///
/// Why spend time + 24 h + this margin is enough: rest-api renews only to
/// now + lifetime (at most 24 h, sliding, never further ahead), and the
/// phone renews only while it is connected, i.e. while this ingest answers
/// it. Once the keys are gone the ingest answers nothing on that id, so the
/// phone stops renewing within its 3 s not-connected time; a renewal
/// already in flight at that moment lands within its 10 s request timeout.
/// The last renewal therefore happens within a few seconds of the spend
/// time and cannot move `expires_at` past spend time + 24 h + those
/// seconds. The 5 min cover that, plus clock skew between the database and
/// this node.
pub const SPENT_MARGIN: Duration = Duration::from_secs(5 * 60);

/// A session task's hold on its keys. Only the [`KeyRing`] makes one; it
/// goes back with [`KeyRing::check_in`]. The keys stay in one heap
/// allocation for their whole life, so moving the lease never leaves a
/// copy of the cipher state behind.
pub(crate) struct SessionLease {
    id: SessionId,
    keys: Box<SessionKeys>,
    /// The phone's build from the session's first `LINK_HELLO`
    /// (SWIRL-327); parked with the keys, so a resumed session keeps it.
    client: Option<ClientVersion>,
}

impl SessionLease {
    pub(crate) fn id(&self) -> SessionId {
        self.id
    }

    /// Seals server → phone.
    pub(crate) fn sealer(&self) -> &Sealer {
        &self.keys.sealer
    }

    /// Opens phone → server.
    pub(crate) fn opener(&mut self) -> &mut Opener {
        &mut self.keys.opener
    }

    /// The phone's build ([`crate::features`]): the first one a
    /// `LINK_HELLO` of the session announced, else unknown.
    pub(crate) fn client_build(&self) -> ClientVersion {
        self.client.unwrap_or(crate::features::UNKNOWN_BUILD)
    }

    /// Keeps `v` if no hello came before; returns the kept build and
    /// whether it is `v` from this call.
    pub(crate) fn note_client(&mut self, v: ClientVersion) -> (ClientVersion, bool) {
        let first = self.client.is_none();
        (*self.client.get_or_insert(v), first)
    }
}

impl fmt::Debug for SessionLease {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // SessionKeys' Debug shows role, session and counters, no keys.
        f.debug_struct("SessionLease")
            .field("id", &self.id)
            .field("keys", &self.keys)
            .finish()
    }
}

enum State {
    Out,
    Parked {
        keys: Box<SessionKeys>,
        client: Option<ClientVersion>,
        /// Park order, for evicting the oldest.
        order: u64,
    },
    Spent,
}

struct Entry {
    state: State,
    /// Latest `expires_at` known for the session.
    expires_at: OffsetDateTime,
    /// When a spent entry may be forgotten.
    forget_at: OffsetDateTime,
    /// The session's owner (the lookup's `user_id`), for the per-user count.
    user_id: String,
}

impl Entry {
    /// The keys are gone at `now` (dropping the old state zeroizes them):
    /// the id is spent and remembered until its latest `expires_at`, the
    /// derivation bound already in `forget_at`, and `now` +
    /// [`MAX_SESSION_LIFETIME`] + [`SPENT_MARGIN`], whichever is last. The
    /// one way into [`State::Spent`] for an id whose keys were derived.
    fn spend(&mut self, now: OffsetDateTime) {
        self.state = State::Spent;
        self.forget_at = self
            .forget_at
            .max(self.expires_at)
            .max(now + MAX_SESSION_LIFETIME + SPENT_MARGIN);
    }
}

/// What the ring holds for an id.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum KeyStatus {
    /// Never derived in this process (or forgotten).
    New,
    /// A session task holds the keys.
    Out,
    /// Parked: the session may resume with these keys.
    Parked,
    /// The keys are gone; the id is never derived again.
    Spent,
}

/// Why [`KeyRing::checkout`] gave no keys.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub(crate) enum Refused {
    #[error("the session's keys were already used in this process and are gone")]
    Spent,
    #[error("the session's keys are held by a live session task")]
    Out,
    #[error("too many known sessions (max_known_sessions)")]
    Full,
    /// The session's user already has `max_known_sessions_per_user` ids in
    /// the ring (SWIRL-460).
    #[error("too many known sessions for this user (max_known_sessions_per_user)")]
    UserFull,
    /// Created before this process started: an earlier process may have
    /// used its keys (restart). Remembered as spent.
    #[error("the session was created before this ingest process started")]
    BeforeStart,
    /// The session endpoint gave no `created_at` (rest-api older than
    /// SWIRL-132), so the session may predate this process. Remembered as
    /// spent.
    #[error("the session lookup has no created_at field")]
    NoCreatedAt,
}

/// How [`KeyRing::checkout`] got the keys.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Checkout {
    /// First use of the id: derived from the secret.
    Derived,
    /// Parked keys: counter and replay window continue.
    Resumed,
}

/// What [`KeyRing::check_in`] did with the keys.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CheckIn {
    /// Parked; `evicted` is the oldest parked session that made room (its
    /// keys are dropped, it is spent now).
    Parked { evicted: Option<SessionId> },
    /// Dropped; the id is spent.
    Dropped,
}

/// See the module docs.
pub(crate) struct KeyRing {
    entries: HashMap<u64, Entry>,
    /// Parked ids by park order (oldest first).
    parked: BTreeMap<u64, SessionId>,
    next_order: u64,
    max_known: usize,
    /// Ids in the ring per `user_id` (all states; no zero counts).
    per_user: HashMap<String, usize>,
    max_per_user: usize,
    max_parked: usize,
    /// This process's start: sessions created earlier are never derived.
    not_before: OffsetDateTime,
}

impl KeyRing {
    /// `not_before` is this process's start (wall clock): only sessions
    /// created at or after it are derived.
    pub(crate) fn new(
        max_known: usize,
        max_per_user: usize,
        max_parked: usize,
        not_before: OffsetDateTime,
    ) -> Self {
        Self {
            entries: HashMap::new(),
            parked: BTreeMap::new(),
            next_order: 0,
            max_known: max_known.max(1),
            per_user: HashMap::new(),
            max_per_user: max_per_user.max(1),
            max_parked,
            not_before,
        }
    }

    pub(crate) fn status(&self, id: SessionId) -> KeyStatus {
        match self.entries.get(&id.get()).map(|e| &e.state) {
            None => KeyStatus::New,
            Some(State::Out) => KeyStatus::Out,
            Some(State::Parked { .. }) => KeyStatus::Parked,
            Some(State::Spent) => KeyStatus::Spent,
        }
    }

    /// Ids in the ring (all states).
    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }

    /// Parked sessions.
    pub(crate) fn parked(&self) -> usize {
        self.parked.len()
    }

    /// Whether `reserved` more new ids (lookups in flight) still leave room
    /// for one more.
    pub(crate) fn has_room(&self, reserved: usize) -> bool {
        self.entries.len().saturating_add(reserved) < self.max_known
    }

    /// Keys for a session that rest-api just confirmed: the parked ones if
    /// the session was parked (the secret is dropped unused), otherwise
    /// derived from the secret, once per id, and only if the session was
    /// created at or after this process started (`created_at`; `None` is
    /// refused). A new id also needs room under its `user_id`'s cap. The
    /// secret is dropped here.
    pub(crate) fn checkout(
        &mut self,
        id: SessionId,
        user_id: &str,
        secret: SecretBox<[u8; SESSION_SECRET_LEN]>,
        created_at: Option<OffsetDateTime>,
        expires_at: OffsetDateTime,
        now: OffsetDateTime,
    ) -> Result<(SessionLease, Checkout), Refused> {
        if let Some(entry) = self.entries.get_mut(&id.get()) {
            drop(secret);
            return match std::mem::replace(&mut entry.state, State::Out) {
                State::Parked {
                    keys,
                    client,
                    order,
                } => {
                    self.parked.remove(&order);
                    entry.expires_at = expires_at;
                    entry.forget_at = entry.forget_at.max(expires_at);
                    Ok((SessionLease { id, keys, client }, Checkout::Resumed))
                }
                other => {
                    let refused = match other {
                        State::Out => Refused::Out,
                        _ => Refused::Spent,
                    };
                    entry.state = other;
                    Err(refused)
                }
            };
        }
        if self.entries.len() >= self.max_known {
            return Err(Refused::Full);
        }
        let owned = self.per_user.get(user_id).copied().unwrap_or(0);
        if owned >= self.max_per_user {
            drop(secret);
            return Err(Refused::UserFull);
        }
        // Counted for every insert below; released when the entry is
        // forgotten (`prune`).
        *self.per_user.entry(user_id.to_owned()).or_default() += 1;
        // No margin: a session created shortly before this process started
        // may have been used by the previous one.
        let refused = match created_at {
            None => Some(Refused::NoCreatedAt),
            Some(c) if c < self.not_before => Some(Refused::BeforeStart),
            Some(_) => None,
        };
        if let Some(refused) = refused {
            drop(secret);
            // Spent: its packets are dropped without another lookup. Nothing
            // was derived, and a later lookup would be refused the same way,
            // so it may be forgotten at its expiry.
            self.entries.insert(
                id.get(),
                Entry {
                    state: State::Spent,
                    expires_at,
                    forget_at: expires_at,
                    user_id: user_id.to_owned(),
                },
            );
            return Err(refused);
        }
        // The one derivation of phone session keys in the ingest.
        let keys = Box::new(SessionKeys::derive(
            secret.expose_secret(),
            id.get(),
            Role::Server,
        ));
        drop(secret);
        self.entries.insert(
            id.get(),
            Entry {
                state: State::Out,
                expires_at,
                forget_at: expires_at.max(now + MAX_SESSION_LIFETIME),
                user_id: user_id.to_owned(),
            },
        );
        Ok((
            SessionLease {
                id,
                keys,
                client: None,
            },
            Checkout::Derived,
        ))
    }

    /// Takes the keys back from an ended session task. `park` (an idle end)
    /// parks them unless the session has expired; otherwise they are
    /// dropped and the id is spent. `expires_at` is the latest one the task
    /// knew (re-checks may move it).
    pub(crate) fn check_in(
        &mut self,
        lease: SessionLease,
        park: bool,
        expires_at: OffsetDateTime,
        now: OffsetDateTime,
    ) -> CheckIn {
        let SessionLease { id, keys, client } = lease;
        let Some(entry) = self.entries.get_mut(&id.get()) else {
            // Not from this ring (cannot happen: leases are made here and
            // out entries are never pruned). Dropping is the safe answer.
            return CheckIn::Dropped;
        };
        entry.expires_at = expires_at;
        entry.forget_at = entry.forget_at.max(expires_at);
        if !(park && matches!(entry.state, State::Out) && expires_at > now && self.max_parked > 0) {
            drop(keys);
            entry.spend(now);
            return CheckIn::Dropped;
        }
        let order = self.next_order;
        self.next_order += 1;
        entry.state = State::Parked {
            keys,
            client,
            order,
        };
        self.parked.insert(order, id);
        let evicted = if self.parked.len() > self.max_parked {
            self.parked.pop_first().map(|(_, old)| {
                if let Some(e) = self.entries.get_mut(&old.get()) {
                    e.spend(now);
                }
                old
            })
        } else {
            None
        };
        CheckIn::Parked { evicted }
    }

    /// A session task failed at `now` and its keys went with it: the id is
    /// spent.
    pub(crate) fn lost(&mut self, id: SessionId, now: OffsetDateTime) {
        if let Some(e) = self.entries.get_mut(&id.get())
            && matches!(e.state, State::Out)
        {
            e.spend(now);
        }
    }

    /// rest-api no longer knows the session (404, expired) at `now`: drops
    /// parked keys. Returns whether there were any. (A 404 is not final for
    /// every cause, e.g. a lost plan that comes back, so the id is kept as
    /// long as after any other spend.)
    pub(crate) fn revoke(&mut self, id: SessionId, now: OffsetDateTime) -> bool {
        let Some(e) = self.entries.get_mut(&id.get()) else {
            return false;
        };
        let State::Parked { order, .. } = e.state else {
            return false;
        };
        self.parked.remove(&order);
        // Dropping the parked state zeroizes the keys.
        e.spend(now);
        true
    }

    /// Drops parked keys of sessions past `expires_at` and forgets spent
    /// ids that can no longer be valid. Returns how many parked sessions
    /// were dropped.
    pub(crate) fn prune(&mut self, now: OffsetDateTime) -> usize {
        let parked = &mut self.parked;
        let per_user = &mut self.per_user;
        let mut dropped = 0;
        // The only place an entry leaves the ring.
        self.entries.retain(|_, e| match &e.state {
            State::Parked { order, .. } if e.expires_at <= now => {
                parked.remove(order);
                e.spend(now);
                dropped += 1;
                true
            }
            State::Spent if e.forget_at <= now => {
                if let Some(n) = per_user.get_mut(&e.user_id) {
                    *n -= 1;
                    if *n == 0 {
                        per_user.remove(&e.user_id);
                    }
                }
                false
            }
            _ => true,
        });
        dropped
    }
}

#[cfg(test)]
mod tests;
