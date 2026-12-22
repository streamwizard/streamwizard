use super::*;

impl Phone {
    pub(super) fn new(sc: &Scenario, cand: &Candidate) -> Self {
        let mut up = Uplink::new(
            SID,
            &secret(),
            CELL,
            LinkKind::Cellular,
            ReliabilityConfig::with_latency(LATENCY_US),
        )
        .expect("uplink");
        if sc.two_links {
            up.add_link(WIFI, LinkKind::Wifi).expect("second link");
        }
        // `SWIRL37_FAILOVER=1`: the SWIRL-201 failover instead of the
        // automatic split (the default since SWIRL-37), for comparisons.
        if std::env::var_os("SWIRL37_FAILOVER").is_some() {
            up.set_scheduler(Box::new(sender::Failover::default()));
        }
        up.set_stall_config(cand.stall);
        up.set_media_rate_kbps(MAX_KBPS);
        Self {
            up,
            bitrate: PhoneBitrate::new(BitrateLimits {
                start_kbps: MAX_KBPS,
                min_kbps: BitrateLimits::DEFAULT_MIN_KBPS,
                max_kbps: MAX_KBPS,
            }),
            enc: Encoder {
                kbps: MAX_KBPS,
                pending: VecDeque::new(),
                keyframe_wanted: false,
                rng: SplitMix(sc.seed ^ 0xADA9_71E0),
                video_i: 0,
                audio_i: 0,
                gop_phase: sc.gop_phase_frames,
            },
            connected: false,
            gate: false,
            keyframe_wanted: false,
            next_local_keyframe: 0,
            queued_frames: 0,
            queued_bytes: 0,
            paused_until: None,
            backlog: Vec::new(),
            ride: sc.variant == Variant::Ride && sc.profile == Profile::Stall,
            ride_bytes: 0,
            ride_done: false,
            last_tick: None,
            out: Vec::new(),
            drops: BTreeMap::new(),
            encoded: Vec::new(),
            started: BTreeMap::new(),
            local_keyframe_requests: 0,
            ingest_keyframe_requests: 0,
            stall_entered: Vec::new(),
            was_stalled: false,
            video_link_at_stall: None,
            last_video_link: None,
            clock: 0,
        }
    }

    pub(super) fn paused(&self) -> bool {
        self.paused_until.is_some()
    }

    pub(super) fn drop_frame(&mut self, kind: DropKind, t: FrameType) {
        if self.clock < WARMUP_US {
            return;
        }
        *self.drops.entry((kind, t as u8)).or_default() += 1;
    }

    pub(super) fn video_dropped(&mut self) {
        self.gate = true;
        self.keyframe_wanted = true;
    }

    /// The encoder's frames due at `t` (the encoder threads never block).
    pub(super) fn encode(&mut self, t: u64) -> Vec<EncFrame> {
        self.enc.apply(t);
        let mut out = Vec::new();
        while self.enc.next_audio_us() <= t {
            out.push(EncFrame {
                frame_type: FrameType::Audio,
                capture_us: self.enc.next_audio_us(),
                len: AUDIO_BYTES,
            });
            self.enc.audio_i += 1;
        }
        while self.enc.next_video_us() <= t {
            let cap = self.enc.next_video_us();
            let key = (self.enc.video_i + self.enc.gop_phase).is_multiple_of(GOP_FRAMES)
                || std::mem::take(&mut self.enc.keyframe_wanted);
            if key {
                out.push(EncFrame {
                    frame_type: FrameType::VideoConfig,
                    capture_us: cap,
                    len: 30,
                });
                out.push(EncFrame {
                    frame_type: FrameType::AudioConfig,
                    capture_us: cap,
                    len: 2,
                });
            }
            let len = self.enc.video_len(key);
            out.push(EncFrame {
                frame_type: if key {
                    FrameType::VideoKey
                } else {
                    FrameType::VideoDelta
                },
                capture_us: cap,
                len,
            });
            self.enc.video_i += 1;
        }
        out
    }

