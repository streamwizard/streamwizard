use super::*;

impl TsMuxer {
    /// Muxes one released frame. `release_us` is its scheduled release time
    /// (session clock, µs: the playout clock's `release_at`); `release` mode
    /// follows it (see the module docs), `None` keeps the correction in use.
    /// In `release` mode frames before the first release time are skipped.
    /// `capture` mode ignores it. `None` for config frames, other feeds,
    /// skipped frames and audio frames the drift correction leaves out.
    /// After [`Self::continue_with_new_source`] (`av`) the new source's
    /// first frames are held back (`None`) and come out together with the
    /// one that ends the wait.
    pub fn push_at(&mut self, frame: &Frame, release_us: Option<u64>) -> Option<Muxed<'_>> {
        if frame.feed_id != self.feed_id {
            return None;
        }
        if self.mode == TimestampMode::Release
            && let Some(release) = release_us
        {
            self.follow(frame.capture_ts, release);
        }
        self.out.clear();
        self.batch = Batch::default();
        let media = matches!(
            frame.frame_type,
            FrameType::Audio | FrameType::VideoKey | FrameType::VideoDelta
        );
        match self.wait.as_mut() {
            // A new source waits for its alignment (configs before its
            // first media frame take effect at once).
            Some(w) if media || !w.queue.is_empty() => {
                w.queue.push(frame.clone());
                if media && self.wait_over(frame.capture_ts) {
                    self.end_wait();
                }
            }
            _ => self.mux_one(frame),
        }
        if self.out.is_empty() {
            return None;
        }
        self.stats.packets += (self.out.len() / TS_PACKET_LEN) as u64;
        let b = self.batch;
        Some(Muxed {
            bytes: &self.out,
            random_access: b.entry.is_some(),
            silence_frames: b.silence,
            video_pts: b.key_pts.or(b.video_pts),
            entry: b.entry.unwrap_or(0),
        })
    }

    /// Muxes one frame into `out` (after what is there) and notes it in
    /// `batch`.
    pub(super) fn mux_one(&mut self, frame: &Frame) {
        // The filler goes before this frame: up to its time while video is
        // missing (not before a keyframe, which ends it).
        if self.fill.is_some()
            && matches!(frame.frame_type, FrameType::Audio | FrameType::VideoDelta)
            && let Some(t) = self.media_pts(frame.capture_ts)
        {
            let after = self
                .fill
                .map_or(0, |f| us_to_90k(f.video_after.as_micros() as u64));
            self.fill_video_to(t, after);
        }
        match frame.frame_type {
            FrameType::VideoConfig => self.on_video_config(&frame.data),
            FrameType::AudioConfig => self.on_audio_config(&frame.data),
            FrameType::VideoKey | FrameType::VideoDelta => {
                let key = frame.frame_type == FrameType::VideoKey;
                if key
                    && self.handover_key
                    && self.fill.is_some()
                    && let Some(t) = self.media_pts(frame.capture_ts)
                {
                    // The new source's first keyframe (`av`): the filler up
                    // to half a frame before it. Where the timer stopped
                    // (behind real time while the new source was awaited)
                    // and the keyframe's shifted time can be apart.
                    let half = self.skip_interval() / 2;
                    self.fill_video_to(t.saturating_sub(half), 0);
                }
                let at = self.out.len();
                let Some(pts) = self.mux_video(frame) else {
                    self.stats.video_skipped += 1;
                    return;
                };
                if key {
                    self.handover_key = false;
                    if self.batch.entry.is_none() {
                        self.batch.entry = Some(at);
                        self.batch.key_pts = Some(pts);
                    }
                }
                self.batch.video_pts = Some(pts);
            }
            FrameType::Audio => {
                let mux = match self.mode {
                    TimestampMode::Capture => self.mux_audio(frame),
                    TimestampMode::Release => self.mux_audio_release(frame),
                };
                match mux {
                    AudioMux::Skip => self.stats.audio_skipped += 1,
                    AudioMux::Drop => {}
                    AudioMux::Out { silent } => self.batch.silence += silent,
                }
            }
        }
    }

    /// Whether the held-back new source can be aligned now (`capture` is
    /// the newest media frame's capture time): one audio frame (when an
    /// audio timeline runs) and one video frame of it came, or it waited
    /// [`HANDOVER_WAIT`].
    pub(super) fn wait_over(&self, capture: u64) -> bool {
        let Some(w) = &self.wait else {
            return false;
        };
        let video = w
            .queue
            .iter()
            .any(|f| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta));
        let audio = w.queue.iter().any(|f| f.frame_type == FrameType::Audio);
        // The first queued frame is a media frame (configs queue only
        // behind one).
        let waited = w
            .queue
            .first()
            .map_or(0, |f| capture.wrapping_sub(f.capture_ts) as i64);
        (video && (audio || !w.needs_audio))
            || waited >= HANDOVER_WAIT.as_micros() as i64
            || w.queue.len() >= HANDOVER_WAIT_FRAMES
    }

    /// Aligns the held-back new source and muxes its frames.
    pub(super) fn end_wait(&mut self) {
        let Some(w) = self.wait.take() else {
            return;
        };
        self.handover_key = true;
        match self.align(&w.queue) {
            Some(a) => {
                self.source_shift = Some(a.shift);
                self.shift_pending = false;
                if a.grid_error.is_none() {
                    // Not on the old grid: skip frames go by the frame
                    // interval again.
                    self.grid = None;
                }
                info!(
                    feed_id = self.feed_id,
                    aligned = a.kind.as_str(),
                    shift_ms = a.shift as f64 / 90.0,
                    grid_error_ms = a.grid_error.map(|e| e / 90.0),
                    frame_interval_ms = a.interval.map(|t| t / 90.0),
                    "TS: new source aligned"
                );
                self.alignment = Some(a);
            }
            None => {
                // Neither: as with `audio`, at its first audio frame.
                self.grid = None;
                self.shift_pending = self.audio_clock.is_some();
            }
        }
        for f in &w.queue {
            self.mux_one(f);
        }
    }

    /// The shift of a new source from its first held-back frames (see the
    /// module docs).
    pub(super) fn align(&self, queue: &[Frame]) -> Option<Alignment> {
        let grid = self.grid?;
        let unshifted = |f: &Frame| self.pts(self.clock_us(f.capture_ts)?);
        let video = queue
            .iter()
            .find(|f| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta))
            .and_then(unshifted);
        let audio = queue
            .iter()
            .find(|f| f.frame_type == FrameType::Audio)
            .and_then(unshifted);
        // The audio timeline the new audio joins (same config, with a
        // silent frame: the hold applies).
        let clock = self
            .audio_clock
            .filter(|c| Some(c.asc()) == self.audio && silence::silent_frame(c.asc()).is_some());
        let audio_only = |why: &str| {
            let (a, c) = (audio?, clock?);
            debug!(
                feed_id = self.feed_id,
                why, "TS: new source aligned to the audio timeline only"
            );
            Some(Alignment {
                shift: audio_only_shift(c.time_after(0), a, Self::audio_frame_ticks(c.asc())),
                grid_error: None,
                interval: None,
                kind: AlignKind::Audio,
            })
        };
        let Some(v) = video else {
            return audio_only("no video frame in time");
        };
        let ticks = |d: std::time::Duration| us_to_90k(d.as_micros() as u64) as i64;
        let half = (grid.interval / 2.0).round() as i64;
        // Never before (or within half a frame of) the last video frame
        // out: a shift earlier moves the new source into what the filler
        // already sent.
        let mut lo = -ticks(self.handover.max_early);
        if let Some(last) = self.last_video_out {
            lo = lo.max(last as i64 + half - v as i64);
        }
        let hi = ticks(self.handover.max_late);
        let (picked, kind) = match (audio, clock) {
            (Some(a), Some(c)) => {
                // s_j puts the first audio frame on the timeline's j-th
                // frame from its next one; j < 0 would drop real audio
                // where the timeline already is.
                let s0 = c.time_after(0) as i64 - a as i64;
                let frame = Self::audio_frame_ticks(c.asc()).max(1);
                // From just below the lower bound (no long walk after a
                // timeline far behind, without a filler).
                let j0 = u32::try_from(((lo - s0) / frame - 1).max(0)).unwrap_or(u32::MAX / 2);
                let cands = (j0..j0.saturating_add(4096))
                    .map(|j| c.time_after(j) as i64 - a as i64)
                    .take_while(|s| *s <= hi);
                (
                    frame_grid::pick_shift(cands, v, &grid, lo, hi),
                    AlignKind::AudioAndVideo,
                )
            }
            _ => {
                let k0 = ((v as f64 + lo as f64 - grid.phase) / grid.interval).ceil();
                let cands = (0..4096u32)
                    .map(|k| {
                        (grid.phase + (k0 + f64::from(k)) * grid.interval).round() as i64 - v as i64
                    })
                    .take_while(|s| *s <= hi);
                (
                    frame_grid::pick_shift(cands, v, &grid, lo, hi),
                    AlignKind::Video,
                )
            }
        };
        match picked {
            Some((shift, _)) => Some(Alignment {
                shift,
                grid_error: Some(grid.error(v as f64 + shift as f64)),
                interval: Some(grid.interval),
                kind,
            }),
            None => audio_only("no shift in range"),
        }
    }

    /// One AAC frame in 90 kHz ticks (truncated).
    pub(super) fn audio_frame_ticks(asc: AudioSpecificConfig) -> i64 {
        (u64::from(media::AAC_FRAME_SAMPLES) * CLOCK_HZ / u64::from(asc.sample_rate().max(1)))
            as i64
    }

    /// The filler's packets of a frame that was not muxed itself, if any.
    pub(super) fn filler_only(&mut self) -> Option<Muxed<'_>> {
        if self.out.is_empty() {
            return None;
        }
        self.stats.packets += (self.out.len() / TS_PACKET_LEN) as u64;
        Some(Muxed {
            bytes: &self.out,
            random_access: false,
            silence_frames: 0,
            video_pts: None,
            entry: 0,
        })
    }
}
