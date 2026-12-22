use super::*;

/// More gap-tracker resets than this within [`GAP_RESET_WINDOW`] end the
/// session (SWIRL-453): each is a seq jump past the window or the missing
/// budget, which a real phone hits at most once after a very long outage.
const MAX_GAP_RESETS: u32 = 8;
const GAP_RESET_WINDOW: Duration = Duration::from_secs(10);
/// Links per session at most: the sender's `MAX_LINKS`
/// (`crates/sender/src/links.rs`). A packet on a further link id is
/// dropped after authentication and counted as ignored (SWIRL-503).
pub(super) const MAX_LINKS: usize = 8;

impl Live {
    // ----- receive -----

    pub(super) fn on_datagram(&mut self, dg: Datagram) {
        let now = Instant::now();
        let now_us = self.now_us(now);
        let Datagram {
            mut buf,
            src,
            header,
        } = dg;
        let size = buf.len();
        self.counters.datagrams += 1;
        inc(&self.stats.open_attempts);
        let mut media = None;
        let (verdict, link_id, tx_counter, seq) = match self.lease.opener().open(&mut buf) {
            Ok(packet)
                if self.links.len() >= MAX_LINKS && !self.links.contains_key(&packet.link_id) =>
            {
                inc(&self.stats.opened);
                inc(&self.stats.ignored);
                self.counters.opened += 1;
                self.counters.ignored += 1;
                if self.link_cap_log.allow(now) {
                    warn!(session = %self.id, link_id = packet.link_id, addr = %src, max = MAX_LINKS, "packet on a link over the session's link cap; dropped");
                }
                (Verdict::Ignored, packet.link_id, packet.tx_counter, None)
            }
            Ok(packet) => {
                inc(&self.stats.opened);
                self.counters.opened += 1;
                self.last_auth = now;
                let (link_id, counter) = (packet.link_id, packet.tx_counter);
                self.note_link(link_id, src, counter, now);
                // The end message starts no session report.
                if !matches!(&packet.body, Body::Control(c) if c.command == CMD_SESSION_END) {
                    self.start_report(now, src);
                }
                let mut seq = None;
                let verdict = match &packet.body {
                    // Draining after the phone's stop (SWIRL-137): no new
                    // media; retransmits and stragglers of frames up to the
                    // newest one seen before the end still count.
                    Body::Data(m)
                        if self.stopped
                            && self.newest_capture.is_none_or(|n| {
                                (m.header.capture_ts.wrapping_sub(n) as i64) > 0
                            }) =>
                    {
                        inc(&self.stats.ignored);
                        self.counters.ignored += 1;
                        Verdict::Ignored
                    }
                    Body::LinkHello(h) => {
                        self.on_hello(link_id, h, now_us);
                        Verdict::Ok
                    }
                    Body::Data(m) => {
                        let h = &m.header;
                        seq = Some(h.seq);
                        if self.trace.is_some() {
                            media = Some(MediaFields::from(h));
                        }
                        // Wrapping order: the phone clock may be anywhere.
                        if self
                            .newest_capture
                            .is_none_or(|n| (h.capture_ts.wrapping_sub(n) as i64) > 0)
                        {
                            self.newest_capture = Some(h.capture_ts);
                        }
                        self.outage_on_data(h, now);
                        let before = self.receiver.stats().gaps;
                        self.receiver.on_data(m, counter, now_us);
                        let after = self.receiver.stats().gaps;
                        // Received before (also behind the ACK point, or
                        // given up): a copy, e.g. from another link.
                        let duplicate =
                            after.duplicates > before.duplicates || after.old > before.old;
                        // A copy from another link is no new media (a
                        // single-link session counts it, as before).
                        let skip = duplicate && self.links.len() > 1;
                        if !skip {
                            self.counters.data_bytes += m.payload.len() as u64;
                        }
                        if let Some(l) = self.links.get_mut(&link_id) {
                            l.data_packets += 1;
                            l.duplicates += u64::from(duplicate);
                            l.recv.push(now_us, size as u64);
                        }
                        let p = DataPacket {
                            arrival_us: now_us,
                            tx_counter: counter,
                            seq: h.seq,
                            capture_ts: h.capture_ts,
                            frame_seq: h.frame_seq,
                            frame_type: h.frame_type,
                            frag_index: h.frag_index,
                            frag_count: h.frag_count,
                            wire_len: size,
                        };
                        self.bitrate.on_data_link(&p, link_id, skip);
                        if duplicate {
                            self.fec.on_link_arrival(now_us, link_id);
                        } else {
                            self.fec_on_data(&p, link_id);
                        }
                        if let Some(t) = self.bitrate_trace.as_mut() {
                            t.event(TraceEvent::Data(PacketLine::on_link(&p, link_id, skip)));
                        }
                        Verdict::Ok
                    }
                    Body::Probe(p) => {
                        self.on_probe(link_id, src, p, now_us);
                        Verdict::Ok
                    }
                    Body::FecRepair(r) => {
                        self.on_fec_repair(r, counter, size, now_us);
                        Verdict::Ok
                    }
                    Body::Control(c) if c.command == CMD_SESSION_END => {
                        if !self.stopped {
                            info!(session = %self.id, "session stopped by the phone");
                        }
                        self.stopped = true;
                        Verdict::Ok
                    }
                    // Seqs the phone will not resend (SWIRL-284): stop
                    // NACKing them. A malformed payload is ignored.
                    Body::Control(c) if c.command == CMD_GONE => {
                        self.receiver.on_gone(c.payload);
                        Verdict::Ok
                    }
                    // The app's "Back to normal delay" (SWIRL-391), sent as
                    // copies: only while the budget is at least the delay
                    // the phone acted on, so a late copy never undoes a
                    // newer grow. Malformed: ignored.
                    Body::Control(c) if c.command == CMD_LATENCY_RESET => {
                        match <[u8; 2]>::try_from(c.payload).map(u16::from_be_bytes) {
                            Ok(seen) if self.latency_us() / 1000 >= u64::from(seen) => {
                                self.reset_latency(now, "phone");
                            }
                            _ => {
                                debug!(session = %self.id, "phone latency reset: stale or malformed, ignored")
                            }
                        }
                        Verdict::Ok
                    }
                    // The privacy button (SWIRL-441); malformed: ignored.
                    Body::Control(c) if c.command == CMD_PRIVACY => {
                        self.on_privacy(c.payload);
                        Verdict::Ok
                    }
                    // ACK/NACK are for the return feed (none yet); METADATA
                    // and CONTROL come with their features. FEEDBACK and
                    // RETURN_DATA are server → phone only.
                    _ => {
                        inc(&self.stats.ignored);
                        self.counters.ignored += 1;
                        Verdict::Ignored
                    }
                };
                // DATA and FEC_REPAIR (rebuilt seqs) can both reset it.
                self.count_gap_resets(now);
                (verdict, link_id, counter, seq)
            }
            Err(e) => {
                let (verdict, counter, local) = match e {
                    OpenError::AuthFailed => (
                        Verdict::AuthFailed,
                        &self.stats.auth_failed,
                        &mut self.counters.auth_failed,
                    ),
                    OpenError::Replayed => (
                        Verdict::Replayed,
                        &self.stats.replayed,
                        &mut self.counters.replayed,
                    ),
                    OpenError::TooOld => (
                        Verdict::TooOld,
                        &self.stats.too_old,
                        &mut self.counters.too_old,
                    ),
                    OpenError::Malformed(_) | OpenError::WrongSession => (
                        Verdict::Malformed,
                        &self.stats.open_malformed,
                        &mut self.counters.malformed,
                    ),
                    OpenError::Decode(_) => (
                        Verdict::DecodeError,
                        &self.stats.decode_errors,
                        &mut self.counters.decode_errors,
                    ),
                };
                inc(counter);
                *local += 1;
                // An authentic packet that does not decode is a broken phone
                // and costs nothing; everything else costs budget.
                if verdict != Verdict::DecodeError {
                    lock(&self.limiter).charge(src.ip(), now);
                }
                if self.reject_log.allow(now) {
                    debug!(session = %self.id, src = %src, error = %e, "datagram rejected");
                }
                (verdict, header.link_id, header.tx_counter, None)
            }
        };
        if let Some(trace) = self.trace.as_mut() {
            trace.record(&Record {
                dir: Dir::In,
                link_id,
                addr: src,
                packet_type: type_name(header.packet_type),
                tx_counter,
                seq,
                size,
                verdict,
                media,
            });
        }
    }

