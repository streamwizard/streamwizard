use super::*;

impl Live {
    // ----- session reports (SWIRL-139) -----

    pub(super) fn swl_counters(&self) -> SwlCounters {
        let r = self.receiver.stats();
        let (video_frames, video_lost) = self.video.totals();
        SwlCounters {
            data_bytes: self.counters.data_bytes,
            data_packets: r.data_packets,
            missing: r.gaps.missing,
            given_up: r.gaps.given_up,
            recovered: r.gaps.recovered,
            reorder_fills: r.gaps.reorder.samples,
            too_late: r.too_late_packets,
            auth_failed: self.counters.auth_failed,
            video_frames,
            video_lost,
        }
    }

    pub(super) fn swl_gauges(&self, now: Instant) -> SwlGauges {
        let rtt = self.receiver.rtt();
        let now_us = self.now_us(now);
        let bitrate = self.bitrate.config();
        let target = self.bitrate.current_target();
        SwlGauges {
            srtt_ms: (rtt.samples() > 0).then(|| rtt.srtt_us() as f64 / 1000.0),
            buffered_ms: self
                .newest_capture
                .and_then(|ts| self.receiver.release_at(ts))
                .map(|at| at.wrapping_sub(now_us) as i64 as f64 / 1000.0),
            latency_ms: self.latency_us() / 1000,
            latency_start_ms: self.budget.max_us.map(|_| self.budget.latency_us / 1000),
            feed_state: self.outage.health().map(|h| h.as_str()),
            freeze_ms: self.video.freeze(now).map(|d| d.as_millis() as u64),
            target_kbps: (target > 0).then_some(target.into()),
            floor_kbps: (target > 0).then_some(bitrate.limits.floor_kbps.into()),
            links: Some(self.links.len() as u64),
            links_alive: Some(self.links.values().filter(|l| l.alive).count() as u64),
        }
    }

    /// Starts a report at an authentic packet when none runs.
    pub(super) fn start_report(&mut self, now: Instant, src: SocketAddr) {
        if self.report.is_some() {
            return;
        }
        let Some(bridge) = self.control.as_ref() else {
            return;
        };
        let privacy = self.privacy.get_or_insert_with(|| bridge.privacy());
        let handle = bridge.start(
            AuthorizeRequest {
                protocol: Protocol::Swl,
                credential: Credential::LiveSession(self.id),
                remote_ip: Some(src.ip()),
            },
            Some(self.commands_tx.clone()),
            Some(privacy.ids()),
        );
        let next = now + bridge.config().stats_interval;
        let mark = self.swl_counters();
        debug!(session = %self.id, "session report started");
        self.report = Some(Report {
            handle,
            started: now,
            start_bytes: mark.data_bytes,
            mark,
            mark_at: now,
            prev: None,
            next,
            at_once: false,
        });
        self.video.new_window();
    }

    /// Ends the running report with the average media bitrate from its
    /// start to the last authentic packet, and the reason.
    pub(super) fn end_report(&mut self, reason: Option<SessionEndReason>) {
        // The newer session carries the privacy state itself (SWIRL-441).
        if let (Some(SessionEndReason::Replaced), Some(p)) = (reason, &self.privacy) {
            p.set(None);
        }
        if let Some(r) = self.report.take() {
            let span = self.last_auth.saturating_duration_since(r.started);
            let bytes = self.counters.data_bytes.saturating_sub(r.start_bytes);
            r.handle
                .end(stats_bridge::average_kbps(bytes, span), reason);
        }
    }

    /// The reason a report ends with: the session's end reason (`None`: the
    /// phone went silent for the report gap). The phone's stop wins; then a
    /// newer session that took this one's output keys; revoked, shutdown
    /// and failures carry none (§5.4).
    pub(super) fn end_cause(&self, reason: Option<EndReason>) -> Option<SessionEndReason> {
        let superseded = self.obs.as_ref().is_some_and(|(_, r)| r.is_superseded())
            || self
                .plugin
                .as_ref()
                .is_some_and(PhonePluginFeed::is_superseded);
        match reason {
            // The phone stopped; whatever cut its drain short.
            _ if self.stopped => Some(SessionEndReason::Stopped),
            Some(EndReason::Stopped) => Some(SessionEndReason::Stopped),
            _ if superseded => Some(SessionEndReason::Replaced),
            None | Some(EndReason::Idle) => Some(SessionEndReason::Idle),
            Some(EndReason::Expired) => Some(SessionEndReason::Expired),
            Some(EndReason::Revoked | EndReason::Shutdown | EndReason::Failed) => None,
        }
    }

