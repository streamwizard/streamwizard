use super::*;

impl Uplink {
    /// Opens a datagram from the server that arrived on the first link and
    /// hands it to the sender.
    pub fn on_datagram(&mut self, datagram: &mut [u8], now_us: u64) -> Result<Incoming, OpenError> {
        let id = self.link(self.first_slot()).map(|l| l.id);
        self.on_datagram_on(id, datagram, now_us)
    }

    /// [`Self::on_datagram`] for a datagram that arrived on the socket of
    /// `link_id` (`None` or an unknown link: on none). An authentic
    /// datagram shows that link working; a probe reply shows the link its
    /// probe went on working, whichever socket it came in on.
    pub fn on_datagram_on(
        &mut self,
        link_id: Option<u8>,
        datagram: &mut [u8],
        now_us: u64,
    ) -> Result<Incoming, OpenError> {
        let packet = match self.opener.open(datagram) {
            Ok(p) => p,
            Err(e) => {
                self.stats.open_errors += 1;
                return Err(e);
            }
        };
        self.stats.received += 1;
        let mut rtt_us = None;
        let arrival = link_id.and_then(|id| self.slot_of(id));
        if let Some(l) = arrival.and_then(|s| self.link_mut(s)) {
            l.last_rx_us = Some(now_us);
            l.stats.received += 1;
        }
        let incoming = match &packet.body {
            Body::Ack(a) => {
                self.sender.on_ack(a);
                if self.stall.ack_stall_us.is_some() && self.ack_progress(a) {
                    self.progress_ref_us = Some(now_us);
                    if self.stalled == Some(StallSource::Acks) {
                        self.end_stall();
                    }
                }
                if self.stall.inflight_cap_ms.is_some() {
                    self.ack_inflight(a);
                }
                self.flight.on_ack(a, now_us);
                Incoming::Ack
            }
            Body::Nack(n) => {
                self.sender.on_nack(n, now_us);
                // A lost retransmit lowers the repair speed (SWIRL-285).
                let links = &self.links;
                let link_rtt = |set: u8, t: u64| {
                    let ls = || {
                        LinkSet(set)
                            .iter()
                            .filter_map(|s| links[usize::from(s)].as_ref())
                    };
                    ls().any(|l| l.last_rx_us.is_some_and(|rx| rx >= t))
                        .then(|| ls().map(|l| l.rtt.srtt_us()).max().unwrap_or(0))
                };
                self.pacer.on_nack(
                    n.ranges.iter().map(|r| (r.start, r.count)),
                    link_rtt,
                    now_us,
                );
                // The NACK showed a video chain the ingest can no longer
                // decode (SWIRL-182): the encoder should make a keyframe.
                if std::iter::from_fn(|| self.sender.take_keyframe_needed()).count() > 0 {
                    self.keyframe_wanted = true;
                }
                // Tell the ingest what will not come, so it stops NACKing
                // it (SWIRL-284). A lost notice heals itself: the next NACK
                // for those seqs gives another. Several NACKs before a
                // poll go in one notice (the first 64 ranges).
                if let Some(g) = self.sender.take_gone() {
                    match &mut self.gone {
                        Some((pending, slot)) => {
                            pending.ranges.extend(g.ranges);
                            *slot = arrival;
                        }
                        None => self.gone = Some((g, arrival)),
                    }
                }
                self.attribute_nack(n);
                Incoming::Nack
            }
            Body::Probe(p) => {
                if p.is_reply && p.probe_id & LINK_PROBE_BIT != 0 {
                    rtt_us = self.on_link_probe_reply(p, now_us);
                } else {
                    if p.is_reply {
                        rtt_us = self.on_session_probe_reply(p, now_us);
                    }
                    self.sender.on_probe(p, now_us);
                }
                Incoming::Probe
            }
            Body::Feedback(f) => {
                if f.keyframe_request {
                    self.stats.keyframe_requests += 1;
                }
                if let Some(pct) = f.fec_parity_pct {
                    self.set_fec_parity_pct(pct);
                }
                if f.latency_ms.is_some() {
                    self.ingest_latency_ms = f.latency_ms;
                }
                for fl in &f.links {
                    if let Some(l) = self.slot_of(fl.link_id).and_then(|s| self.link_mut(s)) {
                        l.stats.ingest_rtt_us = fl.rtt_us;
                        l.stats.ingest_loss_permyriad = fl.loss_permyriad;
                        l.stats.ingest_recv_kbps = fl.recv_rate_kbps;
                        l.ingest_at_us = Some(now_us);
                    }
                }
                Incoming::Feedback {
                    keyframe_request: f.keyframe_request,
                    target_bitrate_kbps: f.target_bitrate_kbps,
                }
            }
            other => Incoming::Other(other.packet_type()),
        };
        self.last_rx = Some(RxInfo {
            tx_counter: packet.tx_counter,
            packet_type: packet.body.packet_type(),
            rtt_us,
        });
        while let Some(b) = self.sender.poll_transmit() {
            // A reply goes back on the link the request came in on.
            let slot = match &b {
                Body::Probe(p) if p.is_reply => arrival,
                _ => None,
            };
            self.control.push_back((b, slot));
        }
        self.note_resends(now_us);
        Ok(incoming)
    }

