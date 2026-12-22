use super::*;

/// What the session-end log reports.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct FeedSummary {
    pub frames: u64,
    pub video_gaps: u64,
    pub keyframe_requests: u64,
    pub lost_messages: u64,
    /// Messages the relay could not hand over (channel full).
    pub channel_dropped: u64,
    /// Largest and mean release jitter (released − release time) of the
    /// frames released on schedule, µs.
    pub jitter_max_us: u64,
    pub jitter_mean_us: u64,
    pub sched: SchedStats,
    pub demux: DemuxStats,
    pub audio: AudioStampStats,
    /// The remuxed SRT output, if the session has one.
    pub relay: Option<RelaySummary>,
}

/// What the session-end log reports of a remuxed SRT output (SWIRL-186).
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct RelaySummary {
    /// Why it fell back to passthrough, if it did.
    pub fallback: Option<&'static str>,
    pub out: SessionOutputStats,
    /// The passthrough after a fallback.
    pub pass: Option<PassthroughStats>,
    /// Frames the muxer left out because they were released more than
    /// [`MUX_LATE_TOLERANCE`] after their release time.
    pub late_dropped: u64,
}

/// The SRT output of a remuxed session (SWIRL-186), handed to the release
/// thread: its muxer takes the released frames, its callers come through
/// the registration, which goes when the thread ends.
pub(crate) struct RelayOutput {
    pub out: SessionOutput,
    pub registration: Registration,
    pub callers: mpsc::Receiver<Incoming>,
    /// The keyframe gate of a fallback to passthrough.
    pub gate: GateConfig,
}

/// The remuxed output inside the release thread.
pub(super) struct Relay {
    pub(super) out: SessionOutput,
    pub(super) registration: Registration,
    pub(super) callers: mpsc::Receiver<Incoming>,
    pub(super) moved: Arc<Notify>,
    pub(super) gate: GateConfig,
    pub(super) fallback: Option<&'static str>,
    pub(super) late_dropped: u64,
}

impl Relay {
    pub(super) fn muxed(&self) -> bool {
        self.fallback.is_none()
    }

    pub(super) fn summary(&self) -> RelaySummary {
        RelaySummary {
            fallback: self.fallback,
            out: self.out.stats(),
            pass: self.out.passthrough_stats(),
            late_dropped: self.late_dropped,
        }
    }
}

/// A remuxed frame released this much after its release time is left out
/// (SWIRL-186): its PTS would be behind the time it reaches OBS, whose
/// audio buffering then grows for good. Very late frames that keep coming
/// step the release offset up after [`STEP_LATE_AFTER`].
pub(crate) const MUX_LATE_TOLERANCE: Duration = LATE_STEP;

/// Why the remuxed output cannot carry a stream with this program, if it
/// cannot (SWIRL-186).
pub(super) fn layout_fallback(p: &ProgramInfo) -> Option<&'static str> {
    if p.programs > 1 {
        Some("more than one program")
    } else if p.video.is_none() {
        Some(if p.unsupported_video.is_some() {
            "video is not H.264 or HEVC"
        } else {
            "no video stream"
        })
    } else if p.unsupported_audio.is_some() {
        Some("audio is not AAC (ADTS)")
    } else if p.other_stream.is_some() {
        Some("more than one video or audio stream, or a data stream")
    } else {
        None
    }
}

/// Why the remuxed output cannot carry this audio config, if it cannot:
/// silent frames exist for AAC-LC with 1 or 2 channels only.
pub(super) fn audio_fallback(asc: &[u8]) -> Option<&'static str> {
    match AudioSpecificConfig::parse(asc) {
        Some(a) if crate::silence::silent_frame(a).is_some() => None,
        _ => Some("audio is not AAC-LC with 1 or 2 channels"),
    }
}