    /// The feed state changed: a sample goes out at once (SWIRL-485).
    pub(super) fn sample_at_once(&mut self) {
        if let Some(r) = self.report.as_mut() {
            r.at_once = true;
        }
    }

    /// A due sample, or the end of a report whose phone went silent.
    pub(super) fn report_tick(&mut self, now: Instant) {
        let (Some(bridge), Some(r)) = (self.control.as_ref(), self.report.as_ref()) else {
            return;
        };
        let (gap, interval) = (bridge.config().report_gap, bridge.config().stats_interval);
        // Not during the phone's stop: its drain (the budget + 200 ms) may
        // outlast the gap, and `finish` ends the report as `stopped`.
        if !self.stopped && now >= self.last_auth + gap {
            info!(
                session = %self.id,
                silent_ms = now.saturating_duration_since(self.last_auth).as_millis() as u64,
                "no packets from the phone; session end reported to rest-api (a new report \
                 starts when packets return)"
            );
            let cause = self.end_cause(None);
            self.end_report(cause);
            return;
        }
        if now < r.next {
            if r.at_once {
                self.report_at_once(now);
            }
            return;
        }
        let counters = self.swl_counters();
        let gauges = self.swl_gauges(now);
        let Some(r) = self.report.as_mut() else {
            return;
        };
        let sample = stats_bridge::swl_stats(
            &r.mark,
            &counters,
            now.saturating_duration_since(r.mark_at),
            gauges,
        );
        r.prev = Some((r.mark, r.mark_at));
        r.mark = counters;
        r.mark_at = now;
        // The 1 s sample carries the new state too.
        r.at_once = false;
        self.video.new_window();
        // On the interval grid; after a stall, from now.
        r.next += interval;
        if r.next <= now {
            r.next = now + interval;
        }
        r.handle.stats(sample);
    }

    /// The sample at once: the window since the last 1 s sample (since the
    /// one before when that is shorter than [`MIN_RATE_WINDOW`], so its
    /// rates are not noise), without closing it; the next 1 s sample covers
    /// it again. Off the 1 s grid and out of the batch
    /// ([`SessionReport::stats_now`]).
    fn report_at_once(&mut self, now: Instant) {
        let counters = self.swl_counters();
        let gauges = self.swl_gauges(now);
        let Some(r) = self.report.as_mut() else {
            return;
        };
        r.at_once = false;
        let since = if now.saturating_duration_since(r.mark_at) >= MIN_RATE_WINDOW {
            Some((r.mark, r.mark_at))
        } else {
            r.prev
        };
        // Just after the report started: the 1 s sample comes soon.
        if let Some((mark, at)) = since {
            let window = now.saturating_duration_since(at);
            r.handle
                .stats_now(stats_bridge::swl_stats(&mark, &counters, window, gauges));
        }
    }

    /// A cut of the controller: at debug level when applied; in
    /// fixed-target mode, where it is not, at info, so a ground-truth run
    /// shows what the controller would have done.
    pub(super) fn log_cut(&self, cut: &Cut) {
        let q_ms = cut.queue_us as f64 / 1000.0;
        let anchor_kbps = (cut.anchor_bps / 1000.0).round() as u64;
        match self.bitrate.fixed_target() {
            Some(fixed) => info!(
                session = %self.id,
                applied = false,
                fixed_kbps = fixed,
                queue_ms = format_args!("{q_ms:.1}"),
                anchor_kbps,
                from_kbps = cut.from_kbps,
                to_kbps = cut.to_kbps,
                recut = cut.recut,
                loss = cut.loss,
                rise = cut.rise,
                "bitrate cut NOT applied (fixed-target mode)"
            ),
            None => debug!(
                session = %self.id,
                queue_ms = format_args!("{q_ms:.1}"),
                anchor_kbps,
                from_kbps = cut.from_kbps,
                to_kbps = cut.to_kbps,
                recut = cut.recut,
                loss = cut.loss,
                rise = cut.rise,
                "bitrate cut"
            ),
        }
    }

