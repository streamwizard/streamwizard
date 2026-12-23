// SPDX-License-Identifier: MIT
use super::*;

impl Downlink {
    /// Runs the timers (heartbeat, subscription resend, receiver) and
    /// appends the datagrams to send to `out`.
    pub fn poll(&mut self, now_us: u64, out: &mut Vec<Vec<u8>>) -> Result<(), DownlinkError> {
        self.last_now_us = self.last_now_us.max(now_us);
        if now_us >= self.next_probe_us() {
            if self.unanswered_since_us.is_some() || now_us < self.next_heartbeat_us {
                self.stats.fast_probes += 1;
            }
            // Until it is answered: the next probe 1 s later.
            self.next_heartbeat_us = now_us.saturating_add(self.config.fast_probe_us);
            self.last_probe_us = Some(now_us);
            self.unanswered_since_us.get_or_insert(now_us);
            self.heartbeat_id = self.heartbeat_id.wrapping_add(1);
            let probe = Probe {
                probe_id: HEARTBEAT_ID_BIT | (self.heartbeat_id & !HEARTBEAT_ID_BIT),
                is_reply: false,
                send_ts: now_us,
                echo_ts: 0,
            };
            self.seal(Body::Probe(probe), out)?;
            self.stats.heartbeats += 1;
            if self.heartbeats_out.len() == HEARTBEATS_REMEMBERED {
                self.heartbeats_out.pop_front();
            }
            self.heartbeats_out
                .push_back((probe.probe_id, probe.send_ts));
        }
        if self.pending && now_us >= self.next_resend_us {
            self.next_resend_us = now_us.saturating_add(self.resend_interval_us);
            self.resend_interval_us = (self.resend_interval_us * 2).min(self.config.heartbeat_us);
            let parts = self
                .desired
                .as_ref()
                .map(|s| s.encode_parts().expect("validated in set_subscriptions"))
                .unwrap_or_default();
            for payload in parts {
                self.seal(
                    Body::Control(Control {
                        command: CMD_SUBSCRIBE_SET,
                        payload: &payload,
                    }),
                    out,
                )?;
                self.stats.subscribe_parts_sent += 1;
            }
        }
        if self.lost_at().is_some_and(|t| now_us >= t) {
            self.connection = Connection::Lost;
            self.stats.losses += 1;
            self.events.push_back(Event::Connection(Connection::Lost));
            // The ingest may have forgotten us; it maps every slot again.
            self.clock_maps.clear();
            self.ended_maps.clear();
        }
        self.receiver.poll(now_us);
        while let Some(b) = self.receiver.poll_transmit() {
            match &b {
                Body::Ack(_) => self.stats.acks_sent += 1,
                Body::Nack(_) => self.stats.nacks_sent += 1,
                Body::Probe(p) if !p.is_reply => self.stats.probes_sent += 1,
                _ => {}
            }
            self.seal(b, out)?;
        }
        while let Some(ev) = self.receiver.poll_event() {
            self.on_receiver_event(ev, now_us);
        }
        // Not earlier, even with the receiver empty for a moment: a
        // retransmit of the tail may still come.
        let maps = &mut self.clock_maps;
        self.ended_maps.retain(|&slot, &mut at| {
            let keep = now_us < at;
            if !keep {
                maps.remove(slot);
            }
            keep
        });
        self.send_keyframe_request(now_us, out)?;
        Ok(())
    }

    /// One `KEYFRAME_REQUEST` with every slot whose request is due.
    pub(super) fn send_keyframe_request(
        &mut self,
        now_us: u64,
        out: &mut Vec<Vec<u8>>,
    ) -> Result<(), SealError> {
        let slots: Vec<u8> = self
            .keyframe_wanted
            .iter()
            .filter(|&(_, &due)| due <= now_us)
            .map(|(&slot, _)| slot)
            .collect();
        if slots.is_empty() {
            return Ok(());
        }
        let next = now_us.saturating_add(self.config.keyframe_request_us);
        for slot in &slots {
            self.keyframe_wanted.insert(*slot, next);
        }
        let mut payload = [0u8; MAX_CONTROL_PAYLOAD];
        // At most 64 distinct ascending slots: they are subscribed.
        let len = KeyframeRequest { slots }
            .encode(&mut payload)
            .expect("subscribed slots form a valid request");
        self.seal(
            Body::Control(Control {
                command: CMD_KEYFRAME_REQUEST,
                payload: &payload[..len],
            }),
            out,
        )?;
        self.stats.keyframe_requests += 1;
        Ok(())
    }