    pub(super) fn note_link(&mut self, link_id: u8, src: SocketAddr, counter: u64, now: Instant) {
        match self.links.get_mut(&link_id) {
            None => {
                info!(session = %self.id, link_id, addr = %src, "link up");
                let c = self.receiver.config();
                let link = Link {
                    addr: src,
                    kind: None,
                    newest_counter: counter,
                    packets: 1,
                    last_auth: now,
                    alive: true,
                    quiet: false,
                    downs: 0,
                    ups: 0,
                    prober: Prober::new(c.probe_interval_us, c.max_outstanding_probes),
                    rtt: RttEstimator::new(c.initial_rtt_us),
                    data_packets: 0,
                    duplicates: 0,
                    recv: WindowSum::new(LINK_RATE_WINDOW_US),
                    path: rebind::path_check(link_id),
                };
                self.links.insert(link_id, link);
                // The first link answers at once; with more, the reply
                // link is chosen at the next step.
                if self.reply_link.is_none() {
                    self.reply_link = Some(link_id);
                }
            }
            Some(link) => {
                link.packets += 1;
                link.last_auth = now;
                if link.quiet {
                    link.quiet = false;
                    info!(session = %self.id, link_id, "idle link active again");
                }
                if !link.alive {
                    link.alive = true;
                    link.ups += 1;
                    self.counters.link_ups += 1;
                    info!(
                        session = %self.id,
                        link_id,
                        kind = ?link.kind,
                        downs = link.downs,
                        "link alive again"
                    );
                }
                if counter > link.newest_counter {
                    link.newest_counter = counter;
                    self.check_path(link_id, src, now);
                }
            }
        }
    }