    /// Warns when the playout clock cannot follow the drift between the
    /// phone's and the server's clock (§4.5). Release timing is not
    /// changed; the warning only makes the growing (or shrinking) latency
    /// visible.
    pub(super) fn check_clock(&mut self, now: Instant) {
        self.check_clock_sync(now);
        self.check_too_early(now);
        let health = self.receiver.clock().health();
        let sync = self.receiver.clock_sync().estimate(self.now_us(now));
        if let Some(h) = health {
            self.stats.health.clock(now, h, sync);
        }
        let (Some(alert), Some(h)) = (self.clock_watch.check(now, health), health) else {
            return;
        };
        let drift = clock_drift_ppm(health, sync);
        match alert {
            ClockAlert::Behind => warn!(
                session = %self.id,
                drift_ppm = %drift,
                offset_error_ms = %clock_error_ms(health),
                slew_limit_ppm = h.max_slew_ppm,
                "clock drift exceeds playout slew limit; playout latency drifts from the budget \
                 (likely cause: the clock rate of the server or the phone, e.g. a slow VM clock)"
            ),
            ClockAlert::Recovered => info!(
                session = %self.id,
                drift_ppm = %drift,
                offset_error_ms = %clock_error_ms(health),
                "playout clock back within the slew limit"
            ),
        }
    }

    /// Warns (at most every 10 s) while packets are dropped as too early
    /// (SWIRL-454): the playout clock's offset is far above the path (a
    /// receiver clock drifting faster than the slew limit, or a queued
    /// start of more than 5 s), and without this the stream just stops.
    fn check_too_early(&mut self, now: Instant) {
        let count = self.receiver.stats().too_early_packets;
        let (logged, at) = self.too_early_logged;
        if count == logged || at.is_some_and(|t| now < t + Duration::from_secs(10)) {
            return;
        }
        self.too_early_logged = (count, Some(now));
        let health = self.receiver.clock().health();
        warn!(
            session = %self.id,
            too_early_packets = count,
            d_too_early_packets = count - logged,
            offset_error_ms = %clock_error_ms(health),
            "packets dropped as too early: their release is more than the budget + 5 s \
             away (playout clock far above the path: a fast receiver clock or a long queue \
             at the start; it slews down at the slew limit)"
        );
    }

    /// Logs when the phone-clock estimate is first established and when it
    /// restarts after a clock step (§4.8). The offset itself is not logged.
    pub(super) fn check_clock_sync(&mut self, now: Instant) {
        let sync = self.receiver.clock_sync();
        let Some(e) = sync.estimate(self.now_us(now)) else {
            return;
        };
        let ms = |us: u64| format!("{:.1}", us as f64 / 1000.0);
        if !self.sync_logged {
            self.sync_logged = true;
            info!(
                session = %self.id,
                uncertainty_ms = %ms(e.uncertainty_us),
                rtt_min_ms = %ms(e.min_rtt_us),
                samples = sync.stats().samples,
                "phone clock synced"
            );
        }
        let resets = sync.stats().resets;
        if resets > self.sync_resets {
            self.sync_resets = resets;
            warn!(
                session = %self.id,
                resets,
                uncertainty_ms = %ms(e.uncertainty_us),
                "phone clock stepped; clock sync restarted"
            );
        }
    }

    /// This session's loop woke `late` after its timer asked (SWIRL-268):
    /// counted, and one line per second across all sessions.
    pub(super) fn on_stall(&mut self, late: Duration) {
        self.counters.loop_stalls += 1;
        inc(&self.stats.session_stalls);
        let ms = late.as_millis() as u64;
        self.stats.stall_max_ms.fetch_max(ms, Ordering::Relaxed);
        if let Some(suppressed) = lock(&loop_stall::SESSION_STALL_LOG).allow(Instant::now()) {
            warn!(
                session = %self.id,
                event_loop = "session",
                late_ms = ms,
                stalls = self.counters.loop_stalls,
                not_logged = suppressed,
                "event loop woke late (stall): the session did not run"
            );
        }
    }