    /// The last authentic datagram [`Self::on_datagram_on`] opened.
    pub fn last_rx(&self) -> Option<RxInfo> {
        self.last_rx
    }

    /// The ingest's current delay budget, ms, from its last `FEEDBACK`
    /// that had one; `None`: never (auto-grow off, or an ingest without
    /// SWIRL-391).
    pub fn ingest_latency_ms(&self) -> Option<u16> {
        self.ingest_latency_ms
    }

    /// Returns the RTT sample, if the reply gave one.
    pub(super) fn on_link_probe_reply(&mut self, p: &Probe, now_us: u64) -> Option<u64> {
        for l in self.links.iter_mut().flatten() {
            if let Some(i) = l
                .probes
                .iter()
                .position(|&(id, ts)| id == p.probe_id && ts == p.echo_ts)
            {
                l.probes.remove(i);
                l.answered_ts = Some(l.answered_ts.map_or(p.echo_ts, |a| a.max(p.echo_ts)));
                if now_us >= p.echo_ts {
                    l.rtt.on_sample(now_us - p.echo_ts);
                    l.last_rt_us = Some(now_us);
                    return Some(now_us - p.echo_ts);
                }
                return None;
            }
        }
        None
    }

    /// Returns the RTT sample of a known probe (also when its link is
    /// gone: it still measured the path).
    pub(super) fn on_session_probe_reply(&mut self, p: &Probe, now_us: u64) -> Option<u64> {
        let i = self
            .session_probes
            .iter()
            .position(|&(id, ts, _, _)| id == p.probe_id && ts == p.echo_ts)?;
        let (_, ts, slot, link_id) = self.session_probes.remove(i)?;
        if now_us < ts {
            return None;
        }
        if let Some(l) = self.link_mut(slot).filter(|l| l.id == link_id) {
            l.rtt.on_sample(now_us - ts);
            l.last_rt_us = Some(now_us);
        }
        Some(now_us - ts)
    }

    /// When the next per-link probe is due (two or more links only).
    pub(super) fn next_link_probe_us(&self) -> Option<u64> {
        if self.link_count() < 2 {
            return None;
        }
        (0..MAX_LINKS as u8)
            .filter(|&s| !self.muted(s))
            .filter_map(|s| self.link(s))
            .map(|l| l.next_probe_us)
            .min()
    }

