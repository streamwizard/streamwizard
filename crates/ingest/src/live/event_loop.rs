use super::*;

impl Live {
    pub(super) async fn run(
        mut self,
        mut rx: mpsc::Receiver<Datagram>,
        mut recheck_rx: mpsc::Receiver<RecheckResult>,
        mut commands_rx: mpsc::Receiver<LiveCommand>,
    ) -> SessionEnd {
        let mut plugin_keyframes = self.plugin.as_ref().map(PhonePluginFeed::keyframe_wanted);
        let mut srt_keys_moved = self.obs.as_ref().map(|(_, r)| r.key_moved());
        let reason = loop {
            enum Wake {
                Datagram(Option<Datagram>),
                Recheck(RecheckResult),
                Command(LiveCommand),
                Caller(Incoming),
                PluginKeyframe,
                SrtKeyMoved,
                Timer,
            }
            let armed = Instant::now();
            let deadline = self.next_deadline();
            let wake = tokio::select! {
                m = rx.recv() => Wake::Datagram(m),
                Some(r) = recheck_rx.recv() => Wake::Recheck(r),
                Some(c) = commands_rx.recv() => Wake::Command(c),
                Some(c) = next_caller(&mut self.obs_callers) => Wake::Caller(c),
                () = notified(&plugin_keyframes) => Wake::PluginKeyframe,
                () = notified(&srt_keys_moved) => Wake::SrtKeyMoved,
                () = tokio::time::sleep_until(deadline.into()) => Wake::Timer,
            };
            if let Some(late) = loop_stall::stall(armed, deadline, Instant::now()) {
                self.on_stall(late);
            }
            match wake {
                Wake::Datagram(None) => break EndReason::Shutdown,
                Wake::Datagram(Some(dg)) => {
                    self.on_datagram(dg);
                    for _ in 1..BATCH {
                        match rx.try_recv() {
                            Ok(dg) => self.on_datagram(dg),
                            Err(_) => break,
                        }
                    }
                }
                Wake::Recheck(r) => {
                    if let Some(reason) = self.on_recheck(r) {
                        break reason;
                    }
                    // Its output keys may have opened or closed the SRT
                    // output or the plugin feed (SWIRL-143).
                    plugin_keyframes = self.plugin.as_ref().map(PhonePluginFeed::keyframe_wanted);
                    srt_keys_moved = self.obs.as_ref().map(|(_, r)| r.key_moved());
                }
                Wake::Command(LiveCommand::ResetLatency) => {
                    self.reset_latency(Instant::now(), "dashboard");
                }
                Wake::Caller(c) => {
                    // A caller is a join on its key; a hand-over a repair.
                    let key = c.caller_key().map(str::to_owned);
                    if let Some((out, registration)) = self.obs.as_mut()
                        && out.incoming(c, registration)
                    {
                        self.output_keyframe_wish(key.as_deref());
                    }
                }
                Wake::PluginKeyframe => {
                    if let Some(w) = self
                        .plugin
                        .as_ref()
                        .map(PhonePluginFeed::take_keyframe_wishes)
                    {
                        self.obs_keyframe_wanted |= w.repair;
                        for k in &w.joins {
                            self.output_keyframe_wish(Some(k.as_str()));
                        }
                    }
                }
                Wake::SrtKeyMoved => {
                    // A newer session took an output key: the output and
                    // its OBS callers go there (all keys moved), or the
                    // callers of the moved keys reconnect there.
                    if let Some((out, registration)) = self.obs.as_mut() {
                        out.key_moved(registration);
                    }
                }
                Wake::Timer => {}
            }
            let now = Instant::now();
            if let Some(reason) = self.check_end(now) {
                break reason;
            }
            self.maybe_recheck(now);
            self.step(now).await;
            // The drain ends with the receiver's last release (SWIRL-137).
            if self.drain_until.is_some() && !self.receiver.holds_frames() {
                break EndReason::Stopped;
            }
        };
        self.finish(reason).await
    }

