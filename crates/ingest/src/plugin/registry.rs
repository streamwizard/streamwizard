//! Who gets what: output keys of live phone sessions, plugin
//! subscriptions, slot states and fan-out targets. Pure logic, no I/O
//! (architecture §5.3).
//!
//! - A **feed** is one phone session's registration of its output keys,
//!   from the session's start until its task ends. It is **live** from its
//!   first released frame until then. If two sessions carry the same key,
//!   the newer registration wins (as for the SRT output); until it is live
//!   the older live one still shows, and once it is live the older ones
//!   are superseded for that key for good (a session switch, SWIRL-137). A re-check of
//!   the session may change the feed's keys ([`Registry::set_feed_keys`],
//!   SWIRL-143); an added key counts as a new registration of that key.
//! - A **connection** may subscribe only to the keys of its account
//!   (`allowed`; for dev sessions the file lists them). Slot state: a key
//!   outside the account is [`SlotState::UnknownKey`] (whether it exists
//!   or not), a key whose current feed is live is [`SlotState::Live`] (or
//!   `Degraded`, `Down`, `Recovering` per the feed's outage state,
//!   SWIRL-40), anything else is [`SlotState::Offline`]. A re-check of a looked-up
//!   plugin session may change the account's keys
//!   ([`Registry::set_conn_keys`], SWIRL-222), the connection-side twin of
//!   [`Registry::set_feed_keys`].

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use protocol::{OutputKey, SlotState, SlotStatus, Subscription};

use crate::outage::FeedHealth;

/// A plugin connection (its session id).
pub(crate) type ConnId = u64;
/// A phone session's registration.
pub(crate) type FeedHandle = u64;

#[derive(Debug)]
struct Feed {
    keys: Vec<OutputKey>,
    live: bool,
    /// The session's outage state (SWIRL-40); counts only while live.
    health: FeedHealth,
}

#[derive(Debug, Default)]
struct Conn {
    allowed: HashSet<OutputKey>,
    /// slot → key, the applied subscription set.
    subs: BTreeMap<u8, OutputKey>,
}

/// Result of [`Registry::set_feed_keys`].
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct FeedKeysChange {
    /// Keys the feed got and lost (`OutputKey`'s `Debug` shows no key).
    pub added: Vec<OutputKey>,
    pub removed: Vec<OutputKey>,
    /// Connections whose state may have changed.
    pub changed: BTreeSet<ConnId>,
    /// Per connection the slots that took the feed's frames through a
    /// removed key, slots ascending: they wait for a keyframe again.
    pub cut: Vec<(ConnId, Vec<u8>)>,
    /// The feed is live and an added key gave it a subscriber: it needs a
    /// keyframe request.
    pub keyframe: bool,
    /// Connections whose account has a key the feed lost: they re-check
    /// now, so a rotated key moves on both sides at once (SWIRL-474).
    pub recheck_conns: BTreeSet<ConnId>,
}

impl FeedKeysChange {
    pub(crate) fn is_empty(&self) -> bool {
        self.added.is_empty() && self.removed.is_empty()
    }
}

/// Each key once, in order.
fn unique(keys: &[OutputKey]) -> Vec<OutputKey> {
    let mut unique: Vec<OutputKey> = Vec::new();
    for k in keys {
        if !unique.contains(k) {
            unique.push(k.clone());
        }
    }
    unique
}

/// Result of [`Registry::set_conn_keys`]: slot numbers and counts only.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct ConnKeysChange {
    /// Keys the account got and lost.
    pub added: usize,
    pub removed: usize,
    /// Subscribed slots whose key left the account (now unknown key, no
    /// more media), ascending.
    pub lost_slots: Vec<u8>,
    /// Subscribed slots whose key came into the account (now offline or
    /// live), ascending.
    pub gained_slots: Vec<u8>,
    /// Live feeds that got a gained slot, with the keys (each once): they
    /// want a keyframe, a join (as [`SubscribeOutcome::keyframe`]).
    pub keyframe: BTreeMap<FeedHandle, Vec<OutputKey>>,
    /// Feeds that carry a key the account lost: their sessions re-check
    /// now (SWIRL-474, the twin of [`FeedKeysChange::recheck_conns`]).
    pub recheck_feeds: BTreeSet<FeedHandle>,
}

impl ConnKeysChange {
    #[cfg(test)]
    pub(crate) fn is_empty(&self) -> bool {
        self.added == 0 && self.removed == 0
    }

    /// The slots whose state changed (lost and gained), ascending.
    pub(crate) fn slots(&self) -> Vec<u8> {
        let mut s: Vec<u8> = self
            .lost_slots
            .iter()
            .chain(&self.gained_slots)
            .copied()
            .collect();
        s.sort_unstable();
        s
    }
}