    /// Runs the sender's timers and seals the control datagrams (`PROBE`
    /// requests and replies; never paced). Retransmits come from
    /// [`Self::poll_send`].
    pub fn poll(&mut self, now_us: u64, out: &mut Vec<Outgoing>) -> Result<(), SealError> {
        self.sender.poll(now_us);
        // What the ingest can no longer use is no longer in flight.
        self.flight.expire(now_us, self.sender.config().latency_us);
        if self.stall.stall_state() {
            self.update_stall(now_us);
        }
        if self.stall.inflight_cap_ms.is_some() {
            self.expire_inflight(now_us);
        }
        while let Some(b) = self.sender.poll_transmit() {
            self.control.push_back((b, None));
        }
        self.note_resends(now_us);
        if now_us >= self.next_loss_decay_us {
            self.next_loss_decay_us = now_us + LOSS_DECAY_US;
            for l in self.links.iter_mut().flatten() {
                l.sent_w /= 2;
                l.lost_w /= 2;
            }
        }
        self.standby_check(now_us);
        // Each link's own probes, with two or more links (one link: the
        // session's probes measure it, as before SWIRL-201).
        if self.link_count() >= 2 {
            let primary = self.power.standby_silent.then(|| self.primary_slot(now_us));
            for slot in 0..MAX_LINKS as u8 {
                let id = self.next_link_probe_id;
                // A silent standby link: none (its probe time stays due,
                // so it probes at once when woken).
                if self.muted(slot) {
                    continue;
                }
                let interval = self.probe_interval_us(slot, primary);
                let Some(l) = self.link_mut(slot) else {
                    continue;
                };
                if now_us < l.next_probe_us {
                    continue;
                }
                l.next_probe_us = now_us + interval;
                if l.probes.len() == MAX_PROBES {
                    l.probes.pop_front();
                }
                l.probes.push_back((id, now_us));
                self.next_link_probe_id = LINK_PROBE_BIT | id.wrapping_add(1);
                self.control.push_back((
                    Body::Probe(Probe {
                        probe_id: id,
                        is_reply: false,
                        send_ts: now_us,
                        echo_ts: 0,
                    }),
                    Some(slot),
                ));
            }
        }
        if self.control.is_empty() && self.gone.is_none() {
            return Ok(());
        }
        let primary = self.primary_slot(now_us);
        while let Some((b, slot)) = self.control.pop_front() {
            // A reply asked for on a silent standby link is not sent.
            if slot.is_some_and(|s| self.muted(s)) {
                continue;
            }
            let slot = slot.filter(|&s| self.link(s).is_some()).unwrap_or(primary);
            let id = self.link(slot).map_or(0, |l| l.id);
            if let Body::Probe(p) = &b
                && !p.is_reply
                && p.probe_id & LINK_PROBE_BIT == 0
            {
                if self.session_probes.len() == MAX_PROBES {
                    self.session_probes.pop_front();
                }
                self.session_probes
                    .push_back((p.probe_id, p.send_ts, slot, id));
            }
            if let Body::Probe(p) = &b
                && !p.is_reply
                && let Some(l) = self.link_mut(slot)
            {
                if p.probe_id & LINK_PROBE_BIT != 0 {
                    l.stats.probes_sent += 1;
                } else {
                    l.stats.keepalives_sent += 1;
                }
            }
            let packet_type = b.packet_type();
            out.push(Outgoing::control(self.seal(id, b)?, packet_type, id));
            self.stats.control_sent += 1;
        }
        if let Some((gone, slot)) = self.gone.take() {
            let payload = gone.gone_payload();
            let slot = slot
                .filter(|&s| self.link(s).is_some() && !self.muted(s))
                .unwrap_or(primary);
            let id = self.link(slot).map_or(0, |l| l.id);
            let gone = Body::Control(Control {
                command: CMD_GONE,
                payload: &payload,
            });
            out.push(Outgoing::control(
                self.seal(id, gone)?,
                PacketType::Control,
                id,
            ));
            self.stats.control_sent += 1;
        }
        Ok(())
    }

    /// When a `DATA` datagram waits for the pacer: the time to send it
    /// (sender clock), its token coalesced with the next few
    /// ([`Pacer::batch_send_us`]). `None` when no `DATA` waits, or it waits
    /// for a blocked link ([`Self::link_writable`]).
    pub fn next_send_us(&self) -> Option<u64> {
        if !self.ready.is_empty() {
            return Some(0);
        }
        if self.held {
            return None;
        }
        let media = self.current.is_some() || (!self.waiting.is_empty() && !self.start_blocked());
        // Coalesced: a few tokens per wake (SWIRL-373).
        let token = self
            .pacer
            .batch_send_us(self.waiting_packets + self.resend_est);
        let fec = self.fec_next_us().map(|t| t.max(token));
        // Under the repair back-off a retransmit may wait longer (SWIRL-337).
        let rtx = self
            .resend_pending()
            .then(|| self.pacer.next_retransmit_us().max(token));
        [media.then_some(token), rtx, fec]
            .into_iter()
            .flatten()
            .min()
    }

    /// When [`Self::poll`] or [`Self::poll_send`] must run next (on the
    /// `now_us` clock). Queued retransmits waiting for a token give the
    /// token time, not "now", so a caller sleeps instead of spinning; the
    /// sender's other timers run at that wake-up.
    pub fn next_timeout(&self) -> Option<u64> {
        if !self.control.is_empty() || self.gone.is_some() || !self.ready.is_empty() {
            return Some(0);
        }
        let t = self.next_media_timeout();
        [t, self.next_link_probe_us(), self.standby_next_us()]
            .into_iter()
            .flatten()
            .min()
    }

    pub(super) fn next_media_timeout(&self) -> Option<u64> {
        let timers = self.sender.next_timeout();
        let send = self.next_send_us();
        if timers == Some(0) && self.resend_pending() {
            // `Some(0)` is the queued retransmits: they wait for a token (or
            // a blocked link).
            return send;
        }
        [timers, send].into_iter().flatten().min()
    }
}
