use super::*;

impl PluginHub {
    /// A hub with one connection per session; `queue` frames may wait per
    /// connection.
    pub(crate) fn new(sessions: Vec<DevSession>, queue: usize) -> (Arc<Self>, Vec<ConnSetup>) {
        let hub = Arc::new(Self {
            inner: Mutex::new(HubInner {
                registry: Registry::default(),
                sinks: HashMap::new(),
                keyframe: HashMap::new(),
                kf_pending: KeyframePending::default(),
                feed_recheck: HashMap::new(),
            }),
            stats: Mutex::new(HashMap::new()),
            queue: queue.max(1),
        });
        let setups = sessions.into_iter().map(|s| hub.add_conn(s)).collect();
        (hub, setups)
    }

    /// One more connection, also while the hub runs (a dev session picked
    /// up later, SWIRL-172). The caller makes sure the id is new.
    pub(crate) fn add_conn(&self, session: DevSession) -> ConnSetup {
        let id = session.id.get();
        let (tx, rx) = mpsc::channel(self.queue);
        let sink = ConnSink {
            media: tx,
            state_changed: Arc::new(Notify::new()),
            overflow: Arc::new(AtomicBool::new(false)),
            stats: Arc::new(ConnStats::default()),
            recheck: Arc::new(AtomicBool::new(false)),
        };
        let setup = ConnSetup {
            media: rx,
            state_changed: sink.state_changed.clone(),
            overflow: sink.overflow.clone(),
            stats: sink.stats.clone(),
            recheck: sink.recheck.clone(),
            session,
        };
        let mut inner = lock(&self.inner);
        inner
            .registry
            .add_conn(id, setup.session.output_keys.iter().cloned());
        lock(&self.stats).insert(id, sink.stats.clone());
        inner.sinks.insert(id, sink);
        setup
    }

    /// Counters of the plugin connection with this session id.
    pub fn conn_stats(&self, id: SessionId) -> Option<Arc<ConnStats>> {
        lock(&self.stats).get(&id.get()).cloned()
    }

    /// Registers a session's output keys: a phone session, or an SRT input
    /// session (SWIRL-165, whose keyframe notifications nobody can act on:
    /// the session only counts them). `None` without valid keys. `latency`
    /// is the session's budget: a plugin keyframe request for the feed
    /// stays pending at most `latency` + 1 s without a keyframe
    /// ([`kf_pending`]).
    pub(crate) fn register_feed(
        self: &Arc<Self>,
        session: impl Into<RouteOwner>,
        keys: &[String],
        latency: Duration,
    ) -> Option<PluginFeed> {
        let session = session.into();
        let keys = valid_keys(keys);
        if keys.is_empty() {
            return None;
        }
        let keyframe = Arc::new(Notify::new());
        let recheck = Arc::new(AtomicBool::new(false));
        let mut inner = lock(&self.inner);
        let (handle, changed) = inner.registry.register_feed(&keys);
        inner.keyframe.insert(
            handle,
            FeedKeyframe {
                notify: keyframe.clone(),
                timeout: latency + KEYFRAME_PENDING_SLACK,
                wishes: KeyframeWishes::default(),
            },
        );
        inner.feed_recheck.insert(handle, recheck.clone());
        inner.notify(&changed);
        drop(inner);
        debug!(session = %session, keys = keys.len(), "plugin feed registered");
        Some(PluginFeed {
            hub: self.clone(),
            session,
            handle,
            keys: keys.into(),
            keyframe,
            recheck,
            live: false,
        })
    }

    /// Forgets an ended connection (SWIRL-222): its registry entry, its
    /// media sink and its counters. Its queued frames are dropped with the
    /// sink.
    pub(crate) fn remove_conn(&self, conn: ConnId) {
        let mut inner = lock(&self.inner);
        inner.registry.remove_conn(conn);
        inner.sinks.remove(&conn);
        drop(inner);
        lock(&self.stats).remove(&conn);
    }

    pub(crate) fn set_subscriptions(&self, conn: ConnId, entries: &[Subscription]) {
        let mut inner = lock(&self.inner);
        let out = inner.registry.set_subscriptions(conn, entries);
        inner.wish_joins(out.keyframe);
    }

    /// A re-check gave the connection's account other output keys
    /// (SWIRL-222, [`Registry::set_conn_keys`]). A slot that gained a live
    /// feed joins it (a keyframe wish, as [`Self::set_subscriptions`]). A
    /// feed that still carries a lost key re-checks now (SWIRL-474).
    pub(crate) fn set_conn_keys(&self, conn: ConnId, keys: &[OutputKey]) -> ConnKeysChange {
        let mut inner = lock(&self.inner);
        let mut change = inner.registry.set_conn_keys(conn, keys);
        inner.wish_joins(std::mem::take(&mut change.keyframe));
        for f in &change.recheck_feeds {
            if let Some(flag) = inner.feed_recheck.get(f) {
                flag.store(true, Ordering::Relaxed);
            }
        }
        change
    }

    /// A plugin's `KEYFRAME_REQUEST`: each live feed behind `slots` asks
    /// its phone for a keyframe, through the same path (and the same
    /// limits per session, [`crate::keyframe_policy`]) as a new subscriber
    /// or SRT caller, as a repair (no join budget), unless a plugin request
    /// for it is still pending ([`kf_pending`]; `hold` is how long a
    /// released keyframe needs to reach this connection). Returns
    /// `(asked, deduped)` feed counts.
    pub(crate) fn request_keyframes(
        &self,
        conn: ConnId,
        slots: &[u8],
        now: Instant,
        hold: Duration,
    ) -> (usize, usize) {
        let inner = &mut *lock(&self.inner);
        let feeds = inner.registry.keyframe_feeds(conn, slots);
        let (mut asked, mut deduped) = (0, 0);
        for f in feeds {
            let Some(k) = inner.keyframe.get_mut(&f) else {
                continue;
            };
            if inner.kf_pending.request(f, now, hold, k.timeout) {
                k.wishes.repair = true;
                k.notify.notify_one();
                asked += 1;
            } else {
                deduped += 1;
            }
        }
        (asked, deduped)
    }

    pub(crate) fn clear_subscriptions(&self, conn: ConnId) {
        lock(&self.inner).registry.clear_subscriptions(conn);
    }

    pub(crate) fn feed_state(&self, conn: ConnId) -> Vec<SlotStatus> {
        lock(&self.inner).registry.feed_state(conn)
    }
}
