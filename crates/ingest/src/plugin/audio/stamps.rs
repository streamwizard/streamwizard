use super::*;

impl AudioStamps {
    /// With hole detection by capture time (module docs).
    pub(crate) fn with_holes() -> Self {
        Self {
            holes: Some(GapFiller::new()),
            ..Self::default()
        }
    }

    /// [`PluginAudioMode::Release`] (module docs): hole detection by
    /// capture time, each real frame at its release time.
    pub(crate) fn release() -> Self {
        Self {
            release: true,
            ..Self::with_holes()
        }
    }

    pub(crate) fn stats(&self) -> AudioStampStats {
        self.stats
    }

    /// An `AUDIO_CONFIG` was released.
    pub(crate) fn config(&mut self, data: &[u8]) {
        if let Some(asc) = AudioSpecificConfig::parse(data) {
            self.asc = Some(asc);
        }
    }

    /// The timeline restarts at the next audio frame (a video gap or a new
    /// start window of an SRT input feed).
    pub(crate) fn restart(&mut self) {
        self.resync = true;
        if let Some(g) = self.holes.as_mut() {
            g.reset();
        }
    }

    /// The last hole too long to fill since the last call, `(missing
    /// frames, hole µs)`, for the log.
    pub(crate) fn take_unfilled(&mut self) -> Option<(u64, u64)> {
        self.unfilled.take()
    }

    /// Where a real audio frame released at `target_us` and captured at
    /// `capture_us` (the phone's clock; only hole detection reads it)
    /// goes. The second value is true the first time a config has no
    /// silent frame (log it).
    pub(crate) fn place(&mut self, target_us: u64, capture_us: u64) -> (AudioPlace, bool) {
        let Some(asc) = self.asc else {
            return (self.own(target_us), false);
        };
        let Some(silent) = silence::silent_frame(asc) else {
            let first = !self.unsupported_logged;
            self.unsupported_logged = true;
            return (self.own(target_us), first);
        };
        // Holes by capture time, as the SRT output's `release` mode.
        let mut fill = 0u32;
        let mut too_long = false;
        if let Some(g) = self.holes.as_mut() {
            match g.next(asc, capture_us) {
                Outcome::Continuous | Outcome::Unsupported { .. } => {}
                Outcome::Fill(f) => fill = f.count,
                Outcome::TooLong { missing, hole_us } => {
                    self.stats.gaps_unfilled += 1;
                    self.unfilled = Some((missing, hole_us));
                    too_long = true;
                }
            }
        }
        if self.release {
            return (self.release_place(asc, silent, target_us, fill), false);
        }
        let tl = match self.timeline {
            Some(t) if t.asc() == asc && !self.resync && !too_long => t,
            other => {
                // A frame that starts a timeline goes out at its anchor.
                self.anchor(asc, target_us, other.is_some());
                self.resync = false;
                return (AudioPlace::Timeline { insert: 0, silent }, false);
            }
        };
        let place = match tl.hold(target_us, fill) {
            Hold::Resync => {
                self.anchor(asc, target_us, true);
                AudioPlace::Timeline { insert: 0, silent }
            }
            Hold::Ahead => {
                self.stats.drift_dropped += 1;
                if fill > 0 {
                    // One silent frame fewer rather than a real frame left
                    // out.
                    fill -= 1;
                    self.stats.silence_frames += u64::from(fill);
                    AudioPlace::Timeline {
                        insert: fill,
                        silent,
                    }
                } else {
                    AudioPlace::Drop
                }
            }
            Hold::Behind(n) => {
                self.stats.drift_inserted += u64::from(n);
                self.stats.silence_frames += u64::from(fill);
                AudioPlace::Timeline {
                    insert: fill + n,
                    silent,
                }
            }
        };
        (place, false)
    }

    /// The stamp of the next frame on the timeline; advances it. Only
    /// after [`AudioPlace::Timeline`].
    pub(crate) fn advance(&mut self) -> u64 {
        let tl = self.timeline.as_mut().expect("placed on the timeline");
        let t = tl.advance();
        self.last_us = Some(t);
        t
    }

    /// The first stamp at or after `t` that keeps the stamps increasing;
    /// `t` itself after a jump back of more than 2 s (a new clock).
    pub(super) fn monotonic(&self, t: u64) -> u64 {
        match self.last_us {
            Some(last) if t <= last && last - t <= RESYNC_US => last + 1,
            _ => t,
        }
    }

    pub(super) fn own(&mut self, target_us: u64) -> AudioPlace {
        if self.timeline.is_some() {
            // Back to a timeline later: start it there.
            self.resync = true;
        }
        let t = self.monotonic(target_us);
        self.last_us = Some(t);
        AudioPlace::Own(t)
    }

    pub(super) fn anchor(
        &mut self,
        asc: AudioSpecificConfig,
        target_us: u64,
        resync: bool,
    ) -> AudioTimeline {
        if resync {
            self.stats.resyncs += 1;
        }
        let tl = AudioTimeline::new(asc, 1_000_000, self.monotonic(target_us));
        self.timeline = Some(tl);
        tl
    }

