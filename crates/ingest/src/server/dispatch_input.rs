use super::*;

impl Dispatcher {
    /// The dispatcher woke `late` after its heartbeat asked (SWIRL-268).
    pub(super) fn on_stall(&mut self, late: Duration, now: Instant) {
        inc(&self.stats.dispatcher_stalls);
        let ms = late.as_millis() as u64;
        self.stats.stall_max_ms.fetch_max(ms, Ordering::Relaxed);
        if let Some(suppressed) = self.stall_log.allow(now) {
            warn!(
                event_loop = "dispatcher",
                late_ms = ms,
                stalls = self.stats.dispatcher_stalls.load(Ordering::Relaxed),
                not_logged = suppressed,
                "event loop woke late (stall): the ingest did not run; the kernel buffered or dropped what came meanwhile"
            );
        }
    }

    pub(super) fn charge(&self, src: SocketAddr, now: Instant) {
        lock(&self.limiter).charge(src.ip(), now);
    }

    /// Whether `src` is over its invalid-packet budget (counted as
    /// `rate_limited`). Asked only for datagrams that are not of a held id.
    pub(super) fn over_budget(&self, src: SocketAddr, now: Instant) -> bool {
        if lock(&self.limiter).allows(src.ip(), now) {
            return false;
        }
        inc(&self.stats.rate_limited);
        true
    }

    /// Drops a datagram of an id the ingest does not hold: charges the
    /// source.
    pub(super) fn reject(&mut self, src: SocketAddr, now: Instant, what: &'static str) {
        self.charge(src, now);
        self.note_drop(src, now, what);
    }

    /// Logs a dropped datagram (at most 10 lines per second).
    pub(super) fn note_drop(&mut self, src: SocketAddr, now: Instant, what: &'static str) {
        if self.reject_log.allow(now) {
            debug!(src = %src, reason = what, "datagram rejected");
        }
    }

    pub(super) fn on_datagram(&mut self, data: &[u8], src: SocketAddr) {
        let now = Instant::now();
        inc(&self.stats.datagrams_in);
        // 0. A region ping echo (§4.4): answered before anything else.
        if let Some(nonce) = echo_request(data) {
            self.on_echo(nonce, src, now);
            return;
        }
        // 1. The clear header (no crypto). Malformed and id 0 are never held.
        let header = match ClearHeader::decode(data) {
            Ok(h) if data.len() <= MAX_DATAGRAM => h,
            _ => {
                if !self.over_budget(src, now) {
                    inc(&self.stats.malformed);
                    self.reject(src, now, "malformed");
                }
                return;
            }
        };
        let Some(id) = SessionId::new(header.session_id) else {
            if !self.over_budget(src, now) {
                inc(&self.stats.unknown_session);
                self.reject(src, now, "session id 0");
            }
            return;
        };
        // 2. A held id (session table or key ring): no budget check, no
        // charge, so what a neighbour on the same address sends never touches
        // a running or resuming session (SWIRL-178).
        if self.on_held(id, data, src, header, now) {
            return;
        }
        // 3. Not held (new or negative-cached): the source's budget, then
        // the charge.
        if self.over_budget(src, now) {
            return;
        }
        inc(&self.stats.unknown_session);
        if self.negative.contains(id.get(), now) {
            self.reject(src, now, "unknown session (cached)");
            return;
        }
        if !self.has_lookup_room(id, now) {
            self.reject(src, now, "unknown session");
            return;
        }
        // The lookup budget of new ids (SWIRL-179). Over it: no charge, no
        // negative entry; the phone resends its hello.
        let ticket = match self.lookup_budget.try_start(src.ip(), now) {
            Ok(ticket) => ticket,
            Err(over) => {
                inc(&self.stats.lookups_budget_dropped);
                if self.budget_log.allow(now) {
                    warn!(
                        src = %src,
                        limit = over.as_str(),
                        "new session id not looked up: lookup budget used up (rate-limited log)"
                    );
                }
                return;
            }
        };
        self.reject(src, now, "unknown session");
        self.spawn_lookup(id, Some(ticket));
    }

    /// Answers a region ping echo within the echo budget; never blocks (a
    /// full send buffer drops the reply) and never charges the source's
    /// invalid-packet budget.
    fn on_echo(&mut self, nonce: [u8; 8], src: SocketAddr, now: Instant) {
        if self.echo.take(src.ip(), now) && self.socket.try_send_to(&echo_reply(nonce), src).is_ok()
        {
            inc(&self.stats.echo_replies);
        } else {
            inc(&self.stats.echo_dropped);
        }
    }