/// Result of [`Registry::set_subscriptions`].
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct SubscribeOutcome {
    /// Live feeds that got a new subscriber, with the keys it joined on
    /// (each once): they want a keyframe, a join (SWIRL-144).
    pub keyframe: BTreeMap<FeedHandle, Vec<OutputKey>>,
}

#[derive(Debug, Default)]
pub(crate) struct Registry {
    feeds: HashMap<FeedHandle, Feed>,
    /// Feeds per key, oldest first; the last one is current.
    by_key: HashMap<OutputKey, Vec<FeedHandle>>,
    conns: HashMap<ConnId, Conn>,
    next: FeedHandle,
}

impl Registry {
    pub(crate) fn add_conn(&mut self, conn: ConnId, allowed: impl IntoIterator<Item = OutputKey>) {
        self.conns.insert(
            conn,
            Conn {
                allowed: allowed.into_iter().collect(),
                subs: BTreeMap::new(),
            },
        );
    }

    /// Forgets a connection (it ended, SWIRL-222).
    pub(crate) fn remove_conn(&mut self, conn: ConnId) {
        self.conns.remove(&conn);
    }

    /// A re-check gave the connection's account other output keys
    /// (SWIRL-222): from now on the connection may subscribe to `allowed`
    /// (the same set in any order is no change). A subscribed slot whose
    /// key left is an unknown key and gets no more frames at once; a slot
    /// whose key came in is offline or live per its feed, and when live it
    /// joins like a new subscriber (a keyframe wish). The applied
    /// subscriptions stay as they are.
    pub(crate) fn set_conn_keys(&mut self, conn: ConnId, allowed: &[OutputKey]) -> ConnKeysChange {
        let mut out = ConnKeysChange::default();
        let Some(c) = self.conns.get(&conn) else {
            return out;
        };
        let new: HashSet<OutputKey> = allowed.iter().cloned().collect();
        if new == c.allowed {
            return out;
        }
        out.added = new.difference(&c.allowed).count();
        out.removed = c.allowed.difference(&new).count();
        let lost: Vec<&OutputKey> = c.allowed.difference(&new).collect();
        out.recheck_feeds = self
            .feeds
            .iter()
            .filter(|(_, f)| f.keys.iter().any(|k| lost.contains(&k)))
            .map(|(&h, _)| h)
            .collect();
        for (&slot, key) in &c.subs {
            match (c.allowed.contains(key), new.contains(key)) {
                (true, false) => out.lost_slots.push(slot),
                (false, true) => {
                    out.gained_slots.push(slot);
                    if let Some(f) = self.current(key)
                        && self.feeds.get(&f).is_some_and(|f| f.live)
                    {
                        let keys = out.keyframe.entry(f).or_default();
                        if !keys.contains(key) {
                            keys.push(key.clone());
                        }
                    }
                }
                _ => {}
            }
        }
        if let Some(c) = self.conns.get_mut(&conn) {
            c.allowed = new;
        }
        out
    }

    fn current(&self, key: &OutputKey) -> Option<FeedHandle> {
        self.by_key.get(key).and_then(|v| v.last().copied())
    }

    fn state_of(&self, conn: &Conn, key: &OutputKey) -> SlotState {
        if !conn.allowed.contains(key) {
            return SlotState::UnknownKey;
        }
        // The newest live feed of the key: a session switch's new feed is
        // not live before its first frame, and the old one still carries
        // the key until then (no Offline flicker, SWIRL-137).
        let live = self.by_key.get(key).and_then(|v| {
            v.iter()
                .rev()
                .filter_map(|f| self.feeds.get(f))
                .find(|f| f.live)
        });
        match live {
            Some(feed) => match feed.health {
                FeedHealth::Live => SlotState::Live,
                FeedHealth::Degraded => SlotState::Degraded,
                FeedHealth::Down => SlotState::Down,
                FeedHealth::Recovering => SlotState::Recovering,
            },
            None => SlotState::Offline,
        }
    }

    /// Slot states of a connection's applied set, slots ascending.
    pub(crate) fn feed_state(&self, conn: ConnId) -> Vec<SlotStatus> {
        let Some(c) = self.conns.get(&conn) else {
            return Vec::new();
        };
        c.subs
            .iter()
            .map(|(&slot, key)| SlotStatus {
                slot,
                state: self.state_of(c, key),
            })
            .collect()
    }

