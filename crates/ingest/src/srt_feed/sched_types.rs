use super::*;

// ---------------------------------------------------------------------------
// Clocks and the capture-time mapping

/// libsrt's steady clock against [`Instant`], sampled once.
#[derive(Debug, Clone, Copy)]
pub(crate) struct SrtClock {
    pub(super) srt_us: i64,
    pub(super) at: Instant,
}

impl SrtClock {
    pub(crate) fn now() -> Self {
        let srt_us = srt::time_now();
        Self {
            srt_us,
            at: Instant::now(),
        }
    }

    /// The [`Instant`] of a time on libsrt's clock.
    pub(super) fn instant(&self, srt_us: i128) -> Instant {
        shifted(self.at, srt_us - i128::from(self.srt_us))
    }
}

/// "Origin − PTS" of the frames, as a windowed minimum (module docs).
#[derive(Debug)]
pub(super) struct CaptureMap {
    pub(super) clock: SrtClock,
    pub(super) latency_us: i64,
    pub(super) window_start: Option<Instant>,
    pub(super) current: Option<i128>,
    pub(super) previous: Option<i128>,
}

impl CaptureMap {
    pub(super) fn reset(&mut self) {
        self.window_start = None;
        self.current = None;
        self.previous = None;
    }

    /// The capture time of a frame with `pts_us` whose PES started in a
    /// message with `srctime_us` (0: none), at `now`.
    pub(super) fn update(&mut self, pts_us: u64, srctime_us: i64, now: Instant) -> Option<Instant> {
        let start = *self.window_start.get_or_insert(now);
        if now.saturating_duration_since(start) >= SLEW_WINDOW {
            self.previous = self.current.take();
            self.window_start = Some(now);
        }
        if srctime_us > 0 {
            let sample = i128::from(srctime_us - self.latency_us) - i128::from(pts_us);
            self.current = Some(self.current.map_or(sample, |c| c.min(sample)));
        }
        let offset = match (self.previous, self.current) {
            (Some(a), Some(b)) => a.min(b),
            (a, b) => a.or(b)?,
        };
        Some(self.clock.instant(i128::from(pts_us) + offset))
    }
}

// ---------------------------------------------------------------------------
// The release scheduler (pure: every call takes the time)

/// What [`Scheduler::advance`] releases, in order.
#[derive(Debug)]
pub(crate) enum Release {
    Frame {
        frame: Frame,
        release_at: Instant,
        captured: Option<CaptureTime>,
        /// Released at its scheduled time (not late, not flushed early by a
        /// discontinuity): its release jitter counts.
        on_time: bool,
    },
    Gap,
}

#[derive(Debug)]
pub(super) struct Queued {
    pub(super) frame: Frame,
    pub(super) captured: Option<CaptureTime>,
    /// Not late and not already due when queued.
    pub(super) on_time: bool,
}

/// PTS, then configs before the keyframe of the same PTS, then queue order.
type Key = (u64, u8, u64);

pub(super) fn rank(t: FrameType) -> u8 {
    match t {
        FrameType::VideoConfig => 0,
        FrameType::AudioConfig => 1,
        FrameType::VideoKey => 2,
        _ => 3,
    }
}

#[derive(Debug, Default)]
pub(super) struct Segment {
    pub(super) items: BTreeMap<Key, Queued>,
    /// A video gap after these items.
    pub(super) gap_after: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Phase {
    /// No frame since the start or the last discontinuity.
    Waiting,
    /// Collecting the start window.
    Start {
        /// Arrival of the first frame.
        first: Instant,
        /// Arrival at which `max_d` last grew by more than hold/2, and
        /// its value then.
        grew: Instant,
        grew_d: i128,
        max_d: i128,
        min_d: i128,
    },
    Running,
}

/// Counters of a [`Scheduler`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct SchedStats {
    /// The offset now (release = PTS + offset, µs on the ingest clock;
    /// the PTS base is arbitrary, so only changes mean something).
    pub offset_us: i64,
    /// The offset now over the last start window's largest delay: the
    /// hold plus the net slew since (what the latest frames wait).
    pub hold_now_us: i64,
    /// Spread of `d` (max − min) in the last start window.
    pub start_spread_us: i64,
    /// Start windows (1 + discontinuities that got frames).
    pub starts: u64,
    pub late: u64,
    pub slew_up_us: u64,
    pub slew_down_us: u64,
    pub discontinuities: u64,
    /// Frames of a start window whose release time had passed.
    pub start_skipped: u64,
    /// Length of the last start window (first frame to start), µs.
    pub start_us: u64,
    /// Start windows ended by the cap (SRT latency + 3 s) while the delay
    /// still grew.
    pub start_capped: u64,
    /// Frames dropped at the queue bounds.
    pub overflow: u64,
    pub released: u64,
    /// Offset steps (SWIRL-186): up after a run of very late frames (a
    /// standing queue, a sender timestamp jump back), down after a run of
    /// frames that all waited too long (the queue drained, a jump forward),
    /// and their total size, µs.
    pub steps_up: u64,
    pub steps_down: u64,
    pub step_up_us: u64,
    pub step_down_us: u64,
    /// Frames left out at a step down because they were already due.
    pub step_skipped: u64,
}

/// A run of very late or very early frames (SWIRL-186).
#[derive(Debug, Clone, Copy)]
pub(super) struct Run {
    pub(super) since: Instant,
    pub(super) last: Instant,
    pub(super) max_d: i128,
}

impl Run {
    pub(super) fn extend(run: &mut Option<Run>, arrival: Instant, d: i128) -> Run {
        let r = run.get_or_insert(Run {
            since: arrival,
            last: arrival,
            max_d: d,
        });
        r.last = arrival;
        r.max_d = r.max_d.max(d);
        *r
    }
}

/// The release queue and offset of one feed (module docs).
#[derive(Debug)]
pub(crate) struct Scheduler {
    pub(super) epoch: Instant,
    /// Longest start window: the SRT latency + [`START_CAP_SLACK`].
    pub(super) start_cap: Duration,
    pub(super) hold: i128,
    pub(super) phase: Phase,
    pub(super) offset: i128,
    pub(super) target: i128,
    pub(super) last_slew: Option<Instant>,
    pub(super) window_start: Option<Instant>,
    pub(super) window_max: Option<i128>,
    pub(super) window_late: u64,
    /// Very late frames in a row, and frames that all waited too long
    /// (SWIRL-186, the step rules).
    pub(super) late_run: Option<Run>,
    pub(super) early_run: Option<Run>,
    /// The last start window's largest delay.
    pub(super) start_max_d: i128,
    pub(super) segments: VecDeque<Segment>,
    pub(super) immediate: VecDeque<Release>,
    pub(super) seq: u64,
    pub(super) frames: usize,
    pub(super) bytes: usize,
    pub(super) overflowing: bool,
    pub(super) stats: SchedStats,
}
