use super::*;

impl Sender {
    /// Derives the keys, binds the socket and starts the threads. The
    /// secret in `config` is zeroized before this returns.
    pub fn start(
        mut config: SenderConfig,
        callbacks: Box<dyn Callbacks>,
    ) -> Result<Self, StartError> {
        let mut uplink = Uplink::new(
            config.session_id,
            &config.secret,
            config.link_id,
            config.link_kind,
            config.reliability,
        )?;
        drop(std::mem::replace(
            &mut config.secret,
            Zeroizing::new([0; SESSION_SECRET_LEN]),
        ));
        uplink.set_first_seq(config.first_seq);
        uplink.set_pacing(config.pacing);
        uplink.set_stall_config(config.stall);
        uplink.set_media_rate_kbps(config.start_bitrate_kbps);
        let us = |d: Duration| d.as_micros() as u64;
        uplink.set_link_timeouts(
            us(config.link_timeout).max(1_000),
            us(config.idle_timeout).max(1_000),
        );
        uplink.set_power(config.power);
        for l in &config.links {
            uplink
                .add_link(l.link_id, l.kind)
                .map_err(|_| StartError::Links)?;
        }

        let shared = Arc::new(Shared::default());
        let (tx, rx) = mpsc::channel();
        let first = LinkConfig {
            link_id: config.link_id,
            kind: config.link_kind,
            remote: Some(config.remote),
            bind: config.bind,
            socket_setup: config.socket_setup.clone(),
        };
        let mut links = Vec::with_capacity(1 + config.links.len());
        for l in std::iter::once(&first).chain(&config.links) {
            let link = DLink::open(l, config.remote, &tx, &shared).map_err(|e| match e {
                AddLinkError::Spawn(e) => StartError::Spawn(e),
                AddLinkError::Socket(e) => StartError::Bind(e),
                _ => StartError::Links,
            })?;
            links.push(link);
        }
        *lock(&shared.link_ids) = links.iter().map(|l| l.id).collect();

        let now = (config.clock)();
        let (tracer, trace_writer, trace_error) = match &config.frame_trace {
            None => (None, None, None),
            Some(tc) => {
                let header = frame_trace::Header {
                    session_id: config.session_id,
                    t_us: now,
                    feed_id: config.feed_id,
                    latency_us: config.reliability.latency_us,
                };
                match frame_trace::start(tc, &header) {
                    Ok((t, w)) => (Some(t), Some(w), None),
                    Err(e) => (None, None, Some(e.to_string())),
                }
            }
        };
        let trace_path = trace_writer.as_ref().map(|w| w.path.clone());
        let core = Core {
            uplink,
            links,
            retired_rx: Vec::new(),
            link_buf: Vec::new(),
            feed_id: config.feed_id,
            callbacks,
            filter: config.filter.take(),
            recv_filter: config.recv_filter.take(),
            full: config.full.take(),
            shared: shared.clone(),
            tx: tx.clone(),
            clock: config.clock,
            state: State::Connecting,
            fail_reason: FailReason::None,
            out: Vec::new(),
            started_us: now,
            last_rx_us: now,
            next_stats_us: now + us(config.stats_interval),
            next_local_keyframe_us: 0,
            hello_interval_us: us(config.hello_interval).max(1_000),
            reconnect_hello_us: us(config.reconnect_hello_interval).max(1_000),
            idle_timeout_us: us(config.idle_timeout).max(1_000),
            stats_interval_us: us(config.stats_interval).max(10_000),
            handshake_deadline_us: config.handshake_timeout.map(|d| now + us(d)),
            pacing_rate_kbps: 0,
            encoder_overhead: 0,
            bitrate: BitrateControl::new(BitrateLimits {
                start_kbps: config.start_bitrate_kbps,
                min_kbps: config.min_bitrate_kbps,
                max_kbps: config.max_bitrate_kbps,
            }),
            send_rate: RateMeter::new(),
            c: CoreStats::default(),
            tracer: tracer.clone(),
            frame_filtered: 0,
            frame_failed: 0,
            frame_links: TraceLinks::default(),
            frag_ok: false,
            frag_failed: false,
            ends_sent: 0,
            resets_left: 0,
            next_reset_us: 0,
            reset_seen_ms: 0,
            privacy: Default::default(),
            net: None,
        };
        let thread = thread::Builder::new()
            .name("swl-sender".into())
            .spawn(move || core.run(rx))
            .map_err(StartError::Spawn)?;
        Ok(Self {
            shared,
            tx,
            remote: config.remote,
            thread: Mutex::new(Some(thread)),
            max_queue_frames: config.max_queue_frames.max(1),
            max_queue_bytes: config.max_queue_bytes.max(MAX_FRAME_SIZE),
            clock: config.clock,
            tracer,
            trace_writer: Mutex::new(trace_writer),
            trace_path,
            trace_error,
        })
    }