    /// Replaces a connection's subscriptions. Returns the live feeds that
    /// got a new `(slot, key)` (not in the previous set).
    pub(crate) fn set_subscriptions(
        &mut self,
        conn: ConnId,
        entries: &[Subscription],
    ) -> SubscribeOutcome {
        let mut out = SubscribeOutcome::default();
        let Some(c) = self.conns.get(&conn) else {
            return out;
        };
        let new: BTreeMap<u8, OutputKey> =
            entries.iter().map(|s| (s.slot, s.key.clone())).collect();
        for (slot, key) in &new {
            if c.subs.get(slot) == Some(key) || !c.allowed.contains(key) {
                continue;
            }
            if let Some(f) = self.current(key)
                && self.feeds.get(&f).is_some_and(|f| f.live)
            {
                let keys = out.keyframe.entry(f).or_default();
                if !keys.contains(key) {
                    keys.push(key.clone());
                }
            }
        }
        if let Some(c) = self.conns.get_mut(&conn) {
            c.subs = new;
        }
        out
    }

    /// The live feeds behind `slots` of a connection's applied set (a
    /// plugin's `KEYFRAME_REQUEST`). Slots that are not subscribed, have a
    /// key outside the account or whose feed is not live are skipped; two
    /// slots on one feed give it once.
    pub(crate) fn keyframe_feeds(&self, conn: ConnId, slots: &[u8]) -> BTreeSet<FeedHandle> {
        let Some(c) = self.conns.get(&conn) else {
            return BTreeSet::new();
        };
        slots
            .iter()
            .filter_map(|slot| c.subs.get(slot))
            .filter(|key| c.allowed.contains(*key))
            .filter_map(|key| self.current(key))
            .filter(|f| self.feeds.get(f).is_some_and(|f| f.live))
            .collect()
    }

    /// Forgets a connection's subscriptions (idle timeout).
    pub(crate) fn clear_subscriptions(&mut self, conn: ConnId) {
        if let Some(c) = self.conns.get_mut(&conn) {
            c.subs.clear();
        }
    }

    /// Connections with a subscription to one of `keys`.
    fn conns_for(&self, keys: &[OutputKey]) -> BTreeSet<ConnId> {
        self.conns
            .iter()
            .filter(|(_, c)| c.subs.values().any(|k| keys.contains(k)))
            .map(|(&id, _)| id)
            .collect()
    }

    /// Registers a session's output keys (not live yet). Returns the
    /// handle and the connections whose state may have changed.
    pub(crate) fn register_feed(&mut self, keys: &[OutputKey]) -> (FeedHandle, BTreeSet<ConnId>) {
        self.next += 1;
        let handle = self.next;
        let unique = unique(keys);
        for k in &unique {
            self.by_key.entry(k.clone()).or_default().push(handle);
        }
        let changed = self.conns_for(&unique);
        self.feeds.insert(
            handle,
            Feed {
                keys: unique,
                live: false,
                health: FeedHealth::Live,
            },
        );
        (handle, changed)
    }

    /// The feed released its first frame. Older feeds of its keys are
    /// superseded from now on (a session switch): taken off those keys'
    /// stacks, so they are neither shown nor routed, also not after this
    /// one ends (SWIRL-137).
    pub(crate) fn set_live(&mut self, feed: FeedHandle) -> BTreeSet<ConnId> {
        let Some(f) = self.feeds.get_mut(&feed) else {
            return BTreeSet::new();
        };
        if f.live {
            return BTreeSet::new();
        }
        f.live = true;
        let keys = f.keys.clone();
        // Handles grow: older feeds have smaller ones.
        for k in &keys {
            if let Some(v) = self.by_key.get_mut(k) {
                v.retain(|&h| h >= feed);
            }
        }
        self.conns_for(&keys)
    }

    /// The feed's outage state changed (SWIRL-40). Returns the connections
    /// whose slot states may have changed (none while not live).
    pub(crate) fn set_health(&mut self, feed: FeedHandle, health: FeedHealth) -> BTreeSet<ConnId> {
        let Some(f) = self.feeds.get_mut(&feed) else {
            return BTreeSet::new();
        };
        if f.health == health {
            return BTreeSet::new();
        }
        f.health = health;
        if !f.live {
            return BTreeSet::new();
        }
        let keys = f.keys.clone();
        self.conns_for(&keys)
    }

    /// Takes `feed` off the stack of `key`; the one below is current again.
    fn unroute(&mut self, key: &OutputKey, feed: FeedHandle) {
        if let Some(v) = self.by_key.get_mut(key) {
            v.retain(|&h| h != feed);
            if v.is_empty() {
                self.by_key.remove(key);
            }
        }
    }

    /// A newer live feed superseded this one on one of its keys.
    pub(crate) fn is_superseded(&self, feed: FeedHandle) -> bool {
        self.feeds.get(&feed).is_some_and(|f| {
            f.keys
                .iter()
                .any(|k| !self.by_key.get(k).is_some_and(|v| v.contains(&feed)))
        })
    }

