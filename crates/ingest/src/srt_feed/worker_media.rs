use super::*;

impl Worker {
    pub(super) fn demux_message(&mut self, m: &Msg) {
        let mut events = std::mem::take(&mut self.events);
        self.last_arrival = Some(m.arrival);
        let mut lost = m.dropped_before;
        if m.pktseq >= 0 {
            if let Some(last) = self.last_seq {
                let gap = m.pktseq.wrapping_sub(last).wrapping_sub(1) & SEQ_MASK;
                // A step back (or a huge jump) is no loss we can count.
                if gap > 0 && gap < SEQ_MASK / 2 {
                    self.summary.lost_messages += gap as u64;
                    // Dropped messages are in that gap already.
                    lost = lost.max(gap as u64);
                }
            }
            self.last_seq = Some(m.pktseq);
        }
        if lost > 0 {
            self.demux.input_lost(lost, &mut events);
        }
        self.demux.push(&m.data, m.srctime_us, &mut events);
        let video = self.demux.stats().video_packets;
        match self.last_video {
            Some((n, at)) if n == video => {
                // The stream goes on without video: after 100 ms (in
                // arrival times, so a stall of this thread or the relay
                // cannot cut a PES whose rest is still queued) the open
                // video PES is complete.
                if self.demux.video_pes_open()
                    && m.arrival.saturating_duration_since(at) >= VIDEO_IDLE_FLUSH
                {
                    self.demux.flush_video(&mut events);
                }
            }
            _ => self.last_video = Some((video, m.arrival)),
        }
        self.handle(&mut events, m.arrival);
        self.events = events;
        if !self.logged.reorder_dropped && self.demux.stats().reorder_dropped > 0 {
            self.logged.reorder_dropped = true;
            warn!(session = %self.owner, "SRT input: a video frame's PTS was before its DTS, more than 1 s after it, or it was a reordered access unit over 4 MB; dropped as a video gap (SWIRL-174; logged once per session, counted in ts_reorder_dropped)");
        }
    }

    pub(super) fn handle(&mut self, events: &mut Vec<DemuxEvent>, arrival: Instant) {
        for e in events.drain(..) {
            match e {
                DemuxEvent::Frame { frame, tag } => {
                    let captured = self
                        .capture
                        .update(frame.capture_ts, tag, arrival)
                        .map(|at| CaptureTime {
                            at,
                            uncertainty: Duration::ZERO,
                        });
                    if frame.frame_type == FrameType::AudioConfig {
                        self.log_audio(&frame.data);
                        if let Some(why) = audio_fallback(&frame.data) {
                            self.fall_back(why, None);
                        }
                    }
                    let overflow = self.sched.stats().overflow;
                    if self
                        .sched
                        .push_frame_at(frame, captured, arrival, Instant::now())
                    {
                        inc(&self.stats.srt_in_plugin_late_frames);
                    }
                    if self.sched.stats().overflow > overflow {
                        inc(&self.stats.srt_in_plugin_overflow);
                    }
                }
                DemuxEvent::VideoGap => self.sched.push_gap(),
                DemuxEvent::Discontinuity => {
                    self.sched.discontinuity();
                    self.capture.reset();
                    if self.discontinuity_log.allow(arrival) {
                        info!(session = %self.owner, discontinuities = self.sched.stats().discontinuities, "SRT input: timestamp discontinuity; the release scheduler starts a new window");
                    }
                }
                DemuxEvent::Program(p) => {
                    self.log_program(p);
                    if let Some(why) = layout_fallback(&p) {
                        let t = p
                            .other_stream
                            .or(p.unsupported_audio)
                            .or(p.unsupported_video);
                        self.fall_back(why, t);
                    }
                }
                DemuxEvent::BFrames => {
                    if !self.logged.b_frames {
                        self.logged.b_frames = true;
                        info!(session = %self.owner, "SRT input: the sender uses B-frames; plugins get them in decode order with their PTS offset (SWIRL-174), the SRT output in passthrough");
                    }
                    // The muxer writes no DTS.
                    self.fall_back("B-frames (the muxer writes no DTS)", None);
                }
            }
        }
    }

