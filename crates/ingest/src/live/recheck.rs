use super::*;
use tracing::Instrument;

/// What a re-check takes over from the lookup (the secret is dropped in
/// [`Live::maybe_recheck`]'s task). Applied in one place,
/// [`Live::apply_recheck`], so a re-check can carry more fields later.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct RecheckInfo {
    pub(crate) expires_at: OffsetDateTime,
    /// `expires_at` is the lookup's 24 h clamp (`Session::expires_at_clamped`).
    pub(crate) expires_at_clamped: bool,
    /// The lookup's `output_keys` (SWIRL-143). Secrets: `Debug` shows only
    /// how many.
    pub(crate) output_keys: Zeroizing<Vec<String>>,
    /// A plugin session's feeds (SWIRL-228); empty for phone sessions.
    /// `Debug` shows only how many.
    pub(crate) feeds: Vec<crate::session::FeedRef>,
    /// The lookup's outage thresholds (SWIRL-40); default for plugins.
    pub(crate) outage: crate::outage::OutageThresholds,
}

impl std::fmt::Debug for RecheckInfo {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RecheckInfo")
            .field("expires_at", &self.expires_at)
            .field("expires_at_clamped", &self.expires_at_clamped)
            .field(
                "output_keys",
                &format_args!("[{} redacted]", self.output_keys.len()),
            )
            .field("feeds", &format_args!("[{} redacted]", self.feeds.len()))
            .finish()
    }
}

/// How a re-check's `expires_at` compares with the one in effect.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ExpiryChange {
    Same,
    /// Moved; `later` when it moved later. `quiet` when the new value is
    /// the lookup's clamp: rest-api (or its clock) is more than 24 h ahead
    /// and every re-check moves the clamp on, which is not worth an info
    /// line every `recheck_interval`.
    Moved {
        later: bool,
        quiet: bool,
    },
}

pub(crate) fn expiry_change(current: OffsetDateTime, info: &RecheckInfo) -> ExpiryChange {
    if info.expires_at == current {
        return ExpiryChange::Same;
    }
    ExpiryChange::Moved {
        later: info.expires_at > current,
        quiet: info.expires_at_clamped,
    }
}

pub(super) type RecheckResult = Result<Option<RecheckInfo>, LookupError>;

/// The final re-check at `expires_at` gets this much on top of the lookup
/// timeout before the session ends without its answer.
pub(crate) const EXPIRY_RECHECK_SLACK: Duration = Duration::from_millis(500);

/// Instant at which `expires_at` (wall clock) passes.
pub(crate) fn expiry_instant(expires_at: OffsetDateTime, now: Instant) -> Instant {
    let left = expires_at - OffsetDateTime::now_utc();
    now + Duration::try_from(left).unwrap_or(Duration::ZERO)
}

impl Live {
    // ----- timers and send -----

    pub(super) fn maybe_recheck(&mut self, now: Instant) {
        if self.recheck_in_flight || now < self.next_recheck {
            return;
        }
        self.start_recheck();
    }

    pub(super) fn start_recheck(&mut self) {
        self.recheck_in_flight = true;
        self.recheck_started = Instant::now();
        inc(&self.stats.rechecks);
        let client = self.client.clone();
        let tx = self.recheck_tx.clone();
        let id = self.id;
        tokio::spawn(
            async move {
                // Only what the re-check applies is kept; the secret is dropped
                // here.
                let r = client.lookup(id).await.map(|s| {
                    s.map(|s| RecheckInfo {
                        expires_at: s.expires_at,
                        expires_at_clamped: s.expires_at_clamped,
                        output_keys: s.output_keys.clone(),
                        feeds: Vec::new(),
                        outage: s.outage,
                    })
                });
                let _ = tx.send(r).await;
            }
            // The session task's span: its lines name the user.
            .in_current_span(),
        );
    }

    /// Takes over what a re-check found: its output keys (SWIRL-143) and
    /// its expiry. Returns whether `expires_at` moved later (the keys do
    /// not count).
    pub(super) fn apply_recheck(&mut self, info: RecheckInfo, now: Instant) -> bool {
        self.apply_output_keys(&info.output_keys);
        self.apply_outage_thresholds(info.outage);
        let ExpiryChange::Moved { later, quiet } = expiry_change(self.expires_at, &info) else {
            return false;
        };
        let RecheckInfo { expires_at, .. } = info;
        if quiet {
            debug!(session = %self.id, expires_at = %expires_at, "session expiry changed (clamped to 24 h)");
        } else {
            info!(session = %self.id, expires_at = %expires_at, "session expiry changed");
        }
        self.expires_at = expires_at;
        self.expires = expiry_instant(expires_at, now);
        later
    }

    pub(super) fn on_recheck(&mut self, r: RecheckResult) -> Option<EndReason> {
        let now = Instant::now();
        self.recheck_in_flight = false;
        self.next_recheck = now + self.config.recheck_interval;
        // The final re-check at expiry: only a later expires_at keeps the
        // session; everything else ends it. A re-check that was already in
        // flight when the expiry arrived may predate a renewal made just
        // before it, so its "not extended" does not count: the final one is
        // asked again, once (the new one starts after the expiry).
        let at_expiry = self.expiry_recheck_until.take().is_some();
        let stale = at_expiry && self.recheck_started < self.expires;
        // Counted however it ends: an outage of rest-api shows here
        // (SWIRL-143); the session keeps its expiry and output keys.
        if let Err(e) = &r {
            inc(&self.stats.recheck_failures);
            if crate::health::lookup_error(e) {
                inc(&self.stats.lookup_errors);
            }
        }
        // SWIRL-396: after the phone's stop rest-api has ended the session
        // too (404); only the drain ends it now, as `stopped`.
        if self.stopped {
            return None;
        }
        match r {
            Ok(Some(info)) => {
                let later = self.apply_recheck(info, now);
                if at_expiry && !later {
                    if stale {
                        self.final_recheck_again(now);
                        return None;
                    }
                    info!(session = %self.id, "session expiry not extended; session ends");
                    return Some(EndReason::Expired);
                }
                None
            }
            // rest-api answers 404 for an expired session too: at the
            // expiry, that is the session expiring, not a revocation.
            Ok(None) if at_expiry && !stale => {
                info!(session = %self.id, "session expiry not extended (not found); session ends");
                Some(EndReason::Expired)
            }
            Ok(None) => {
                info!(session = %self.id, "session no longer valid on rest-api");
                Some(EndReason::Revoked)
            }
            // A stale lookup's old expires_at has passed by the time it
            // answers: ask again too.
            Err(_) if stale => {
                self.final_recheck_again(now);
                None
            }
            Err(LookupError::Expired) => Some(EndReason::Expired),
            Err(e) if at_expiry => {
                warn!(
                    session = %self.id,
                    error = %e.log_text(),
                    "session expiry re-check failed; session ends"
                );
                Some(EndReason::Expired)
            }
            // A transient rest-api problem doesn't end a live stream; the
            // next re-check tries again and expires_at still applies.
            Err(e) => {
                warn!(session = %self.id, error = %e.log_text(), "session re-check failed");
                None
            }
        }
    }

    /// The re-check that answered was in flight before the expiry: start
    /// the final one now, with its own deadline.
    pub(super) fn final_recheck_again(&mut self, now: Instant) {
        debug!(session = %self.id, "re-check predates the expiry; final re-check again");
        self.expiry_recheck_until = Some(now + LOOKUP_TIMEOUT + EXPIRY_RECHECK_SLACK);
        self.start_recheck();
    }
}
