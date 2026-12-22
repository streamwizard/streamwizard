use super::*;

impl Ingest {
    pub(super) fn new(cand: &Candidate, count_until: u64) -> Self {
        let keys = SessionKeys::derive(&secret(), SID, Role::Server);
        let mut rx = Receiver::new(ReliabilityConfig {
            latency_us: LATENCY_US,
            ..ReliabilityConfig::default()
        })
        .expect("receiver");
        rx.set_external_probing();
        Self {
            opener: keys.opener,
            sealer: keys.sealer,
            rx,
            bc: BitrateControl::new(BitrateSettings::default().session_config(MAX_KBPS), 0),
            links: BTreeMap::new(),
            reply_link: None,
            pending: Vec::new(),
            continuity: BTreeMap::new(),
            keyframe_pending: BTreeSet::new(),
            kf: KeyframePolicy::new(PolicyConfig {
                min_interval: Duration::from_micros(INGEST_KEYFRAME_US),
                ..PolicyConfig::default()
            }),
            epoch: Instant::now(),
            report_after_us: cand.report_after_us,
            released: Vec::new(),
            lost: Vec::new(),
            late: Vec::new(),
            targets: Vec::new(),
            cuts: Vec::new(),
            keyframe_requests: 0,
            next_grid: 0,
            count_until,
        }
    }

    pub(super) fn note_link(&mut self, link_id: u8, now: u64) {
        match self.links.get_mut(&link_id) {
            None => {
                let c = *self.rx.config();
                self.links.insert(
                    link_id,
                    ILink {
                        last_auth: now,
                        alive: true,
                        prober: Prober::new(c.probe_interval_us, c.max_outstanding_probes),
                        rtt: RttEstimator::new(c.initial_rtt_us),
                        recv: WindowSum::new(LINK_RATE_WINDOW_US),
                        last_data: None,
                    },
                );
                if self.reply_link.is_none() {
                    self.reply_link = Some(link_id);
                }
            }
            Some(l) => {
                l.last_auth = now;
                l.alive = true;
            }
        }
    }

    pub(super) fn on_datagram(&mut self, link: u8, mut bytes: Vec<u8>, now: u64) {
        let size = bytes.len();
        let Ok(packet) = self.opener.open(&mut bytes) else {
            return;
        };
        let (link_id, counter) = (packet.link_id, packet.tx_counter);
        debug_assert_eq!(link_id, link);
        self.note_link(link_id, now);
        match &packet.body {
            Body::LinkHello(h) => self.rx.on_link_hello(h, now),
            Body::Data(m) => {
                let h = &m.header;
                let before = self.rx.stats().gaps;
                self.rx.on_data(m, counter, now);
                let after = self.rx.stats().gaps;
                let duplicate = after.duplicates > before.duplicates || after.old > before.old;
                let skip = duplicate && self.links.len() > 1;
                if let Some(l) = self.links.get_mut(&link_id) {
                    l.recv.push(now, size as u64);
                    l.last_data = Some(now);
                }
                let p = DataPacket {
                    arrival_us: now,
                    tx_counter: counter,
                    seq: h.seq,
                    capture_ts: h.capture_ts,
                    frame_seq: h.frame_seq,
                    frame_type: h.frame_type,
                    frag_index: h.frag_index,
                    frag_count: h.frag_count,
                    wire_len: size,
                };
                self.bc.on_data_link(&p, link_id, skip);
            }
            Body::Probe(p) => self.on_probe(link_id, p, now),
            _ => {}
        }
    }

    pub(super) fn on_probe(&mut self, link_id: u8, p: &Probe, now: u64) {
        if !p.is_reply {
            if let Some(reply) = probe_reply(p, now) {
                self.pending.push((link_id, Body::Probe(reply)));
            }
            return;
        }
        let owner = (p.probe_id >> 24) as u8;
        let local = Probe {
            probe_id: p.probe_id.wrapping_sub(u32::from(owner) << 24),
            ..*p
        };
        let Some(link) = self.links.get_mut(&owner) else {
            return;
        };
        let Some(sample) = link.prober.on_reply_sample(&local, now) else {
            return;
        };
        link.rtt.on_sample(sample.rtt_us());
        if self.reply_link == Some(owner) {
            let rtt = link.rtt;
            self.rx.set_rtt(rtt);
            self.rx.on_clock_sample(&sample);
        }
    }