    pub(super) fn on_receiver_event(&mut self, ev: ReceiverEvent, now_us: u64) {
        match ev {
            ReceiverEvent::Frame(f) => {
                let slot = f.feed_id;
                if !self.is_subscribed(slot) || self.is_of_old_feed(&f) {
                    self.stats.frames_old_feed += 1;
                    return;
                }
                if f.frame_type == FrameType::VideoKey {
                    self.keyframe_wanted.remove(&slot);
                }
                if self.gated.contains(&slot) {
                    if f.frame_type == FrameType::VideoKey {
                        self.gated.remove(&slot);
                        self.receiver.clear_keyframe_needed(slot);
                    } else if f.frame_type == FrameType::VideoDelta {
                        self.stats.frames_gated += 1;
                        return;
                    }
                }
                self.stats.frames += 1;
                self.stats.frame_bytes += f.data.len() as u64;
                let clock = self.frame_clock(&f, now_us);
                self.events.push_back(Event::Frame(f, clock));
            }
            ReceiverEvent::Lost { count, .. } => self.stats.frames_lost += u64::from(count),
            ReceiverEvent::Late { .. } => self.stats.frames_lost += 1,
            ReceiverEvent::KeyframeNeeded { feed_id } => {
                self.gated.insert(feed_id);
                self.request_keyframe(feed_id, now_us);
            }
        }
    }

    /// Whether the ingest sent `f` before its slot got the key it has now.
    /// `false` while the clocks are not synced.
    fn is_of_old_feed(&self, f: &Frame) -> bool {
        self.old_feed_until
            .get(&f.feed_id)
            .zip(self.receiver.clock_sync().to_local(f.capture_ts))
            .is_some_and(|(&until, sent_us)| (sent_us as i64) < until as i64)
    }

    /// The timing of a frame released at `now_us`: of its presentation
    /// time, `capture_ts` + `pts_offset` (SWIRL-174; the mapping is one
    /// shift of the time axis, chosen by the release time `capture_ts`).
    pub(super) fn frame_clock(&self, f: &Frame, now_us: u64) -> FrameClock {
        let Some(entry) = self.clock_maps.lookup(f.feed_id, f.capture_ts) else {
            return FrameClock::default();
        };
        let sync = self.receiver.clock_sync();
        let shown = f.capture_ts.saturating_add(u64::from(f.pts_offset));
        // The ingest released the frame at its re-stamped capture_ts `R`
        // (connection clock), `capture_to_release` after the capture.
        let captured_local_us = entry.capture_to_release_us().and_then(|c2r| {
            // Wrapping: a local time before this end's epoch reads as a
            // negative i64.
            let release_local = sync.to_local(shown)? as i64;
            release_local.checked_sub(c2r)
        });
        FrameClock {
            original_capture_ts: entry.original_capture_ts(shown),
            captured_local_us,
            sync_uncertainty_us: captured_local_us
                .and_then(|_| sync.estimate(now_us))
                .map(|e| e.uncertainty_us),
        }
    }

    /// Next event for the plugin.
    pub fn poll_event(&mut self) -> Option<Event> {
        self.events.pop_front()
    }

    /// Whether media was flowing at the last authentic datagram: a `DATA`
    /// arrived within the fast-probe interval before it.
    pub(super) fn media_flowing(&self) -> bool {
        match (self.last_rx_us, self.last_data_us) {
            (Some(rx), Some(data)) => rx.saturating_sub(data) < self.config.fast_probe_us,
            _ => false,
        }
    }

    /// When the next probe goes out: the heartbeat (or fast probe) time,
    /// or 1 s after the last authentic datagram when media was flowing
    /// there and no probe went out since.
    pub(super) fn next_probe_us(&self) -> u64 {
        let mut t = self.next_heartbeat_us;
        if let Some(rx) = self.last_rx_us
            && self.media_flowing()
            && self.last_probe_us.is_none_or(|p| p < rx)
        {
            t = t.min(rx.saturating_add(self.config.fast_probe_us));
        }
        t
    }

    /// When the connection counts as lost, unless an authentic datagram
    /// comes first. `None` when it is lost already or nothing is
    /// outstanding.
    pub(super) fn lost_at(&self) -> Option<u64> {
        if self.connection == Connection::Lost {
            return None;
        }
        let since = match self.last_rx_us {
            Some(rx) if self.media_flowing() => Some(rx),
            _ => self.unanswered_since_us,
        }?;
        Some(since.saturating_add(self.config.lost_timeout_us))
    }

    /// When [`Self::poll`] must run next. `now_us` itself while events
    /// are waiting.
    pub fn next_timeout(&self) -> u64 {
        let mut t = self.next_probe_us();
        if self.pending {
            t = t.min(self.next_resend_us);
        }
        if let Some(lost) = self.lost_at() {
            t = t.min(lost);
        }
        if let Some(r) = self.receiver.next_timeout() {
            t = t.min(r);
        }
        if let Some(&k) = self.keyframe_wanted.values().min() {
            t = t.min(k);
        }
        if let Some(&e) = self.ended_maps.values().min() {
            t = t.min(e);
        }
        t
    }
}
