use super::*;
use tracing::Instrument;

impl Dispatch {
    /// Starts a connection task and puts its queue in the table.
    pub(super) fn spawn(&mut self, setup: ConnSetup, looked_up: Option<LookedUp>) {
        let id = setup.session.id;
        let (tx, rx) = mpsc::channel(self.config.session_queue);
        self.table.insert(id.get(), tx);
        let params = ConnParams {
            setup,
            hub: self.hub.clone(),
            socket: self.socket.clone(),
            limiter: self.limiter.clone(),
            config: self.config.clone(),
            stats: self.stats.clone(),
            looked_up,
        };
        // `user=` on every line of the connection (SWIRL-498); a dev
        // connection has no user.
        let span = match &params.looked_up {
            Some(l) => tracing::info_span!("plugin", user = %l.user_id),
            None => tracing::Span::none(),
        };
        let task = self.tasks.spawn(conn::run(params, rx).instrument(span));
        self.task_ids.insert(task.id(), id);
    }

    /// Whether `src` is over its invalid-packet budget (counted). Asked
    /// only for datagrams that are not of a held id.
    pub(super) fn over_budget(&self, src: SocketAddr, now: Instant) -> bool {
        if lock(&self.limiter).allows(src.ip(), now) {
            return false;
        }
        inc(&self.stats.plugin_rate_limited);
        true
    }

    /// Drops a datagram of an id the ingest does not hold: charges the
    /// source.
    pub(super) fn reject(&mut self, src: SocketAddr, now: Instant, what: &'static str) {
        lock(&self.limiter).charge(src.ip(), now);
        self.note_drop(src, now, what);
    }

    pub(super) fn note_drop(&mut self, src: SocketAddr, now: Instant, what: &'static str) {
        if self.reject_log.allow(now) {
            debug!(src = %src, reason = what, "plugin datagram rejected");
        }
    }

    /// A spent id's datagram: dropped, uncharged, no lookup.
    pub(super) fn drop_spent(&mut self, src: SocketAddr, now: Instant) {
        inc(&self.stats.plugin_unknown_session);
        inc(&self.stats.plugin_keys_spent_dropped);
        self.note_drop(src, now, "plugin session spent");
    }

    pub(super) fn deliver(&mut self, data: &[u8], src: SocketAddr, header: ClearHeader) {
        let Some(tx) = self.table.get(&header.session_id) else {
            return;
        };
        let dg = Datagram {
            buf: data.to_vec(),
            src,
            header,
        };
        match tx.try_send(dg) {
            Ok(()) => {}
            Err(mpsc::error::TrySendError::Full(_)) => inc(&self.stats.plugin_queue_full),
            // The connection just ended; its end is reaped next.
            Err(mpsc::error::TrySendError::Closed(_)) => inc(&self.stats.plugin_pending_dropped),
        }
    }

    /// The dev file for an id without a connection (SWIRL-172): a new
    /// eligible entry gets its connection now.
    pub(super) fn dev_pick_up(&mut self, id: SessionId, now: Instant) -> DevPick {
        let Some(dev) = self.dev.as_mut() else {
            return DevPick::Off;
        };
        match dev.lookup(id, now) {
            Lookup::Found(session) => {
                let setup = self.hub.add_conn(*session);
                self.spawn(setup, None);
                inc(&self.stats.plugin_sessions_added);
                DevPick::Found
            }
            Lookup::Spent => DevPick::Spent,
            Lookup::RateLimited => DevPick::NotRead,
            Lookup::NotFound => DevPick::NotFound,
        }
    }

    pub(super) fn is_spent(&self, id: SessionId) -> bool {
        self.lookups.is_spent(id.get()) || self.dev.as_ref().is_some_and(|d| d.is_spent(id))
    }

