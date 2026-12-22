use super::*;

impl Conn {
    pub(super) fn now_us(&self, t: Instant) -> u64 {
        t.saturating_duration_since(self.epoch).as_micros() as u64
    }

    pub(super) fn at(&self, us: u64) -> Option<Instant> {
        self.epoch.checked_add(Duration::from_micros(us))
    }

    /// `t` on the connection clock, signed: before the epoch is negative.
    pub(super) fn signed_us(&self, t: Instant) -> i128 {
        match t.checked_duration_since(self.epoch) {
            Some(d) => d.as_micros() as i128,
            None => -(self.epoch.saturating_duration_since(t).as_micros() as i128),
        }
    }

    pub(super) async fn run(
        &mut self,
        rx: &mut mpsc::Receiver<Datagram>,
        media: &mut mpsc::Receiver<MediaMsg>,
        state_changed: &Notify,
        recheck_rx: &mut mpsc::Receiver<RecheckResult>,
    ) -> ConnEndReason {
        loop {
            enum Wake {
                Datagram(Option<Datagram>),
                Media(MediaMsg),
                State,
                Recheck(RecheckResult),
                Timer,
            }
            let deadline = self.next_deadline(Instant::now());
            let rechecks = self.recheck.is_some();
            // State first: a feed that goes live notifies before its first
            // frame is queued, so the plugin sees "live" before the media.
            let wake = tokio::select! {
                biased;
                () = state_changed.notified() => Wake::State,
                Some(r) = recheck_rx.recv(), if rechecks => Wake::Recheck(r),
                m = rx.recv() => Wake::Datagram(m),
                Some(m) = media.recv() => Wake::Media(m),
                () = tokio::time::sleep_until(deadline.into()) => Wake::Timer,
            };
            match wake {
                Wake::Datagram(None) => return ConnEndReason::Shutdown,
                Wake::Recheck(r) => {
                    if let Some(end) = self.on_recheck(r).await {
                        return end;
                    }
                }
                Wake::Datagram(Some(dg)) => {
                    self.on_datagram(dg).await;
                    for _ in 1..BATCH {
                        match rx.try_recv() {
                            Ok(dg) => self.on_datagram(dg).await,
                            Err(_) => break,
                        }
                    }
                }
                Wake::Media(m) => {
                    self.on_media(m).await;
                    for _ in 1..BATCH {
                        match media.try_recv() {
                            Ok(m) => self.on_media(m).await,
                            Err(_) => break,
                        }
                    }
                }
                Wake::State => {
                    // A feed that ended: its media already queued goes out
                    // (with its clock map) before the state (SWIRL-137).
                    // shortcut: also sends queued media of a slot going live
                    // in the same change before its state; rare, fine.
                    if self.loses_session() {
                        // Only what was queued at the change, not a stream
                        // that keeps coming.
                        for _ in 0..media.len() {
                            let Ok(m) = media.try_recv() else { break };
                            self.on_media(m).await;
                        }
                    }
                    self.send_feed_state(false).await;
                }
                Wake::Timer => {}
            }
            if let Some(end) = self.step(Instant::now()).await {
                return end;
            }
            if self.tx.fatal {
                // Sealing failed (counter exhausted or a body that does not
                // encode): nothing can be sent any more. End now, so the
                // dispatcher removes the conn and spends its id; draining
                // here would wait for a queue only that removal closes
                // (SWIRL-445).
                return ConnEndReason::Failed;
            }
        }
    }

    /// A slot that had a session in the last `FEED_STATE` has none now.
    fn loses_session(&self) -> bool {
        let Some(last) = &self.last_state else {
            return false;
        };
        let now = self.hub.feed_state(self.id.get());
        last.slots.iter().any(|old| {
            old.state.has_session()
                && !now
                    .iter()
                    .any(|s| s.slot == old.slot && s.state.has_session())
        })
    }