    /// One `session stats` line: totals since the session started, `d_*`
    /// since the previous line. No keys, no payload.
    pub(super) fn log_stats(&mut self, now: Instant) {
        let link_detail = self.link_detail(now);
        let c = self.counters;
        let kf = self.keyframes.stats();
        let r = self.receiver.stats();
        let rtt = self.receiver.rtt();
        let prev = self.stats_mark;
        let secs = now.saturating_duration_since(prev.at).as_secs_f64();
        let kbps = if secs > 0.0 {
            (c.data_bytes - prev.counters.data_bytes) as f64 * 8.0 / 1000.0 / secs
        } else {
            0.0
        };
        let ms = |us: u64| us as f64 / 1000.0;
        let clock = self.receiver.clock().health();
        let sync = self.receiver.clock_sync().estimate(self.now_us(now));
        let sync_stats = self.receiver.stats().clock_sync;
        let latency = self.latency.take();
        let signed_ms = |us: i64| format!("{:.1}", us as f64 / 1000.0);
        let b = self.bitrate.stats(self.now_us(now));
        let pa = self
            .plugin
            .as_ref()
            .map(PhonePluginFeed::audio_stats)
            .unwrap_or_default();
        let socket_drops = self.stats.socket_drops.load(Ordering::Relaxed);
        info!(
            session = %self.id,
            latency_ms = self.latency_us() / 1000,
            feed_state = self.feed_state(),
            interval_ms = (secs * 1000.0).round() as u64,
            kbps = kbps.round() as u64,
            frames = c.frames,
            d_frames = c.frames - prev.counters.frames,
            lost = c.lost,
            d_lost = c.lost - prev.counters.lost,
            late = c.late,
            d_late = c.late - prev.counters.late,
            keyframe_requests = c.keyframe_requests,
            d_keyframe_requests = c.keyframe_requests - prev.counters.keyframe_requests,
            keyframe_skipped = kf.skipped,
            keyframe_joins_over_budget = kf.joins_over_budget,
            keyframe_interval_ms = %or_dash(self.keyframes.estimate().map(|d| d.as_millis())),
            datagrams = c.datagrams,
            stalls = c.loop_stalls,
            d_stalls = c.loop_stalls - prev.counters.loop_stalls,
            dispatcher_stalls = self.stats.dispatcher_stalls.load(Ordering::Relaxed),
            socket_drops,
            d_socket_drops = socket_drops.saturating_sub(prev.socket_drops),
            data_packets = r.data_packets,
            d_data_packets = r.data_packets - prev.data_packets,
            too_late_packets = r.too_late_packets,
            too_early_packets = r.too_early_packets,
            playout_overflow = r.playout.overflow,
            playout_feed_limit = r.playout.feed_limit,
            duplicates = r.gaps.duplicates,
            d_duplicates = r.gaps.duplicates - prev.duplicates,
            recovered = r.gaps.recovered,
            d_recovered = r.gaps.recovered - prev.recovered,
            given_up = r.gaps.given_up,
            nacks = r.gaps.nack_packets,
            d_nacks = r.gaps.nack_packets - prev.nack_packets,
            srtt_ms = format_args!("{:.1}", ms(rtt.srtt_us())),
            rttvar_ms = format_args!("{:.1}", ms(rtt.rttvar_us())),
            rtt_min_ms = rtt.min_us().map_or(-1.0, ms),
            rtt_latest_ms = rtt.latest_us().map_or(-1.0, ms),
            clock_error_ms = %clock_error_ms(clock),
            clock_drift_ppm = %clock_drift_ppm(clock, sync),
            clock_queue_ms = %or_dash(self.receiver.clock().queueing().map(|q| signed_ms(q.queue_us))),
            clock_held_s = %or_dash(self.receiver.clock().queueing().map(|q| format!("{:.1}", q.held_us as f64 / 1e6))),
            capture_latency_ms = %or_dash(latency.map(|(median, _)| signed_ms(median))),
            capture_latency_max_ms = %or_dash(latency.map(|(_, max)| signed_ms(max))),
            clock_sync = %if sync.is_some() { "yes" } else { "no" },
            clock_sync_uncertainty_ms = %or_dash(sync.map(|e| format!("{:.1}", ms(e.uncertainty_us)))),
            clock_sync_drift_ppm = %or_dash(sync.map(|e| format!("{:.0}", e.drift_ppm))),
            clock_sync_resets = sync_stats.resets,
            links = self.links.len(),
            links_alive = self.links.values().filter(|l| l.alive).count(),
            reply_link = %or_dash(self.reply_link),
            reply_link_switches = c.reply_link_switches,
            link_downs = c.link_downs,
            link_ups = c.link_ups,
            link_detail = %link_detail,
            obs_callers = self.obs.as_ref().map_or(0, |(out, _)| out.stats().callers),
            obs_video_fills = self.obs.as_ref().map_or(0, |(out, _)| out.stats().video_fills),
            obs_video_fill_frames = self.obs.as_ref().map_or(0, |(out, _)| out.stats().video_fill_frames),
            obs_audio_fill_frames = self.obs.as_ref().map_or(0, |(out, _)| out.stats().audio_fill_frames),
            plugin_audio_filled = pa.silence_frames,
            plugin_audio_dropped = pa.drift_dropped,
            plugin_audio_inserted = pa.drift_inserted,
            plugin_audio_resyncs = pa.resyncs,
            plugin_audio_unfilled = pa.gaps_unfilled,
            target_kbps = b.target_kbps,
            ctl_target_kbps = b.ctl_target_kbps,
            queue_ms = %or_dash(b.queue_ms.map(|q| format!("{q:.1}"))),
            recv_kbps = b.recv_kbps,
            loss_permyriad = b.loss_permyriad,
            cuts = b.cuts,
            d_cuts = b.cuts - prev.cuts,
            fec_parity_pct = self.fec.pct(),
            fec_on = self.fec.pct() > 0,
            fec_loss_permyriad = (self.fec.loss() * 10_000.0) as u32,
            fec_repairs = r.fec.repairs,
            fec_rebuilt = r.fec.rebuilt,
            fec_dropped_repairs = r.fec.dropped_repairs,
            fec_failed_blocks = r.fec.failed_blocks + r.fec.bad_rebuilt,
            feedback_sent = c.feedback,
            d_feedback_sent = c.feedback - prev.counters.feedback,
            "session stats"
        );
        self.stats_mark = StatsMark {
            at: now,
            counters: c,
            data_packets: r.data_packets,
            nack_packets: r.gaps.nack_packets,
            recovered: r.gaps.recovered,
            duplicates: r.gaps.duplicates,
            cuts: b.cuts,
            socket_drops,
        };
    }

