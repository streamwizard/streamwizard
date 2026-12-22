use super::*;

impl TsMuxer {
    /// A muxer for frames of `feed_id` on capture timestamps
    /// ([`TimestampMode::Capture`], the behaviour before SWIRL-145); other
    /// feeds are ignored.
    pub fn new(feed_id: u8) -> Self {
        Self::with_timestamps(feed_id, TimestampMode::Capture)
    }

    /// A muxer for frames of `feed_id` with timestamps on `mode`'s clock.
    pub fn with_timestamps(feed_id: u8, mode: TimestampMode) -> Self {
        Self {
            feed_id,
            codec: None,
            params: None,
            audio: None,
            audio_gaps: GapFiller::new(),
            mode,
            corr: None,
            corr_at: 0,
            last_video_pts: None,
            audio_clock: None,
            last_audio_pts: None,
            no_drift_logged: false,
            base_us: None,
            need_keyframe: true,
            cc: [0; 4],
            pmt_version: 0,
            pmt_streams: None,
            last_psi: None,
            last_pcr: None,
            out: Vec::with_capacity(64 * 1024),
            pes: Vec::with_capacity(64 * 1024),
            warned: false,
            stats: MuxStats::default(),
            fill: None,
            skip: None,
            video_interval: DEFAULT_VIDEO_INTERVAL,
            last_real_video: None,
            last_video_out: None,
            filling: None,
            fill_unsupported: false,
            eos_pending: false,
            audio_filling: None,
            source_shift: None,
            shift_pending: false,
            handover: HandoverConfig::default(),
            video_hist: VecDeque::with_capacity(GRID_FRAMES + 1),
            grid: None,
            wait: None,
            handover_key: false,
            alignment: None,
            batch: Batch::default(),
            notes: Vec::new(),
        }
    }

    /// How [`Self::continue_with_new_source`] aligns a new source (see the
    /// module docs). Default `av`, 0 to 280 ms later.
    pub fn set_handover(&mut self, config: HandoverConfig) {
        self.handover = config;
    }

    pub fn handover(&self) -> HandoverConfig {
        self.handover
    }

    /// How the last new source was shifted, once it was.
    pub fn handover_alignment(&self) -> Option<Alignment> {
        self.alignment
    }

    /// `av` alignment on: the grid machinery is used (filler slots, the
    /// hand-over wait, the shifted timer).
    pub(super) fn av(&self) -> bool {
        self.handover.grid == HandoverGrid::Av && self.mode == TimestampMode::Release
    }

    /// Turns the video outage filler on or off (see the module docs).
    pub fn set_fill(&mut self, fill: Option<FillConfig>) {
        self.fill = fill;
    }

    pub fn fill(&self) -> Option<FillConfig> {
        self.fill
    }

    /// Whether skip frames go out now (real video is missing).
    pub fn filling(&self) -> bool {
        self.filling.is_some()
    }

    /// Whether the timer fills the audio now.
    pub fn audio_filling(&self) -> bool {
        self.audio_filling.is_some()
    }

    /// What the filler did since the last call.
    pub fn take_fill_notes(&mut self) -> Vec<FillNote> {
        std::mem::take(&mut self.notes)
    }

    /// The media of another session continues this muxer's stream (the
    /// SRT output handed over, SWIRL-185): its release times are on this
    /// muxer's clock, but its capture clock is new, so the release-clock
    /// correction is taken afresh from its first frame; video goes on at
    /// its first keyframe, audio joins the timeline as after a timer fill,
    /// and the new source is shifted onto the timeline (`audio`: at its
    /// first audio frame) and the old video frame grid (`av`: its frames
    /// wait for one audio and one video frame of it; see the module docs).
    pub fn continue_with_new_source(&mut self) {
        self.corr = None;
        self.need_keyframe = true;
        self.audio_gaps.reset();
        self.audio_filling.get_or_insert(0);
        if self.last_video_out.is_some() {
            self.eos_pending = true;
        }
        self.source_shift = None;
        self.shift_pending = self.audio_clock.is_some();
        // Frames of a source that never got going are dropped.
        self.wait = None;
        self.handover_key = false;
        if self.av() && self.last_video_out.is_some() {
            self.refresh_grid();
            match self.grid {
                Some(_) => {
                    self.shift_pending = false;
                    self.wait = Some(HandoverWait {
                        queue: Vec::new(),
                        needs_audio: self.audio_clock.is_some(),
                    });
                }
                None => info!(
                    feed_id = self.feed_id,
                    "TS: the old video has no regular frame grid; the new source is aligned to the audio timeline only"
                ),
            }
        }
        self.video_hist.clear();
    }

    /// The grid of the current source's last frames: a new estimate, none
    /// when they are irregular, the one before when they are too few.
    pub(super) fn refresh_grid(&mut self) {
        let p: Vec<u64> = self.video_hist.iter().copied().collect();
        match VideoGrid::estimate(&p) {
            Ok(g) => self.grid = Some(g),
            Err(GridIssue::Irregular) => self.grid = None,
            Err(GridIssue::TooFew) => {}
        }
    }

    /// The release times made a step (the SRT input's release scheduler
    /// stepped its offset, SWIRL-186): the release-clock correction is
    /// taken afresh from the next frame instead of slewing there, and the
    /// audio hole detection by capture time starts again (content left out
    /// at a step down is no hole: the release times have none). A step up
    /// leaves a hole on the release clock, which the filler and the audio
    /// timeline fill as any other.
    pub fn reset_correction(&mut self) {
        self.corr = None;
        self.audio_gaps.reset();
    }

    pub fn feed_id(&self) -> u8 {
        self.feed_id
    }

    pub fn stats(&self) -> MuxStats {
        self.stats
    }

    pub fn timestamps(&self) -> TimestampMode {
        self.mode
    }

    /// The video codec, once a `VIDEO_CONFIG` gave it.
    pub fn codec(&self) -> Option<VideoCodec> {
        self.codec
    }

    /// Whether the first keyframe was muxed.
    pub fn started(&self) -> bool {
        self.base_us.is_some()
    }

    /// After a lost or late video frame: skip deltas until the next
    /// keyframe.
    pub fn video_gap(&mut self) {
        self.need_keyframe = true;
    }

    /// [`Self::push_at`] without a release time.
    pub fn push(&mut self, frame: &Frame) -> Option<Muxed<'_>> {
        self.push_at(frame, None)
    }
}