    /// The frame trace file, when [`SenderConfig::frame_trace`] is set and
    /// the file was created.
    pub fn frame_trace_path(&self) -> Option<&Path> {
        self.trace_path.as_deref()
    }

    /// Why the frame trace is off although [`SenderConfig::frame_trace`] is
    /// set (the file could not be created).
    pub fn frame_trace_error(&self) -> Option<&str> {
        self.trace_error.as_deref()
    }

    /// A frame `send_frame` did not queue, for the frame trace.
    pub(super) fn trace_drop(
        &self,
        frame_type: FrameType,
        capture_ts: u64,
        len: usize,
        why: Dropped,
    ) {
        if let Some(t) = &self.tracer {
            t.record(Rec {
                t_us: (self.clock)(),
                frame_type,
                capture_ts,
                size: trace_size(len),
                ev: Ev::Drop(why),
            });
        }
    }

    /// Queues one encoded frame (§4.4 payload rules) with its capture time
    /// on the sender's clock. Copies `data` once; never blocks. Frames of
    /// one feed must come in capture order (§4.5).
    pub fn send_frame(
        &self,
        frame_type: FrameType,
        capture_ts_us: u64,
        data: &[u8],
    ) -> Result<Outcome, SendError> {
        let s = &*self.shared;
        let r = Ordering::Relaxed;
        let len = data.len();
        if frame_type.is_video() {
            s.frames_in_video.fetch_add(1, r);
        } else {
            s.frames_in_audio.fetch_add(1, r);
        }
        let dropped = |why| self.trace_drop(frame_type, capture_ts_us, len, why);
        if data.is_empty() {
            s.rejected.fetch_add(1, r);
            dropped(Dropped::Invalid);
            return Err(SendError::Empty);
        }
        if data.len() > MAX_FRAME_SIZE {
            s.rejected.fetch_add(1, r);
            dropped(Dropped::Invalid);
            return Err(SendError::TooLarge(data.len()));
        }
        if s.stop.load(r) || s.finished.load(r) {
            dropped(Dropped::Stopped);
            return Ok(Outcome::DroppedStopped);
        }
        let video = frame_type.is_video();
        if frame_type == FrameType::VideoDelta && s.video_gate.load(r) {
            s.dropped_gated.fetch_add(1, r);
            s.startup_drop();
            dropped(Dropped::Gated);
            return Ok(Outcome::DroppedGated);
        }
        if !s.connected_once.load(Ordering::Acquire) {
            s.dropped_not_connected.fetch_add(1, r);
            s.startup_drop();
            if video {
                s.video_dropped();
            }
            dropped(Dropped::NotConnected);
            return Ok(Outcome::DroppedNotConnected);
        }
        // Two producers may both pass a limit by one frame; that is fine.
        let frames = s.queued_frames.fetch_add(1, r) + 1;
        let bytes = s.queued_bytes.fetch_add(data.len(), r) + data.len();
        if frames > self.max_queue_frames || bytes > self.max_queue_bytes {
            s.queued_frames.fetch_sub(1, r);
            s.queued_bytes.fetch_sub(data.len(), r);
            s.dropped_queue_full.fetch_add(1, r);
            s.startup_drop();
            if video {
                s.video_dropped();
            }
            dropped(Dropped::QueueFull);
            return Ok(Outcome::DroppedQueueFull);
        }
        let queued_us = (self.clock)();
        let frame = QueuedFrame {
            frame_type,
            capture_ts: capture_ts_us,
            data: data.to_vec(),
            queued_us,
        };
        // Before the frame goes to the sender thread, so `queued` comes
        // before its `start` in the trace.
        if let Some(t) = &self.tracer {
            t.record(Rec {
                t_us: queued_us,
                frame_type,
                capture_ts: capture_ts_us,
                size: trace_size(len),
                ev: Ev::Queued {
                    depth: u32::try_from(frames).unwrap_or(u32::MAX),
                    queued_bytes: bytes as u64,
                },
            });
        }
        if self.tx.send(Event::Frame(frame)).is_err() {
            s.queued_frames.fetch_sub(1, r);
            s.queued_bytes.fetch_sub(data.len(), r);
            dropped(Dropped::Stopped);
            return Ok(Outcome::DroppedStopped);
        }
        s.frames_accepted.fetch_add(1, r);
        if frame_type == FrameType::VideoKey {
            s.video_gate.store(false, r);
            s.video_started.store(true, r);
        }
        Ok(Outcome::Queued)
    }