    pub(super) fn update_links(&mut self, now: u64) {
        if self.links.len() < 2 {
            return;
        }
        let fresh: Vec<u8> = self
            .links
            .iter()
            .filter(|(_, l)| now.saturating_sub(l.last_auth) < LINK_DEAD_AFTER_US / 2)
            .map(|(&id, _)| id)
            .collect();
        for (&id, l) in self.links.iter_mut() {
            if l.alive
                && now.saturating_sub(l.last_auth) >= LINK_DEAD_AFTER_US
                && fresh.iter().any(|&f| f != id)
            {
                l.alive = false;
            }
        }
        let best = self
            .links
            .iter()
            .filter(|(_, l)| l.alive)
            .min_by_key(|(_, l)| (l.rtt.samples() == 0, l.rtt.srtt_us(), Reverse(l.last_auth)))
            .map(|(&id, _)| id);
        let Some(best) = best else { return };
        let current = self
            .reply_link
            .and_then(|c| self.links.get(&c).map(|l| (c, l)))
            .filter(|(_, l)| l.alive);
        match current {
            Some((c, _)) if c == best => return,
            Some((_, cur)) => {
                let b = &self.links[&best];
                let faster = b.rtt.samples() > 0
                    && (cur.rtt.samples() == 0
                        || b.rtt.srtt_us() + (b.rtt.srtt_us() / 4).max(5_000) < cur.rtt.srtt_us());
                if !faster {
                    return;
                }
            }
            None => {}
        }
        self.reply_link = Some(best);
        let b = &self.links[&best];
        if b.rtt.samples() > 0 {
            self.rx.set_rtt(b.rtt);
        }
    }

    pub(super) fn backup_link(&self) -> Option<u8> {
        self.links
            .iter()
            .filter(|(id, l)| l.alive && Some(**id) != self.reply_link)
            .min_by_key(|(_, l)| (l.rtt.samples() == 0, l.rtt.srtt_us()))
            .map(|(&id, _)| id)
    }

    pub(super) fn on_event(&mut self, ev: ReceiverEvent, now: u64) {
        match ev {
            ReceiverEvent::Frame(frame) => {
                if matches!(
                    frame.frame_type,
                    FrameType::VideoKey | FrameType::VideoDelta
                ) {
                    self.judge_video(&frame);
                    if frame.feed_id == 0 {
                        let key = frame.frame_type == FrameType::VideoKey;
                        self.kf.video_frame(self.at(now), key);
                    }
                }
                let lag = self
                    .rx
                    .release_at(frame.capture_ts)
                    .map_or(0, |r| now.saturating_sub(r));
                self.released.push(Released {
                    frame_type: frame.frame_type,
                    capture_us: frame.capture_ts - PHONE_CLOCK,
                    lag_us: lag,
                });
            }
            ReceiverEvent::Lost {
                feed_id,
                first_frame_seq,
                count,
                frame_type,
            } => {
                if trace() {
                    eprintln!(
                        "{:.3} lost {first_frame_seq}+{count} {frame_type:?}",
                        now as f64 / 1e6
                    );
                }
                if (WARMUP_US..=self.count_until).contains(&now) {
                    self.lost.push((first_frame_seq, count, frame_type));
                }
                let c = self.continuity.entry(feed_id).or_default();
                match frame_type {
                    None => c.unknown_loss(),
                    Some(t) if t.is_video() => {
                        c.video_loss();
                        if t != FrameType::VideoConfig {
                            self.video_gap(feed_id);
                        }
                    }
                    Some(_) => {}
                }
            }
            ReceiverEvent::Late {
                feed_id,
                frame_seq,
                frame_type,
            } => {
                if (WARMUP_US..=self.count_until).contains(&now) {
                    self.late.push((frame_seq, frame_type));
                }
                if frame_type.is_video() {
                    self.continuity.entry(feed_id).or_default().video_loss();
                }
                if matches!(frame_type, FrameType::VideoKey | FrameType::VideoDelta) {
                    self.video_gap(feed_id);
                }
            }
            ReceiverEvent::KeyframeNeeded { feed_id } => {
                self.keyframe_pending.insert(feed_id);
            }
        }
    }