    pub(super) fn next_deadline(&self) -> Instant {
        // While draining, expiry and idle end nothing (SWIRL-396): their
        // past instants would spin the loop; the drain bound replaces them.
        let mut t = self
            .drain_until
            .unwrap_or_else(|| {
                self.expiry_recheck_until
                    .unwrap_or(self.expires)
                    .min(self.idle_end())
            })
            .min(self.next_flush);
        if let Some(s) = self.next_stats {
            t = t.min(s);
        }
        if !self.recheck_in_flight {
            t = t.min(self.next_recheck);
        }
        if let (Some(r), Some(c)) = (&self.report, &self.control) {
            t = t.min(r.next);
            // The gap does not end a report during the stop's drain.
            if !self.stopped {
                t = t.min(self.last_auth + c.config().report_gap);
            }
        }
        // Nothing to send before the first authentic packet gives a link.
        if self.reply_link.is_some()
            && let Some(us) = self.receiver.next_timeout()
        {
            t = t.min(self.at(us));
        }
        if self.reply_link.is_some() {
            // Per-link probes, and when a link would go dead.
            let now = Instant::now();
            let quiet_after = self.config.idle_link_quiet;
            for (&id, l) in &self.links {
                if self.links.len() > 1 && l.alive && l.last_auth + LINK_DEAD_AFTER > now {
                    t = t.min(l.last_auth + LINK_DEAD_AFTER);
                }
                // A quiet link waits for its next packet (SWIRL-477).
                if l.quiet {
                    continue;
                }
                if !quiet_after.is_zero() && Some(id) != self.reply_link {
                    t = t.min(l.last_auth + quiet_after);
                }
                t = t.min(self.at(l.prober.next_due_us()));
            }
        }
        // A pending keyframe wish: when the policy lets it go out.
        if self.reply_link.is_some() && self.keyframe_wanted() {
            let due = self.keyframes.due(
                Instant::now(),
                self.keyframe_lag(),
                self.keyframe_main_only(),
            );
            t = t.min(due);
        }
        if let Some(until) = self.drain_until {
            t = t.min(until);
        } else {
            if let Some(due) = self.outage.next_due() {
                t = t.min(due);
            }
            if let Some(due) = self.next_grow() {
                t = t.min(due);
            }
            // The SRT output's filler (SWIRL-185).
            if let Some(next) = self.obs.as_ref().and_then(|(out, _)| out.next_tick()) {
                t = t.min(next);
            }
        }
        // The next periodic FEEDBACK; none before there is a link to send it
        // on, so a session without a phone link never spins.
        if self.reply_link.is_some()
            && let Some(us) = self.bitrate.next_due_us()
        {
            t = t.min(self.at(us));
        }
        t
    }

    /// Whether the session ends now. At `expires` it starts the final
    /// re-check instead (see the module docs) and ends only when that runs
    /// out of time; going idle meanwhile ends it as expired, as before.
    pub(super) fn check_end(&mut self, now: Instant) -> Option<EndReason> {
        if self.fatal {
            return Some(EndReason::Failed);
        }
        if self.stopped {
            // Drain: what the receiver holds is released on its schedule
            // (to the plugin and the SRT output), then the session ends.
            let latency = Duration::from_micros(self.latency_us());
            let until = *self
                .drain_until
                .get_or_insert_with(|| now + latency + DRAIN_SLACK);
            if now >= until || !self.receiver.holds_frames() {
                return Some(EndReason::Stopped);
            }
            // The drain is bounded: no expiry or idle end cuts it short
            // (SWIRL-396).
            return None;
        }
        let idle_at = self.last_auth + self.config.idle_timeout;
        if now < idle_at && self.idle_hold {
            self.idle_hold = false;
            info!(session = %self.id, "phone back; idle hold for OBS callers ends");
        }
        if now >= self.expires {
            match self.expiry_recheck_until {
                None => {
                    let until = now + LOOKUP_TIMEOUT + EXPIRY_RECHECK_SLACK;
                    self.expiry_recheck_until = Some(until);
                    debug!(
                        session = %self.id,
                        expires_at = %self.expires_at,
                        "session expiry reached; final re-check"
                    );
                    if !self.recheck_in_flight {
                        self.start_recheck();
                    }
                }
                Some(until) if now >= until => {
                    warn!(
                        session = %self.id,
                        "session expiry re-check got no answer in time; session ends"
                    );
                    return Some(EndReason::Expired);
                }
                Some(_) => {}
            }
            if now >= idle_at {
                return Some(EndReason::Expired);
            }
            return None;
        }
        if now < idle_at {
            return None;
        }
        // SWIRL-287: OBS callers keep the session (and its fill) up to the
        // hold cap; the last caller leaving ends it on the next wakeup.
        // Only while the fill runs: without it callers get nothing, and a
        // caller that left is never seen (no failed send).
        let callers = self
            .obs
            .as_ref()
            .filter(|(out, _)| out.next_tick().is_some())
            .map_or(0, |(out, _)| out.callers());
        if callers > 0 && now < idle_at + self.config.idle_hold_max {
            if !self.idle_hold {
                self.idle_hold = true;
                info!(
                    session = %self.id,
                    callers,
                    hold_max_s = self.config.idle_hold_max.as_secs(),
                    "no packets from the phone for idle_timeout; session held live for its OBS callers"
                );
            }
            return None;
        }
        Some(EndReason::Idle)
    }