    pub(super) fn release(&mut self, now: Instant) {
        let mut out = std::mem::take(&mut self.released);
        let capped = self.sched.stats().start_capped;
        self.sched.advance(now, &mut out);
        let st = self.sched.stats();
        if st.start_capped > capped {
            warn!(session = %self.owner, start_ms = st.start_us / 1000, spread_ms = st.start_spread_us / 1000, "SRT input: the plugin feed's delay still grew at the start window's cap (SRT latency + 3 s); starting anyway, late frames may follow");
        }
        if st.starts != self.starts || (st.steps_up, st.steps_down) != self.steps {
            // A new start window or a step, a new offset: a new audio
            // timeline; the muxer takes its correction afresh (after a
            // new window, a discontinuity, as after a hand-over).
            if let Some(r) = self.relay.as_mut().filter(|r| r.muxed()) {
                if st.starts != self.starts {
                    r.out.relayed_new_source();
                } else {
                    r.out.relayed_step();
                }
            }
            if st.steps_up > self.steps.0 {
                info!(session = %self.owner, hold_now_ms = st.hold_now_us / 1000, steps_up = st.steps_up, step_up_total_ms = st.step_up_us / 1000, "SRT input: frames kept arriving late (a standing queue, or the sender's timestamps went back); the release offset steps up");
            }
            if st.steps_down > self.steps.1 {
                info!(session = %self.owner, hold_now_ms = st.hold_now_us / 1000, steps_down = st.steps_down, step_down_total_ms = st.step_down_us / 1000, left_out = st.step_skipped, "SRT input: frames kept arriving early (a queue drained, or the sender's timestamps went forward); the release offset steps down, what is due is left out");
            }
            self.starts = st.starts;
            add(
                &self.stats.srt_in_release_steps_up,
                st.steps_up - self.steps.0,
            );
            add(
                &self.stats.srt_in_release_steps_down,
                st.steps_down - self.steps.1,
            );
            self.steps = (st.steps_up, st.steps_down);
            self.audio.restart();
        }
        for r in out.drain(..) {
            match r {
                Release::Frame {
                    frame,
                    release_at,
                    captured,
                    on_time,
                } => {
                    let released = Instant::now();
                    self.mux(&frame, release_at, released);
                    if on_time {
                        let j = released.saturating_duration_since(release_at).as_micros() as u64;
                        self.summary.jitter_max_us = self.summary.jitter_max_us.max(j);
                        self.jitter_sum_us += j;
                        self.jitter_n += 1;
                        self.stats
                            .srt_in_plugin_release_jitter_max_us
                            .fetch_max(j, Ordering::Relaxed);
                    }
                    match frame.frame_type {
                        FrameType::Audio => {
                            self.release_audio(&frame, release_at, released, captured);
                        }
                        t => {
                            if t == FrameType::AudioConfig {
                                self.audio.config(&frame.data);
                            }
                            self.hand(&frame, release_at, released, captured);
                        }
                    }
                }
                Release::Gap => {
                    if let Some(r) = self.relay.as_mut().filter(|r| r.muxed()) {
                        r.out.video_gap(0);
                    }
                    if let Some(feed) = self.feed.as_mut() {
                        self.audio.restart();
                        self.summary.video_gaps += 1;
                        inc(&self.stats.srt_in_plugin_video_gaps);
                        feed.video_gap();
                    }
                }
            }
        }
        self.released = out;
    }

    /// A released frame to the remuxed output (SWIRL-186), stamped with its
    /// release time (µs on the scheduler's clock, the output's session
    /// clock). One released more than [`MUX_LATE_TOLERANCE`] after it is
    /// left out (a video gap for a video frame; the audio timeline fills
    /// the hole); configs always go in.
    pub(super) fn mux(&mut self, frame: &Frame, release_at: Instant, released: Instant) {
        let epoch = self.sched.epoch;
        let Some(r) = self.relay.as_mut().filter(|r| r.muxed()) else {
            return;
        };
        let config = matches!(
            frame.frame_type,
            FrameType::VideoConfig | FrameType::AudioConfig
        );
        if !config && released.saturating_duration_since(release_at) > MUX_LATE_TOLERANCE {
            r.late_dropped += 1;
            inc(&self.stats.srt_in_remux_late_dropped);
            if frame.frame_type != FrameType::Audio {
                r.out.video_gap(0);
            }
            return;
        }
        let us = release_at.saturating_duration_since(epoch).as_micros() as u64;
        // Its first relayed frame supersedes older sessions of its keys.
        r.registration.supersede_older();
        r.out.on_frame(frame, Some(us));
    }