    /// `Live::video_gap`, the keyframe policy's part.
    pub(super) fn video_gap(&mut self, feed_id: u8) {
        if feed_id == 0 {
            self.kf.video_loss();
        }
    }

    /// The session clock (µs) as an `Instant` for the keyframe policy.
    pub(super) fn at(&self, us: u64) -> Instant {
        self.epoch + Duration::from_micros(us)
    }

    pub(super) fn keyframe_lag(&self) -> Lag {
        Lag {
            budget: Duration::from_micros(LATENCY_US),
            rtt: Duration::from_micros(self.rx.rtt().srtt_us()),
        }
    }

    pub(super) fn keyframe_main_only(&self) -> bool {
        self.keyframe_pending
            .iter()
            .all(|&f| f == 0 || self.undecided(f))
    }

    pub(super) fn judge_video(&mut self, frame: &protocol::Frame) {
        let feed_id = frame.feed_id;
        let c = self.continuity.entry(feed_id).or_default();
        let key = frame.frame_type == FrameType::VideoKey;
        match c.on_video(frame.capture_ts, key) {
            VideoVerdict::NotVideo if !c.needs_keyframe() => {
                self.rx.clear_keyframe_needed(feed_id);
                self.keyframe_pending.remove(&feed_id);
            }
            VideoVerdict::Video => self.video_gap(feed_id),
            _ => {}
        }
    }

    pub(super) fn undecided(&self, feed_id: u8) -> bool {
        self.continuity
            .get(&feed_id)
            .is_some_and(VideoContinuity::pending)
    }

    pub(super) fn keyframe_wanted(&self) -> bool {
        self.keyframe_pending.iter().any(|f| !self.undecided(*f))
    }

    pub(super) fn keyframe_request(&mut self, now: u64) -> bool {
        let rx = &self.rx;
        self.keyframe_pending.retain(|&f| rx.keyframe_needed(f));
        let (wanted, main_only, lag) = (
            self.keyframe_wanted(),
            self.keyframe_main_only(),
            self.keyframe_lag(),
        );
        if !self.kf.poll(self.at(now), wanted, main_only, lag) {
            return false;
        }
        let ready: Vec<u8> = self
            .keyframe_pending
            .iter()
            .copied()
            .filter(|&f| !self.undecided(f))
            .collect();
        for f in ready {
            self.keyframe_pending.remove(&f);
            self.rx.clear_keyframe_needed(f);
        }
        self.keyframe_requests += 1;
        true
    }

    pub(super) fn feedback(&mut self, now: u64, target: u32, keyframe_request: bool) -> Feedback {
        let (recv_rate_kbps, loss_permyriad) = self.bc.link_stats(now);
        let rtt_us = |r: &RttEstimator| r.srtt_us().min(u64::from(u32::MAX)) as u32;
        let links = if self.links.len() <= 1 {
            self.reply_link
                .map(|link_id| WireLinkStats {
                    link_id,
                    rtt_us: rtt_us(self.rx.rtt()),
                    loss_permyriad,
                    recv_rate_kbps,
                })
                .into_iter()
                .collect()
        } else {
            self.links
                .iter_mut()
                .filter(|(_, l)| l.alive)
                .take(MAX_FEEDBACK_LINKS)
                .map(|(&link_id, l)| WireLinkStats {
                    link_id,
                    rtt_us: rtt_us(&l.rtt),
                    loss_permyriad,
                    recv_rate_kbps: (l.recv.per_s(now) * 8.0 / 1000.0) as u32,
                })
                .collect()
        };
        Feedback {
            target_bitrate_kbps: target,
            keyframe_request,
            links,
            fec_parity_pct: None,
            latency_ms: None,
        }
    }

    pub(super) fn seal_send(&self, link: u8, body: Body<'_>, net: &mut Net, now: u64) {
        let packet = Packet {
            link_id: link,
            session_id: SID,
            tx_counter: 0,
            body,
        };
        let mut buf = [0u8; MAX_DATAGRAM];
        let n = self.sealer.seal(&packet, &mut buf).expect("seal").len;
        net.send_down(link, now, buf[..n].to_vec());
    }

