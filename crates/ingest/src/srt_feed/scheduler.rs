use super::*;

impl Scheduler {
    /// `epoch`: the base of `arrival − PTS` (any instant before the first
    /// arrival).
    /// `latency`: the session's SRT receive latency (bounds the start
    /// window, [`START_CAP_SLACK`]).
    pub(crate) fn new(hold: Duration, latency: Duration, epoch: Instant) -> Self {
        Self {
            epoch,
            start_cap: latency + START_CAP_SLACK,
            hold: micros(hold),
            phase: Phase::Waiting,
            offset: 0,
            target: 0,
            last_slew: None,
            window_start: None,
            window_max: None,
            window_late: 0,
            late_run: None,
            early_run: None,
            start_max_d: 0,
            segments: VecDeque::new(),
            immediate: VecDeque::new(),
            seq: 0,
            frames: 0,
            bytes: 0,
            overflowing: false,
            stats: SchedStats::default(),
        }
    }

    pub(crate) fn stats(&self) -> SchedStats {
        SchedStats {
            offset_us: i64::try_from(self.offset).unwrap_or(i64::MAX),
            hold_now_us: i64::try_from(self.offset - self.start_max_d).unwrap_or(i64::MAX),
            ..self.stats
        }
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.frames == 0 && self.immediate.is_empty() && self.segments.iter().all(|s| !s.gap_after)
    }

    pub(super) fn d(&self, arrival: Instant, pts_us: u64) -> i128 {
        micros(arrival.saturating_duration_since(self.epoch)) - i128::from(pts_us)
    }

    pub(super) fn release_at(&self, pts_us: u64) -> Instant {
        shifted(self.epoch, i128::from(pts_us) + self.offset)
    }

    /// Queues a frame that completed at `arrival` (and is queued now).
    /// Returns whether it is late (arrived after its release time).
    #[cfg(test)]
    pub(crate) fn push_frame(
        &mut self,
        frame: Frame,
        captured: Option<CaptureTime>,
        arrival: Instant,
    ) -> bool {
        self.push_frame_at(frame, captured, arrival, arrival)
    }

    /// [`Self::push_frame`] queued at `now` (later than `arrival` when the
    /// release thread is behind, or for the last frame at the sender's
    /// end): one whose release time has passed then is not released on
    /// time (its jitter does not count).
    pub(crate) fn push_frame_at(
        &mut self,
        frame: Frame,
        captured: Option<CaptureTime>,
        arrival: Instant,
        now: Instant,
    ) -> bool {
        let pts = frame.capture_ts;
        let d = self.d(arrival, pts);
        let mut late = false;
        match &mut self.phase {
            Phase::Waiting => {
                self.phase = Phase::Start {
                    first: arrival,
                    grew: arrival,
                    grew_d: d,
                    max_d: d,
                    min_d: d,
                };
            }
            Phase::Start {
                grew,
                grew_d,
                max_d,
                min_d,
                ..
            } => {
                *max_d = (*max_d).max(d);
                *min_d = (*min_d).min(d);
                if *max_d > *grew_d + self.hold / 2 {
                    *grew = arrival;
                    *grew_d = *max_d;
                }
            }
            Phase::Running => {
                self.steps(arrival, now, d);
                if d > self.offset {
                    late = true;
                    self.stats.late += 1;
                    self.window_late += 1;
                }
                // Very late frames are a queue or a jump, not drift: the
                // step rules take them.
                if d > self.offset - self.hold / 2 && d <= self.offset + micros(LATE_STEP) {
                    self.target = self.target.max(d + self.hold);
                }
                self.window_max = Some(self.window_max.map_or(d, |m| m.max(d)));
            }
        }
        let len = frame.data.len();
        let span = self
            .segments
            .front()
            .and_then(|s| s.items.keys().next())
            .is_some_and(|k| pts.saturating_sub(k.0) > MAX_QUEUE_SPAN_US);
        if self.frames >= MAX_QUEUE_FRAMES || self.bytes + len > MAX_QUEUE_BYTES || span {
            self.stats.overflow += 1;
            if !self.overflowing {
                self.overflowing = true;
                self.push_gap();
            }
            return late;
        }
        self.overflowing = false;
        if self.segments.back().is_none_or(|s| s.gap_after) {
            self.segments.push_back(Segment::default());
        }
        let key = (pts, rank(frame.frame_type), self.seq);
        self.seq += 1;
        self.frames += 1;
        self.bytes += len;
        let on_time = !late && (self.phase != Phase::Running || self.release_at(pts) >= now);
        let seg = self.segments.back_mut().expect("pushed above");
        seg.items.insert(
            key,
            Queued {
                frame,
                captured,
                on_time,
            },
        );
        late
    }