    /// Moves every link to a new socket (new local port) and announces
    /// each from there, e.g. after a network change. Asynchronous: a link
    /// that can't get a new socket yet keeps the old one and is tried again.
    pub fn rebind(&self) {
        let _ = self.tx.send(Event::Rebind(None));
    }

    /// [`Self::rebind`] for one link.
    pub fn rebind_link(&self, link_id: u8) {
        let _ = self.tx.send(Event::Rebind(Some(link_id)));
    }

    /// Adds a link to the running session: binds its socket (running its
    /// [`SocketSetup`] here, on the caller's thread), starts its receive
    /// thread and hands it to the sender thread, which announces it.
    /// Returns its link id.
    pub fn add_link(&self, link: LinkConfig) -> Result<u8, AddLinkError> {
        if !self.is_running() || self.shared.stop.load(Ordering::Relaxed) {
            return Err(AddLinkError::Stopped);
        }
        let mut ids = lock(&self.shared.link_ids);
        if ids.contains(&link.link_id) {
            return Err(AddLinkError::Exists(link.link_id));
        }
        if ids.len() >= MAX_LINKS {
            return Err(AddLinkError::TooMany);
        }
        let l = DLink::open(&link, self.remote, &self.tx, &self.shared)?;
        ids.push(link.link_id);
        if self.tx.send(Event::AddLink(Box::new(l))).is_err() {
            ids.retain(|&i| i != link.link_id);
            return Err(AddLinkError::Stopped);
        }
        Ok(link.link_id)
    }

    /// Removes a link (its socket closes once its receive thread ends).
    /// The last link cannot be removed: `false`.
    pub fn remove_link(&self, link_id: u8) -> bool {
        let mut ids = lock(&self.shared.link_ids);
        if ids.len() < 2 || !ids.contains(&link_id) {
            return false;
        }
        ids.retain(|&i| i != link_id);
        let _ = self.tx.send(Event::RemoveLink(link_id));
        true
    }

    /// The ids of the session's links.
    pub fn link_ids(&self) -> Vec<u8> {
        lock(&self.shared.link_ids).clone()
    }

    /// Per-link numbers, refreshed by the sender thread (see
    /// [`LinkStats`]).
    pub fn link_stats(&self) -> Vec<LinkStats> {
        lock(&self.shared.published_links).clone()
    }

    /// The top wire speed for `DATA` (new and retransmits) in kbit/s, from
    /// any thread. 0 (the default) = automatic: drain what waits within
    /// 8 ms, at most 4 datagrams per ms (§4.5 "Pacing"). Non-zero: the pacer
    /// never sends faster than this, counting every datagram as a full
    /// 1200 B; the caller includes its headroom. The bitrate controller does
    /// not call it: it leaves the pacer automatic, so each frame still
    /// leaves well above the video target and the ingest's dispersion growth
    /// hint keeps working (§4.7, `Core::bitrate_changed`). A rate set here
    /// must stay well above the video target for the same reason.
    pub fn set_pacing_rate(&self, kbps: u32) {
        self.shared.pacing_rate_kbps.store(kbps, Ordering::Relaxed);
        let _ = self.tx.send(Event::Wake);
    }

    /// Manual link shares (SWIRL-212), from any thread: `(link_id, share)`
    /// pairs with shares 0..=100 (above counts as 100; only the ratio
    /// counts) split the video originals per packet by the shares of the
    /// alive links ([`crate::links::Shares`]); a link id without a share,
    /// or share 0, gets no video, and with no alive link with a share the
    /// failover rule holds. Shares go by link id, so a link added later
    /// gets the share of its id. Empty: back to the default automatic
    /// split ([`crate::links::Auto`], SWIRL-37) with the limits of
    /// [`Self::set_link_limits`]. Queued for the sender thread like
    /// [`Self::add_link`]: it applies to the packets it sends after it
    /// takes the command (within a millisecond or so); never blocks.
    /// `false` when the sender has stopped.
    pub fn set_link_shares(&self, shares: &[(u8, u8)]) -> bool {
        if !self.is_running() || self.shared.stop.load(Ordering::Relaxed) {
            return false;
        }
        self.tx.send(Event::LinkShares(shares.to_vec())).is_ok()
    }

