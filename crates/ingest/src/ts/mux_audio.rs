use super::*;

impl TsMuxer {
    /// `capture` mode: muxes an audio frame, after silent frames for any
    /// hole before it.
    pub(super) fn mux_audio(&mut self, frame: &Frame) -> AudioMux {
        let Some(asc) = self.audio else {
            return AudioMux::Skip;
        };
        let Some(pts) = self.pts(frame.capture_ts) else {
            return AudioMux::Skip;
        };
        if asc.adts_header(frame.data.len()).is_none() {
            return AudioMux::Skip;
        }
        let mut silent = 0;
        match self.audio_gaps.next(asc, frame.capture_ts) {
            Outcome::Continuous => {}
            Outcome::Fill(fill) => {
                debug!(
                    feed_id = self.feed_id,
                    frames = fill.count,
                    "TS: audio hole filled with silence"
                );
                for ts in fill.timestamps() {
                    // Between two muxed frames, so always representable.
                    if let Some(p) = self.pts(ts) {
                        self.mux_audio_unit(asc, p, fill.frame);
                        silent += 1;
                    }
                }
                self.stats.audio_silence_frames += u64::from(silent);
            }
            Outcome::TooLong { missing, hole_us } => {
                self.stats.audio_gaps_unfilled += 1;
                info!(
                    feed_id = self.feed_id,
                    missing,
                    hole_ms = hole_us / 1000,
                    "TS: audio hole longer than 2 s; not filled"
                );
            }
            Outcome::Unsupported { first } => {
                self.stats.audio_gaps_unfilled += 1;
                if first {
                    warn!(
                        feed_id = self.feed_id,
                        object_type = asc.object_type,
                        channels = asc.channel_config,
                        "TS: no silent frame for this audio config; audio holes are not filled"
                    );
                }
            }
        }
        self.mux_audio_unit(asc, pts, &frame.data);
        self.stats.audio_frames += 1;
        AudioMux::Out { silent }
    }

    /// `release` mode: muxes an audio frame on the sample-continuous audio
    /// timeline, held to the frame's release-clock time with whole frames
    /// (see the module docs).
    pub(super) fn mux_audio_release(&mut self, frame: &Frame) -> AudioMux {
        let Some(asc) = self.audio else {
            return AudioMux::Skip;
        };
        let Some(mut target) = self.media_pts(frame.capture_ts) else {
            return AudioMux::Skip;
        };
        if asc.adts_header(frame.data.len()).is_none() {
            return AudioMux::Skip;
        }
        let Some(silent_unit) = silence::silent_frame(asc) else {
            return self.mux_audio_unsupported(asc, frame, target);
        };
        if let Some(frames) = self.audio_filling.take() {
            // The timer kept the timeline going (or another session's
            // media came before): the capture-time hole is already filled,
            // and the timeline is near the release clock, so no resync.
            self.audio_gaps.reset();
            self.notes.push(FillNote::IdleEnded { frames });
        }
        if std::mem::take(&mut self.shift_pending)
            && let Some(clock) = self.audio_clock
            && clock.asc() == asc
        {
            // A new source (hand-over): its audio would sit wherever its
            // cadence falls against the running timeline, up to 0.75 frame
            // off for good (the hold leaves that much). Shift the new
            // source, audio and video alike, by the remainder to the
            // nearest frame boundary of the timeline instead: its A/V
            // relation stays exact, its latency moves by at most half a
            // frame (SWIRL-185 follow-up). `av` decides before this, with
            // the video frame grid too (`end_wait`), unless it has no grid.
            let shift = audio_only_shift(clock.time_after(0), target, Self::audio_frame_ticks(asc));
            if let Some(t) = target.checked_add_signed(shift) {
                target = t;
                self.source_shift = Some(shift);
                self.alignment = Some(Alignment {
                    shift,
                    grid_error: None,
                    interval: None,
                    kind: AlignKind::Audio,
                });
                debug!(
                    feed_id = self.feed_id,
                    shift_ticks = shift,
                    "TS: new source aligned to the audio timeline"
                );
            }
        }
        // Holes by capture time, as in `capture` mode.
        let mut fill = 0u32;
        match self.audio_gaps.next(asc, frame.capture_ts) {
            Outcome::Continuous | Outcome::Unsupported { .. } => {}
            Outcome::Fill(f) => fill = f.count,
            Outcome::TooLong { missing, hole_us } => {
                self.stats.audio_gaps_unfilled += 1;
                info!(
                    feed_id = self.feed_id,
                    missing,
                    hole_ms = hole_us / 1000,
                    "TS: audio hole longer than 2 s; not filled, audio re-anchored to the release clock"
                );
                self.resync(asc, target);
            }
        }
        let clock = match self.audio_clock {
            Some(c) if c.asc() == asc => c,
            Some(_) => {
                debug!(
                    feed_id = self.feed_id,
                    "TS: new audio config; audio re-anchored"
                );
                self.resync(asc, target)
            }
            None => self.anchor(asc, target),
        };
        // The offset after the hole fill; the drift correction acts on
        // what is left.
        let e = |n: u32| clock.time_after(n) as i64 - target as i64;
        let mut drift_insert = 0u32;
        match clock.hold(target, fill) {
            Hold::Resync => {
                info!(
                    feed_id = self.feed_id,
                    off_ms = e(fill) / 90,
                    "TS: audio more than 2 s off the release clock; re-anchored"
                );
                self.resync(asc, target);
                fill = 0;
            }
            Hold::Ahead => {
                self.stats.audio_drift_dropped += 1;
                if fill > 0 {
                    // One silent frame fewer rather than a real frame left
                    // out.
                    fill -= 1;
                    debug!(
                        feed_id = self.feed_id,
                        "TS: audio ahead of the release clock; one silent frame fewer in the hole"
                    );
                } else {
                    debug!(
                        feed_id = self.feed_id,
                        off_ms = e(0) / 90,
                        "TS: audio ahead of the release clock; frame left out"
                    );
                    return AudioMux::Drop;
                }
            }
            Hold::Behind(n) => {
                drift_insert = n;
                if n > 0 {
                    self.stats.audio_drift_inserted += u64::from(n);
                    debug!(
                        feed_id = self.feed_id,
                        frames = n,
                        "TS: audio behind the release clock; silent frames inserted"
                    );
                }
            }
        }
        if fill > 0 {
            debug!(
                feed_id = self.feed_id,
                frames = fill,
                "TS: audio hole filled with silence"
            );
            self.stats.audio_silence_frames += u64::from(fill);
        }
        for _ in 0..fill + drift_insert {
            let pts = self.next_audio_pts();
            self.mux_audio_unit(asc, pts, silent_unit);
        }
        let pts = self.next_audio_pts();
        self.mux_audio_unit(asc, pts, &frame.data);
        self.stats.audio_frames += 1;
        AudioMux::Out { silent: fill }
    }