    /// Handles a datagram of an id the ingest holds and returns `true`, or
    /// returns `false` (nothing done) when it does not hold the id. Hash
    /// lookups only; never charges the source.
    pub(super) fn on_held(
        &mut self,
        id: SessionId,
        data: &[u8],
        src: SocketAddr,
        header: ClearHeader,
        now: Instant,
    ) -> bool {
        match self.table.get(&header.session_id) {
            Some(Entry::Active(tx)) => {
                let dg = Datagram {
                    buf: data.to_vec(),
                    src,
                    header,
                };
                match tx.try_send(dg) {
                    Ok(()) => {}
                    Err(mpsc::error::TrySendError::Full(_)) => inc(&self.stats.queue_full),
                    Err(mpsc::error::TrySendError::Closed(_)) => {
                        // The task is ending; its end reason updates the
                        // negative cache when it is reaped.
                        self.table.remove(&header.session_id);
                        inc(&self.stats.unknown_session);
                    }
                }
            }
            // Being looked up (new or resuming): the phone resends.
            Some(Entry::Pending) => inc(&self.stats.pending_dropped),
            None => match self.keys.status(id) {
                KeyStatus::New => return false,
                KeyStatus::Spent => {
                    inc(&self.stats.unknown_session);
                    inc(&self.stats.keys_spent_dropped);
                    self.note_drop(src, now, "session keys spent");
                }
                // The task just ended; its keys come back when it is reaped.
                KeyStatus::Out => inc(&self.stats.pending_dropped),
                // A resume whose last lookup was refused (404 revokes the
                // keys, so this is a lookup error or a 429): wait out the
                // negative entry without another lookup.
                KeyStatus::Parked if self.negative.contains(id.get(), now) => {
                    inc(&self.stats.unknown_session);
                    self.note_drop(src, now, "parked session (cached)");
                }
                // The session comes back: its resume lookup (one in flight
                // per id; the datagram itself is dropped, the phone resends).
                // Never limited by the lookup budget (no ticket).
                KeyStatus::Parked => {
                    inc(&self.stats.unknown_session);
                    if self.has_lookup_room(id, now) {
                        self.spawn_lookup(id, None);
                    }
                }
            },
        }
        true
    }

    /// Whether a lookup of `id` fits the server's capacity bounds; else
    /// counts and logs it (`lookups_refused`). New ids get at most
    /// `max_new_lookups` of the lookup slots and stay the same reserve below
    /// `max_sessions`, so a parked session's resume is never starved by
    /// slow new-id lookups (SWIRL-261).
    pub(super) fn has_lookup_room(&mut self, id: SessionId, now: Instant) -> bool {
        let c = &self.config;
        let new_id = self.keys.status(id) == KeyStatus::New;
        // A new id needs a free slot in the key ring (counting the lookups
        // in flight); a parked one already has its slot.
        // Saturated so a tiny `max_sessions` still admits one new id.
        let reserve = c
            .max_pending_lookups
            .saturating_sub(c.max_new_lookups)
            .min(c.max_sessions.saturating_sub(1));
        // The session table or the key ring is full (`sessions_refused_full`);
        // the other bounds are lookups in flight (a slow rest-api) and the
        // negative cache.
        let full = self.sessions.len() + self.pending >= c.max_sessions
            || new_id
                && (self.sessions.len() + self.pending + reserve >= c.max_sessions
                    || !self.keys.has_room(self.pending));
        if full
            || self.pending >= c.max_pending_lookups
            || self.negative.len() >= c.max_negative_entries
            || new_id && self.pending_new >= c.max_new_lookups
        {
            inc(&self.stats.lookups_refused);
            if full && self.stats.health.first_refusal(id.get()) {
                inc(&self.stats.sessions_refused_full);
            }
            if self.reject_log.allow(now) {
                warn!(
                    session = %id,
                    kind = if new_id { "new" } else { "resume" },
                    pending = self.pending,
                    pending_new = self.pending_new,
                    sessions = self.sessions.len(),
                    known_sessions = self.keys.len(),
                    "lookup refused: at capacity"
                );
            }
            return false;
        }
        true
    }

    /// Starts the rest-api lookup of `id` (capacity and budget checked).
    pub(super) fn spawn_lookup(&mut self, id: SessionId, ticket: Option<Ticket>) {
        inc(&self.stats.lookups);
        self.pending += 1;
        self.pending_new += usize::from(ticket.is_some());
        self.table.insert(id.get(), Entry::Pending);
        let client = self.client.clone();
        let tx = self.lookup_tx.clone();
        tokio::spawn(async move {
            let outcome = match client.lookup(id).await {
                Ok(Some(session)) => grant(session),
                Ok(None) => Outcome::NotFound,
                Err(e) => Outcome::Failed(e),
            };
            // The receiver is gone only during shutdown.
            let _ = tx
                .send(LookupDone {
                    id,
                    ticket,
                    outcome,
                })
                .await;
        });
    }

    pub(super) fn on_lookup(&mut self, done: LookupDone) {
        let LookupDone {
            id,
            ticket,
            outcome,
        } = done;
        let now = Instant::now();
        self.pending = self.pending.saturating_sub(1);
        if matches!(self.table.get(&id.get()), Some(Entry::Pending)) {
            self.table.remove(&id.get());
        }
        let cost = self.on_outcome(id, outcome, now);
        // A new id's lookup gives its budget back (a resume has none).
        if let Some(ticket) = ticket {
            self.pending_new = self.pending_new.saturating_sub(1);
            self.lookup_budget.finish(ticket, cost, now);
        }
    }
}