    /// Per-link limits (SWIRL-37), from any thread: `(link_id, max %)`
    /// pairs, 0..=100 (above counts as 100): the most a link may carry of
    /// the video bytes (over about 1 s) under the automatic split
    /// ([`crate::links::Auto`]); 100 or an id not listed: no limit; 0: no
    /// video (standby). `when_alone` decides what happens when the alive
    /// links' limits add up to less than 100 % ([`WhenAlone`]; with
    /// `KeepLimit` the bitrate is capped to that share of
    /// [`SenderConfig::max_bitrate_kbps`], never below the floor, and the
    /// ingest's target comes back when the cap is lifted). Limits go by
    /// link id, also for links added later; they are kept while manual
    /// shares are on and apply again when those are cleared. Queued for
    /// the sender thread like [`Self::set_link_shares`]; never blocks.
    /// `false` when the sender has stopped.
    pub fn set_link_limits(&self, limits: &[(u8, u8)], when_alone: WhenAlone) -> bool {
        if !self.is_running() || self.shared.stop.load(Ordering::Relaxed) {
            return false;
        }
        self.tx
            .send(Event::LinkLimits(limits.to_vec(), when_alone))
            .is_ok()
    }

    /// Tells the ingest the stream ended (SWIRL-137): 3 copies of the
    /// session-end message on every link, 20 ms apart, sent by the sender
    /// thread; never blocks. The threads keep running; call
    /// [`Self::stop`] next. Idempotent, and `stop` after `end` does not
    /// send them again (`stop` alone sends them too). `false` when the
    /// sender has stopped.
    pub fn end(&self) -> bool {
        if !self.is_running() || self.shared.stop.load(Ordering::Relaxed) {
            return false;
        }
        self.tx.send(Event::End).is_ok()
    }

    /// Asks the ingest to set the start delay again (auto-grow, SWIRL-391):
    /// 3 copies of `CMD_LATENCY_RESET` on every link, 20 ms apart, sent by
    /// the sender thread, each with the ingest delay the sender last got
    /// (`Stats::ingest_latency_ms`); nothing when it never got one. Never
    /// blocks. `false` when the sender has stopped.
    pub fn reset_latency(&self) -> bool {
        if !self.is_running() || self.shared.stop.load(Ordering::Relaxed) {
            return false;
        }
        self.tx.send(Event::LatencyReset).is_ok()
    }

    /// The privacy button (SWIRL-441), a backup for the app's own OBS
    /// switch: `CMD_PRIVACY` with the privacy scene's OBS uuid (`None` =
    /// off) and the next change number. 3 copies on every link 20 ms apart,
    /// then one round a second until 30 s after it could first go out (a
    /// call while connecting waits for the connection); a newer call
    /// replaces it. After an outage (back to connected from disconnected)
    /// the newest "on" goes out again with a new change number and a new
    /// 30 s. An "off" before any "on" sends nothing. Never blocks.
    /// `false` when the sender has stopped.
    pub fn set_privacy(&self, scene: Option<[u8; 16]>) -> bool {
        if !self.is_running() || self.shared.stop.load(Ordering::Relaxed) {
            return false;
        }
        self.tx.send(Event::Privacy(scene)).is_ok()
    }

    /// Debug (SWIRL-493): simulates a bad connection below the pacer and the
    /// bitrate control ([`NetTest`]); `None` is back to normal, which sends
    /// what is still queued at once. A session end turns it off. Never
    /// blocks. `false` when the sender has stopped.
    pub fn set_net_test(&self, test: Option<NetTest>) -> bool {
        if !self.is_running() || self.shared.stop.load(Ordering::Relaxed) {
            return false;
        }
        self.tx.send(Event::NetTest(test)).is_ok()
    }

    /// No session-end message from here on, also not from [`Self::stop`]
    /// or drop: for a session switch, where the next session takes the
    /// output over from this one (the ingest's hand-over) and this one
    /// idles out (SWIRL-137). Call it before `stop`; idempotent.
    pub fn skip_end(&self) {
        self.shared.skip_end.store(true, Ordering::Relaxed);
    }

    pub fn stats(&self) -> Stats {
        self.shared.snapshot()
    }

    /// The sender thread is still running.
    pub fn is_running(&self) -> bool {
        !self.shared.finished.load(Ordering::Acquire)
    }

    /// Stops the threads and waits for them (at most about 100 ms), then
    /// returns the final stats. Frames still queued are dropped. Idempotent.
    /// Called from a callback (on the sender thread), it only signals the
    /// stop; the thread ends after the callback returns.
    pub fn stop(&self) -> Stats {
        self.shared.stop.store(true, Ordering::Relaxed);
        let _ = self.tx.send(Event::Stop);
        let handle = self
            .thread
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(h) = handle
            && h.thread().id() != thread::current().id()
        {
            let _ = h.join();
            // The sender thread sent the trace's end message on its way
            // out: the writer finishes the file now.
            let writer = self
                .trace_writer
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take();
            if let Some(w) = writer {
                w.join();
            }
        }
        self.stats()
    }
}

impl Drop for Sender {
    fn drop(&mut self) {
        self.stop();
    }
}
