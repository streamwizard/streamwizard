//! rest-api lookups of plugin sessions (SWIRL-222, architecture §5.3,
//! research note `swirl-146-plugin-authorization` §6): the
//! dispatcher's state for them and the one place that derives the keys of
//! a looked-up plugin session.
//!
//! - **In flight:** one lookup per id; the dispatcher bounds how many
//!   (`max_pending_lookups`, its own count).
//! - **Negative cache:** a 404 and every error put the id here for
//!   `negative_ttl` (10 s): its datagrams are dropped without another
//!   lookup. A 429's `Retry-After` is only logged. Bounded
//!   (`max_negative_entries`); while full an unknown id gets no lookup.
//! - **Spent:** ids whose keys were derived and are gone (the connection
//!   ended) or that were refused as created before the process start. A
//!   spent id is never looked up or derived again in this process, so the
//!   server → plugin counter is never reused (§4.3). It is forgotten
//!   [`MAX_SESSION_LIFETIME`] + [`SPENT_MARGIN`] after it was spent: by
//!   then rest-api cannot call it valid any more (it renews to at most
//!   now + 24 h, and the plugin renews only while connected; the key
//!   ring's rule, SWIRL-140). Never evicted early: while the dispatcher's
//!   bound is full, new ids get no lookup instead (fail closed). A spent
//!   id of a looked-up session records its user, so the dispatcher can
//!   bound each user's share (`max_spent_per_user`, SWIRL-459); the count
//!   drops when the id is forgotten.
//!
//! No type here prints a secret or an output key.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::Instant;

use protocol::{Role, SessionKeys};
use secrecy::ExposeSecret;
use time::OffsetDateTime;
use tokio::sync::mpsc;

use super::DevSession;
use crate::keyring::{MAX_SESSION_LIFETIME, SPENT_MARGIN};
use crate::session::{LookupError, PluginSession, SessionClient, SessionId};

/// Ids, each until an instant. Entries are inserted with times that do
/// not go backwards (one TTL, or one forget delay), so insertion order is
/// expiry order.
#[derive(Debug, Default)]
struct Timed {
    until: HashMap<u64, Instant>,
    order: VecDeque<(u64, Instant)>,
}

impl Timed {
    fn contains(&self, id: u64, now: Instant) -> bool {
        self.until.get(&id).is_some_and(|&t| now < t)
    }

    fn insert(&mut self, id: u64, until: Instant) {
        self.until.insert(id, until);
        self.order.push_back((id, until));
    }

    /// Drops entries past their time; `removed` gets each dropped id.
    fn prune(&mut self, now: Instant, mut removed: impl FnMut(u64)) {
        while let Some(&(id, t)) = self.order.front() {
            if t > now {
                break;
            }
            self.order.pop_front();
            if self.until.get(&id).is_some_and(|&u| u <= now) {
                self.until.remove(&id);
                removed(id);
            }
        }
    }

    fn len(&self) -> usize {
        self.until.len()
    }
}

/// The dispatcher's lookup state (module docs).
#[derive(Debug, Default)]
pub(crate) struct Lookups {
    pending: HashSet<u64>,
    negative: Timed,
    spent: Timed,
    /// The user of each spent id that has one, and the count per user.
    spent_owner: HashMap<u64, String>,
    spent_per_user: HashMap<String, usize>,
}

impl Lookups {
    pub(crate) fn is_pending(&self, id: u64) -> bool {
        self.pending.contains(&id)
    }

    pub(crate) fn is_negative(&self, id: u64, now: Instant) -> bool {
        self.negative.contains(id, now)
    }

    /// Spent ids are kept until their forget time, so a spent id is spent
    /// whatever `now` the caller has.
    pub(crate) fn is_spent(&self, id: u64) -> bool {
        self.spent.until.contains_key(&id)
    }

    pub(crate) fn start(&mut self, id: u64) {
        self.pending.insert(id);
    }

    pub(crate) fn finish(&mut self, id: u64) {
        self.pending.remove(&id);
    }

    pub(crate) fn negative(&mut self, id: u64, until: Instant) {
        self.negative.insert(id, until);
    }

    /// The id's keys are gone at `now`, or were never derived (refused for
    /// good): never derived again (module docs). Spending a spent id
    /// changes nothing. `user`: the looked-up session's owner.
    pub(crate) fn spend(&mut self, id: u64, now: Instant, user: Option<&str>) {
        if self.is_spent(id) {
            return;
        }
        self.spent
            .insert(id, now + MAX_SESSION_LIFETIME + SPENT_MARGIN);
        if let Some(user) = user {
            self.spent_owner.insert(id, user.to_owned());
            *self.spent_per_user.entry(user.to_owned()).or_default() += 1;
        }
    }

    /// Spent ids of `user` not forgotten yet.
    pub(crate) fn spent_by(&self, user: &str) -> usize {
        self.spent_per_user.get(user).copied().unwrap_or(0)
    }

    pub(crate) fn pending_len(&self) -> usize {
        self.pending.len()
    }

    pub(crate) fn negative_len(&self) -> usize {
        self.negative.len()
    }

    pub(crate) fn spent_len(&self) -> usize {
        self.spent.len()
    }

    /// Drops negative entries past their TTL and spent ids past their
    /// forget time (the dispatcher's 1 s tick).
    pub(crate) fn prune(&mut self, now: Instant) {
        self.negative.prune(now, |_| {});
        let (owner, per_user) = (&mut self.spent_owner, &mut self.spent_per_user);
        self.spent.prune(now, |id| {
            let Some(user) = owner.remove(&id) else {
                return;
            };
            if let Some(n) = per_user.get_mut(&user) {
                *n -= 1;
                if *n == 0 {
                    per_user.remove(&user);
                }
            }
        });
    }
}

