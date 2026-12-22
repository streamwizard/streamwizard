use super::*;

impl Conn {
    // ----- receive -----

    pub(super) async fn on_datagram(&mut self, dg: Datagram) {
        let now = Instant::now();
        let now_us = self.now_us(now);
        let Datagram { mut buf, src, .. } = dg;
        inc(&self.stats.datagrams_in);
        add(&self.stats.bytes_in, buf.len() as u64);
        let packet = match self.opener.open(&mut buf) {
            Ok(p) => p,
            Err(e) => {
                let counter = match e {
                    OpenError::AuthFailed => &self.stats.auth_failed,
                    OpenError::Replayed => &self.stats.replayed,
                    OpenError::TooOld => &self.stats.too_old,
                    OpenError::Malformed(_) | OpenError::WrongSession => &self.stats.malformed,
                    OpenError::Decode(_) => &self.stats.decode_errors,
                };
                inc(counter);
                if !matches!(e, OpenError::Decode(_)) {
                    lock(&self.limiter).charge(src.ip(), now);
                }
                if self.reject_log.allow(now) {
                    debug!(plugin = %self.id, src = %src, error = %e, "plugin datagram rejected");
                }
                return;
            }
        };
        inc(&self.stats.opened);
        self.last_auth = Some(now);
        if self.held_back(now) {
            // Back from idle, not re-checked yet: nothing is served, not
            // even the peer is taken (the next packet after the re-check
            // sets it, its counter being newer).
            if self.newest_counter.is_none_or(|c| packet.tx_counter > c) {
                self.newest_counter = Some(packet.tx_counter);
            }
            inc(&self.stats.unserved);
            return;
        }
        if self.newest_counter.is_none_or(|c| packet.tx_counter > c) {
            self.newest_counter = Some(packet.tx_counter);
            self.check_path(src, now, now_us).await;
        }
        let mut heartbeat = false;
        match &packet.body {
            Body::Probe(p) => {
                if !p.is_reply {
                    inc(&self.stats.probes_in);
                    // Only the plugin's heartbeats get a FEED_STATE, not
                    // the receiver's RTT probes while media flows.
                    heartbeat = p.probe_id & HEARTBEAT_PROBE_BIT != 0;
                }
                if !(p.is_reply && self.on_challenge_reply(p, src)) {
                    self.sender.on_probe(p, now_us);
                }
            }
            Body::Ack(a) => {
                inc(&self.stats.acks_in);
                self.sender.on_ack(a);
            }
            Body::Nack(n) => {
                inc(&self.stats.nacks_in);
                self.sender.on_nack(n, now_us);
            }
            Body::Control(c) if c.command == CMD_SUBSCRIBE_SET => match SubscribePart::decode(c) {
                Ok(part) => self.on_subscribe(part).await,
                Err(e) => {
                    inc(&self.stats.decode_errors);
                    debug!(plugin = %self.id, error = %e, "SUBSCRIBE_SET does not decode");
                }
            },
            Body::Control(c) if c.command == CMD_KEYFRAME_REQUEST => {
                match KeyframeRequest::decode(c) {
                    Ok(req) => self.on_keyframe_request(&req),
                    Err(e) => {
                        inc(&self.stats.decode_errors);
                        debug!(plugin = %self.id, error = %e, "KEYFRAME_REQUEST does not decode");
                    }
                }
            }
            _ => inc(&self.stats.ignored),
        }
        drop(packet);
        // The PROBE reply first, then the state.
        self.flush_transmit().await;
        if heartbeat {
            self.send_feed_state(true).await;
            let mut entries = self.clocks.current(Instant::now());
            self.send_clock_map(&mut entries).await;
        }
    }

    /// A newer authentic packet from `src`: the first address is the peer
    /// at once; another one gets a path check (SWIRL-509).
    async fn check_path(&mut self, src: SocketAddr, now: Instant, now_us: u64) {
        let Some(peer) = self.tx.peer else {
            info!(plugin = %self.id, addr = %src, "plugin connection from new address");
            self.tx.peer = Some(src);
            return;
        };
        let srtt_us = self.sender.rtt().srtt_us();
        if let Some(probe_id) = self.path.on_newer(peer, src, srtt_us, now) {
            debug!(plugin = %self.id, addr = %src, "path check of a new plugin address");
            let probe = Probe {
                probe_id,
                is_reply: false,
                send_ts: now_us,
                echo_ts: 0,
            };
            self.tx.send_to(src, Body::Probe(probe)).await;
        }
    }