    /// One frame to the plugin feed, stamped `stamp` (its `capture_ts` at
    /// the plugin).
    pub(super) fn hand(
        &mut self,
        frame: &Frame,
        stamp: Instant,
        released: Instant,
        captured: Option<CaptureTime>,
    ) {
        let Some(feed) = self.feed.as_mut() else {
            return;
        };
        feed.on_frame(frame, stamp, released, captured);
        self.summary.frames += 1;
        inc(&self.stats.srt_in_plugin_frames);
    }

    /// An audio frame released for `release_at`: stamped on the
    /// sample-continuous timeline, after silent frames or not at all
    /// (module docs).
    pub(super) fn release_audio(
        &mut self,
        frame: &Frame,
        release_at: Instant,
        released: Instant,
        captured: Option<CaptureTime>,
    ) {
        if self.feed.is_none() {
            return;
        }
        let mut out = std::mem::take(&mut self.audio_out);
        let before = self.audio.stats();
        let (place, unsupported) = stamp_audio(
            &mut self.audio,
            self.sched.epoch,
            frame,
            release_at,
            captured,
            &mut out,
        );
        let after = self.audio.stats();
        if unsupported {
            warn!(session = %self.owner, "SRT input: no silent frame for the sender's audio config (not AAC-LC with 1 or 2 channels); plugin feed audio is stamped with each frame's release time (not sample-continuous)");
        }
        if after.resyncs > before.resyncs {
            add(
                &self.stats.srt_in_plugin_audio_resyncs,
                after.resyncs - before.resyncs,
            );
            debug!(session = %self.owner, "SRT input: plugin feed audio re-anchored to the release time");
        }
        match place {
            AudioPlace::Drop => {
                inc(&self.stats.srt_in_plugin_audio_drift_dropped);
                debug!(session = %self.owner, "SRT input: plugin feed audio ahead of its release time; frame left out");
            }
            AudioPlace::Timeline { insert, .. } if insert > 0 => {
                add(
                    &self.stats.srt_in_plugin_audio_drift_inserted,
                    u64::from(insert),
                );
                debug!(session = %self.owner, frames = insert, "SRT input: plugin feed audio behind its release time; silent frames inserted");
            }
            _ => {}
        }
        for (f, stamp, c) in out.drain(..) {
            self.hand(&f, stamp, released, c);
        }
        self.audio_out = out;
    }

    pub(super) fn log_program(&mut self, p: ProgramInfo) {
        match p.video {
            Some(codec) if !self.logged.program => {
                self.logged.program = true;
                info!(session = %self.owner, video = %codec, audio = p.audio, "SRT input: plugin feed demuxes the sender's TS");
            }
            None if !self.logged.no_video => {
                self.logged.no_video = true;
                warn!(
                    session = %self.owner,
                    stream_type = p.unsupported_video.map(|t| format!("{t:#04x}")),
                    "SRT input: no H.264 or HEVC video stream in the sender's TS; nothing goes to plugins"
                );
            }
            _ => {}
        }
        if let Some(t) = p.unsupported_audio
            && !self.logged.unsupported_audio
        {
            self.logged.unsupported_audio = true;
            warn!(session = %self.owner, stream_type = format!("{t:#04x}"), "SRT input: the sender's audio is not AAC ADTS; the plugin feed has no audio");
        }
    }

    pub(super) fn log_audio(&mut self, asc: &[u8]) {
        let Some(asc) = AudioSpecificConfig::parse(asc) else {
            return;
        };
        if self.logged.audio != Some(asc) {
            self.logged.audio = Some(asc);
            info!(
                session = %self.owner,
                object_type = asc.object_type,
                sample_rate = asc.sample_rate(),
                channels = asc.channel_config,
                "SRT input: plugin feed audio is AAC"
            );
        }
    }
}
