use super::*;

impl Live {
    /// Opens the MPEG-TS output for OBS and registers the session's output
    /// keys with it, if the SRT output is on and the session has keys.
    pub(super) fn open_srt_output(&mut self) {
        let Some(srt) = &self.srt else {
            return;
        };
        if self.output_keys.is_empty() {
            return;
        }
        let (registration, rx) = srt.register(self.id, &self.output_keys);
        // Release times are µs since `epoch`, the session clock's 0.
        let out = SessionOutput::new(self.id, srt.queue(), self.stats.clone())
            .with_timestamps(self.config.srt_timestamps)
            .with_video_outage(self.config.srt_video_outage)
            .with_handover(HandoverConfig::new(
                self.config.srt_handover_grid,
                self.config.srt_handover_early,
                srt.caller_lead(),
            ))
            .with_clock(self.epoch);
        self.obs = Some((out, registration));
        self.obs_callers = Some(rx);
    }

    /// Registers the session's valid output keys with the plugin
    /// connections, if the plugin socket is on and there are any.
    pub(super) fn open_plugin_feed(&mut self) {
        let Some(hub) = &self.hub else {
            return;
        };
        // The current budget: a feed opened after a grow (late output keys,
        // SWIRL-143) gets it too; later steps go through `set_latency`.
        let latency = Duration::from_micros(self.latency_us());
        let Some(feed) = hub.register_feed(self.id, &self.output_keys, latency) else {
            return;
        };
        // `epoch` is the session clock's 0, the base of release_us.
        let mut feed = PhonePluginFeed::new(
            feed,
            self.config.plugin_audio,
            self.epoch,
            self.stats.clone(),
        );
        if self.trace.is_some() {
            feed.trace_stamps();
        }
        if let Some(h) = self.outage.health() {
            feed.set_health(h);
        }
        self.plugin = Some(feed);
    }

    /// Takes over a re-check's output keys (SWIRL-143, module docs). Same
    /// set: nothing happens. Otherwise each output gets the new set: a
    /// removed key's routes go and its OBS callers are closed; an added
    /// key routes here. The SRT output and the plugin feed are opened
    /// when the session gets its first keys and closed when it has none
    /// left.
    pub(super) fn apply_output_keys(&mut self, keys: &[String]) {
        let new = Zeroizing::new(unique_keys(keys));
        let added = new.iter().filter(|k| !self.output_keys.contains(k)).count();
        let removed = self.output_keys.iter().filter(|k| !new.contains(k)).count();
        if added == 0 && removed == 0 {
            return;
        }
        self.output_keys = new;
        inc(&self.stats.output_key_changes);
        info!(
            session = %self.id,
            added,
            removed,
            total = self.output_keys.len(),
            "session output keys changed"
        );
        match self.obs.as_mut() {
            Some((out, registration)) => {
                registration.set_keys(&self.output_keys);
                out.drop_removed(registration);
                if self.output_keys.is_empty() {
                    // Nothing routes here any more: no output to feed.
                    self.obs = None;
                    self.obs_callers = None;
                }
            }
            None => self.open_srt_output(),
        }
        match self.plugin.as_mut() {
            Some(feed) => {
                if feed.set_keys(&self.output_keys).keyframe {
                    self.obs_keyframe_wanted = true;
                }
                if valid_keys(&self.output_keys).is_empty() {
                    self.plugin = None;
                }
            }
            None => {
                self.open_plugin_feed();
                // Mid-stream: its subscribers start at a keyframe.
                if self.plugin.is_some() {
                    self.obs_keyframe_wanted = true;
                }
            }
        }
    }

    pub(super) fn now_us(&self, t: Instant) -> u64 {
        t.saturating_duration_since(self.epoch).as_micros() as u64
    }

    pub(super) fn at(&self, us: u64) -> Instant {
        self.epoch + Duration::from_micros(us)
    }

    /// Like [`Self::at`] for a session-clock time that may be before the
    /// epoch (read as a signed `i64`); `None` if `Instant` cannot hold it.
    pub(super) fn at_signed(&self, us: u64) -> Option<Instant> {
        let us = us as i64;
        if us >= 0 {
            self.epoch.checked_add(Duration::from_micros(us as u64))
        } else {
            self.epoch
                .checked_sub(Duration::from_micros(us.unsigned_abs()))
        }
    }

    /// Capture → release timing of a frame captured at `capture_ts` (phone
    /// clock), from the receiver's estimate of the phone clock (§4.8).
    /// `None` until the clock is synced. Only measures: release times stay
    /// the playout clock's.
    pub(crate) fn frame_timing(&self, capture_ts: u64) -> Option<FrameTiming> {
        let release_us = self.receiver.release_at(capture_ts)?;
        let sync = self.receiver.clock_sync();
        let captured_us = sync.to_local(capture_ts)?;
        let uncertainty_us = sync.estimate(release_us)?.uncertainty_us;
        Some(FrameTiming {
            captured_us,
            release_us,
            latency_us: release_us.wrapping_sub(captured_us) as i64,
            uncertainty_us,
        })
    }
}