    /// `release` mode, a config without a silent frame: PTS = the frame's
    /// release-clock time, no drift correction.
    pub(super) fn mux_audio_unsupported(
        &mut self,
        asc: AudioSpecificConfig,
        frame: &Frame,
        target: u64,
    ) -> AudioMux {
        if !self.no_drift_logged {
            self.no_drift_logged = true;
            warn!(
                feed_id = self.feed_id,
                object_type = asc.object_type,
                channels = asc.channel_config,
                "TS: no silent frame for this audio config; audio PTS follow the release clock frame by frame (no sample-continuous timeline, holes not filled)"
            );
        }
        if let Outcome::TooLong { .. } | Outcome::Unsupported { .. } =
            self.audio_gaps.next(asc, frame.capture_ts)
        {
            self.stats.audio_gaps_unfilled += 1;
        }
        let pts = match self.last_audio_pts {
            Some(last) if target <= last => last + 1,
            _ => target,
        };
        self.last_audio_pts = Some(pts);
        self.mux_audio_unit(asc, pts, &frame.data);
        self.stats.audio_frames += 1;
        AudioMux::Out { silent: 0 }
    }

    /// Starts the audio timeline at `target` (never before the last audio
    /// PTS).
    pub(super) fn anchor(&mut self, asc: AudioSpecificConfig, target: u64) -> AudioTimeline {
        let anchor = match self.last_audio_pts {
            Some(last) if target <= last => last + 1,
            _ => target,
        };
        let c = AudioTimeline::new(asc, CLOCK_HZ, anchor);
        self.audio_clock = Some(c);
        c
    }

    /// [`Self::anchor`], counted as a resync.
    pub(super) fn resync(&mut self, asc: AudioSpecificConfig, target: u64) -> AudioTimeline {
        self.stats.audio_resyncs += 1;
        self.anchor(asc, target)
    }

    /// The PTS of the next audio frame on the timeline (unwrapped, as
    /// [`Self::pts`]); advances it by one frame.
    pub(super) fn next_audio_pts(&mut self) -> u64 {
        let c = self.audio_clock.as_mut().expect("anchored before muxing");
        let pts = c.advance();
        self.last_audio_pts = Some(pts);
        pts
    }

    /// One raw AAC access unit as an ADTS frame in one PES. The caller
    /// checked that it fits ADTS.
    pub(super) fn mux_audio_unit(&mut self, asc: AudioSpecificConfig, pts: u64, data: &[u8]) {
        let Some(adts) = asc.adts_header(data.len()) else {
            return;
        };
        if self.psi_due(pts) {
            self.write_psi(pts);
        }
        // The next PCR comes at the latest with the next audio frame.
        let frame_ticks =
            u64::from(media::AAC_FRAME_SAMPLES) * CLOCK_HZ / u64::from(asc.sample_rate());
        if self
            .last_pcr
            .is_none_or(|p| pts.saturating_sub(PCR_DELAY) + frame_ticks > p + PCR_MAX_INTERVAL)
        {
            let pcr = self.pcr_for(pts);
            self.pcr_only(pcr);
        }
        self.pes.clear();
        let len = adts.len() + data.len();
        pes_header(&mut self.pes, STREAM_ID_AUDIO, pts, Some(len));
        self.pes.extend_from_slice(&adts);
        self.pes.extend_from_slice(data);
        let pes = std::mem::take(&mut self.pes);
        self.packetize(Pid::Audio, &pes, None, false);
        self.pes = pes;
    }
}