    /// Per link for `session stats`: `id/kind/addr/state/srtt_ms/kbps/
    /// data/dups/downs/q_ms/jit_ms/vid_permille/loss_permyriad`,
    /// space-separated. `kbps`: `DATA` datagram bytes over 500 ms. The last
    /// four (SWIRL-36, [`crate::bitrate::LinkEstimate`]): the link's queue
    /// delay now (`-`: nothing in the last 100 ms), its interarrival
    /// jitter, its share of the session's video first sends over 1 s, and
    /// the loss attributed to it over 1 s (`-`: not attributable, the
    /// video is split over several links or the link carries none).
    pub(super) fn link_detail(&mut self, now: Instant) -> String {
        let now_us = self.now_us(now);
        let est = self.bitrate.estimator();
        self.links
            .iter_mut()
            .map(|(&id, l)| {
                let kbps = l.recv_kbps(now_us);
                let e = est.link_estimate(id, now_us);
                format!(
                    "{id}/{}/{}/{}/{:.1}/{}/{}/{}/{}/{}/{}/{}/{}",
                    l.kind.map_or_else(|| "-".to_owned(), |k| format!("{k:?}")),
                    l.addr,
                    l.state(),
                    l.rtt.srtt_us() as f64 / 1000.0,
                    kbps,
                    l.data_packets,
                    l.duplicates,
                    l.downs,
                    or_dash(
                        e.and_then(|e| e.queue_us)
                            .map(|q| format!("{:.1}", q as f64 / 1000.0))
                    ),
                    or_dash(e.map(|e| format!("{:.1}", e.jitter_us as f64 / 1000.0))),
                    or_dash(e.map(|e| e.video_share_permille)),
                    or_dash(e.and_then(|e| e.loss_permyriad)),
                )
            })
            .collect::<Vec<_>>()
            .join(" ")
    }
}
