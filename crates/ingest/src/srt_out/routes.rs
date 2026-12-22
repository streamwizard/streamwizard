use super::*;

/// The output key a caller connected with. A secret: `Debug` shows none
/// of it.
pub(super) struct CallerKey(pub(super) Zeroizing<String>);

impl std::fmt::Debug for CallerKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CallerKey(redacted)")
    }
}

#[derive(Debug)]
pub(super) struct Route {
    pub(super) registration: u64,
    pub(super) session: RouteOwner,
    pub(super) tx: mpsc::Sender<Incoming>,
    /// Wakes the session when a newer registration takes a key.
    pub(super) moved: Arc<Notify>,
}

#[derive(Default)]
pub(super) struct Routes {
    /// Registrations per key, oldest first; the last one is current. No
    /// empty stacks: a key without a registration is not in the map.
    // shortcut: the map keys here, in `callers` and in `CallerSlot` are
    // plain `String`s (not zeroized on drop): `Zeroizing` has no `Hash` or
    // `Borrow<str>`, so `&str` lookups would need a newtype. Upgrade when
    // output keys get a shared secret-key type (e.g. with SWIRL-146).
    pub(super) by_key: HashMap<String, Vec<Route>>,
    pub(super) next: u64,
    pub(super) caps: CallerCaps,
    /// Live callers per key ([`CallerSlot`]); no zero entries.
    pub(super) callers: HashMap<String, usize>,
    pub(super) callers_total: usize,
}

/// Keys are secrets: `Debug` shows counts only.
impl std::fmt::Debug for Routes {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Routes")
            .field("keys", &self.by_key.len())
            .field("next", &self.next)
            .field("caps", &self.caps)
            .field("callers_total", &self.callers_total)
            .finish()
    }
}

impl Routes {
    pub(super) fn current(&self, key: &str) -> Option<&Route> {
        self.by_key.get(key).and_then(|v| v.last())
    }

    /// Whether one more caller of `key` fits under both caps.
    pub(super) fn caller_room(&self, key: &str) -> bool {
        self.callers_total < self.caps.node
            && self.callers.get(key).copied().unwrap_or(0) < self.caps.per_key
    }
}

/// One live caller of a key, counted in [`Routes`] until dropped (with the
/// caller's sender thread, or with the caller if it never got one).
pub(super) struct CallerSlot {
    routes: Arc<Mutex<Routes>>,
    key: String,
}

impl CallerSlot {
    /// Takes a slot of `key` if both caps leave room (check and count in
    /// one lock).
    pub(super) fn take(routes: &Arc<Mutex<Routes>>, key: &str) -> Option<Self> {
        let mut r = lock(routes);
        if !r.caller_room(key) {
            return None;
        }
        *r.callers.entry(key.to_owned()).or_default() += 1;
        r.callers_total += 1;
        Some(Self {
            routes: routes.clone(),
            key: key.to_owned(),
        })
    }
}

impl std::fmt::Debug for CallerSlot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CallerSlot(redacted)")
    }
}

impl Drop for CallerSlot {
    // Takes the routes lock: never drop an `Incoming` (or slot) while holding it.
    fn drop(&mut self) {
        let mut r = lock(&self.routes);
        r.callers_total = r.callers_total.saturating_sub(1);
        if let Some(n) = r.callers.get_mut(&self.key) {
            *n -= 1;
            if *n == 0 {
                r.callers.remove(&self.key);
            }
        }
    }
}

/// The output keys of one session, registered until dropped. A phone
/// session changes them when a re-check returns other keys
/// ([`Self::set_keys`], SWIRL-143). `Debug` shows the number of keys.
pub struct Registration {
    pub(super) routes: Arc<Mutex<Routes>>,
    pub(super) keys: Zeroizing<Vec<String>>,
    pub(super) id: u64,
    pub(super) moved: Arc<Notify>,
    /// Older registrations of its keys were superseded ([`Self::supersede_older`]).
    pub(super) superseded_older: bool,
    /// For routes of keys added later.
    pub(super) session: RouteOwner,
    pub(super) tx: mpsc::Sender<Incoming>,
}

impl std::fmt::Debug for Registration {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Registration")
            .field("keys", &format_args!("[{} redacted]", self.keys.len()))
            .field("id", &self.id)
            .field("session", &self.session)
            .finish_non_exhaustive()
    }
}

/// What [`Registration::set_keys`] changed: numbers of keys only (keys are
/// secrets).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct KeyChange {
    pub added: usize,
    pub removed: usize,
}

impl KeyChange {
    pub fn is_empty(&self) -> bool {
        self.added == 0 && self.removed == 0
    }
}

/// The keys an SRT output routes: non-empty, each once, in order.
pub(crate) fn unique_keys(keys: &[String]) -> Vec<String> {
    let mut unique: Vec<String> = Vec::new();
    for k in keys {
        if !k.is_empty() && !unique.contains(k) {
            unique.push(k.clone());
        }
    }
    unique
}