    /// The session ended.
    pub(crate) fn unregister_feed(&mut self, feed: FeedHandle) -> BTreeSet<ConnId> {
        let Some(f) = self.feeds.remove(&feed) else {
            return BTreeSet::new();
        };
        for k in &f.keys {
            self.unroute(k, feed);
        }
        self.conns_for(&f.keys)
    }

    /// A re-check gave the session other output keys (SWIRL-143): the feed
    /// carries `keys` from now on (each once; the same set in any order is
    /// no change). A removed key is no longer the feed's: its slots go to
    /// the feed below in the key's stack, if any, else offline. An added
    /// key goes into its stack in registration order (the newest
    /// registration of a key wins, as in [`Self::register_feed`]): the
    /// feed's at once unless a newer feed holds it. Kept keys keep their
    /// place.
    pub(crate) fn set_feed_keys(&mut self, feed: FeedHandle, keys: &[OutputKey]) -> FeedKeysChange {
        let Some(f) = self.feeds.get(&feed) else {
            return FeedKeysChange::default();
        };
        let new = unique(keys);
        let removed: Vec<OutputKey> = f
            .keys
            .iter()
            .filter(|k| !new.contains(k))
            .cloned()
            .collect();
        let added: Vec<OutputKey> = new
            .iter()
            .filter(|k| !f.keys.contains(k))
            .cloned()
            .collect();
        if removed.is_empty() && added.is_empty() {
            return FeedKeysChange::default();
        }
        let cut = self.targets_of(feed, Some(&removed));
        for k in &removed {
            self.unroute(k, feed);
        }
        let live = self.feeds.get(&feed).is_some_and(|f| f.live);
        for k in &added {
            // In registration order (handles grow): a newer feed of the key
            // stays current (SWIRL-137).
            let v = self.by_key.entry(k.clone()).or_default();
            let at = v.partition_point(|&h| h < feed);
            v.insert(at, feed);
            // A live feed supersedes the older ones of a key it adds too.
            if live {
                v.retain(|&h| h >= feed);
            }
        }
        if let Some(f) = self.feeds.get_mut(&feed) {
            f.keys = new;
        }
        let both: Vec<OutputKey> = removed.iter().chain(&added).cloned().collect();
        let changed = self.conns_for(&both);
        let keyframe = !self.targets_of(feed, Some(&added)).is_empty();
        let recheck_conns = self
            .conns
            .iter()
            .filter(|(_, c)| removed.iter().any(|k| c.allowed.contains(k)))
            .map(|(&id, _)| id)
            .collect();
        FeedKeysChange {
            added,
            removed,
            changed,
            cut,
            keyframe,
            recheck_conns,
        }
    }

    /// The keys `feed` carries.
    pub(crate) fn feed_keys(&self, feed: FeedHandle) -> &[OutputKey] {
        self.feeds.get(&feed).map_or(&[][..], |f| &f.keys[..])
    }

    /// Where a frame of `feed` goes: per connection the slots subscribed
    /// to one of its keys for which it is the current feed, slots
    /// ascending. Empty unless the feed is live.
    pub(crate) fn targets(&self, feed: FeedHandle) -> Vec<(ConnId, Vec<u8>)> {
        self.targets_of(feed, None)
    }

    /// [`Self::targets`], with `only`: through these keys only.
    fn targets_of(&self, feed: FeedHandle, only: Option<&[OutputKey]>) -> Vec<(ConnId, Vec<u8>)> {
        let Some(f) = self.feeds.get(&feed) else {
            return Vec::new();
        };
        if !f.live || only.is_some_and(<[OutputKey]>::is_empty) {
            return Vec::new();
        }
        let mut out: Vec<(ConnId, Vec<u8>)> = self
            .conns
            .iter()
            .filter_map(|(&id, c)| {
                let slots: Vec<u8> = c
                    .subs
                    .iter()
                    .filter(|(_, k)| {
                        c.allowed.contains(*k)
                            && f.keys.contains(k)
                            && only.is_none_or(|o| o.contains(k))
                            && self.current(k) == Some(feed)
                    })
                    .map(|(&s, _)| s)
                    .collect();
                (!slots.is_empty()).then_some((id, slots))
            })
            .collect();
        out.sort_by_key(|(id, _)| *id);
        out
    }

    /// Whether `slot` of `conn` currently takes frames of `feed`.
    #[cfg(test)]
    fn routes(&self, conn: ConnId, slot: u8, feed: FeedHandle) -> bool {
        self.targets(feed)
            .iter()
            .any(|(c, slots)| *c == conn && slots.contains(&slot))
    }
}

#[cfg(test)]
mod tests;
