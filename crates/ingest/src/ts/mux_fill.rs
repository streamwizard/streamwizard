use super::*;

impl TsMuxer {
    /// The timer side of the filler (see the module docs; `release` mode
    /// only): `now_us` is the release clock now (the clock of
    /// [`Self::push_at`]'s release times). After [`FillConfig::idle_after`]
    /// without video, skip frames up to now; without audio, silent frames
    /// on the audio timeline up to now. The packets, or `None`.
    pub fn tick(&mut self, now_us: u64) -> Option<Muxed<'_>> {
        let fill = self.fill?;
        // Release times only (a capture clock does not run with the timer);
        // after a hand-over the correction is taken afresh, but the clock
        // and the stream go on.
        if self.mode != TimestampMode::Release || self.base_us.is_none() {
            return None;
        }
        let now = self.source_now(self.pts(now_us)?);
        self.out.clear();
        let idle = us_to_90k(fill.idle_after.as_micros() as u64);
        self.fill_video_to(now, idle);
        if let (Some(asc), Some(clock)) = (self.audio, self.audio_clock)
            && clock.asc() == asc
            && let Some(unit) = silence::silent_frame(asc)
        {
            let next = clock.time_after(0);
            if self.audio_filling.is_none() && now > next + idle {
                self.audio_filling = Some(0);
                self.notes.push(FillNote::IdleStarted {
                    missing_ms: (now - next) / 90,
                });
            }
            if self.audio_filling.is_some() {
                let mut frames = 0;
                while self.audio_clock.is_some_and(|c| c.time_after(0) <= now) {
                    let pts = self.next_audio_pts();
                    self.mux_audio_unit(asc, pts, unit);
                    frames += 1;
                }
                if let Some(n) = self.audio_filling.as_mut() {
                    *n += frames;
                }
                self.stats.audio_fill_frames += frames;
            }
        }
        self.filler_only()
    }

    /// The time up to which the timer fills, from the release-clock PTS
    /// `now`. `av`: the current source's media time (its frames are
    /// shifted); while a new source is awaited, `max_early` behind real
    /// time, so a shift of the new source earlier still finds the gap free.
    pub(super) fn source_now(&self, now: u64) -> u64 {
        if !self.av() {
            now
        } else if self.wait.is_some() {
            now.saturating_sub(us_to_90k(self.handover.max_early.as_micros() as u64))
        } else {
            now.saturating_add_signed(self.source_shift.unwrap_or(0))
        }
    }

    /// `av`: the grid skip frames sit on.
    pub(super) fn skip_grid(&self) -> Option<VideoGrid> {
        if self.av() { self.grid } else { None }
    }

    /// The filler's frame interval (ticks).
    pub(super) fn skip_interval(&self) -> u64 {
        self.skip_grid().map_or(self.video_interval, |g| g.ticks())
    }

    /// The PTS of the skip frame after one at `last`: the next slot of the
    /// grid at least half a frame on (`av`), else one frame interval on.
    pub(super) fn next_skip_pts(&self, last: u64) -> u64 {
        match self.skip_grid() {
            Some(g) => g.slot_from(last + g.ticks() / 2),
            None => last + self.video_interval,
        }
    }

    /// Skip frames at the frame interval up to `now` (unwrapped PTS) when
    /// video has been missing for more than `after` ticks, or a fill runs.
    /// `av`: on the stream's video frame grid when it has one.
    pub(super) fn fill_video_to(&mut self, now: u64, after: u64) {
        if self.fill.is_none() {
            return;
        }
        let Some(last) = self.last_video_out else {
            return; // the stream has not started
        };
        if self.filling.is_none() {
            // At least 3 frame intervals: a slow camera (10 fps in the
            // dark) is no outage.
            if now <= last + after.max(3 * self.video_interval) {
                return;
            }
            let Some(skip) = &self.skip else {
                return;
            };
            if let Err(e) = skip.check() {
                if !self.fill_unsupported {
                    self.fill_unsupported = true;
                    self.notes.push(FillNote::VideoUnsupported(e.as_str()));
                }
                return;
            }
            self.filling = Some(FillRun {
                since: last,
                frames: 0,
            });
            // Deltas after skip frames would reference the wrong pictures.
            self.need_keyframe = true;
            self.eos_pending = true;
            self.stats.video_fills += 1;
            self.notes.push(FillNote::VideoStarted {
                missing_ms: (now - last) / 90,
            });
            if self.av() {
                self.refresh_grid();
            }
        }
        let interval = self.skip_interval();
        if now.saturating_sub(last) > MAX_FILL_FRAMES * interval {
            // The task stood still: jump instead of a burst.
            self.last_video_out = Some(now - interval);
        }
        while let Some(pts) = self.last_video_out.map(|l| self.next_skip_pts(l))
            && pts <= now
        {
            let Some(Ok(au)) = self.skip.as_mut().map(SkipFrames::next_frame) else {
                break;
            };
            if self.mode == TimestampMode::Release {
                self.last_video_pts = Some(pts);
            }
            self.write_video_pes(pts, false, None, &au);
            self.last_video_out = Some(pts);
            self.stats.video_fill_frames += 1;
            if let Some(run) = self.filling.as_mut() {
                run.frames += 1;
            }
        }
    }

    pub(super) fn on_video_config(&mut self, data: &[u8]) {
        let Some(codec) = media::detect_codec(data) else {
            self.stats.bad_config += 1;
            return;
        };
        match self.codec {
            None => self.codec = Some(codec),
            Some(c) if c != codec => {
                self.stats.bad_config += 1;
                if !self.warned {
                    self.warned = true;
                    warn!(feed_id = self.feed_id, from = %c, to = %codec, "TS: video codec change mid-session is not supported");
                }
                return;
            }
            Some(_) => {}
        }
        if self.params.as_deref() != Some(data) {
            self.params = Some(data.to_vec());
        }
        // The skip frames learn parameter sets only when the decoder gets
        // them (in front of a keyframe, `mux_video`): a new config before
        // its keyframe must not change the skip frames for the old one.
        if self.skip.as_ref().is_none_or(|s| s.codec() != codec) {
            self.skip = Some(SkipFrames::new(codec));
        }
    }

    pub(super) fn on_audio_config(&mut self, data: &[u8]) {
        match AudioSpecificConfig::parse(data) {
            Some(asc) => self.audio = Some(asc),
            None => self.stats.bad_config += 1,
        }
    }

    /// Moves the release-clock correction toward `release - capture` (see
    /// the module docs): the first value at once, then at most
    /// [`CORR_MAX_SLEW_PPM`] of the capture time elapsed since the last
    /// step.
    pub(super) fn follow(&mut self, capture: u64, release: u64) {
        let target = (i128::from(release) - i128::from(capture))
            .clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64;
        let Some(corr) = self.corr else {
            self.corr = Some(target);
            self.corr_at = capture;
            return;
        };
        if target == corr {
            self.corr_at = capture;
            return;
        }
        // Wrapping: the phone's epoch is arbitrary. Out of capture order
        // (audio and video interleave) or backwards: no allowance.
        let elapsed = capture.wrapping_sub(self.corr_at) as i64;
        if elapsed <= 0 {
            return;
        }
        let allowed = (elapsed as u64).saturating_mul(CORR_MAX_SLEW_PPM) / 1_000_000;
        let allowed = i64::try_from(allowed).unwrap_or(i64::MAX);
        let wanted = target.saturating_sub(corr);
        let step = wanted.clamp(-allowed, allowed);
        self.corr = Some(corr + step);
        if step == wanted {
            self.corr_at = capture;
        } else {
            // Carry the capture time the whole-µs step did not use, so
            // small steps add up to the full slew rate.
            let used = (step.unsigned_abs() * 1_000_000).div_ceil(CORR_MAX_SLEW_PPM);
            self.corr_at = self.corr_at.wrapping_add(used.min(elapsed as u64));
        }
    }

    /// A step of the release delay (SWIRL-375: the latency budget grew or
    /// was reset), taken at once instead of slewed like drift: the frames
    /// after it keep their release-clock time. The filler covers a forward
    /// step; a backward one follows frames the receiver skipped, so the
    /// timeline goes on from where it was.
    pub fn step_clock(&mut self, delta_us: i64) {
        if let Some(c) = self.corr.as_mut() {
            *c = c.saturating_add(delta_us);
        }
    }

    /// The muxer's clock time of a capture time: the capture time itself
    /// (`capture` mode) or its release-clock time (`release` mode, `None`
    /// before the first release time).
    pub(super) fn clock_us(&self, capture_us: u64) -> Option<u64> {
        match self.mode {
            TimestampMode::Capture => Some(capture_us),
            TimestampMode::Release => Some(capture_us.wrapping_add_signed(self.corr?)),
        }
    }

    /// PTS of a real frame captured at `capture_us`: [`Self::pts`] of its
    /// [`Self::clock_us`], plus the new source's shift after a hand-over.
    pub(super) fn media_pts(&self, capture_us: u64) -> Option<u64> {
        let pts = self.pts(self.clock_us(capture_us)?)?;
        pts.checked_add_signed(self.source_shift.unwrap_or(0))
    }

    /// PTS of a clock time ([`Self::clock_us`]), unwrapped: 90 kHz ticks
    /// since the first keyframe plus [`PTS_OFFSET`], not taken modulo 2^33
    /// (that happens when it is written). `None` before the stream start
    /// minus the offset (cannot be represented).
    pub(super) fn pts(&self, us: u64) -> Option<u64> {
        let base = self.base_us?;
        // Wrapping: release-clock times are capture times plus a
        // correction taken modulo 2^64.
        let d = us.wrapping_sub(base) as i64;
        if d >= 0 {
            Some(PTS_OFFSET + us_to_90k(d as u64))
        } else {
            PTS_OFFSET.checked_sub(us_to_90k(d.unsigned_abs()))
        }
    }

    pub(super) fn pcr_for(&mut self, dts: u64) -> u64 {
        let pcr = dts
            .saturating_sub(PCR_DELAY)
            .max(self.last_pcr.unwrap_or(0));
        self.last_pcr = Some(pcr);
        pcr
    }

    pub(super) fn video_stream_type(&self) -> Option<u8> {
        self.codec.map(|c| match c {
            VideoCodec::H264 => STREAM_TYPE_H264,
            VideoCodec::Hevc => STREAM_TYPE_HEVC,
        })
    }

    pub(super) fn psi_due(&self, pts: u64) -> bool {
        let streams = self.video_stream_type().map(|v| (v, self.audio.is_some()));
        streams != self.pmt_streams || self.last_psi.is_none_or(|t| pts >= t + PSI_INTERVAL)
    }
}