    /// [`PluginAudioMode::Release`]: the frame at its release time (never
    /// before the last stamp), after `fill` silent frames for a hole.
    pub(super) fn release_place(
        &mut self,
        asc: AudioSpecificConfig,
        silent: &'static [u8],
        target_us: u64,
        fill: u32,
    ) -> AudioPlace {
        let rate = asc.sample_rate().max(1);
        let mut stamp = self.monotonic(target_us);
        let prev = match self.last_us {
            Some(p) if fill > 0 => {
                // Room for the silent frames 1 µs apart at least, so the
                // stamps keep increasing (only a release clock that stood
                // still over a hole needs it).
                if stamp > p && stamp - p <= u64::from(fill) {
                    stamp = p + u64::from(fill) + 1;
                }
                p
            }
            _ => stamp.saturating_sub(silence::frames_us(u64::from(fill) + 1, rate)),
        };
        self.stats.silence_frames += u64::from(fill);
        self.last_us = Some(stamp);
        AudioPlace::Release {
            insert: fill,
            silent,
            prev,
            stamp,
            rate,
        }
    }
}

/// Stamps of `count` silent frames in a hole between an audio frame
/// stamped `prev` and the next real one stamped `next`
/// ([`PluginAudioMode::Release`]): one frame duration apart, the last one
/// frame duration before `next` (stamped back from the real frame, which
/// carries its own release time), so the first is one frame or more after
/// `prev`. When the hole is shorter than that on the release clock, evenly
/// spaced between the two instead; after a jump back (a new clock) back
/// from `next` too.
pub(crate) fn fill_stamps(
    prev: u64,
    next: u64,
    count: u32,
    rate: u32,
) -> impl Iterator<Item = u64> + use<> {
    let n = u64::from(count);
    let back = next < prev || next - prev >= silence::frames_us(n + 1, rate);
    (1..=n).map(move |k| {
        if back {
            next.saturating_sub(silence::frames_us(n + 1 - k, rate))
        } else {
            prev + (next - prev) * k / (n + 1)
        }
    })
}

/// An audio frame released for `release_at` but stamped `stamp`: its
/// original `capture_ts` and capture time move by the same amount, so the
/// plugin connection's mapping (`CLOCK_MAP`: original − re-stamped
/// `capture_ts`, original − capture time) stays the video's instead of
/// jumping by up to ±0.75 frame between audio and video frames.
pub(crate) fn moved(
    frame: &Frame,
    data: &[u8],
    release_at: Instant,
    stamp: Instant,
    captured: Option<CaptureTime>,
) -> (Frame, Option<CaptureTime>) {
    let e = if stamp >= release_at {
        micros(stamp - release_at)
    } else {
        -micros(release_at - stamp)
    };
    let pts = i64::try_from(e)
        .ok()
        .and_then(|e| frame.capture_ts.checked_add_signed(e))
        .unwrap_or(frame.capture_ts);
    let f = Frame {
        pts_offset: 0,
        feed_id: frame.feed_id,
        frame_seq: frame.frame_seq,
        capture_ts: pts,
        frame_type: FrameType::Audio,
        priority: frame.priority,
        data: data.to_vec(),
    };
    let c = captured.map(|c| CaptureTime {
        at: shifted(c.at, e),
        ..c
    });
    (f, c)
}

/// The frames that go to the plugin feed for an audio frame released for
/// `release_at` (`epoch` is the base of the µs times), appended to `out`
/// with their stamps: none, the frame, or silent frames and the frame.
/// Also returns [`AudioStamps::place`]'s answer.
pub(crate) fn stamp_audio(
    audio: &mut AudioStamps,
    epoch: Instant,
    frame: &Frame,
    release_at: Instant,
    captured: Option<CaptureTime>,
    out: &mut Vec<Stamped>,
) -> (AudioPlace, bool) {
    let target = release_at.saturating_duration_since(epoch).as_micros() as u64;
    let at = |us: u64| epoch + Duration::from_micros(us);
    let (place, unsupported) = audio.place(target, frame.capture_ts);
    match place {
        AudioPlace::Drop => {}
        AudioPlace::Own(us) => {
            let (f, c) = moved(frame, &frame.data, release_at, at(us), captured);
            out.push((f, at(us), c));
        }
        AudioPlace::Timeline { insert, silent } => {
            for _ in 0..insert {
                let s = at(audio.advance());
                let (f, c) = moved(frame, silent, release_at, s, captured);
                out.push((f, s, c));
            }
            let s = at(audio.advance());
            let (f, c) = moved(frame, &frame.data, release_at, s, captured);
            out.push((f, s, c));
        }
        AudioPlace::Release {
            insert,
            silent,
            prev,
            stamp,
            rate,
        } => {
            for us in fill_stamps(prev, stamp, insert, rate) {
                let (f, c) = moved(frame, silent, release_at, at(us), captured);
                out.push((f, at(us), c));
            }
            let (f, c) = moved(frame, &frame.data, release_at, at(stamp), captured);
            out.push((f, at(stamp), c));
        }
    }
    (place, unsupported)
}