/// Takes `registration`'s entry off the stack of `key`, so the one below
/// is current again; a key without registrations goes.
fn unroute(r: &mut Routes, key: &str, registration: u64) {
    if let Some(stack) = r.by_key.get_mut(key) {
        stack.retain(|e| e.registration != registration);
        if stack.is_empty() {
            r.by_key.remove(key);
        }
    }
}

impl Registration {
    /// The keys this registration routes (normalised as in
    /// [`SrtOutput::register`]).
    pub fn keys(&self) -> &[String] {
        &self.keys
    }

    /// Changes the keys to `keys` (normalised as in [`SrtOutput::register`];
    /// the same set in any order is no change). A removed key stops
    /// routing here at once: new callers of it go to the registration
    /// below in its stack, if any, else are rejected; the session then
    /// closes its callers of it ([`SessionOutput::drop_removed`]). An added
    /// key goes into its stack in registration order (the newest
    /// registration of a key wins, as in [`SrtOutput::register`]): it
    /// routes here at once unless a newer registration holds it, and only
    /// then is the registration it displaces told ([`Self::key_moved`]).
    /// Kept keys keep their place in their stacks.
    pub fn set_keys(&mut self, keys: &[String]) -> KeyChange {
        let new = Zeroizing::new(unique_keys(keys));
        let removed: Vec<&String> = self.keys.iter().filter(|k| !new.contains(k)).collect();
        let added: Vec<&String> = new.iter().filter(|k| !self.keys.contains(k)).collect();
        let change = KeyChange {
            added: added.len(),
            removed: removed.len(),
        };
        if change.is_empty() {
            return change;
        }
        let mut displaced: Vec<Arc<Notify>> = Vec::new();
        let mut r = lock(&self.routes);
        for k in removed {
            unroute(&mut r, k, self.id);
        }
        for k in added {
            // In registration order (ids grow): a newer registration of the
            // key stays current and keeps its callers (SWIRL-137).
            let stack = r.by_key.entry(k.clone()).or_default();
            let at = stack.partition_point(|e| e.registration < self.id);
            if at == stack.len()
                && let Some(prev) = stack.last()
            {
                displaced.push(prev.moved.clone());
            }
            stack.insert(
                at,
                Route {
                    registration: self.id,
                    session: self.session,
                    tx: self.tx.clone(),
                    moved: self.moved.clone(),
                },
            );
            // A session that already sent supersedes the older ones of a
            // key it adds too (SWIRL-137).
            if self.superseded_older {
                stack.retain(|e| e.registration >= self.id);
            }
        }
        drop(r);
        for n in displaced {
            n.notify_one();
        }
        self.keys = new;
        change
    }

    /// The session released its first frame: older registrations of its
    /// keys (a session switch's old session, idling out) are taken off
    /// those keys' stacks for good, so new callers never fall back to them,
    /// also not after this one ends (SWIRL-137). Once per registration.
    pub fn supersede_older(&mut self) {
        if std::mem::replace(&mut self.superseded_older, true) {
            return;
        }
        let mut r = lock(&self.routes);
        // Ids grow: older registrations have smaller ones.
        for k in self.keys.iter() {
            if let Some(stack) = r.by_key.get_mut(k) {
                stack.retain(|e| e.registration >= self.id);
            }
        }
    }

    /// Notified when a newer registration takes one of this one's keys;
    /// the session then calls [`SessionOutput::drop_moved`].
    pub fn key_moved(&self) -> Arc<Notify> {
        self.moved.clone()
    }

    /// Where new callers of `key` go: `None` if to this registration (it is
    /// the newest registration of the key), else the current route, if
    /// any.
    pub(super) fn other_route(
        &self,
        key: &str,
    ) -> Option<Option<(RouteOwner, mpsc::Sender<Incoming>)>> {
        match lock(&self.routes).current(key) {
            Some(r) if r.registration == self.id => None,
            r => Some(r.map(|r| (r.session, r.tx.clone()))),
        }
    }
}

impl Registration {
    /// A newer registration superseded this one on one of its keys
    /// ([`Self::supersede_older`]).
    pub fn is_superseded(&self) -> bool {
        superseded(&lock(&self.routes), &self.keys, self.id)
    }
}

fn superseded(r: &Routes, keys: &[String], registration: u64) -> bool {
    keys.iter().any(|k| {
        !r.by_key
            .get(k)
            .is_some_and(|s| s.iter().any(|e| e.registration == registration))
    })
}

impl Drop for Registration {
    fn drop(&mut self) {
        // Only this registration's entries go: a key another session holds
        // keeps its route, and the one below the top becomes current again.
        let mut r = lock(&self.routes);
        if superseded(&r, &self.keys, self.id) {
            debug!(session = %self.session, "SRT output: registration of a superseded session ends");
        }
        for k in self.keys.iter() {
            unroute(&mut r, k, self.id);
        }
    }
}
