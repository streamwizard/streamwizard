use super::*;

impl SessionOutput {
    /// The output of a session of our protocol: its frames are muxed here,
    /// on the release clock ([`TimestampMode::default`]; see
    /// [`Self::with_timestamps`]).
    pub fn new(session: impl Into<RouteOwner>, queue: usize, stats: Arc<ServerStats>) -> Self {
        let muxer = TsMuxer::with_timestamps(0, TimestampMode::default());
        Self::with_source(session.into(), Source::Mux(muxer), queue, stats)
    }

    /// Which clock the muxed TS is stamped on (`SWL_SRT_TIMESTAMPS`). Set it
    /// before the first frame; no effect on relayed TS.
    pub fn with_timestamps(mut self, mode: TimestampMode) -> Self {
        if let Source::Mux(m) = &mut self.source
            && m.timestamps() != mode
        {
            *m = TsMuxer::with_timestamps(m.feed_id(), mode);
        }
        self.apply_fill();
        self
    }

    /// The output of an SRT input session: its MPEG-TS goes out unchanged
    /// ([`Self::on_ts`]); new callers join as `gate` says. Video outages
    /// as [`Self::with_video_outage`] sets (default `close` after 1.5 s).
    pub fn passthrough(
        session: impl Into<RouteOwner>,
        queue: usize,
        stats: Arc<ServerStats>,
        gate: GateConfig,
    ) -> Self {
        let p = Passthrough {
            gate: TsGate::new(),
            config: gate,
            rai_missing: false,
            plain_logged: false,
            outage: RelayOutage::default(),
            stats: PassthroughStats::default(),
        };
        Self::with_source(session.into(), Source::Passthrough(p), queue, stats)
    }

    pub(super) fn with_source(
        session: RouteOwner,
        source: Source,
        queue: usize,
        stats: Arc<ServerStats>,
    ) -> Self {
        let now = Instant::now();
        let mut out = Self {
            session,
            source,
            subscribers: Vec::new(),
            queue: queue.max(1),
            stats,
            drop_log: LogLimiter::new(2),
            attach_log: LogLimiter::new(5),
            close_log: Arc::new(Mutex::new(LogLimiter::new(5))),
            outage: VideoOutage::default(),
            epoch: now,
            clock: now,
            fill_fallback: false,
            handover: HandoverConfig::default(),
            last_out: None,
            last_tick: None,
            handovers_in: 0,
            handovers_out: 0,
        };
        out.apply_fill();
        out
    }

    /// How a new source is aligned when this output goes on with it: a
    /// hand-over from an older session ([`Handover`]), or a remuxed SRT
    /// input's new timeline (default `av`, 0 to 280 ms later; [`crate::ts`] module
    /// docs).
    pub fn with_handover(mut self, config: HandoverConfig) -> Self {
        self.handover = config;
        self.apply_fill();
        self
    }

    /// How the output handles a video outage, muxed or relayed (default:
    /// `fill`, outages counted after 1.5 s).
    pub fn with_video_outage(mut self, config: VideoOutageConfig) -> Self {
        self.outage.config = config;
        self.apply_fill();
        self
    }

    /// The session clock: release times ([`Self::on_frame`]) and
    /// [`Self::tick`] are µs since `epoch` (the session's start). Set it
    /// before the first frame.
    pub fn with_clock(mut self, epoch: Instant) -> Self {
        self.epoch = epoch;
        self.clock = epoch;
        self
    }

    /// The filler and the hand-over alignment of this output, on its muxer.
    pub(super) fn apply_fill(&mut self) {
        let on = self.outage.config.mode == VideoOutageMode::Fill;
        if let Source::Mux(m) = &mut self.source {
            m.set_fill(on.then(FillConfig::default));
            m.set_handover(self.handover);
        }
    }

    /// µs on the session clock to µs on the muxer's clock.
    pub(super) fn to_mux_clock(&self, us: u64) -> u64 {
        let shift = if self.epoch >= self.clock {
            self.epoch.duration_since(self.clock).as_micros() as i64
        } else {
            -(self.clock.duration_since(self.epoch).as_micros() as i64)
        };
        us.wrapping_add_signed(shift)
    }

    /// Whether outages close the callers now.
    pub(super) fn closes(&self) -> bool {
        match self.outage.config.mode {
            VideoOutageMode::Off => false,
            VideoOutageMode::Close => true,
            VideoOutageMode::Fill => self.fill_fallback,
        }
    }

    /// The phone stopped the stream (SWIRL-137): when the output drops, its
    /// callers send what they still hold before they close.
    pub fn end_of_stream(&self) {
        for s in &self.subscribers {
            s.counters.set_close_reason(CloseReason::StreamEnded);
        }
    }

    pub fn callers(&self) -> usize {
        self.subscribers.len()
    }

    pub fn stats(&self) -> SessionOutputStats {
        let m = match &self.source {
            Source::Mux(m) => m.stats(),
            Source::Passthrough(_) => Default::default(),
        };
        SessionOutputStats {
            callers: self.subscribers.len(),
            video_frames: m.video_frames,
            audio_frames: m.audio_frames,
            audio_silence_frames: m.audio_silence_frames,
            audio_gaps_unfilled: m.audio_gaps_unfilled,
            audio_drift_dropped: m.audio_drift_dropped,
            audio_drift_inserted: m.audio_drift_inserted,
            audio_resyncs: m.audio_resyncs,
            video_outages: self.outage.count,
            video_fill_frames: m.video_fill_frames,
            video_fills: m.video_fills,
            audio_fill_frames: m.audio_fill_frames,
            handovers_in: self.handovers_in,
            handovers_out: self.handovers_out,
        }
    }

    /// Counters of a relayed output (`None` for a muxed one).
    pub fn passthrough_stats(&self) -> Option<PassthroughStats> {
        match &self.source {
            Source::Passthrough(p) => Some(PassthroughStats {
                gate: p.gate.stats(),
                video_outages: self.outage.count,
                ..p.stats
            }),
            Source::Mux(_) => None,
        }
    }
}
