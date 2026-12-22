use super::*;
use tracing::Instrument;

impl Dispatcher {
    /// Acts on a finished lookup and says what it costs a new id's source:
    /// a miss unless it started a session or failed for a reason that says
    /// nothing about the id (module docs).
    pub(super) fn on_outcome(&mut self, id: SessionId, outcome: Outcome, now: Instant) -> Cost {
        let negative_until = now + self.config.negative_ttl;
        match outcome {
            Outcome::Found(grant) => {
                inc(&self.stats.lookups_found);
                // Before the key ring: a refused session derives nothing.
                let Some(budget) = self.budget(id, grant.latency_ms, grant.latency_max_ms) else {
                    inc(&self.stats.lookups_refused);
                    inc(&self.stats.sessions_bad_latency);
                    self.revoke_parked(id);
                    self.negative.insert(id.get(), negative_until);
                    return Cost::Miss;
                };
                let ceiling = self.ceiling(id, grant.max_bitrate_kbps);
                let Grant {
                    secret,
                    user_id,
                    created_at,
                    expires_at,
                    output_keys,
                    outage,
                    ..
                } = grant;
                match self.keys.checkout(
                    id,
                    &user_id,
                    secret,
                    created_at,
                    expires_at,
                    OffsetDateTime::now_utc(),
                ) {
                    Ok((lease, how)) => {
                        // `user=` on every line of the session's task (SWIRL-498).
                        let _user = tracing::info_span!("live", user = %user_id).entered();
                        if how == Checkout::Resumed {
                            inc(&self.stats.sessions_resumed);
                            info!(session = %id, "idle session resumes with its parked keys");
                        }
                        self.start_session(lease, expires_at, output_keys, budget, ceiling, outage);
                        Cost::Free
                    }
                    Err(refused) => {
                        inc(&self.stats.lookups_refused);
                        match refused {
                            Refused::Full => {
                                if self.stats.health.first_refusal(id.get()) {
                                    inc(&self.stats.sessions_refused_full);
                                }
                                warn!(
                                    session = %id,
                                    known_sessions = self.keys.len(),
                                    "session refused: too many known sessions"
                                );
                            }
                            // Once per id: the id is negative-cached, and
                            // the user's other new ids each log once.
                            Refused::UserFull => {
                                if self.stats.health.first_refusal(id.get()) {
                                    inc(&self.stats.sessions_refused_user_full);
                                    warn!(
                                        session = %id,
                                        user = %user_id,
                                        "session refused: the user has too many known \
                                         sessions (max_known_sessions_per_user)"
                                    );
                                }
                            }
                            Refused::Spent | Refused::Out => warn!(
                                session = %id,
                                reason = %refused,
                                "session refused: its keys cannot be derived again in this \
                                 process; the phone needs a new session"
                            ),
                            // Logged once per session: the id is spent now,
                            // so its packets get no further lookup.
                            Refused::BeforeStart => {
                                inc(&self.stats.sessions_before_start);
                                warn!(
                                    session = %id,
                                    "session refused: created before this ingest process \
                                     started, so an earlier process may have used its keys \
                                     (restart); the phone needs a new session"
                                );
                            }
                            Refused::NoCreatedAt => {
                                inc(&self.stats.sessions_before_start);
                                warn!(
                                    session = %id,
                                    "session refused: the session lookup has no created_at \
                                     field (rest-api too old?), so it may predate this \
                                     process; the phone needs a new session"
                                );
                            }
                        }
                        self.negative.insert(id.get(), negative_until);
                        Cost::Miss
                    }
                }
            }
            Outcome::NotFound => {
                inc(&self.stats.lookups_not_found);
                debug!(session = %id, "session not found");
                self.revoke_parked(id);
                self.negative.insert(id.get(), negative_until);
                Cost::Miss
            }
            Outcome::Unsupported(v) => {
                inc(&self.stats.lookups_not_found);
                warn!(session = %id, protocol_version = v, "session uses an unsupported protocol version");
                self.revoke_parked(id);
                self.negative.insert(id.get(), negative_until);
                Cost::Miss
            }
            Outcome::Failed(e) => {
                inc(&self.stats.lookups_failed);
                // Every failure, a 429 included, is held for one TTL only
                // (SWIRL-179): a 429's Retry-After can be the rest of
                // rest-api's 10 min window.
                self.negative.insert(id.get(), negative_until);
                match e {
                    LookupError::Expired => {
                        debug!(session = %id, "session already expired");
                        self.revoke_parked(id);
                        Cost::Miss
                    }
                    // Transient: parked keys stay; the phone's packets look
                    // the id up again after the TTL. A miss over rest-api's
                    // miss limit (module docs).
                    LookupError::RateLimited { retry_after } => {
                        inc(&self.stats.lookups_rate_limited);
                        if self.rate_limited_log.allow(now) {
                            warn!(
                                session = %id,
                                retry_after_s = retry_after.map(|d| d.as_secs()),
                                negative_ttl_ms = self.config.negative_ttl.as_millis() as u64,
                                "rest-api rate limited a session lookup (429); the id is held \
                                 for negative_ttl, not for Retry-After (rate-limited log)"
                            );
                        }
                        Cost::Miss
                    }
                    // Transient (rest-api down, failing): parked keys stay;
                    // says nothing about the id.
                    e => {
                        inc(&self.stats.lookup_errors);
                        warn!(session = %id, error = %e.log_text(), "session lookup failed");
                        Cost::Free
                    }
                }
            }
        }
    }