    pub(super) fn next_deadline(&self, now: Instant) -> Instant {
        let mut t = now + Duration::from_secs(3600);
        if let Some(s) = self.next_stats {
            t = t.min(s);
        }
        if let Some(r) = &self.recheck {
            t = t.min(r.expiry_until.unwrap_or(r.expires));
            if self.last_auth.is_none() {
                t = t.min(self.epoch + self.config.plugin_idle_timeout);
            }
            if self.last_auth.is_some() && !r.in_flight {
                t = t.min(r.next);
            }
        }
        if self.recheck.is_none() {
            t = t.min(self.dev_idle_end());
        }
        if self.tx.peer.is_some() {
            if let Some(last) = self.last_auth {
                t = t.min(last + self.config.plugin_idle_timeout);
            }
            if let Some(at) = self.sender.next_timeout().and_then(|us| self.at(us)) {
                t = t.min(at);
            }
        }
        t
    }

    // ----- timers -----

    pub(super) async fn flush_transmit(&mut self) {
        while let Some(body) = self.sender.poll_transmit() {
            let counter = match &body {
                Body::Probe(p) if p.is_reply => Some(&self.stats.probe_replies_out),
                Body::Probe(_) => Some(&self.stats.probes_out),
                _ => None,
            };
            if self.tx.send(body).await
                && let Some(c) = counter
            {
                inc(c);
            }
        }
    }

    /// Timers. Returns why the connection ends, if it does (the final
    /// re-check at `expires_at` got no answer in time).
    pub(super) async fn step(&mut self, now: Instant) -> Option<ConnEndReason> {
        if self.tx.peer.is_some()
            && self
                .last_auth
                .is_some_and(|t| now >= t + self.config.plugin_idle_timeout)
        {
            self.forget(now);
        }
        // A looked-up connection without any authentic packet for
        // `plugin_idle_timeout` after its start ends: it holds a slot no
        // plugin uses (SWIRL-459).
        if self.last_auth.is_none()
            && self.recheck.is_some()
            && now >= self.epoch + self.config.plugin_idle_timeout
        {
            let (instance_id, user_id) = self.who();
            info!(
                plugin = %self.id,
                instance_id = %instance_id,
                user_id = %user_id,
                "looked-up plugin connection got no authentic packet since its start; connection ends"
            );
            return Some(ConnEndReason::Unused);
        }
        // A dev connection has no expiry or revocation: it ends after
        // `plugin_dev_idle_end` without authentic packets (SWIRL-503).
        if self.recheck.is_none() && now >= self.dev_idle_end() {
            info!(
                plugin = %self.id,
                idle_s = self.config.plugin_dev_idle_end.as_secs(),
                "dev plugin connection got no authentic packet for a long time; connection ends"
            );
            return Some(ConnEndReason::DevIdle);
        }
        if let Some(end) = self.recheck_timers(now) {
            return Some(end);
        }
        if self.tx.peer.is_some() {
            let now_us = self.now_us(now);
            self.sender.poll(now_us);
            while let Some(p) = self.sender.poll_retransmit(now_us) {
                if self.tx.send(Body::Data(p)).await {
                    inc(&self.stats.retransmits);
                }
            }
            self.flush_transmit().await;
        }
        if let Some(next) = self.next_stats
            && now >= next
        {
            self.next_stats = Some(now + self.config.stats_interval);
            self.log_stats();
        }
        None
    }