    /// The step rules (SWIRL-186, module docs) for a frame with delay `d`
    /// that arrived at `arrival`, queued at `now`.
    pub(super) fn steps(&mut self, arrival: Instant, now: Instant, d: i128) {
        if d > self.offset + micros(LATE_STEP) {
            if self
                .late_run
                .is_some_and(|r| arrival.saturating_duration_since(r.last) > LATE_RUN_GAP)
            {
                self.late_run = None;
            }
            let r = Run::extend(&mut self.late_run, arrival, d);
            if r.last.saturating_duration_since(r.since) >= STEP_LATE_AFTER {
                self.step_to(now, r.max_d + self.hold);
                return;
            }
        }
        if d < self.offset - self.hold - micros(EARLY_STEP) {
            let r = Run::extend(&mut self.early_run, arrival, d);
            let long = r.last.saturating_duration_since(r.since);
            if long >= STEP_EARLY_AFTER
                || (long >= STEP_FAR_EARLY_AFTER
                    && r.max_d < self.offset - self.hold - micros(FAR_EARLY_STEP))
            {
                self.step_to(now, r.max_d + self.hold);
            }
        } else {
            self.early_run = None;
        }
    }

    /// Moves the offset to `new` at once. Down: what is then already due
    /// is left out, with a gap before the rest.
    pub(super) fn step_to(&mut self, now: Instant, new: i128) {
        let delta = new - self.offset;
        self.offset = new;
        self.target = new;
        if delta > 0 {
            self.stats.steps_up += 1;
            self.stats.step_up_us += delta as u64;
        } else {
            self.stats.steps_down += 1;
            self.stats.step_down_us += delta.unsigned_abs() as u64;
            let skipped = self.skip_due(now);
            self.stats.step_skipped += skipped;
            if skipped > 0 {
                self.segments.push_front(Segment {
                    items: BTreeMap::new(),
                    gap_after: true,
                });
            }
        }
        self.late_run = None;
        self.early_run = None;
        self.window_start = Some(now);
        self.window_max = None;
        self.window_late = 0;
        self.last_slew = Some(now);
    }

    /// Removes the queued frames whose release time is before `now`;
    /// returns how many.
    pub(super) fn skip_due(&mut self, now: Instant) -> u64 {
        let mut n = 0;
        for i in 0..self.segments.len() {
            while let Some((&key, _)) = self.segments[i].items.first_key_value() {
                if self.release_at(key.0) >= now {
                    break;
                }
                let q = self.segments[i].items.remove(&key).expect("present");
                self.frames -= 1;
                self.bytes -= q.frame.data.len();
                n += 1;
            }
        }
        n
    }

    /// A video gap after everything queued so far.
    pub(crate) fn push_gap(&mut self) {
        match self.segments.back_mut() {
            Some(s) => s.gap_after = true,
            None => self.immediate.push_back(Release::Gap),
        }
    }

    /// A timestamp discontinuity: what is queued goes out now, then a gap,
    /// then a new start window.
    pub(crate) fn discontinuity(&mut self) {
        self.stats.discontinuities += 1;
        let running = self.phase == Phase::Running;
        for seg in std::mem::take(&mut self.segments) {
            for ((pts, ..), q) in seg.items {
                if running {
                    let release_at = self.release_at(pts);
                    self.immediate.push_back(Release::Frame {
                        frame: q.frame,
                        release_at,
                        captured: q.captured,
                        on_time: false,
                    });
                } else {
                    // Never released: the feed was not live on this offset.
                    self.stats.start_skipped += 1;
                }
            }
            if seg.gap_after {
                self.immediate.push_back(Release::Gap);
            }
        }
        self.frames = 0;
        self.bytes = 0;
        self.immediate.push_back(Release::Gap);
        self.phase = Phase::Waiting;
        self.window_start = None;
        self.window_max = None;
        self.window_late = 0;
        self.late_run = None;
        self.early_run = None;
    }

    /// The input ended: a start window still open closes now.
    pub(crate) fn finish(&mut self, now: Instant) {
        if let Phase::Start {
            first,
            max_d,
            min_d,
            ..
        } = self.phase
        {
            self.start(now, first, max_d, min_d);
        }
    }