    pub(super) fn on_datagram(&mut self, data: &[u8], src: SocketAddr) {
        let now = Instant::now();
        inc(&self.stats.plugin_datagrams_in);
        // 1. The clear header (no crypto). Malformed and id 0 are never held.
        let header = match ClearHeader::decode(data) {
            Ok(h) if data.len() <= MAX_DATAGRAM => h,
            _ => {
                if !self.over_budget(src, now) {
                    inc(&self.stats.plugin_malformed);
                    self.reject(src, now, "malformed");
                }
                return;
            }
        };
        let Some(id) = SessionId::new(header.session_id) else {
            if !self.over_budget(src, now) {
                inc(&self.stats.plugin_unknown_session);
                self.reject(src, now, "session id 0");
            }
            return;
        };
        // 2. Held ids: no budget check, no charge.
        if self.table.contains_key(&id.get()) {
            self.deliver(data, src, header);
            return;
        }
        if self.is_spent(id) {
            self.drop_spent(src, now);
            return;
        }
        if self.lookups.is_pending(id.get()) {
            // A dev entry for it is not delayed by the lookup.
            match self.dev_pick_up(id, now) {
                DevPick::Found => self.deliver(data, src, header),
                DevPick::Spent => self.drop_spent(src, now),
                _ => inc(&self.stats.plugin_pending_dropped),
            }
            return;
        }
        // 3. Not held: the source's budget first.
        if self.over_budget(src, now) {
            return;
        }
        match self.dev_pick_up(id, now) {
            // Not charged, as before SWIRL-222.
            DevPick::Found => {
                self.deliver(data, src, header);
                return;
            }
            DevPick::Spent => {
                self.drop_spent(src, now);
                return;
            }
            // The dev file comes first: no rest-api lookup before it was
            // read for this id.
            DevPick::NotRead => {
                inc(&self.stats.plugin_unknown_session);
                self.reject(
                    src,
                    now,
                    "unknown plugin session (dev file read less than 1 s ago)",
                );
                return;
            }
            DevPick::NotFound | DevPick::Off => {}
        }
        inc(&self.stats.plugin_unknown_session);
        if self.lookups.is_negative(id.get(), now) {
            self.reject(src, now, "unknown plugin session (cached)");
            return;
        }
        self.reject(src, now, "unknown plugin session");
        self.start_lookup(id, now);
    }

    pub(super) fn start_lookup(&mut self, id: SessionId, now: Instant) {
        let c = &self.config;
        let (conns, pending) = (self.table.len(), self.lookups.pending_len());
        let reason = if pending >= c.max_pending_lookups {
            Some("too many lookups in flight")
        } else if conns + pending >= c.max_plugin_conns {
            Some("max_plugin_conns")
        } else if self.lookups.negative_len() >= c.max_negative_entries {
            Some("negative cache full")
        } else if conns + pending + self.lookups.spent_len() >= c.max_known_sessions {
            Some("too many known plugin session ids")
        } else {
            None
        };
        if let Some(reason) = reason {
            inc(&self.stats.plugin_lookups_refused);
            if self.reject_log.allow(now) {
                warn!(
                    plugin = %id,
                    reason,
                    conns,
                    pending,
                    spent = self.lookups.spent_len(),
                    "plugin session lookup refused: at capacity"
                );
            }
            return;
        }
        inc(&self.stats.plugin_lookups);
        self.lookups.start(id.get());
        lookup::spawn(self.client.clone(), id, self.done_tx.clone());
    }