    /// A returning session is no longer valid: drop its parked keys.
    pub(super) fn revoke_parked(&mut self, id: SessionId) {
        if self.keys.revoke(id, OffsetDateTime::now_utc()) {
            inc(&self.stats.parked_dropped);
            info!(session = %id, "parked session keys dropped: session no longer valid");
        }
    }

    /// The latency budget a confirmed session uses: its own `latency_ms`,
    /// else `SWL_LATENCY_MS` with a warning (the phone took its budget from
    /// the same rest-api, which then had no field either, so it uses its
    /// own default; the two may differ). `None` (logged) when the session's
    /// value is outside 800..=10000: the session is refused, not clamped,
    /// since the phone uses the value as it is.
    ///
    /// `latency_max_ms` (SWIRL-375, auto-grow) is refused unless
    /// `start <= max <= 10000`; absent keeps the delay fixed.
    pub(super) fn budget(
        &self,
        id: SessionId,
        latency_ms: Option<u32>,
        latency_max_ms: Option<u32>,
    ) -> Option<Budget> {
        let mut budget = self.start_budget(id, latency_ms)?;
        if let Some(max_ms) = latency_max_ms {
            let max_us = u64::from(max_ms) * 1000;
            let config = ReliabilityConfig {
                latency_us: max_us,
                ..self.config.reliability
            };
            if max_us < budget.latency_us || config.validate().is_err() {
                warn!(
                    session = %id,
                    latency_ms = budget.latency_us / 1000,
                    latency_max_ms = max_ms,
                    "session refused: latency_max_ms must be latency_ms..=10000"
                );
                return None;
            }
            budget.max_us = Some(max_us);
        }
        Some(budget)
    }

    fn start_budget(&self, id: SessionId, latency_ms: Option<u32>) -> Option<Budget> {
        match latency_ms {
            Some(ms) => {
                let latency_us = u64::from(ms) * 1000;
                // The same check the receiver (and the phone's sender) runs.
                let config = ReliabilityConfig {
                    latency_us,
                    ..self.config.reliability
                };
                if config.validate().is_err() {
                    warn!(
                        session = %id,
                        latency_ms = ms,
                        "session refused: its latency_ms is outside 800..=10000 (rest-api \
                         LIVE_LATENCY_MS misconfigured?)"
                    );
                    return None;
                }
                Some(Budget {
                    latency_us,
                    max_us: None,
                    source: BudgetSource::Session,
                })
            }
            None => {
                inc(&self.stats.sessions_latency_fallback);
                let latency_us = self.config.reliability.latency_us;
                warn!(
                    session = %id,
                    latency_ms = latency_us / 1000,
                    "session lookup has no latency_ms (rest-api older than SWIRL-133?); using \
                     SWL_LATENCY_MS, which the phone may not match (frames lost in outages)"
                );
                Some(Budget {
                    latency_us,
                    max_us: None,
                    source: BudgetSource::EnvFallback,
                })
            }
        }
    }

    /// The bitrate ceiling of a confirmed session (SWIRL-118): its own
    /// `max_bitrate_kbps`, else `SWL_BITRATE_MAX_KBPS`. A value outside
    /// floor..=50000 or not a whole number is logged and replaced by the
    /// env default; the session is not refused (the phone never sees the
    /// ceiling, only the targets under it).
    pub(super) fn ceiling(&self, id: SessionId, max: MaxBitrate) -> Ceiling {
        let fallback = Ceiling {
            kbps: self.config.bitrate.max_kbps,
            source: CeilingSource::EnvFallback,
        };
        match max {
            MaxBitrate::Absent => fallback,
            MaxBitrate::Kbps(kbps) if self.config.bitrate.valid_ceiling(kbps) => Ceiling {
                kbps,
                source: CeilingSource::Session,
            },
            MaxBitrate::Kbps(kbps) => {
                warn!(
                    session = %id,
                    max_bitrate_kbps = kbps,
                    floor_kbps = self.config.bitrate.min_kbps,
                    using_kbps = fallback.kbps,
                    "session max_bitrate_kbps outside floor..=50000; using SWL_BITRATE_MAX_KBPS"
                );
                fallback
            }
            MaxBitrate::Invalid => {
                warn!(
                    session = %id,
                    using_kbps = fallback.kbps,
                    "session max_bitrate_kbps is not a whole number of kbit/s; using \
                     SWL_BITRATE_MAX_KBPS"
                );
                fallback
            }
        }
    }