    /// When the start window of `phase` ends, and whether that is the cap.
    pub(super) fn start_due(&self) -> Option<(Instant, bool)> {
        let Phase::Start { first, grew, .. } = self.phase else {
            return None;
        };
        let stable = (first + START_WINDOW).max(grew + START_STABLE);
        let cap = first + self.start_cap;
        Some(if stable <= cap {
            (stable, false)
        } else {
            (cap, true)
        })
    }

    pub(super) fn start(&mut self, now: Instant, first: Instant, max_d: i128, min_d: i128) {
        self.stats.start_us = now.saturating_duration_since(first).as_micros() as u64;
        self.offset = max_d + self.hold;
        self.target = self.offset;
        self.start_max_d = max_d;
        self.stats.start_spread_us = i64::try_from(max_d - min_d).unwrap_or(i64::MAX);
        self.stats.starts += 1;
        self.phase = Phase::Running;
        self.window_start = Some(now);
        self.window_max = None;
        self.window_late = 0;
        self.last_slew = Some(now);
        self.late_run = None;
        self.early_run = None;
        // Skip what is already due: released late, it would set the
        // plugin's presentation clock late for good.
        self.stats.start_skipped += self.skip_due(now);
    }

    pub(super) fn slew(&mut self, now: Instant) {
        let Some(last) = self.last_slew else {
            return;
        };
        self.last_slew = Some(now);
        let step = micros(now.saturating_duration_since(last)) * SLEW_PPM / 1_000_000;
        let delta = (self.target - self.offset).clamp(-step, step);
        self.offset += delta;
        if delta > 0 {
            self.stats.slew_up_us += delta as u64;
        } else {
            self.stats.slew_down_us += delta.unsigned_abs() as u64;
        }
        if let Some(start) = self.window_start
            && now.saturating_duration_since(start) >= SLEW_WINDOW
        {
            // Down to the window's largest delay + hold when that is more
            // than hold/2 below the offset; also when an older window
            // raised the target (SWIRL-186: the target used to be lowered
            // only once the offset had reached it, and only from 2 × hold
            // below, so the offset could stay up to 2 × hold too high).
            if self.window_late == 0
                && let Some(m) = self.window_max
                && m + self.hold < self.offset - self.hold / 2
            {
                self.target = m + self.hold;
            }
            self.window_start = Some(now);
            self.window_max = None;
            self.window_late = 0;
        }
    }

    /// Moves the clock to `now` and appends what is due.
    pub(crate) fn advance(&mut self, now: Instant, out: &mut Vec<Release>) {
        if let Some((due, capped)) = self.start_due()
            && now >= due
            && let Phase::Start {
                first,
                max_d,
                min_d,
                ..
            } = self.phase
        {
            if capped {
                self.stats.start_capped += 1;
            }
            self.start(now, first, max_d, min_d);
        }
        if self.phase == Phase::Running {
            self.slew(now);
        }
        out.extend(self.immediate.drain(..));
        if self.phase != Phase::Running {
            return;
        }
        while let Some(seg) = self.segments.front_mut() {
            match seg.items.first_key_value() {
                Some((&key, _)) => {
                    let release_at = shifted(self.epoch, i128::from(key.0) + self.offset);
                    if release_at > now {
                        return;
                    }
                    let q = seg.items.remove(&key).expect("present");
                    self.frames -= 1;
                    self.bytes -= q.frame.data.len();
                    self.stats.released += 1;
                    out.push(Release::Frame {
                        frame: q.frame,
                        release_at,
                        captured: q.captured,
                        on_time: q.on_time,
                    });
                }
                None => {
                    if seg.gap_after {
                        out.push(Release::Gap);
                    }
                    self.segments.pop_front();
                }
            }
        }
    }

    /// When [`Self::advance`] has something to do next (`None`: nothing
    /// queued).
    pub(crate) fn next_wake(&self) -> Option<Instant> {
        if !self.immediate.is_empty() {
            return Some(self.epoch);
        }
        match self.phase {
            Phase::Waiting => None,
            Phase::Start { .. } => self.start_due().map(|(t, _)| t),
            Phase::Running => {
                let seg = self.segments.front()?;
                match seg.items.keys().next() {
                    Some(k) => Some(self.release_at(k.0)),
                    None => Some(self.epoch),
                }
            }
        }
    }
}
