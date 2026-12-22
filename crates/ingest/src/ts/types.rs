use super::*;

/// Which clock the TS timestamps follow (`SWL_SRT_TIMESTAMPS`, SWIRL-145;
/// see the module docs).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum TimestampMode {
    /// The ingest's release clock: the player's clock rate is the ingest's,
    /// whatever the phone's clock does.
    #[default]
    Release,
    /// The phone's capture timestamps (the behaviour before SWIRL-145).
    Capture,
}

impl TimestampMode {
    pub fn as_str(self) -> &'static str {
        match self {
            TimestampMode::Release => "release",
            TimestampMode::Capture => "capture",
        }
    }

    /// `release` or `capture`, any case.
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "release" => Some(TimestampMode::Release),
            "capture" => Some(TimestampMode::Capture),
            _ => None,
        }
    }
}

/// Counters of one muxer.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct MuxStats {
    pub video_frames: u64,
    pub audio_frames: u64,
    /// Video frames not muxed: before the first keyframe, after a gap until
    /// the next keyframe, not Annex B, or no parameter sets for a keyframe.
    pub video_skipped: u64,
    /// Audio frames not muxed: before the first keyframe, no config, too
    /// large for ADTS or timestamped before the stream start.
    pub audio_skipped: u64,
    /// Silent frames muxed in place of missing audio frames.
    pub audio_silence_frames: u64,
    /// Audio holes left unfilled: longer than 2 s, or no silent frame for
    /// the config.
    pub audio_gaps_unfilled: u64,
    /// `release` mode: real audio frames left out because the sample
    /// counter ran more than 0.75 frame ahead of the release clock (the
    /// phone's audio clock is fast against the ingest's), or silent frames
    /// of a hole fill left out for the same reason.
    pub audio_drift_dropped: u64,
    /// `release` mode: silent frames inserted because the sample counter
    /// fell more than 0.75 frame behind the release clock (not counted in
    /// `audio_silence_frames`).
    pub audio_drift_inserted: u64,
    /// `release` mode: audio timeline re-anchored to the release clock: an
    /// unfilled hole (over 2 s), more than 2 s off, or a new audio config.
    pub audio_resyncs: u64,
    /// Skip frames muxed by the video outage filler (SWIRL-185).
    pub video_fill_frames: u64,
    /// Video holes the filler bridged (fills started).
    pub video_fills: u64,
    /// Silent audio frames the timer fill ([`TsMuxer::tick`]) muxed while
    /// no audio came.
    pub audio_fill_frames: u64,
    pub bad_config: u64,
    pub packets: u64,
    pub psi: u64,
}

/// TS packets of one frame.
#[derive(Debug)]
pub struct Muxed<'a> {
    /// Whole 188-byte packets.
    pub bytes: &'a [u8],
    /// A keyframe, starting with PAT and PMT: a clean entry point.
    pub random_access: bool,
    /// Silent audio frames muxed before this frame (an audio hole; drift
    /// inserts are not counted here, see [`MuxStats::audio_drift_inserted`]).
    pub silence_frames: u32,
    /// A video frame: its PTS (unwrapped, as [`TsMuxer`] keeps them); with
    /// `random_access`, the keyframe's.
    pub video_pts: Option<u64>,
    /// With `random_access`: where in `bytes` the keyframe's PAT starts.
    /// 0, except when held-back frames of a new source went out with this
    /// one (a hand-over, [`TsMuxer::continue_with_new_source`]) and filler
    /// packets or audio came before the keyframe.
    pub entry: usize,
}

/// How the last hand-over shifted the new source
/// ([`TsMuxer::handover_alignment`]).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Alignment {
    /// The shift, 90 kHz ticks (positive: later).
    pub shift: i64,
    /// Where its first video frame sits against the old video frame grid
    /// after the shift (ticks, signed); `None` when the grid was not used.
    pub grid_error: Option<f64>,
    /// The old grid's frame interval (ticks), when it was used.
    pub interval: Option<f64>,
    pub kind: AlignKind,
}

/// What an [`Alignment`] kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AlignKind {
    /// The audio timeline and the video frame grid (`av`).
    AudioAndVideo,
    /// The video frame grid only (no audio timeline to continue).
    Video,
    /// The audio timeline only (`audio`, or `av` without a usable grid or
    /// shift in range).
    Audio,
}

impl AlignKind {
    pub fn as_str(self) -> &'static str {
        match self {
            AlignKind::AudioAndVideo => "audio+video",
            AlignKind::Video => "video",
            AlignKind::Audio => "audio",
        }
    }
}

/// `av` hand-over alignment: frames of a new source held back.
#[derive(Debug)]
pub(super) struct HandoverWait {
    pub(super) queue: Vec<Frame>,
    /// An audio timeline runs, so the shift waits for an audio frame too.
    pub(super) needs_audio: bool,
}

/// What one [`TsMuxer::push_at`] muxed (several frames after a hand-over
/// wait).
#[derive(Debug, Clone, Copy, Default)]
pub(super) struct Batch {
    pub(super) entry: Option<usize>,
    pub(super) key_pts: Option<u64>,
    pub(super) video_pts: Option<u64>,
    pub(super) silence: u32,
}

/// The video outage filler of a muxer (SWIRL-185, see the module docs).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FillConfig {
    /// Video missing this long while time moves on (frames): skip frames.
    pub video_after: std::time::Duration,
    /// [`TsMuxer::tick`]: nothing for this long: skip frames and silence.
    pub idle_after: std::time::Duration,
}

impl Default for FillConfig {
    fn default() -> Self {
        Self {
            video_after: FILL_VIDEO_AFTER,
            idle_after: FILL_IDLE_AFTER,
        }
    }
}

/// What the filler did, for the caller's log lines
/// ([`TsMuxer::take_fill_notes`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FillNote {
    /// Skip frames started: video was missing this long.
    VideoStarted { missing_ms: u64 },
    /// Real video is back at a keyframe after `frames` skip frames over
    /// `ms` of media time.
    VideoEnded { frames: u64, ms: u64 },
    /// No skip frames can be made for this stream (once per muxer).
    VideoUnsupported(&'static str),
    /// The timer fills the audio too: nothing came for this long.
    IdleStarted { missing_ms: u64 },
    /// Real audio is back after `frames` silent frames.
    IdleEnded { frames: u64 },
}

/// A running video fill.
#[derive(Debug, Clone, Copy)]
pub(super) struct FillRun {
    /// PTS of the last real video frame before it.
    pub(super) since: u64,
    pub(super) frames: u64,
}

/// What became of an audio frame.
pub(super) enum AudioMux {
    /// Not muxed (counted in `audio_skipped`).
    Skip,
    /// Left out by the drift correction (counted in `audio_drift_dropped`).
    Drop,
    /// Muxed after this many hole-filling silent frames.
    Out { silent: u32 },
}

/// Indexes into the continuity counters.
#[derive(Clone, Copy)]
pub(super) enum Pid {
    Pat = 0,
    Pmt = 1,
    Video = 2,
    Audio = 3,
}

impl Pid {
    pub(super) fn value(self) -> u16 {
        match self {
            Pid::Pat => PID_PAT,
            Pid::Pmt => PID_PMT,
            Pid::Video => PID_VIDEO,
            Pid::Audio => PID_AUDIO,
        }
    }
}
