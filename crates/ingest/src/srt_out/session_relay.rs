use super::*;

impl SessionOutput {
    /// Whether this output muxes frames (a phone session, or a remuxed SRT
    /// input session) rather than relaying TS.
    pub fn is_muxed(&self) -> bool {
        matches!(self.source, Source::Mux(_))
    }

    /// Remuxed SRT input (SWIRL-186): the sender's timeline started anew (a
    /// timestamp discontinuity: a new start window of the release
    /// scheduler). The muxer goes on as after a hand-over: correction
    /// afresh, video at the next keyframe, audio joining its timeline.
    pub(crate) fn relayed_new_source(&mut self) {
        if let Source::Mux(m) = &mut self.source
            && m.started()
        {
            m.continue_with_new_source();
            self.outage.last_video_us = None;
            self.outage.since_us = None;
        }
    }

    /// Remuxed SRT input (SWIRL-186): the release scheduler stepped its
    /// offset; the muxer follows at once ([`TsMuxer::reset_correction`]).
    pub(crate) fn relayed_step(&mut self) {
        if let Source::Mux(m) = &mut self.source {
            m.reset_correction();
        }
    }

    /// Remuxed SRT input (SWIRL-186) that falls back to passthrough: from
    /// now on the sender's TS goes out unchanged ([`Self::on_ts`]), with
    /// the keyframe gate `gate`. Callers that already got muxed TS are
    /// closed (another timeline and other PIDs under a running decoder;
    /// OBS reconnects and joins the passthrough), waiting ones stay and
    /// join it. Returns how many were closed.
    pub(crate) fn switch_to_passthrough(&mut self, gate: GateConfig) -> usize {
        if !self.is_muxed() {
            return 0;
        }
        self.source = Source::Passthrough(Passthrough {
            gate: TsGate::new(),
            config: gate,
            rai_missing: false,
            plain_logged: false,
            outage: RelayOutage::default(),
            stats: PassthroughStats::default(),
        });
        self.outage.last_video_us = None;
        self.outage.since_us = None;
        let before = self.subscribers.len();
        self.subscribers.retain(|s| {
            if s.started {
                s.counters.set_close_reason(CloseReason::RelayFallback);
            }
            !s.started
        });
        for s in &mut self.subscribers {
            s.waiting_since = Instant::now();
        }
        before - self.subscribers.len()
    }

    /// Forwards one message of relayed MPEG-TS (an SRT input session,
    /// SWIRL-87) unchanged to every started caller; waiting callers start
    /// as the [`GateConfig`] says: at the next random access point on the
    /// video PID, prefixed with the latest PAT and PMT
    /// ([`TsGate::entry`]), or, without a usable one, with the message
    /// itself (plain passthrough, ingest-media's behaviour). With the
    /// video outage handling of the module docs (SWIRL-164): in `close`
    /// mode an outage closes the callers, and callers that attach during it
    /// wait until video is back.
    pub fn on_ts(&mut self, msg: &[u8]) {
        self.on_ts_at(msg, Instant::now());
    }

    /// [`Self::on_ts`] with the arrival time of `msg`.
    pub(crate) fn on_ts_at(&mut self, msg: &[u8], now: Instant) {
        let Source::Passthrough(p) = &mut self.source else {
            return;
        };
        p.stats.messages += 1;
        p.stats.bytes += msg.len() as u64;
        // Always: the PSI cache must be current when a caller comes.
        let scan = p.gate.scan(msg, now);
        if scan.rai.is_some() {
            p.rai_missing = false;
        }
        let hold = relay_outage(
            p,
            &mut self.outage,
            &mut self.subscribers,
            self.session,
            &scan,
            now,
        );
        if self.subscribers.is_empty() {
            return;
        }
        let full: [Arc<[u8]>; 1] = [Arc::from(msg)];
        let waiting = self.subscribers.iter().any(|s| !s.started);
        let entry: Vec<Arc<[u8]>>;
        let mut plain_reason = None;
        let mut gated = false;
        let mut bound = Duration::ZERO;
        // In an outage (`close`) nobody starts: not by the gate's fallbacks
        // either, so `rai_missing` stays as the stream set it.
        let join = if !waiting || hold {
            Join::Wait
        } else if !p.config.enabled {
            Join::Here(&full, None)
        } else if !scan.aligned {
            plain_reason = Some("the messages are not whole MPEG-TS packets");
            Join::Here(&full, None)
        } else if let Some(rai) = &scan.rai {
            entry = TsGate::entry(msg, rai)
                .chunks(MESSAGE_LEN)
                .map(Arc::from)
                .collect();
            gated = true;
            Join::Here(&entry, None)
        } else if p.gate.audio_only() {
            plain_reason = Some("the program has no video stream");
            Join::Here(&full, None)
        } else if p.rai_missing {
            plain_reason = Some("no random access indicator on the video PID");
            Join::Here(&full, None)
        } else {
            bound = p.gate.wait_bound(p.config.timeout);
            Join::WaitUpTo(bound)
        };
        let (joined, timed_out) = fan_out(
            &mut self.subscribers,
            &full,
            join,
            now,
            (self.session, &self.stats, &mut self.drop_log),
        );
        if gated {
            p.stats.gate_starts += joined;
            add(&self.stats.srt_in_gate_starts, joined);
        } else {
            p.stats.plain_starts += joined;
        }
        if timed_out > 0 {
            p.stats.plain_starts += timed_out;
            plain_reason = Some("no random access indicator on the video PID in time");
            // The stream may simply not set the flag: later callers start
            // at once until it shows up.
            p.rai_missing = p
                .gate
                .last_random_access()
                .is_none_or(|t| now.saturating_duration_since(t) >= bound);
        }
        if let Some(reason) = plain_reason.filter(|_| joined + timed_out > 0) {
            add(&self.stats.srt_in_gate_fallbacks, joined + timed_out);
            if !p.plain_logged {
                p.plain_logged = true;
                info!(
                    session = %self.session,
                    reason,
                    video_pid = ?p.gate.video_pid(),
                    "SRT input: caller starts without the keyframe gate (plain passthrough); \
                     logged once per session"
                );
            }
        }
    }
}
