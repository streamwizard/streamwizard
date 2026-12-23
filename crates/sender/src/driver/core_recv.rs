use super::*;

impl Core {
    pub(super) fn on_datagram(&mut self, bytes: &mut [u8], link_id: u8, generation: u32) {
        if let Some(filter) = &mut self.recv_filter
            && !filter()
        {
            return;
        }
        if self
            .net
            .as_ref()
            .is_some_and(net_test::NetShaper::no_signal)
        {
            return;
        }
        let now = self.now();
        let Ok(kind) = self.uplink.on_datagram_on(Some(link_id), bytes, now) else {
            return; // counted as open_errors by the uplink
        };
        self.last_rx_us = now;
        if let (Some(t), Some(rx)) = (&self.tracer, self.uplink.last_rx()) {
            t.record_rx(RxRec {
                t_us: now,
                link_id,
                packet_type: rx.packet_type,
                tx_counter: rx.tx_counter,
                size: trace_size(bytes.len()),
                rtt_us: rx.rtt_us,
            });
        }
        for l in &mut self.links {
            let on_socket = l.id == link_id && l.generation == generation;
            if on_socket {
                l.received_on_socket += 1;
            }
            // Heard on its current socket, or its probe was answered.
            if on_socket || (l.id != link_id && self.uplink.link_proof_us(l.id) == Some(now)) {
                l.answered = true;
            }
        }
        if self.state != State::Connected {
            if !self.shared.connected_once.swap(true, Ordering::AcqRel) {
                self.c.handshake_us = now.saturating_sub(self.started_us).max(1);
            }
            let was = self.state;
            self.set_state(State::Connected);
            // Back after an outage: the ingest's decoder needs a fresh picture
            // (SWIRL-39). The first connect starts with the encoder's keyframe.
            if was == State::Disconnected {
                self.request_local_keyframe(now);
                // Its 30 s may have run out in the outage (SWIRL-441).
                self.privacy.rearm();
            }
        }
        match kind {
            Incoming::Ack => {
                self.c.acks += 1;
                self.bitrate.on_ack(now);
                if self.fec_sync() {
                    self.bitrate_changed(self.bitrate.current_kbps());
                }
            }
            Incoming::Nack => self.c.nacks += 1,
            Incoming::Probe => self.c.probes += 1,
            Incoming::Feedback {
                keyframe_request,
                target_bitrate_kbps,
            } => {
                if keyframe_request {
                    self.callbacks.on_keyframe_request();
                }
                let changed = self.bitrate.on_feedback(target_bitrate_kbps, now);
                // A new FEC parity changes the encoder's share of the target.
                let fec = self.fec_sync();
                if let Some(kbps) = changed.or(fec.then(|| self.bitrate.current_kbps())) {
                    self.bitrate_changed(kbps);
                }
            }
            Incoming::Other(_) => {}
        }
    }

    /// Moves one link (or every link) to a new socket. A link that can't get
    /// one keeps the old socket and is tried again ([`Self::retry_rebinds`]).
    pub(super) fn rebind(&mut self, which: Option<u8>) -> Result<(), Fatal> {
        for i in 0..self.links.len() {
            if which.is_none_or(|id| id == self.links[i].id) {
                self.links[i].rebind_retry = None;
                self.rebind_one(i)?;
            }
        }
        Ok(())
    }

    /// Runs the rebinds that failed before and are due again.
    pub(super) fn retry_rebinds(&mut self, now: u64) -> Result<(), Fatal> {
        for i in 0..self.links.len() {
            if self.links[i].rebind_retry.is_some_and(|r| now >= r.at_us) {
                self.rebind_one(i)?;
            }
        }
        Ok(())
    }

    fn rebind_one(&mut self, i: usize) -> Result<(), Fatal> {
        let l = &self.links[i];
        let generation = l.generation.wrapping_add(1);
        let opened = open_socket(l.bind, l.setup.as_ref())
            .ok()
            .and_then(|socket| {
                let rx = RxThread::spawn(
                    &socket,
                    l.id,
                    generation,
                    self.tx.clone(),
                    self.shared.clone(),
                    l.rx_counters.clone(),
                )
                .ok()?;
                Some((socket, rx))
            });
        let now = self.now();
        let l = &mut self.links[i];
        let Some((socket, rx)) = opened else {
            self.c.send_errors += 1;
            l.rebind_retry = Some(RebindRetry::after(l.rebind_retry, now));
            return Ok(());
        };
        l.rebind_retry = None;
        // The old receive thread ends at its next read timeout; joined
        // at the end. Late answers to the old port are still handled.
        let old = std::mem::replace(&mut l.rx, rx);
        old.signal();
        self.retired_rx
            .retain(|t| t.handle.as_ref().is_some_and(|h| !h.is_finished()));
        self.retired_rx.push(old);
        l.socket = socket;
        l.generation = generation;
        l.received_on_socket = 0;
        l.answered = false;
        l.rebinds += 1;
        self.c.rebinds += 1;
        l.next_hello_us = now + self.hello_interval_us;
        l.hello_since_us = now;
        let id = l.id;
        self.send_hello(id, now)
    }