    /// A `PROBE` reply from `src`: true when it was the path check's
    /// (moved or ignored), which feeds no RTT or clock.
    fn on_challenge_reply(&mut self, p: &Probe, src: SocketAddr) -> bool {
        match self.path.on_reply(p.probe_id, src) {
            Reply::NotChallenge => false,
            Reply::WrongAddress => {
                debug!(plugin = %self.id, addr = %src, "path check reply from another address; ignored");
                true
            }
            Reply::Move(to) => {
                info!(plugin = %self.id, addr = %to, "plugin connection from new address");
                self.tx.peer = Some(to);
                true
            }
        }
    }

    /// Whether an authentic packet at `now` is held back because the
    /// connection came back from idle and is not re-checked yet. Starts
    /// that re-check (unless one is in flight, or the last one failed less
    /// than `negative_ttl` ago).
    pub(super) fn held_back(&mut self, now: Instant) -> bool {
        let Some(r) = self.recheck.as_mut() else {
            return false;
        };
        if r.unserved_since.is_none() {
            return false;
        }
        if !r.in_flight && r.retry_at.is_none_or(|t| now >= t) {
            r.retry_at = None;
            debug!(plugin = %self.id, "plugin connection back from idle; re-check before it is served");
            r.start(self.id, self.latency_us / 1000, &self.server_stats);
        }
        true
    }

    /// The periodic re-check interval: `plugin_recheck_interval` while the
    /// connection is served (also back from idle before its peer is set
    /// again), else the slow idle one.
    pub(super) fn recheck_interval(&self) -> Duration {
        let served = self
            .recheck
            .as_ref()
            .is_some_and(|r| r.unserved_since.is_none());
        if served {
            self.config.plugin_recheck_interval
        } else {
            self.config.plugin_idle_recheck_interval
        }
    }

    /// A re-check answered (module docs; the rules of `live.rs`
    /// `on_recheck`). Returns why the connection ends, if it does.
    pub(super) async fn on_recheck(&mut self, r: RecheckResult) -> Option<ConnEndReason> {
        let end = self.apply_recheck_answer(r).await;
        // After the answer took effect: tests wait on it.
        inc(&self.server_stats.plugin_rechecks_answered);
        end
    }

    async fn apply_recheck_answer(&mut self, r: RecheckResult) -> Option<ConnEndReason> {
        let now = Instant::now();
        let rc = self.recheck.as_mut()?;
        rc.in_flight = false;
        // The final re-check at expiry: only a later expires_at keeps the
        // connection. One that was already in flight when the expiry came
        // may predate a renewal made just before it: asked again, once.
        let at_expiry = rc.expiry_until.take().is_some();
        let stale = at_expiry && rc.started < rc.expires;
        let started = rc.started;
        if let Err(e) = &r {
            inc(&self.server_stats.plugin_recheck_failures);
            if crate::health::lookup_error(e) {
                inc(&self.server_stats.lookup_errors);
            }
        }
        match r {
            Ok(Some(info)) => {
                let later = self.apply_recheck(info, now).await;
                self.serve_if_checked(started);
                let next = now + self.recheck_interval();
                if let Some(rc) = self.recheck.as_mut() {
                    rc.next = next;
                }
                if at_expiry && !later {
                    if stale {
                        self.final_recheck_again(now);
                        return None;
                    }
                    info!(plugin = %self.id, "plugin session expiry not extended; connection ends");
                    return Some(ConnEndReason::Expired);
                }
                None
            }
            // rest-api answers 404 for an expired session too: at the
            // expiry, that is the session expiring, not a revocation.
            Ok(None) if at_expiry && !stale => {
                info!(plugin = %self.id, "plugin session expiry not extended (not found); connection ends");
                Some(ConnEndReason::Expired)
            }
            Ok(None) => {
                let (instance_id, user_id) = self.who();
                info!(
                    plugin = %self.id,
                    instance_id = %instance_id,
                    user_id = %user_id,
                    "plugin session no longer valid on rest-api (revoked or ended); connection ends"
                );
                Some(ConnEndReason::Revoked)
            }
            Err(_) if stale => {
                self.final_recheck_again(now);
                None
            }
            Err(LookupError::Expired) => Some(ConnEndReason::Expired),
            Err(e) if at_expiry => {
                warn!(
                    plugin = %self.id,
                    error = %e.log_text(),
                    "plugin session expiry re-check failed; connection ends"
                );
                Some(ConnEndReason::Expired)
            }
            // A rest-api problem does not end the connection (fail open
            // until expires_at). Unserved after idle, it stays unserved and
            // tries again after negative_ttl.
            Err(e) => {
                let ttl = self.config.negative_ttl;
                let (instance_id, user_id) = self.who();
                let next = now + self.recheck_interval();
                let rc = self.recheck.as_mut()?;
                rc.next = next;
                let unserved = rc.unserved_since.is_some();
                if unserved {
                    rc.retry_at = Some(now + ttl);
                }
                warn!(
                    plugin = %self.id,
                    instance_id = %instance_id,
                    user_id = %user_id,
                    unserved,
                    error = %e.log_text(),
                    "plugin re-check failed; the connection keeps its expiry and keys"
                );
                None
            }
        }
    }