    /// The periodic re-check (slow while idle; none before the first
    /// authentic packet) and the final one at `expires_at` (also when idle;
    /// live.rs `check_end`).
    pub(super) fn recheck_timers(&mut self, now: Instant) -> Option<ConnEndReason> {
        let periodic = self.last_auth.is_some();
        let (id, latency_ms) = (self.id, self.latency_us / 1000);
        let rc = self.recheck.as_mut()?;
        if now >= rc.expires {
            match rc.expiry_until {
                None => {
                    rc.expiry_until = Some(now + LOOKUP_TIMEOUT + EXPIRY_RECHECK_SLACK);
                    debug!(plugin = %id, expires_at = %rc.expires_at, "plugin session expiry reached; final re-check");
                    if !rc.in_flight {
                        rc.start(id, latency_ms, &self.server_stats);
                    }
                }
                Some(until) if now >= until => {
                    warn!(plugin = %id, "plugin session expiry re-check got no answer in time; connection ends");
                    return Some(ConnEndReason::Expired);
                }
                Some(_) => {}
            }
        } else if periodic && !rc.in_flight {
            // A feed lost a key of the account (SWIRL-474): re-check now,
            // unless idle (the return re-check covers that).
            let early = rc.early.swap(false, Ordering::Relaxed) && rc.unserved_since.is_none();
            if early || now >= rc.next {
                rc.start(id, latency_ms, &self.server_stats);
            }
        }
        None
    }

    /// When a dev connection ends unless an authentic packet comes.
    fn dev_idle_end(&self) -> Instant {
        self.last_auth.unwrap_or(self.epoch) + self.config.plugin_dev_idle_end
    }

    pub(super) fn forget(&mut self, now: Instant) {
        info!(
            plugin = %self.id,
            idle_s = self.config.plugin_idle_timeout.as_secs(),
            "plugin connection idle; subscriptions dropped until its next packet"
        );
        inc(&self.stats.idle_resets);
        if let Some(r) = self.recheck.as_mut() {
            // Re-checked slowly while idle, and before it is served again.
            r.unserved_since = Some(now);
            r.retry_at = None;
            r.next = now + self.config.plugin_idle_recheck_interval;
        }
        self.hub.clear_subscriptions(self.id.get());
        self.subs.clear();
        self.asked.clear();
        self.gates.clear();
        self.clocks.clear();
        self.assembler = SubscribeAssembler::new();
        self.tx.peer = None;
        self.path.clear();
        self.last_state = None;
    }

    /// `plugin stats`: info while media flows or the subscriptions
    /// changed, debug for heartbeat-only intervals, nothing when silent.
    pub(super) fn log_stats(&mut self) {
        let s = self.stats.snapshot();
        let p = self.stats_mark;
        self.stats_mark = s;
        let d = |f: fn(&ConnSnapshot) -> u64| f(&s) - f(&p);
        if d(|s| s.datagrams_in) + d(|s| s.datagrams_out) == 0 {
            return;
        }
        let busy = d(|s| s.frames_out)
            + d(|s| s.media_dropped)
            + d(|s| s.subscribe_sets_applied)
            + d(|s| s.frames_gated)
            > 0;
        macro_rules! line {
            ($level:ident) => {
                tracing::$level!(
                    plugin = %self.id,
                    latency_ms = self.latency_us / 1000,
                    slots = self.subs.len(),
                    d_datagrams_in = d(|s| s.datagrams_in),
                    d_bytes_in = d(|s| s.bytes_in),
                    d_datagrams_out = d(|s| s.datagrams_out),
                    d_bytes_out = d(|s| s.bytes_out),
                    d_frames_out = d(|s| s.frames_out),
                    d_retransmits = d(|s| s.retransmits),
                    d_media_dropped = d(|s| s.media_dropped),
                    d_frames_gated = d(|s| s.frames_gated),
                    d_nacks_in = d(|s| s.nacks_in),
                    d_keyframe_requests_in = d(|s| s.keyframe_requests_in),
                    d_keyframe_requests_deduped = d(|s| s.keyframe_requests_deduped),
                    d_clock_maps_out = d(|s| s.clock_maps_out),
                    srtt_ms = format_args!("{:.1}", self.sender.rtt().srtt_us() as f64 / 1000.0),
                    max_forward_delay_ms = format_args!("{:.1}", s.max_forward_delay_us as f64 / 1000.0),
                    "plugin stats"
                )
            };
        }
        if busy {
            line!(info);
        } else {
            line!(debug);
        }
    }
}