/// What a lookup found.
pub(crate) enum Outcome {
    /// The secret stays in its zeroizing box until [`derive`] or the drop
    /// of an unused result.
    Found(Box<PluginSession>),
    NotFound,
    Failed(LookupError),
}

pub(crate) struct LookupDone {
    pub id: SessionId,
    pub outcome: Outcome,
}

/// Looks `id` up in a task of its own and reports to the dispatcher over
/// `tx` (bounded at the number of lookups in flight, so the send never
/// waits). The dispatcher never blocks on HTTP.
pub(crate) fn spawn(client: Arc<SessionClient>, id: SessionId, tx: mpsc::Sender<LookupDone>) {
    tokio::spawn(async move {
        let outcome = match client.lookup_plugin(id).await {
            Ok(Some(s)) => Outcome::Found(Box::new(s)),
            Ok(None) => Outcome::NotFound,
            Err(e) => Outcome::Failed(e),
        };
        // The receiver is gone only during shutdown.
        let _ = tx.send(LookupDone { id, outcome }).await;
    });
}

/// A looked-up session with its keys derived, for its connection.
pub(crate) struct Derived {
    pub session: DevSession,
    pub expires_at: OffsetDateTime,
    pub created_at: OffsetDateTime,
    pub user_id: String,
    pub instance_id: String,
    pub feeds: super::FeedKeys,
}

/// The only place that derives the keys of a rest-api plugin session
/// (`Role::PluginServer`, as `DevEntry::derive` does for the dev file). The
/// dispatcher calls it at most once per id per process (the id is spent
/// when its connection ends). The secret is dropped here; output keys that
/// are not valid are left out.
pub(crate) fn derive(s: PluginSession) -> Derived {
    let PluginSession {
        id,
        secret,
        user_id,
        instance_id,
        output_keys,
        feeds,
        expires_at,
        created_at,
        latency_ms,
        client_build,
        ..
    } = s;
    let keys = SessionKeys::derive(secret.expose_secret(), id.get(), Role::PluginServer);
    drop(secret);
    Derived {
        session: DevSession {
            id,
            keys,
            output_keys: super::valid_keys(&output_keys),
            latency_ms: Some(latency_ms),
            client_build,
        },
        expires_at,
        created_at,
        user_id,
        instance_id,
        feeds: super::feed_keys(&feeds),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn negative_entries_last_one_ttl() {
        let mut l = Lookups::default();
        let t0 = Instant::now();
        let ttl = Duration::from_secs(10);
        l.negative(1, t0 + ttl);
        assert!(l.is_negative(1, t0));
        assert!(l.is_negative(1, t0 + ttl - Duration::from_millis(1)));
        assert!(!l.is_negative(1, t0 + ttl));
        assert!(!l.is_negative(2, t0));
        l.prune(t0 + ttl - Duration::from_millis(1));
        assert_eq!(l.negative_len(), 1);
        // Refreshed before the old one is pruned: kept until the new TTL.
        l.negative(1, t0 + ttl + Duration::from_secs(1));
        l.prune(t0 + ttl);
        assert_eq!(l.negative_len(), 1);
        assert!(l.is_negative(1, t0 + ttl));
        l.prune(t0 + ttl + Duration::from_secs(1));
        assert_eq!(l.negative_len(), 0);
    }

    #[test]
    fn spent_ids_are_kept_a_day_and_five_minutes() {
        let mut l = Lookups::default();
        let t0 = Instant::now();
        l.spend(7, t0, None);
        assert!(l.is_spent(7));
        assert!(!l.is_spent(8));
        let forget = t0 + MAX_SESSION_LIFETIME + SPENT_MARGIN;
        l.prune(forget - Duration::from_secs(1));
        assert!(l.is_spent(7));
        assert_eq!(l.spent_len(), 1);
        l.prune(forget);
        assert!(!l.is_spent(7));
        assert_eq!(l.spent_len(), 0);
    }

    #[test]
    fn spent_ids_count_per_user_until_forgotten() {
        let mut l = Lookups::default();
        let t0 = Instant::now();
        l.spend(1, t0, Some("a"));
        l.spend(2, t0, Some("a"));
        l.spend(4, t0, None);
        l.spend(3, t0 + Duration::from_secs(1), Some("b"));
        // Spending again changes nothing.
        l.spend(1, t0 + Duration::from_secs(9), Some("a"));
        assert_eq!((l.spent_by("a"), l.spent_by("b"), l.spent_len()), (2, 1, 4));
        let forget = t0 + MAX_SESSION_LIFETIME + SPENT_MARGIN;
        l.prune(forget);
        assert_eq!((l.spent_by("a"), l.spent_by("b"), l.spent_len()), (0, 1, 1));
        l.prune(forget + Duration::from_secs(1));
        assert_eq!((l.spent_by("b"), l.spent_len()), (0, 0));
        assert!(l.spent_per_user.is_empty() && l.spent_owner.is_empty());
    }

    #[test]
    fn pending_is_one_per_id() {
        let mut l = Lookups::default();
        l.start(5);
        l.start(5);
        assert!(l.is_pending(5));
        assert_eq!(l.pending_len(), 1);
        l.finish(5);
        assert!(!l.is_pending(5));
        assert_eq!(l.pending_len(), 0);
    }
}