    /// When the session goes idle: `idle_timeout` after the last authentic
    /// packet, plus the hold cap while it is held for OBS callers.
    fn idle_end(&self) -> Instant {
        let at = self.last_auth + self.config.idle_timeout;
        if self.idle_hold {
            at + self.config.idle_hold_max
        } else {
            at
        }
    }

    pub(super) async fn step(&mut self, now: Instant) {
        self.outage_advance(now, false);
        if self.reply_link.is_some() {
            self.update_links(now);
            self.update_quiet(now);
            self.grow_step(now);
            let now_us = self.now_us(now);
            self.receiver.poll(now_us);
            let mut bodies = std::mem::take(&mut self.pending);
            while let Some(b) = self.receiver.poll_transmit() {
                let route = if matches!(b, Body::Nack(_)) {
                    if let Some(t) = self.bitrate_trace.as_mut() {
                        t.event(TraceEvent::Nack { t: now_us });
                    }
                    Route::ReplyAndBackup
                } else {
                    Route::Reply
                };
                bodies.push((route, b));
            }
            for (&id, l) in self.links.iter_mut().filter(|(_, l)| !l.quiet) {
                if let Some(mut p) = l.prober.poll(now_us) {
                    p.probe_id = probe_wire_id(id, p.probe_id);
                    bodies.push((Route::Link(id), Body::Probe(p)));
                }
            }
            while let Some(ev) = self.receiver.poll_event() {
                self.on_event(ev);
            }
            // After the released frames: the SRT output fills what is still
            // missing up to now (SWIRL-185).
            // Not while draining: the end of the stream is no outage.
            if self.drain_until.is_none()
                && let Some((out, _)) = self.obs.as_mut()
                && out.tick(now_us)
            {
                self.obs_keyframe_wanted = true;
            }
            // One FEEDBACK carries both: a due target (periodic or a cut)
            // and a keyframe request, which never waits for the timer.
            let keyframe = self.keyframe_request(now);
            let step = bitrate_trace::step(
                &mut self.bitrate,
                now_us,
                self.bitrate_trace.as_mut().map(|t| t as &mut dyn EventSink),
            );
            let cut_applied = step.cut.is_some() && self.bitrate.fixed_target().is_none();
            if let Some(cut) = step.cut {
                self.log_cut(&cut);
            }
            let due = step.due;
            // A new FEC parity goes out at once, also on the backup link.
            let fec_changed = self.fec_step(now_us);
            if keyframe || due.is_some() || fec_changed {
                let target = due.unwrap_or_else(|| self.bitrate.current_target());
                if due.is_none()
                    && let Some(t) = self.bitrate_trace.as_mut()
                {
                    t.event(TraceEvent::Keyframe {
                        t: now_us,
                        kbps: target,
                    });
                }
                let route = if keyframe || cut_applied || fec_changed {
                    Route::ReplyAndBackup
                } else {
                    Route::Reply
                };
                bodies.push((
                    route,
                    Body::Feedback(self.feedback(now_us, target, keyframe)),
                ));
            }
            for (route, b) in bodies {
                match route {
                    Route::Link(id) => self.send_on(id, b).await,
                    Route::To(id, addr) => self.send_to(id, addr, b).await,
                    Route::Reply => {
                        if let Some(id) = self.reply_link {
                            self.send_on(id, b).await;
                        }
                    }
                    Route::ReplyAndBackup => {
                        if let Some(backup) = self.backup_link() {
                            self.send_on(backup, b.clone()).await;
                        }
                        if let Some(id) = self.reply_link {
                            self.send_on(id, b).await;
                        }
                    }
                }
            }
        }
        if now >= self.next_flush {
            self.next_flush = now + FLUSH_INTERVAL;
            self.flush();
            // Once per second is plenty for a clock that drifts.
            self.check_clock(now);
        }
        if let Some(next) = self.next_stats
            && now >= next
        {
            self.next_stats = Some(now + self.config.stats_interval);
            self.log_stats(now);
        }
        self.report_tick(now);
    }
}