    /// The one place the effective bitrate changes: an ingest target or a
    /// local fallback step. Stats read it back from `self.bitrate`.
    ///
    /// It sets no pacing rate on purpose: the pacer stays automatic (drain
    /// what waits within 8 ms, §4.5 "Pacing"). The ingest grows faster on
    /// the burst dispersion of each frame (§4.7), which only shows capacity
    /// above the target while a frame leaves the phone faster than that.
    /// Draining 33 ms of media (30 fps) in 8 ms is about 4× the video rate,
    /// above the 3× cap the ingest puts on dispersion; a pacing rate near
    /// the target would hide the capacity above it and, in simulation, slow
    /// recovery from about 9–10 s to about 24 s. A future explicit rate set
    /// from here ([`Sender::set_pacing_rate`]) must stay well above `kbps`.
    pub(super) fn bitrate_changed(&mut self, kbps: u32) {
        // The in-flight cap's rate (only used with that option, SWIRL-208).
        self.uplink.set_media_rate_kbps(kbps);
        // The stats show the new bitrate by the time the callback runs.
        self.publish();
        let now = self.now();
        self.encoder_overhead = self.uplink.fec_overhead_permille(now);
        self.callbacks
            .on_bitrate_target(encoder_kbps(kbps, self.encoder_overhead));
    }

    /// Hands the bitrate fallback state to the uplink's FEC (the 20 %
    /// floor runs on the same 1 s silence clock); `true` when the FEC
    /// overhead moved from the one the encoder target was divided by: on
    /// or off, or by 5 % of the video or more ([`encoder_share_moved`]).
    pub(super) fn fec_sync(&mut self) -> bool {
        self.uplink.set_fec_fallback(self.bitrate.in_fallback());
        let now = self.now();
        let o = self.uplink.fec_overhead_permille(now);
        encoder_share_moved(self.encoder_overhead, o)
    }

    /// Writes the sender thread's counters to the shared snapshot.
    pub(super) fn publish(&mut self) {
        let now = self.now();
        let u = self.uplink.stats();
        let s = self.uplink.sender_stats();
        let c = self.c;
        let received_on_socket = self.links.iter().map(|l| l.received_on_socket).sum();
        let mut p = self
            .shared
            .published
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        *p = Stats {
            state: self.state,
            fail_reason: self.fail_reason,
            handshake_us: c.handshake_us,
            frames_sent: c.frames_sent,
            media_bytes_sent: c.media_bytes_sent,
            datagrams_sent: c.datagrams_sent,
            datagrams_filtered: c.datagrams_filtered,
            send_errors: c.send_errors,
            data_sent: u.data_sent,
            retransmits: u.retransmits,
            tail_probes: s.retransmit.tail_probes,
            control_sent: u.control_sent,
            received: u.received,
            received_on_socket,
            open_errors: u.open_errors,
            acks: c.acks,
            nacks: c.nacks,
            probes: c.probes,
            keyframe_requests: u.keyframe_requests,
            local_keyframe_requests: c.local_keyframe_requests,
            bitrate_target_kbps: u64::from(self.bitrate.ingest_target_kbps()),
            srtt_us: self.uplink.srtt_us(),
            unacked: self.uplink.unacked() as u64,
            unacked_bytes: self.uplink.unacked_bytes() as u64,
            rebinds: c.rebinds,
            frames_dropped_pacer: c.frames_dropped_pacer,
            pacer_queue_us: self.uplink.queue_age_us(now),
            pacer_queued_packets: self.uplink.waiting_packets(),
            pacing_rate_kbps: self.uplink.pacing_speed_kbps(),
            bitrate_kbps: u64::from(self.bitrate.current_kbps()),
            bitrate_source: self.bitrate.source() as u64,
            bitrate_fallback_steps: self.bitrate.fallback_steps(),
            send_rate_kbps: self.send_rate.kbps(now),
            fec_parity_pct: u64::from(self.uplink.fec_parity_pct()),
            fec_repairs_sent: self.uplink.fec_sent().0,
            fec_audio_copies: self.uplink.fec_sent().1,
            ingest_latency_ms: self.uplink.ingest_latency_ms().map_or(0, u64::from),
            sender_wakes: c.wakes,
            send_syscalls: c.send_syscalls,
            standby_wakes: self.uplink.standby_wakes(),
            standby_dormant: u64::from(self.uplink.standby_dormant()),
            ..Stats::default()
        };
        drop(p);
        // The session stats first (as before SWIRL-201), then the links.
        let mut buf = std::mem::take(&mut self.link_buf);
        self.uplink.link_stats(now, &mut buf);
        for s in &mut buf {
            if let Some(l) = self.links.iter().find(|l| l.id == s.link_id) {
                s.datagrams_sent = l.datagrams;
                s.bytes_sent = l.bytes;
                s.send_errors = l.send_errors;
                s.rebinds = l.rebinds;
                s.send_syscalls = l.send_syscalls;
                s.rx_wakes = l.rx_counters.wakes.load(Ordering::Relaxed);
                s.rx_datagrams = l.rx_counters.datagrams.load(Ordering::Relaxed);
            }
        }
        lock(&self.shared.published_links).clone_from(&buf);
        self.link_buf = buf;
    }
}