    /// `Live::step`.
    pub(super) fn step(&mut self, net: &mut Net, now: u64) {
        if self.reply_link.is_none() {
            return;
        }
        self.update_links(now);
        self.rx.poll(now);
        let mut bodies: Vec<(Route, Body<'static>)> = self
            .pending
            .drain(..)
            .map(|(l, b)| (Route::Link(l), b))
            .collect();
        while let Some(b) = self.rx.poll_transmit() {
            let route = if matches!(b, Body::Nack(_)) {
                Route::ReplyAndBackup
            } else {
                Route::Reply
            };
            bodies.push((route, b));
        }
        for (&id, l) in self.links.iter_mut() {
            if let Some(mut p) = l.prober.poll(now) {
                p.probe_id = probe_wire_id(id, p.probe_id);
                bodies.push((Route::Link(id), Body::Probe(p)));
            }
        }
        while let Some(ev) = self.rx.poll_event() {
            self.on_event(ev, now);
        }
        let keyframe = self.keyframe_request(now);
        let step = bitrate_trace::step(&mut self.bc, now, None);
        self.cuts.extend(step.cut);
        let cut_applied = step.cut.is_some() && self.bc.fixed_target().is_none();
        let mut report = None;
        if keyframe || step.due.is_some() {
            let target = step.due.unwrap_or_else(|| self.bc.current_target());
            if target > 0 {
                if trace() && self.targets.last().is_none_or(|l| l.1 != target) {
                    eprintln!("{:.3} target {target}", now as f64 / 1e6);
                }
                self.targets.push((now, target));
            }
            let route = if keyframe || cut_applied {
                Route::ReplyAndBackup
            } else {
                Route::Reply
            };
            // C: the report rides with every FEEDBACK (out of band).
            if let Some(n) = self.report_after_us {
                let r: Vec<(u8, bool)> = self
                    .links
                    .iter()
                    .map(|(&id, l)| (id, l.last_data.is_some_and(|d| now.saturating_sub(d) >= n)))
                    .collect();
                report = Some((matches!(route, Route::ReplyAndBackup), r));
            }
            bodies.push((route, Body::Feedback(self.feedback(now, target, keyframe))));
        }
        let reply = self.reply_link;
        let backup = self.backup_link();
        if let Some((with_backup, r)) = report {
            if with_backup && let Some(b) = backup {
                net.report(b, now, r.clone());
            }
            if let Some(l) = reply {
                net.report(l, now, r);
            }
        }
        for (route, b) in bodies {
            match route {
                Route::Link(id) => self.seal_send(id, b, net, now),
                Route::Reply => {
                    if let Some(id) = reply {
                        self.seal_send(id, b, net, now);
                    }
                }
                Route::ReplyAndBackup => {
                    if let Some(id) = backup {
                        self.seal_send(id, b.clone(), net, now);
                    }
                    if let Some(id) = reply {
                        self.seal_send(id, b, net, now);
                    }
                }
            }
        }
    }

    /// `Live::next_deadline` (the session parts), plus the 10 ms step.
    pub(super) fn next_wake(&mut self, now: u64) -> u64 {
        if now >= self.next_grid {
            self.next_grid = now - now % INGEST_STEP_US + INGEST_STEP_US;
        }
        let mut t = self.next_grid;
        if self.reply_link.is_none() {
            return t;
        }
        if let Some(us) = self.rx.next_timeout() {
            t = t.min(us);
        }
        for l in self.links.values() {
            t = t.min(l.prober.next_due_us());
            if self.links.len() > 1 && l.alive {
                t = t.min(l.last_auth + LINK_DEAD_AFTER_US);
            }
        }
        if self.keyframe_wanted() {
            let due = self
                .kf
                .due(self.at(now), self.keyframe_lag(), self.keyframe_main_only());
            t = t.min(due.saturating_duration_since(self.epoch).as_micros() as u64);
        }
        if let Some(us) = self.bc.next_due_us() {
            t = t.min(us);
        }
        t.max(now + 1)
    }
}
