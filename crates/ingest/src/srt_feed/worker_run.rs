use super::*;

impl Worker {
    pub(super) fn run(mut self, rx: Receiver<Msg>, abort: Arc<AtomicBool>) -> FeedSummary {
        let mut drain_until: Option<Instant> = None;
        loop {
            let now = Instant::now();
            if self.wanted.as_deref().is_some_and(take_notification) {
                self.summary.keyframe_requests += 1;
                inc(&self.stats.srt_in_plugin_keyframe_requests);
            }
            self.take_keys();
            self.relay_callers();
            self.release(now);
            self.relay_tick(Instant::now());
            self.stats_line(now);
            // After the sender: what is queued goes out on schedule. A
            // remuxed output with callers stays (filling) until the drain
            // ends, so a sender that reconnects at once takes it over
            // (SWIRL-186).
            let holding = self
                .relay
                .as_ref()
                .is_some_and(|r| r.muxed() && r.out.callers() > 0);
            if let Some(end) = drain_until
                && ((self.sched.is_empty() && !holding)
                    || now >= end
                    || abort.load(Ordering::Relaxed))
            {
                break;
            }
            if drain_until.is_some() && self.sched.is_empty() {
                // Everything went out: the plugin feed goes offline now,
                // whatever the remuxed output waits for.
                self.feed = None;
                self.wanted = None;
            }
            let mut wake = now + IDLE_POLL;
            if let Some(t) = self.sched.next_wake() {
                wake = wake.min(t);
            }
            if let Some(t) = self.relay.as_ref().and_then(|r| r.out.next_tick()) {
                wake = wake.min(t);
            }
            let wait = wake.saturating_duration_since(now);
            if let Some(end) = drain_until {
                std::thread::sleep(wait.min(end.saturating_duration_since(now)));
                continue;
            }
            match rx.recv_timeout(wait) {
                Ok(m) => self.message(m),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    if abort.load(Ordering::Relaxed) {
                        break;
                    }
                    let now = Instant::now();
                    let mut events = std::mem::take(&mut self.events);
                    self.demux.end_video(&mut events);
                    // The last PES ended with the last message.
                    let last = self.last_arrival.unwrap_or(now);
                    self.handle(&mut events, last);
                    self.events = events;
                    self.sched.finish(now);
                    drain_until = Some(now + self.drain);
                }
            }
        }
        FeedSummary {
            demux: self.demux.stats(),
            sched: self.sched.stats(),
            audio: self.audio.stats(),
            jitter_mean_us: self.jitter_sum_us.checked_div(self.jitter_n).unwrap_or(0),
            relay: self.relay.as_ref().map(Relay::summary),
            ..self.summary
        }
        // The feed goes offline with `self`, the remuxed output's routes
        // and callers too.
    }

    /// A re-check's output keys (SWIRL-457), as a phone session takes them
    /// over: a removed key's callers are closed, plugin slots move. An SRT
    /// sender cannot be asked for the keyframe new slots want.
    pub(super) fn take_keys(&mut self) {
        let Some(keys) = lock(&self.new_keys).take() else {
            return;
        };
        if let Some(r) = self.relay.as_mut() {
            r.registration.set_keys(&keys);
            r.out.drop_removed(&r.registration);
        }
        if let Some(f) = self.feed.as_mut() {
            f.set_keys(&keys);
        }
    }

    /// New callers of the remuxed output, a hand-over from an older
    /// session, and keys a newer session took (SWIRL-186; the relay thread
    /// does this for a passthrough output).
    pub(super) fn relay_callers(&mut self) {
        let Some(r) = self.relay.as_mut() else {
            return;
        };
        while let Ok(c) = r.callers.try_recv() {
            // An SRT sender cannot be asked for a keyframe.
            r.out.incoming(c, &r.registration);
        }
        if take_notification(&r.moved) {
            // A newer session (this sender again, or a phone of the same
            // account) took an output key: the output and its callers go
            // there when it took them all, else its callers are closed.
            r.out.key_moved(&r.registration);
        }
    }

    /// The remuxed output's filler on the release clock: skip frames and
    /// silence while nothing is released (SWIRL-185, [`SessionOutput::tick`]).
    pub(super) fn relay_tick(&mut self, now: Instant) {
        let epoch = self.sched.epoch;
        if let Some(r) = self.relay.as_mut().filter(|r| r.muxed()) {
            r.out
                .tick(now.saturating_duration_since(epoch).as_micros() as u64);
        }
    }

    /// The remuxed output falls back to passthrough (once; SWIRL-186).
    pub(super) fn fall_back(&mut self, reason: &'static str, stream_type: Option<u8>) {
        let Some(r) = self.relay.as_mut().filter(|r| r.muxed()) else {
            return;
        };
        r.fallback = Some(reason);
        let closed = r.out.switch_to_passthrough(r.gate);
        inc(&self.stats.srt_in_relay_fallbacks);
        warn!(
            session = %self.owner,
            reason,
            stream_type = stream_type.map(|t| format!("{t:#04x}")),
            callers_closed = closed,
            "SRT input: the remuxed SRT output cannot carry this stream; it falls back to passthrough (the sender's TS unchanged) for the rest of the session"
        );
    }

    /// The `SRT input: session stats` line, every `stats_every`.
    pub(super) fn stats_line(&mut self, now: Instant) {
        if self.stats_every.is_zero() {
            return;
        }
        let due = *self.next_stats.get_or_insert(now + self.stats_every);
        if now < due {
            return;
        }
        self.next_stats = Some((due + self.stats_every).max(now));
        let s = self.sched.stats();
        let r = self.relay.as_ref().map(Relay::summary);
        let o = r.map(|r| r.out);
        info!(
            session = %self.owner,
            relay = r.map(|r| if r.fallback.is_some() { "passthrough" } else { "remux" }),
            callers = o.map(|o| o.callers),
            hold_now_ms = s.hold_now_us / 1000,
            late_frames = s.late,
            steps_up = s.steps_up,
            steps_down = s.steps_down,
            step_skipped = s.step_skipped,
            remux_late_dropped = r.map(|r| r.late_dropped),
            ts_audio_silence_frames = o.map(|o| o.audio_silence_frames),
            ts_audio_fill_frames = o.map(|o| o.audio_fill_frames),
            ts_audio_resyncs = o.map(|o| o.audio_resyncs),
            ts_audio_drift_dropped = o.map(|o| o.audio_drift_dropped),
            ts_audio_drift_inserted = o.map(|o| o.audio_drift_inserted),
            ts_video_fills = o.map(|o| o.video_fills),
            ts_video_fill_frames = o.map(|o| o.video_fill_frames),
            lost_messages = self.summary.lost_messages,
            "SRT input: session stats"
        );
    }

    pub(super) fn message(&mut self, m: Msg) {
        // A passthrough after a fallback gets the message first, unchanged.
        let passthrough = self.relay.as_ref().is_some_and(|r| !r.muxed());
        if passthrough && let Some(r) = self.relay.as_mut() {
            r.registration.supersede_older();
            r.out.on_ts_at(&m.data, m.arrival);
        }
        self.demux_message(&m);
        if !passthrough && let Some(r) = self.relay.as_mut().filter(|r| !r.muxed()) {
            // It fell back on this message.
            r.registration.supersede_older();
            r.out.on_ts_at(&m.data, m.arrival);
        }
    }
}
