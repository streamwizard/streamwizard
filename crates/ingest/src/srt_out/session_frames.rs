use super::*;

impl SessionOutput {
    /// After a lost or late video frame (muxed output only).
    pub fn video_gap(&mut self, feed_id: u8) {
        if let Source::Mux(m) = &mut self.source
            && feed_id == m.feed_id()
        {
            m.video_gap();
        }
    }

    /// The release delay stepped by `delta_us` (SWIRL-375; see
    /// [`TsMuxer::step_clock`]).
    pub fn step_clock(&mut self, delta_us: i64) {
        if let Source::Mux(m) = &mut self.source {
            m.step_clock(delta_us);
        }
    }

    /// Muxes one released frame and queues it for every caller that is
    /// started or starts at this keyframe (muxed output only), with the
    /// video outage handling of the module docs. `release_us` is the
    /// frame's scheduled release time (session clock, the playout clock's
    /// `release_at`), which the release-clock timestamps follow
    /// ([`TsMuxer::push_at`]). Returns whether callers wait for a keyframe
    /// the phone should be asked for: video came back after an outage with
    /// a delta frame (callers that attached during the outage start at a
    /// keyframe only).
    pub fn on_frame(&mut self, frame: &Frame, release_us: Option<u64>) -> bool {
        self.check_codec(frame);
        let closes = self.closes();
        let release_us = release_us.map(|us| self.to_mux_clock(us));
        let Source::Mux(muxer) = &mut self.source else {
            return false;
        };
        if frame.feed_id != muxer.feed_id() {
            return false;
        }
        let outage = &mut self.outage;
        let mode = outage.config.mode;
        // Capture times of audio and video are on the same clock (µs).
        if frame.frame_type == FrameType::Audio
            && outage.since_us.is_none()
            && let Some(last) = outage.last_video_us
            && frame.capture_ts.saturating_sub(last) > outage.config.threshold.as_micros() as u64
        {
            outage.since_us = Some(last);
            outage.count += 1;
            let callers = self.subscribers.len();
            info!(
                session = %self.session,
                without_video_ms = (frame.capture_ts - last) / 1000,
                mode = mode.as_str(),
                callers,
                "SRT output: video outage, audio goes on without video"
            );
            if closes {
                // Dropping a subscriber's queue ends its sender thread,
                // which closes the socket.
                for s in self.subscribers.drain(..) {
                    s.counters.set_close_reason(CloseReason::VideoOutage);
                }
            }
        }
        let before = muxer.stats();
        let mut keyframe_wanted = self.mux_and_send(frame, release_us);
        keyframe_wanted |= self.fill_notes();
        if let Source::Mux(m) = &self.source
            && m.filling()
            && frame.frame_type == FrameType::VideoDelta
        {
            // Video is back without a keyframe; the skip frames end only
            // at one.
            keyframe_wanted = true;
        }
        if let Source::Mux(m) = &self.source {
            let after = m.stats();
            add(
                &self.stats.audio_drift_dropped,
                after.audio_drift_dropped - before.audio_drift_dropped,
            );
            add(
                &self.stats.audio_drift_inserted,
                after.audio_drift_inserted - before.audio_drift_inserted,
            );
            add(
                &self.stats.audio_resyncs,
                after.audio_resyncs - before.audio_resyncs,
            );
        }
        keyframe_wanted
    }

    /// After a hand-over the new session may send another video codec
    /// (the app restarted with another setting): the TS cannot switch
    /// codecs under OBS, so its callers are closed and the output starts
    /// afresh (OBS reconnects).
    pub(super) fn check_codec(&mut self, frame: &Frame) {
        if self.handovers_in == 0 || frame.frame_type != FrameType::VideoConfig {
            return;
        }
        let Source::Mux(m) = &self.source else {
            return;
        };
        let (Some(old), Some(new)) = (m.codec(), crate::media::detect_codec(&frame.data)) else {
            return;
        };
        if old == new {
            return;
        }
        let fresh = TsMuxer::with_timestamps(m.feed_id(), m.timestamps());
        self.source = Source::Mux(fresh);
        self.clock = self.epoch;
        self.apply_fill();
        let callers = self.subscribers.len();
        for s in self.subscribers.drain(..) {
            s.counters.set_close_reason(CloseReason::CodecChanged);
        }
        info!(session = %self.session, from = %old, to = %new, callers, "SRT output: the video codec changed after a hand-over; callers closed, the output starts afresh");
    }

