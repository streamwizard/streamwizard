use super::*;

/// Where a new caller of relayed MPEG-TS starts (SWIRL-87,
/// [`ts_gate`](crate::ts_gate)).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GateConfig {
    /// At a random access point on the video PID, after the PAT and PMT
    /// (`SWL_SRT_KEYFRAME_GATE`, default on). Off: at the next message,
    /// as ingest-media does.
    pub enabled: bool,
    /// Longest wait for that point before the caller gets plain
    /// passthrough; the sender's keyframe interval + 0.5 s when that is
    /// longer, at most 10 s. Default 3 s.
    pub timeout: Duration,
}

impl Default for GateConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            timeout: Duration::from_secs(3),
        }
    }
}

/// What the output does while video is out and audio goes on (SWIRL-161,
/// relayed TS SWIRL-164, filler SWIRL-185, `SWL_SRT_VIDEO_OUTAGE`; see the
/// module docs).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum VideoOutageMode {
    /// Audio-only TS through the outage (the behaviour before SWIRL-161).
    /// OBS's Media Source falls behind for good after it.
    Off,
    /// At the detection the session's callers are closed, so OBS
    /// reconnects; callers that attach during the outage wait for the
    /// first keyframe after it, as any new caller does (relayed TS: until
    /// video is back, then by the join rules).
    Close,
    /// Muxed output (SWIRL-185): the callers stay, and the video stream
    /// goes on with skip frames (the last picture) at the frame rate until
    /// a real keyframe comes; with no media at all, silent audio too
    /// ([`SessionOutput::tick`]). A stream the skip frames cannot be made
    /// for falls back to `close`, and so does relayed TS.
    #[default]
    Fill,
}

impl VideoOutageMode {
    pub fn as_str(self) -> &'static str {
        match self {
            VideoOutageMode::Off => "off",
            VideoOutageMode::Close => "close",
            VideoOutageMode::Fill => "fill",
        }
    }

    /// `off`, `close` or `fill`, any case.
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "off" => Some(VideoOutageMode::Off),
            "close" => Some(VideoOutageMode::Close),
            "fill" => Some(VideoOutageMode::Fill),
            _ => None,
        }
    }

    /// Whether an outage of relayed TS closes the callers (there is no
    /// filler for relayed TS).
    pub(super) fn closes_relayed(self) -> bool {
        matches!(self, VideoOutageMode::Close | VideoOutageMode::Fill)
    }
}

/// A caller of the muxed output that starts at a keyframe gets audio from
/// this long after the keyframe's PTS on (SWIRL-185). OBS's Media Source
/// paces both streams from the oldest first timestamp, and libobs places a
/// source's first audio by the timing of the video frame it last showed if
/// one was shown before the audio came, by the audio's arrival otherwise,
/// and then keeps it there within 70 ms. With audio from 100 ms (3 OBS
/// frames at 30 fps) after the keyframe the picture is up first, and what
/// a new caller gets is the same at every join.
pub const START_AUDIO_AFTER: Duration = Duration::from_millis(100);
/// How often [`SessionOutput::tick`] wants to run while a fill goes on.
pub const FILL_TICK: Duration = Duration::from_millis(20);

/// Default of [`VideoOutageConfig::threshold`]. Measured on 2026-11-23
/// (SWIRL-171): OBS's Media Source recovers from video holes of 1.03, 1.63
/// and 1.83 s and breaks for good at 2.03 s and 2.23 s. 1.5 s leaves holes
/// under it alone (a lost video frame leaves a hole of up to one keyframe
/// interval, 2 s in the app) and still closes 0.5 s before the point where
/// OBS breaks.
pub const DEFAULT_VIDEO_OUTAGE_THRESHOLD: Duration = Duration::from_millis(1500);

/// Video outage handling of an output (SWIRL-161, relayed TS SWIRL-164,
/// filler SWIRL-185).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoOutageConfig {
    /// `SWL_SRT_VIDEO_OUTAGE`, default `fill`.
    pub mode: VideoOutageMode,
    /// An audio frame captured more than this after the last muxed video
    /// frame starts an outage; for relayed TS, audio arriving this long
    /// without video payload (`SWL_SRT_VIDEO_OUTAGE_MS`, 200 ms..=10 s,
    /// default [`DEFAULT_VIDEO_OUTAGE_THRESHOLD`]).
    pub threshold: Duration,
}

impl Default for VideoOutageConfig {
    fn default() -> Self {
        Self {
            mode: VideoOutageMode::default(),
            threshold: DEFAULT_VIDEO_OUTAGE_THRESHOLD,
        }
    }
}

/// Video outage state of a muxed output.
#[derive(Debug, Default)]
pub(super) struct VideoOutage {
    pub(super) config: VideoOutageConfig,
    /// Capture time of the last muxed video frame.
    pub(super) last_video_us: Option<u64>,
    /// In an outage since the video frame of this capture time.
    pub(super) since_us: Option<u64>,
    pub(super) count: u64,
}

/// Counters of a relayed (passthrough) output.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PassthroughStats {
    /// Messages and bytes received from the sender.
    pub messages: u64,
    pub bytes: u64,
    /// Callers started at a random access point.
    pub gate_starts: u64,
    /// Callers started without one: the gate is off, no indicator came
    /// within the bound, the program has no video, or the messages are not
    /// whole TS packets.
    pub plain_starts: u64,
    pub gate: GateStats,
    /// Video outages detected (SWIRL-164), in both modes.
    pub video_outages: u64,
}

/// Video outage state of a relayed output (SWIRL-164), by arrival time of
/// the sender's messages.
#[derive(Debug, Default)]
pub(super) struct RelayOutage {
    /// Arrival of the last message with payload on the video PID.
    pub(super) last_video: Option<Instant>,
    /// Arrival of the first message with payload of another elementary
    /// stream after it: since then audio goes on without video.
    pub(super) audio_since: Option<Instant>,
    /// In an outage since the last video payload.
    pub(super) since: Option<Instant>,
}

#[derive(Debug)]
pub(super) struct Passthrough {
    pub(super) gate: TsGate,
    pub(super) config: GateConfig,
    /// No random access point within the bound: new callers get plain
    /// passthrough at once, until the next one.
    pub(super) rai_missing: bool,
    /// The first plain start without the gate being off was logged.
    pub(super) plain_logged: bool,
    pub(super) outage: RelayOutage,
    pub(super) stats: PassthroughStats,
}

/// What a session outputs. One per session, moved only at a hand-over (in
/// a box there): not worth a box on every access.
#[derive(Debug)]
#[allow(clippy::large_enum_variant)]
pub(super) enum Source {
    /// Frames of our protocol, muxed here (feed 0).
    Mux(TsMuxer),
    /// MPEG-TS from an SRT sender, forwarded unchanged (SWIRL-87).
    Passthrough(Passthrough),
}

/// How the callers that wait for an entry point treat one message.
#[derive(Clone, Copy)]
pub(super) enum Join<'a> {
    /// They start here with these messages; on a muxed output with audio
    /// from this PTS on (33 bits, [`START_AUDIO_AFTER`]).
    Here(&'a [Arc<[u8]>], Option<u64>),
    /// They keep waiting; one that waited this long starts with the
    /// message itself.
    WaitUpTo(Duration),
    /// They keep waiting.
    Wait,
}