    pub(super) fn start_session(
        &mut self,
        lease: SessionLease,
        expires_at: OffsetDateTime,
        output_keys: Zeroizing<Vec<String>>,
        budget: Budget,
        ceiling: Ceiling,
        outage: crate::outage::OutageThresholds,
    ) {
        let id = lease.id();
        let (tx, rx) = mpsc::channel(self.config.session_queue);
        let params = LiveParams {
            id,
            lease,
            expires_at,
            output_keys,
            budget,
            ceiling,
            outage,
            srt: self.srt.clone(),
            plugin: self.plugin.clone(),
            recordings: self.recordings.clone(),
            control: self.control.clone(),
            socket: self.socket.clone(),
            client: self.client.clone(),
            stats: self.stats.clone(),
            limiter: self.limiter.clone(),
            config: self.config.clone(),
        };
        inc(&self.stats.sessions_started);
        let running = Running::new(self.stats.clone());
        // In the caller's span: the one that names the user.
        let task = self.sessions.spawn(
            async move {
                let _running = running;
                live::run(params, rx).await
            }
            .in_current_span(),
        );
        self.tasks.insert(task.id(), id);
        self.table.insert(id.get(), Entry::Active(tx));
    }

    pub(super) fn on_session_end(&mut self, res: Result<(tokio::task::Id, SessionEnd), JoinError>) {
        let end = match res {
            Ok((task, end)) => {
                self.tasks.remove(&task);
                end
            }
            Err(e) => {
                error!(error = %e, "session task failed");
                inc(&self.stats.sessions_failed);
                // Its keys went with the task: never derive them again.
                if let Some(id) = self.tasks.remove(&e.id()) {
                    self.keys.lost(id, OffsetDateTime::now_utc());
                }
                self.table
                    .retain(|_, e| !matches!(e, Entry::Active(tx) if tx.is_closed()));
                return;
            }
        };
        if matches!(self.table.get(&end.id.get()), Some(Entry::Active(_))) {
            self.table.remove(&end.id.get());
        }
        let counter = match end.reason {
            EndReason::Expired => &self.stats.sessions_expired,
            EndReason::Revoked => &self.stats.sessions_revoked,
            EndReason::Idle => &self.stats.sessions_idle,
            EndReason::Shutdown => &self.stats.sessions_shutdown,
            EndReason::Stopped => &self.stats.sessions_stopped,
            EndReason::Failed => &self.stats.sessions_failed,
        };
        inc(counter);
        // An idle session's keys are parked: it can come back at once (after
        // a lookup) and continues with its counter and replay window. Any
        // other end drops them and the id is spent.
        let idle = end.reason == EndReason::Idle;
        let now_utc = OffsetDateTime::now_utc();
        if let CheckIn::Parked { evicted } =
            self.keys.check_in(end.lease, idle, end.expires_at, now_utc)
        {
            inc(&self.stats.sessions_parked);
            debug!(session = %end.id, parked = self.keys.parked(), "session keys parked");
            if let Some(old) = evicted {
                inc(&self.stats.parked_dropped);
                warn!(
                    session = %old,
                    "parked session keys dropped: too many parked sessions; this session \
                     cannot resume on this node"
                );
            }
        }
        // Expired and revoked sessions stay rejected without a lookup for
        // one TTL (their keys are spent as well).
        if matches!(end.reason, EndReason::Expired | EndReason::Revoked) {
            self.negative
                .insert(end.id.get(), Instant::now() + self.config.negative_ttl);
        }
    }

    pub(super) fn housekeeping(&mut self) {
        let now = Instant::now();
        self.negative.prune(now);
        lock(&self.limiter).prune(now);
        self.echo.prune(now);
        self.lookup_budget.prune(now);
        let expired = self.keys.prune(OffsetDateTime::now_utc());
        if expired > 0 {
            add(&self.stats.parked_dropped, expired as u64);
            debug!(dropped = expired, "parked session keys dropped at expiry");
        }
        // Rejection summary every 10 s, only when something was rejected.
        let (since, prev) = self.last_summary;
        if now.saturating_duration_since(since) >= Duration::from_secs(10) {
            let cur = self.stats.snapshot();
            let d = |f: fn(&StatsSnapshot) -> u64| f(&cur) - f(&prev);
            let rejected = d(|s| s.rate_limited)
                + d(|s| s.malformed)
                + d(|s| s.unknown_session)
                + d(|s| s.auth_failed)
                + d(|s| s.replayed)
                + d(|s| s.too_old);
            if rejected > 0 {
                info!(
                    rate_limited = d(|s| s.rate_limited),
                    malformed = d(|s| s.malformed),
                    unknown_session = d(|s| s.unknown_session),
                    auth_failed = d(|s| s.auth_failed),
                    replayed = d(|s| s.replayed),
                    too_old = d(|s| s.too_old),
                    lookups = d(|s| s.lookups),
                    lookups_budget_dropped = d(|s| s.lookups_budget_dropped),
                    lookups_rate_limited = d(|s| s.lookups_rate_limited),
                    "rejected datagrams in the last 10 s"
                );
            }
            self.last_summary = (now, cur);
        }
    }
}