    /// The looked-up session's instance and user, for log lines.
    pub(super) fn who(&self) -> (String, String) {
        self.recheck
            .as_ref()
            .map(|r| (r.instance_id.clone(), r.user_id.clone()))
            .unwrap_or_default()
    }

    /// A re-check that started at `started` answered with the session: a
    /// connection back from idle is served again if it started after the
    /// idle reset and an authentic packet came after the reset (else the
    /// next packet starts a fresh one). A slow idle re-check alone does
    /// not serve it.
    pub(super) fn serve_if_checked(&mut self, started: Instant) {
        let last_auth = self.last_auth;
        let Some(rc) = self.recheck.as_mut() else {
            return;
        };
        let Some(since) = rc.unserved_since else {
            return;
        };
        rc.retry_at = None;
        if started >= since && last_auth.is_some_and(|t| t > since) {
            rc.unserved_since = None;
            info!(plugin = %self.id, instance_id = %rc.instance_id, "plugin connection back from idle; re-checked, served again");
        }
    }

    /// The re-check that answered was in flight before the expiry: start
    /// the final one now, with its own deadline.
    pub(super) fn final_recheck_again(&mut self, now: Instant) {
        let (id, latency_ms) = (self.id, self.latency_us / 1000);
        if let Some(rc) = self.recheck.as_mut() {
            debug!(plugin = %id, "re-check predates the expiry; final re-check again");
            rc.expiry_until = Some(now + LOOKUP_TIMEOUT + EXPIRY_RECHECK_SLACK);
            rc.start(id, latency_ms, &self.server_stats);
        }
    }

    /// Takes over what a re-check found, in one place: the account keys and
    /// the expiry. Returns whether `expires_at` moved later.
    pub(super) async fn apply_recheck(&mut self, info: RecheckInfo, now: Instant) -> bool {
        self.apply_output_keys(&info.output_keys, &info.feeds).await;
        let id = self.id;
        let Some(rc) = self.recheck.as_mut() else {
            return false;
        };
        let ExpiryChange::Moved { later, quiet } = expiry_change(rc.expires_at, &info) else {
            return false;
        };
        if quiet {
            debug!(plugin = %id, expires_at = %info.expires_at, "plugin session expiry changed (clamped to 24 h)");
        } else {
            info!(plugin = %id, instance_id = %rc.instance_id, expires_at = %info.expires_at, "plugin session expiry changed");
        }
        rc.expires_at = info.expires_at;
        rc.expires = expiry_instant(info.expires_at, now);
        later
    }

    /// A re-check's account keys and feeds. The same sets change nothing.
    /// Otherwise the registry takes the new keys, the applied set is
    /// resolved again through the new feeds (a removed feed's id is an
    /// unknown key), the changed slots start over (gate and clock map,
    /// as after a new set; frame numbers go on) and the plugin gets `FEED_STATE`
    /// before any media of the change.
    pub(super) async fn apply_output_keys(&mut self, keys: &[String], feeds: &[FeedRef]) {
        let keys = valid_keys(keys);
        let feeds = feed_keys(feeds);
        let new: HashSet<OutputKey> = keys.iter().cloned().collect();
        if new == self.allowed && feeds == self.feeds {
            return;
        }
        let change = self.hub.set_conn_keys(self.id.get(), &keys);
        self.allowed = new;
        self.feeds = feeds;
        let mut slots = change.slots();
        let asked = std::mem::take(&mut self.asked);
        slots.extend(self.apply_subs(asked));
        slots.sort_unstable();
        slots.dedup();
        for slot in &slots {
            self.gates.remove(slot);
            self.clocks.remove(*slot);
        }
        inc(&self.server_stats.plugin_output_keys_changed);
        let (instance_id, user_id) = self.who();
        info!(
            plugin = %self.id,
            instance_id = %instance_id,
            user_id = %user_id,
            added = change.added,
            removed = change.removed,
            feeds = self.feeds.len(),
            slots = slots.len(),
            "plugin account keys changed by a re-check"
        );
        self.send_feed_state(false).await;
    }