    /// A `PROBE` on `link_id`: a request is answered on the link it came
    /// on; a reply goes to the prober of the link its id names (see
    /// [`probe_wire_id`]) unless it answers a path check from `src`. Only
    /// the reply link's samples feed the receiver's RTT and the clock sync.
    pub(super) fn on_probe(&mut self, link_id: u8, src: SocketAddr, p: &Probe, now_us: u64) {
        if !p.is_reply {
            if let Some(reply) = probe_reply(p, now_us) {
                self.pending
                    .push((Route::Link(link_id), Body::Probe(reply)));
            }
            return;
        }
        if self.on_challenge_reply(link_id, p, src) {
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
        let Some(sample) = link.prober.on_reply_sample(&local, now_us) else {
            return;
        };
        link.rtt.on_sample(sample.rtt_us());
        if self.reply_link == Some(owner) {
            let rtt = link.rtt;
            self.receiver.set_rtt(rtt);
            self.receiver.on_clock_sample(&sample);
        }
        self.fec_delay_spread();
    }

    /// Dead-link detection and the reply link (see the module docs). Only
    /// sessions with several links change anything here.
    pub(super) fn update_links(&mut self, now: Instant) {
        if self.links.len() < 2 {
            return;
        }
        let quiet = |l: &Link| now.saturating_duration_since(l.last_auth);
        let silent = |l: &Link| quiet(l) >= LINK_DEAD_AFTER;
        // Another link is evidence that the phone still sends only if it
        // was heard within half the dead time: links that fall silent
        // together (the stream ends, the phone loses all of them) are an
        // outage, not a dead link.
        let fresh: Vec<u8> = self
            .links
            .iter()
            .filter(|(_, l)| quiet(l) < LINK_DEAD_AFTER / 2)
            .map(|(&id, _)| id)
            .collect();
        for (&id, l) in self.links.iter_mut() {
            if l.alive && silent(l) && fresh.iter().any(|&f| f != id) {
                l.alive = false;
                l.downs += 1;
                self.counters.link_downs += 1;
                info!(
                    session = %self.id,
                    link_id = id,
                    kind = ?l.kind,
                    silent_ms = now.saturating_duration_since(l.last_auth).as_millis() as u64,
                    "link dead"
                );
            }
        }
        // The best alive link: with RTT samples first, then lowest SRTT,
        // then the newest packet.
        let best = self
            .links
            .iter()
            .filter(|(_, l)| l.alive)
            .min_by_key(|(_, l)| {
                (
                    l.rtt.samples() == 0,
                    l.rtt.srtt_us(),
                    std::cmp::Reverse(l.last_auth),
                )
            })
            .map(|(&id, _)| id);
        let Some(best) = best else {
            // Nothing alive: keep the reply link.
            return;
        };
        let current = self
            .reply_link
            .and_then(|c| self.links.get(&c).map(|l| (c, l)))
            .filter(|(_, l)| l.alive);
        let reason = match current {
            None => "dead",
            Some((c, _)) if c == best => return,
            Some((_, cur)) => {
                let b = &self.links[&best];
                let faster = b.rtt.samples() > 0
                    && (cur.rtt.samples() == 0
                        || b.rtt.srtt_us() + (b.rtt.srtt_us() / 4).max(5_000) < cur.rtt.srtt_us());
                if !faster {
                    return;
                }
                "faster"
            }
        };
        let from = self.reply_link;
        self.reply_link = Some(best);
        self.counters.reply_link_switches += 1;
        let b = &self.links[&best];
        if b.rtt.samples() > 0 {
            self.receiver.set_rtt(b.rtt);
        }
        info!(
            session = %self.id,
            from = %or_dash(from),
            to = best,
            reason,
            srtt_ms = format_args!("{:.1}", b.rtt.srtt_us() as f64 / 1000.0),
            "reply link changed"
        );
    }

    /// SWIRL-477 (`idle_link_quiet`, off when zero): a link other than the
    /// reply link that sent nothing authentic for that long goes quiet: no
    /// probes and no copies until its next authentic packet
    /// ([`Self::note_link`]).
    pub(super) fn update_quiet(&mut self, now: Instant) {
        let after = self.config.idle_link_quiet;
        if after.is_zero() {
            return;
        }
        for (&id, l) in self.links.iter_mut() {
            let quiet =
                Some(id) != self.reply_link && now.saturating_duration_since(l.last_auth) >= after;
            if quiet != l.quiet {
                l.quiet = quiet;
                if quiet {
                    info!(session = %self.id, link_id = id, "idle link quiet");
                } else {
                    info!(session = %self.id, link_id = id, "idle link active again");
                }
            }
        }
    }

    /// The second-best alive link, for the copies of `NACK` and urgent
    /// `FEEDBACK`.
    pub(super) fn backup_link(&self) -> Option<u8> {
        self.links
            .iter()
            .filter(|(id, l)| l.alive && !l.quiet && Some(**id) != self.reply_link)
            .min_by_key(|(_, l)| (l.rtt.samples() == 0, l.rtt.srtt_us()))
            .map(|(&id, _)| id)
    }

    pub(super) fn on_hello(&mut self, link_id: u8, hello: &LinkHello, now_us: u64) {
        // Gap tracking starts at the phone's first media seq, so DATA lost
        // before the first packet that arrives is NACKed too.
        self.receiver.on_link_hello(hello, now_us);
        // The session's first build gates what it is sent (SWIRL-327).
        let (kept, first) = self.lease.note_client(hello.client_version);
        if first
            && kept
                < crate::features::LATENCY_FEEDBACK_FIELD.max(crate::features::FEC_FEEDBACK_FIELD)
        {
            inc(&self.stats.sessions_old_build);
        }
        let Some(link) = self.links.get_mut(&link_id) else {
            return;
        };
        if link.kind != Some(hello.link_kind) {
            let v = hello.client_version;
            if kept != v {
                warn!(
                    session = %self.id,
                    link_id,
                    client = %format_args!("{}.{}.{}", v.major, v.minor, v.patch),
                    kept = %format_args!("{}.{}.{}", kept.major, kept.minor, kept.patch),
                    "link hello announces another build than the session's first; the first is kept"
                );
            }
            info!(
                session = %self.id,
                link_id,
                kind = ?hello.link_kind,
                client = %format_args!("{}.{}.{}", v.major, v.minor, v.patch),
                first_seq = hello.first_seq,
                "link hello"
            );
            link.kind = Some(hello.link_kind);
        }
    }

    fn count_gap_resets(&mut self, now: Instant) {
        let resets = self.receiver.stats().gaps.resets;
        let new = resets - self.gap_resets_seen;
        if new == 0 {
            return;
        }
        self.gap_resets_seen = resets;
        let (start, n) = &mut self.gap_resets;
        if now.duration_since(*start) > GAP_RESET_WINDOW {
            (*start, *n) = (now, 0);
        }
        *n = n.saturating_add(new as u32);
        if *n > MAX_GAP_RESETS && !self.fatal {
            warn!(session = %self.id, resets = *n, "too many gap-tracker resets (seq jumps); ending session");
            self.fatal = true;
        }
    }
}