    pub(super) fn on_lookup(&mut self, done: LookupDone) {
        let LookupDone { id, outcome } = done;
        let now = Instant::now();
        self.lookups.finish(id.get());
        let negative_until = now + self.config.negative_ttl;
        match outcome {
            Outcome::Found(s) => {
                // A dev pick-up meanwhile, or spent: the secret is dropped
                // unused.
                if self.table.contains_key(&id.get()) || self.is_spent(id) {
                    debug!(plugin = %id, "plugin session lookup answered for an id that has a connection or is spent; not used");
                    return;
                }
                let fmt = |t: OffsetDateTime| t.format(&Rfc3339).unwrap_or_default();
                if s.protocol_version != PROTOCOL_VERSION {
                    inc(&self.stats.plugin_lookups_refused);
                    warn!(
                        plugin = %id,
                        instance_id = %s.instance_id,
                        user_id = %s.user_id,
                        protocol_version = s.protocol_version,
                        "plugin session uses an unsupported protocol version"
                    );
                    self.lookups.negative(id.get(), negative_until);
                    return;
                }
                let spent = self.lookups.spent_by(&s.user_id);
                if spent >= self.config.max_spent_per_user {
                    inc(&self.stats.plugin_lookups_refused);
                    warn!(
                        plugin = %id,
                        instance_id = %s.instance_id,
                        user_id = %s.user_id,
                        spent,
                        "plugin session refused: max_spent_per_user reached"
                    );
                    self.lookups.negative(id.get(), negative_until);
                    return;
                }
                if s.created_at < self.process_start {
                    // Logged once: the id is spent now, so its packets get
                    // no further lookup.
                    inc(&self.stats.plugin_sessions_before_start);
                    self.lookups.spend(id.get(), now, Some(&s.user_id));
                    warn!(
                        plugin = %id,
                        instance_id = %s.instance_id,
                        user_id = %s.user_id,
                        created_at = %fmt(s.created_at),
                        process_start = %fmt(self.process_start),
                        "plugin session refused: created before this ingest process started, so an \
                         earlier process may have used its keys (restart); the plugin needs a new session"
                    );
                    return;
                }
                if !self.admit(id, &s, now) {
                    return;
                }
                if self.table.len() >= self.config.max_plugin_conns {
                    inc(&self.stats.plugin_lookups_refused);
                    warn!(
                        plugin = %id,
                        instance_id = %s.instance_id,
                        conns = self.table.len(),
                        "plugin session refused: max_plugin_conns reached"
                    );
                    self.lookups.negative(id.get(), negative_until);
                    return;
                }
                let derived = lookup::derive(*s);
                let setup = self.hub.add_conn(derived.session);
                inc(&self.stats.plugin_sessions_looked_up);
                self.owners.insert(
                    id.get(),
                    tenants::Owner {
                        user_id: derived.user_id.clone(),
                        instance_id: derived.instance_id.clone(),
                        created_at: derived.created_at,
                        superseded: false,
                    },
                );
                self.spawn(
                    setup,
                    Some(LookedUp {
                        client: self.client.clone(),
                        expires_at: derived.expires_at,
                        user_id: derived.user_id,
                        instance_id: derived.instance_id,
                        feeds: derived.feeds,
                    }),
                );
            }
            Outcome::NotFound => {
                inc(&self.stats.plugin_lookup_misses);
                debug!(plugin = %id, "plugin session not found");
                self.lookups.negative(id.get(), negative_until);
            }
            Outcome::Failed(e) => {
                inc(&self.stats.plugin_lookup_failures);
                match &e {
                    LookupError::BadLatency(ms) => {
                        inc(&self.stats.plugin_sessions_bad_latency);
                        warn!(
                            plugin = %id,
                            latency_ms = ms,
                            "plugin session refused: its latency_ms is outside 100..=2000 (rest-api \
                             LIVE_PLUGIN_LATENCY_MS misconfigured?)"
                        );
                    }
                    LookupError::Expired => debug!(plugin = %id, "plugin session already expired"),
                    // Cached for negative_ttl like every error.
                    LookupError::RateLimited { retry_after } => warn!(
                        plugin = %id,
                        retry_after_s = retry_after.map(|d| d.as_secs()),
                        "plugin session lookup rate limited by rest-api (HTTP 429)"
                    ),
                    e => warn!(plugin = %id, error = %e.log_text(), "plugin session lookup failed"),
                }
                self.lookups.negative(id.get(), negative_until);
            }
        }
    }

    /// A connection task returned: it leaves the table and the hub, its
    /// keys went with it, and the id is spent.
    pub(super) fn on_conn_end(&mut self, res: Result<(tokio::task::Id, ConnEnd), JoinError>) {
        let (id, reason) = match res {
            Ok((task, end)) => {
                self.task_ids.remove(&task);
                (end.id, end.reason)
            }
            Err(e) => {
                let Some(id) = self.task_ids.remove(&e.id()) else {
                    error!(error = %e, "plugin connection task failed");
                    return;
                };
                error!(plugin = %id, error = %e, "plugin connection task failed");
                (id, ConnEndReason::Failed)
            }
        };
        self.table.remove(&id.get());
        self.hub.remove_conn(id.get());
        let owner = self.owners.remove(&id.get());
        // A superseded one ended because its queue was dropped.
        let reason = match (&owner, reason) {
            (Some(o), ConnEndReason::Shutdown) if o.superseded => ConnEndReason::Revoked,
            _ => reason,
        };
        // A dev id is spent in the dev source already.
        if !self.dev.as_ref().is_some_and(|d| d.is_spent(id)) {
            let user = owner.as_ref().map(|o| o.user_id.as_str());
            self.lookups.spend(id.get(), Instant::now(), user);
        }
        inc(&self.stats.plugin_conns_ended);
        match reason {
            ConnEndReason::Expired => inc(&self.stats.plugin_conns_ended_expired),
            ConnEndReason::Revoked => inc(&self.stats.plugin_conns_ended_revoked),
            ConnEndReason::Unused => inc(&self.stats.plugin_conns_ended_unused),
            ConnEndReason::Failed => inc(&self.stats.plugin_conns_ended_failed),
            ConnEndReason::DevIdle | ConnEndReason::Shutdown => {}
        }
        info!(
            plugin = %id,
            reason = reason.as_str(),
            conns = self.table.len(),
            "plugin connection ended; its id is spent (the plugin needs a new session)"
        );
    }
}