    /// `Sender::send_frame`, on the encoder's thread.
    pub(super) fn send_frame(&mut self, f: EncFrame, net: &mut Net, t: u64) {
        self.encoded.push(f);
        let video = f.frame_type.is_video();
        if f.frame_type == FrameType::VideoDelta && self.gate {
            self.drop_frame(DropKind::CallerGated, f.frame_type);
            return;
        }
        if !self.connected {
            self.drop_frame(DropKind::NotConnected, f.frame_type);
            if video {
                self.video_dropped();
            }
            return;
        }
        if self.queued_frames + 1 > MAX_QUEUE_FRAMES || self.queued_bytes + f.len > MAX_QUEUE_BYTES
        {
            self.drop_frame(DropKind::QueueFull, f.frame_type);
            if video {
                self.video_dropped();
            }
            return;
        }
        self.queued_frames += 1;
        self.queued_bytes += f.len;
        if f.frame_type == FrameType::VideoKey {
            self.gate = false;
        }
        if self.paused() {
            self.backlog.push(Backlog::Frame(f));
        } else {
            self.on_frame(f, t);
            self.tick(net, t);
        }
    }

    /// `Core::on_frame`: into the uplink (queued at `f.capture_us`: the
    /// encoder hands a frame over when it is captured).
    pub(super) fn on_frame(&mut self, f: EncFrame, _t: u64) {
        let data = vec![0x5A; f.len];
        self.up
            .queue_frame(0, f.frame_type, pt(f.capture_us), data, pt(f.capture_us))
            .expect("valid frame");
        self.take_dropped();
    }

    pub(super) fn take_dropped(&mut self) {
        while let Some(d) = self.up.poll_dropped() {
            self.queued_frames -= 1;
            self.queued_bytes -= d.len;
            let kind = match d.reason {
                DropReason::Stale => DropKind::Stale,
                DropReason::Gated => DropKind::Gated,
                DropReason::Stalled => DropKind::Stalled,
            };
            self.drop_frame(kind, d.frame_type);
            if d.needs_keyframe {
                self.video_dropped();
            }
        }
        if self.up.take_keyframe_wanted() {
            self.video_dropped();
        }
    }

    pub(super) fn bitrate_changed(&mut self, kbps: u32, t: u64) {
        self.up.set_media_rate_kbps(kbps);
        self.enc.target(t, kbps);
    }

    /// `Core::on_datagram`.
    pub(super) fn on_datagram(&mut self, link: u8, mut bytes: Vec<u8>, t: u64) {
        let now = pt(t);
        let Ok(kind) = self.up.on_datagram_on(Some(link), &mut bytes, now) else {
            return;
        };
        self.connected = true;
        match kind {
            Incoming::Ack => self.bitrate.on_ack(now),
            Incoming::Feedback {
                keyframe_request,
                target_bitrate_kbps,
            } => {
                if keyframe_request {
                    self.ingest_keyframe_requests += 1;
                    self.enc.keyframe_wanted = true;
                }
                if let Some(k) = self.bitrate.on_feedback(target_bitrate_kbps, now) {
                    self.bitrate_changed(k, t);
                }
            }
            _ => {}
        }
    }

    pub(super) fn on_report(&mut self, r: &[(u8, bool)], t: u64) {
        if trace() && r.iter().any(|x| x.1) {
            eprintln!(
                "{:.3} phone report {r:?} stalled={}",
                t as f64 / 1e6,
                self.up.stalled()
            );
        }
        for &(link, no_data) in r {
            self.up.on_ingest_report(link, no_data, pt(t));
        }
        self.take_dropped();
    }

    pub(super) fn on_event(&mut self, ev: Backlog, net: &mut Net, t: u64) {
        match ev {
            Backlog::Frame(f) => self.on_frame(f, t),
            Backlog::Datagram(l, b) => self.on_datagram(l, b, t),
            Backlog::Report(r) => self.on_report(&r, t),
        }
        self.tick(net, t);
    }

    /// A datagram or report arrives (the receive thread queues it).
    pub(super) fn deliver(&mut self, ev: Backlog, net: &mut Net, t: u64) {
        if self.paused() {
            self.backlog.push(ev);
        } else {
            self.on_event(ev, net, t);
        }
    }

    pub(super) fn send(&mut self, o: Outgoing, net: &mut Net, t: u64) {
        let len = o.bytes.len();
        if self.ride
            && !self.ride_done
            && o.link_id == CELL
            && (STALL_AT_US..STALL_AT_US + STALL_ZERO_US + trickle_us()).contains(&t)
        {
            self.ride_bytes += len as u64;
            if self.ride_bytes >= RIDE_ACCEPT_BYTES {
                // The send buffer is full: `send_to` blocks the sender
                // thread (this datagram goes when it returns).
                self.ride_done = true;
                self.paused_until = Some(t + RIDE_PAUSE_US);
            }
        }
        net.send_up(o.link_id, t, o.bytes);
    }