    /// Applies a set as the plugin sent it: resolved through the account's
    /// feeds into the registry and `subs`. Returns the slots whose
    /// resolved key changed (not those that left).
    fn apply_subs(&mut self, asked: Vec<Subscription>) -> Vec<u8> {
        let resolved = resolve(&self.feeds, &asked);
        self.asked = asked;
        self.hub.set_subscriptions(self.id.get(), &resolved);
        let old = std::mem::replace(
            &mut self.subs,
            resolved.into_iter().map(|s| (s.slot, s.key)).collect(),
        );
        // A slot that left or changed its key starts a new mapping.
        self.clocks.retain(|slot| {
            old.get(&slot)
                .is_some_and(|k| self.subs.get(&slot) == Some(k))
        });
        // A slot that keeps its key keeps its gate. Frame numbers are
        // never reset (see `Conn::frame_seq`).
        let old_subs = std::mem::take(&mut self.gates);
        self.gates = old_subs
            .into_iter()
            .filter(|(slot, _)| self.subs.contains_key(slot))
            .collect();
        self.subs
            .iter()
            .filter(|(slot, k)| old.get(slot).is_some_and(|o| o != *k))
            .map(|(&slot, _)| slot)
            .collect()
    }

    pub(super) async fn on_subscribe(&mut self, part: SubscribePart) {
        inc(&self.stats.subscribe_parts_in);
        match self.assembler.push(part) {
            Ok(Assembled::Complete(set)) => {
                inc(&self.stats.subscribe_sets_applied);
                self.caps = set.caps;
                self.apply_subs(set.entries);
                info!(
                    plugin = %self.id,
                    version = set.version,
                    slots = self.subs.len(),
                    caps = set.caps,
                    "plugin subscriptions applied"
                );
                self.send_feed_state(true).await;
            }
            Ok(Assembled::Stale) => self.send_feed_state(true).await,
            Ok(Assembled::Incomplete) => {}
            Err(e) => {
                inc(&self.stats.subscribe_rejected);
                debug!(plugin = %self.id, error = %e, "SUBSCRIBE_SET rejected");
            }
        }
    }

    pub(super) fn on_keyframe_request(&mut self, req: &KeyframeRequest) {
        inc(&self.stats.keyframe_requests_in);
        // A keyframe released now reaches this plugin after its latency
        // budget and about one RTT; a repeat sent before that crossed it.
        let hold = Duration::from_micros(self.latency_us + self.sender.rtt().srtt_us())
            + KEYFRAME_HOLD_SLACK;
        let (asked, deduped) =
            self.hub
                .request_keyframes(self.id.get(), &req.slots, Instant::now(), hold);
        add(&self.stats.keyframe_requests_forwarded, asked as u64);
        add(&self.stats.keyframe_requests_deduped, deduped as u64);
        debug!(
            plugin = %self.id,
            slots = ?req.slots,
            feeds = asked,
            deduped,
            "plugin keyframe request"
        );
    }

    /// Sends `FEED_STATE` (unless `force` is false and nothing changed).
    pub(super) async fn send_feed_state(&mut self, force: bool) {
        if self.tx.peer.is_none() {
            return;
        }
        let mut state = FeedState {
            version: self.assembler.applied_version(),
            slots: self.hub.feed_state(self.id.get()),
        };
        if self.client_build < crate::features::FEED_STATE_OUTAGE {
            // Its decoder rejects 4..=6: what it saw before SWIRL-40.
            for s in &mut state.slots {
                s.state = old_plugin_state(s.state);
            }
        }
        // A slot whose feed ended (or never was live) has no mapping; the
        // plugin drops its own when it sees the state.
        for s in &state.slots {
            if !s.state.has_session() {
                self.clocks.remove(s.slot);
            }
        }
        if !force && self.last_state.as_ref() == Some(&state) {
            return;
        }
        let mut payload = [0u8; MAX_CONTROL_PAYLOAD];
        let Ok(len) = state.encode(&mut payload) else {
            return;
        };
        let body = Body::Control(Control {
            command: CMD_FEED_STATE,
            payload: &payload[..len],
        });
        if self.tx.send(body).await {
            inc(&self.stats.feed_states_out);
        }
        self.last_state = Some(state);
    }
}

/// A slot's state for a plugin from before SWIRL-40 (SWIRL-327): the
/// outage states, which its decoder rejects, are `Live`.
fn old_plugin_state(s: protocol::SlotState) -> protocol::SlotState {
    use protocol::SlotState;
    match s {
        SlotState::Degraded | SlotState::Down | SlotState::Recovering => SlotState::Live,
        other => other,
    }
}