    /// The muxing and fan-out of [`Self::on_frame`].
    pub(super) fn mux_and_send(&mut self, frame: &Frame, release_us: Option<u64>) -> bool {
        let Source::Mux(muxer) = &mut self.source else {
            return false;
        };
        let Some(muxed) = muxer.push_at(frame, release_us) else {
            return false;
        };
        self.last_out = Some(Instant::now());
        let outage = &mut self.outage;
        let mode = outage.config.mode;
        inc(&self.stats.ts_frames);
        add(
            &self.stats.audio_silence_frames,
            u64::from(muxed.silence_frames),
        );
        let random_access = muxed.random_access;
        let mut keyframe_wanted = false;
        if matches!(
            frame.frame_type,
            FrameType::VideoKey | FrameType::VideoDelta
        ) {
            if let Some(since) = outage.since_us.take() {
                keyframe_wanted = !random_access && self.subscribers.iter().any(|s| !s.started);
                info!(
                    session = %self.session,
                    outage_ms = frame.capture_ts.saturating_sub(since) / 1000,
                    keyframe = random_access,
                    mode = mode.as_str(),
                    callers = self.subscribers.len(),
                    "SRT output: video is back"
                );
            }
            outage.last_video_us = Some(frame.capture_ts);
        }
        if self.subscribers.is_empty() {
            return false;
        }
        if !random_access && !self.subscribers.iter().any(|s| s.started) {
            return keyframe_wanted;
        }
        let chunks: Vec<Arc<[u8]>> = muxed.bytes.chunks(MESSAGE_LEN).map(Arc::from).collect();
        // A keyframe's output starts with PAT and PMT: waiting callers
        // start there, with audio from START_AUDIO_AFTER after it. After a
        // hand-over wait, held-back frames and filler packets can come
        // before it (`entry`): waiting callers start at the keyframe.
        let audio_from = muxed
            .video_pts
            .map(|p| (p + us_to_90k(START_AUDIO_AFTER.as_micros() as u64)) & PTS_MASK);
        let from_entry: Vec<Arc<[u8]>>;
        let first: &[Arc<[u8]>] = if muxed.entry == 0 {
            &chunks
        } else {
            from_entry = muxed.bytes[muxed.entry..]
                .chunks(MESSAGE_LEN)
                .map(Arc::from)
                .collect();
            &from_entry
        };
        let join = if random_access {
            Join::Here(first, audio_from)
        } else {
            Join::Wait
        };
        fan_out(
            &mut self.subscribers,
            &chunks,
            join,
            Instant::now(),
            (self.session, &self.stats, &mut self.drop_log),
        );
        keyframe_wanted
    }

    /// The timer side of the filler (SWIRL-185, `fill` mode, muxed output
    /// on the release clock): `now_us` is the session clock now. With no
    /// video, or no media at all, for [`crate::ts::FILL_IDLE_AFTER`], skip
    /// frames and silent audio go out up to now ([`TsMuxer::tick`]), so a
    /// connected caller's timeline never stops. Returns whether the phone
    /// should be asked for a keyframe.
    pub fn tick(&mut self, now_us: u64) -> bool {
        if self.subscribers.is_empty() {
            return false;
        }
        let now_us = self.to_mux_clock(now_us);
        self.last_tick = Some(Instant::now());
        let Source::Mux(muxer) = &mut self.source else {
            return false;
        };
        let Some(muxed) = muxer.tick(now_us) else {
            return self.fill_notes();
        };
        self.last_out = Some(Instant::now());
        let chunks: Vec<Arc<[u8]>> = muxed.bytes.chunks(MESSAGE_LEN).map(Arc::from).collect();
        fan_out(
            &mut self.subscribers,
            &chunks,
            Join::Wait,
            Instant::now(),
            (self.session, &self.stats, &mut self.drop_log),
        );
        self.fill_notes()
    }

    /// When [`Self::tick`] wants to run next: soon while a fill goes on,
    /// else when the filler's idle time after the last output has passed;
    /// never sooner than [`FILL_TICK`] after the last tick (a tick that
    /// finds nothing to fill must not make the task spin). `None` without
    /// callers or outside `fill` mode.
    pub fn next_tick(&self) -> Option<Instant> {
        let Source::Mux(m) = &self.source else {
            return None;
        };
        let fill = m.fill()?;
        if self.subscribers.is_empty() || m.timestamps() != TimestampMode::Release {
            return None;
        }
        let last = self.last_out?;
        let next = if m.filling() || m.audio_filling() {
            last + FILL_TICK
        } else {
            last + fill.idle_after
        };
        Some(self.last_tick.map_or(next, |t| next.max(t + FILL_TICK)))
    }

    /// Logs what the filler did; true when it started (the phone should be
    /// asked for a keyframe: video can only come back at one).
    pub(super) fn fill_notes(&mut self) -> bool {
        let Source::Mux(m) = &mut self.source else {
            return false;
        };
        let mut keyframe = false;
        for note in m.take_fill_notes() {
            let callers = self.subscribers.len();
            match note {
                FillNote::VideoStarted { missing_ms } => {
                    keyframe = true;
                    info!(session = %self.session, missing_ms, callers, "SRT output: video missing, filling with skip frames (the last picture)");
                }
                FillNote::VideoEnded { frames, ms } => {
                    info!(session = %self.session, skip_frames = frames, fill_ms = ms, callers, "SRT output: video back at a keyframe; skip frames end");
                }
                FillNote::VideoUnsupported(reason) => {
                    self.fill_fallback = true;
                    warn!(session = %self.session, reason, "SRT output: no skip frames for this video stream; video outages close the callers instead (fill falls back to close)");
                }
                FillNote::IdleStarted { missing_ms } => {
                    info!(session = %self.session, missing_ms, callers, "SRT output: no media, filling with silence and skip frames");
                }
                FillNote::IdleEnded { frames } => {
                    info!(session = %self.session, silent_frames = frames, callers, "SRT output: audio back; silence fill ends");
                }
            }
        }
        keyframe
    }
}