    /// `Core::tick` (and `pump`), on the sender thread.
    pub(super) fn tick(&mut self, net: &mut Net, t: u64) {
        if self.paused() {
            return;
        }
        self.last_tick = Some(t);
        let now = pt(t);
        let mut out = std::mem::take(&mut self.out);
        self.up.poll(now, &mut out).expect("seal");
        for o in out.drain(..) {
            self.send(o, net, t);
        }
        self.out = out;
        self.take_dropped();
        while !self.paused() {
            let next = self.up.poll_send(now).expect("seal");
            self.take_dropped();
            let Some(o) = next else { break };
            if let Some(len) = o.frame_started {
                self.queued_frames -= 1;
                self.queued_bytes -= len;
            }
            if let Some(m) = o.frame.filter(|m| m.first && !o.duplicate) {
                self.started
                    .insert(m.frame_seq, (m.frame_type, m.capture_ts - PHONE_CLOCK));
            }
            let video = o.frame.is_some_and(|m| {
                m.first && matches!(m.frame_type, FrameType::VideoKey | FrameType::VideoDelta)
            });
            if video && !o.duplicate {
                if trace() && self.last_video_link != Some(o.link_id) {
                    eprintln!("{:.3} phone video on link {}", t as f64 / 1e6, o.link_id);
                }
                self.last_video_link = Some(o.link_id);
                if t >= STALL_AT_US && self.video_link_at_stall.is_none() {
                    self.video_link_at_stall = Some(o.link_id);
                }
            }
            if !o.retransmit {
                self.bitrate.on_data_sent(now);
            }
            self.send(o, net, t);
        }
        if self.paused() {
            return;
        }
        if let Some(k) = self.bitrate.poll(now) {
            self.bitrate_changed(k, t);
        }
        // `Core::tick`: the link limits' cap (SWIRL-37).
        let cap = self
            .up
            .rate_cap_permille(now)
            .map(|p| (u64::from(MAX_KBPS) * u64::from(p) / 1000) as u32);
        if let Some(k) = self.bitrate.set_cap(cap) {
            self.bitrate_changed(k, t);
        }
        if self.connected && t >= self.next_local_keyframe && self.keyframe_wanted {
            self.keyframe_wanted = false;
            self.next_local_keyframe = t + LOCAL_KEYFRAME_US;
            self.local_keyframe_requests += 1;
            self.enc.keyframe_wanted = true;
        }
        let s = self.up.stalled();
        if s && !self.was_stalled {
            self.stall_entered.push(t);
            if trace() {
                eprintln!(
                    "{:.3} phone stall: alive cell={} wifi={} unacked={} video_link={:?}",
                    t as f64 / 1e6,
                    self.up.link_alive(CELL, now),
                    self.up.link_alive(WIFI, now),
                    self.up.unacked(),
                    self.video_link_at_stall,
                );
            }
        }
        if trace() && !s && self.was_stalled {
            eprintln!("{:.3} phone stall ends", t as f64 / 1e6);
        }
        self.was_stalled = s;
    }

    /// `Core::wait`: the next wake-up on the sim clock.
    pub(super) fn next_wake(&self, t: u64) -> u64 {
        if let Some(p) = self.paused_until {
            return p;
        }
        let mut next = u64::MAX;
        let mut take = |x: Option<u64>| {
            if let Some(x) = x {
                next = next.min(x.saturating_sub(PHONE_CLOCK));
            }
        };
        take(self.up.next_timeout());
        take(self.bitrate.next_timeout());
        take(self.up.next_link_change_us(pt(t)));
        if self.keyframe_wanted && self.connected {
            next = next.min(self.next_local_keyframe);
        }
        let paced = self
            .up
            .next_send_us()
            .map(|x| x.saturating_sub(PHONE_CLOCK));
        if next > t {
            next
        } else if paced.is_some_and(|p| p <= t) && self.last_tick != Some(t) {
            t
        } else {
            t + 1_000
        }
    }

    /// The sender thread wakes from a blocked `send_to`.
    pub(super) fn resume(&mut self, net: &mut Net, t: u64) {
        self.paused_until = None;
        self.tick(net, t);
        for ev in std::mem::take(&mut self.backlog) {
            if self.paused() {
                self.backlog.push(ev);
            } else {
                self.on_event(ev, net, t);
            }
        }
    }
}
