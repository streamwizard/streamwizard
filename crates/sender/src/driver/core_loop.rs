use super::*;

impl Core {
    pub(super) fn run(mut self, rx: mpsc::Receiver<Event>) {
        let result = catch_unwind(AssertUnwindSafe(|| {
            self.set_state(State::Connecting);
            self.event_loop(&rx)
        }));
        let (state, reason) = match result {
            Ok(Ok(())) => (State::Stopped, FailReason::None),
            Ok(Err(Fatal::NoAnswer)) => (State::Failed, FailReason::NoAnswer),
            Ok(Err(Fatal::CounterExhausted)) => (State::Failed, FailReason::CounterExhausted),
            Err(_) => (State::Failed, FailReason::Internal),
        };
        // Later `send_frame` calls see `stop`/`finished` and queue nothing.
        self.shared.stop.store(true, Ordering::Relaxed);
        for l in &self.links {
            l.rx.signal();
        }
        for t in &self.retired_rx {
            t.signal();
        }
        // A normal stop tells the ingest before the links close (SWIRL-137),
        // while the receive threads wind down (up to `RX_POLL`).
        if state == State::Stopped {
            let _ = catch_unwind(AssertUnwindSafe(|| self.send_session_end()));
        }
        for l in &mut self.links {
            l.rx.join();
        }
        for t in &mut self.retired_rx {
            t.join();
        }
        // Drop what is still queued, so the queue gauges end at zero.
        while let Ok(ev) = rx.try_recv() {
            let r = Ordering::Relaxed;
            match ev {
                Event::Frame(f) => {
                    self.shared.queued_frames.fetch_sub(1, r);
                    self.shared.queued_bytes.fetch_sub(f.data.len(), r);
                    self.trace_dropped(f.frame_type, f.capture_ts, f.data.len(), Dropped::Stopped);
                }
                Event::Datagram { .. } => {
                    self.shared.queued_datagrams.fetch_sub(1, r);
                }
                Event::AddLink(mut l) => l.rx.join(),
                Event::Rebind(_)
                | Event::RemoveLink(_)
                | Event::LinkShares(_)
                | Event::LinkLimits(..)
                | Event::Wake
                | Event::End
                | Event::LatencyReset
                | Event::Privacy(_)
                | Event::NetTest(_)
                | Event::Stop => {}
            }
        }
        // And what waits in the pacer queue (a frame in flight was taken
        // off the gauges when it started).
        let tracer = self.tracer.clone();
        let clock = self.clock;
        let (frames, bytes) = self.uplink.clear_waiting_with(|d| {
            if let Some(t) = &tracer {
                t.record(Rec {
                    t_us: clock(),
                    frame_type: d.frame_type,
                    capture_ts: d.capture_ts,
                    size: trace_size(d.len),
                    ev: Ev::Drop(Dropped::Stopped),
                });
            }
        });
        self.shared
            .queued_frames
            .fetch_sub(frames, Ordering::Relaxed);
        self.shared.queued_bytes.fetch_sub(bytes, Ordering::Relaxed);
        if let Some(t) = self.tracer.take() {
            t.end(self.now());
        }
        self.fail_reason = reason;
        self.state = state;
        self.publish();
        self.shared.finished.store(true, Ordering::Release);
        let _ = catch_unwind(AssertUnwindSafe(|| self.callbacks.on_state(state)));
        // `self.callbacks` drops here, on this thread (the JNI callbacks
        // delete their global ref with this thread still attached).
    }

    pub(super) fn now(&self) -> u64 {
        (self.clock)()
    }

    pub(super) fn trace(&self, rec: Rec) {
        if let Some(t) = &self.tracer {
            t.record(rec);
        }
    }

    pub(super) fn trace_dropped(
        &self,
        frame_type: FrameType,
        capture_ts: u64,
        len: usize,
        why: Dropped,
    ) {
        if self.tracer.is_some() {
            self.trace(Rec {
                t_us: self.now(),
                frame_type,
                capture_ts,
                size: trace_size(len),
                ev: Ev::Drop(why),
            });
        }
    }

    pub(super) fn set_state(&mut self, state: State) {
        self.state = state;
        self.callbacks.on_state(state);
    }

    pub(super) fn event_loop(&mut self, rx: &mpsc::Receiver<Event>) -> Result<(), Fatal> {
        loop {
            if self.shared.stop.load(Ordering::Relaxed) {
                return Ok(());
            }
            let now = self.now();
            self.tick(now)?;
            self.publish();
            // An event already queued is taken without sleeping; only a
            // real wait counts as a wake (SWIRL-476).
            let ev = match rx.try_recv() {
                Ok(ev) => Ok(ev),
                Err(TryRecvError::Disconnected) => Err(RecvTimeoutError::Disconnected),
                Err(TryRecvError::Empty) => {
                    let wait = self.wait(self.now());
                    let ev = rx.recv_timeout(wait);
                    if !wait.is_zero() {
                        self.c.wakes += 1;
                    }
                    ev
                }
            };
            match ev {
                Ok(Event::Stop) | Err(RecvTimeoutError::Disconnected) => return Ok(()),
                Ok(Event::Frame(f)) => self.on_frame(f),
                Ok(Event::Datagram {
                    mut bytes,
                    link_id,
                    generation,
                }) => {
                    self.shared.queued_datagrams.fetch_sub(1, Ordering::Relaxed);
                    self.on_datagram(&mut bytes, link_id, generation);
                }
                Ok(Event::Rebind(link)) => self.rebind(link)?,
                Ok(Event::AddLink(l)) => self.add_link(*l)?,
                Ok(Event::RemoveLink(id)) => self.remove_link(id),
                Ok(Event::LinkShares(shares)) => self.uplink.set_link_shares(&shares),
                Ok(Event::LinkLimits(limits, when)) => self.uplink.set_link_limits(&limits, when),
                Ok(Event::End) => self.send_session_end(),
                Ok(Event::LatencyReset) => {
                    // Without a delay from the ingest it has no reset.
                    if let Some(ms) = self.uplink.ingest_latency_ms() {
                        self.resets_left = END_COPIES;
                        self.next_reset_us = self.now();
                        self.reset_seen_ms = ms;
                    }
                }
                Ok(Event::Privacy(scene)) => self.privacy.set(scene),
                Ok(Event::NetTest(t)) => self.set_net_test(t),
                Ok(Event::Wake) | Err(RecvTimeoutError::Timeout) => {}
            }
        }
    }

    /// Runs every timer that is due.
    pub(super) fn tick(&mut self, now: u64) -> Result<(), Fatal> {
        self.check_blocked();
        self.net_release(now);
        match self.state {
            State::Connecting => {
                if self.handshake_deadline_us.is_some_and(|d| now >= d) {
                    return Err(Fatal::NoAnswer);
                }
            }
            State::Connected => {
                if now.saturating_sub(self.last_rx_us) >= self.idle_timeout_us {
                    self.set_state(State::Disconnected);
                }
            }
            State::Disconnected | State::Stopped | State::Failed => {}
        }
        self.retry_rebinds(now)?;
        self.link_hellos(now)?;
        let rate = self.shared.pacing_rate_kbps.load(Ordering::Relaxed);
        if rate != self.pacing_rate_kbps {
            self.pacing_rate_kbps = rate;
            self.uplink.set_pacing_rate(rate);
        }
        if self.state != State::Connecting {
            self.send_latency_reset(now);
            self.send_privacy(now);
            self.uplink.poll(now, &mut self.out)?;
            self.flush();
            self.pump()?;
            if let Some(kbps) = self.bitrate.poll(now) {
                self.fec_sync();
                self.bitrate_changed(kbps);
            } else if self.fec_sync() {
                // The measured FEC overhead moved: a new encoder share.
                self.bitrate_changed(self.bitrate.current_kbps());
            }
            // The link limits' cap (SWIRL-37, `WhenAlone::KeepLimit`).
            let max = u64::from(self.bitrate.limits().max_kbps);
            let cap = self
                .uplink
                .rate_cap_permille(now)
                .map(|p| u32::try_from(max * u64::from(p) / 1000).unwrap_or(u32::MAX));
            if let Some(kbps) = self.bitrate.set_cap(cap) {
                self.bitrate_changed(kbps);
            }
        }
        if self.state == State::Connected
            && now >= self.next_local_keyframe_us
            && self.shared.keyframe_wanted.load(Ordering::Relaxed)
        {
            self.request_local_keyframe(now);
        }
        if now >= self.next_stats_us {
            self.next_stats_us = now + self.stats_interval_us;
            self.publish();
            let stats = self.shared.snapshot();
            self.callbacks.on_stats(&stats);
            let links = std::mem::take(&mut self.link_buf);
            self.callbacks.on_link_stats(&links);
            self.link_buf = links;
        }
        Ok(())
    }

    /// Asks the encoder for a keyframe. The one path for local requests, so
    /// drops this keyframe will cover do not ask again (SWIRL-309).
    pub(super) fn request_local_keyframe(&mut self, now: u64) {
        self.shared.keyframe_wanted.store(false, Ordering::Relaxed);
        self.next_local_keyframe_us = now + LOCAL_KEYFRAME_INTERVAL_US;
        self.c.local_keyframe_requests += 1;
        // The stats show the request by the time the callback runs.
        self.publish();
        self.callbacks.on_keyframe_request();
    }

    /// How long to block for the next event: until the earliest timer.
    pub(super) fn wait(&self, now: u64) -> Duration {
        let mut next = self.next_stats_us;
        match self.state {
            State::Connecting => {
                if let Some(d) = self.handshake_deadline_us {
                    next = next.min(d);
                }
            }
            State::Connected => {
                next = next.min(self.last_rx_us + self.idle_timeout_us);
                if self.shared.keyframe_wanted.load(Ordering::Relaxed) {
                    next = next.min(self.next_local_keyframe_us);
                }
            }
            State::Disconnected | State::Stopped | State::Failed => {}
        }
        if self.state != State::Connecting {
            if self.resets_left > 0 {
                next = next.min(self.next_reset_us);
            }
            if let Some(t) = self.privacy.next_us() {
                next = next.min(t);
            }
        }
        for l in &self.links {
            if let Some(r) = l.rebind_retry {
                next = next.min(r.at_us);
            }
            if (!l.answered || !l.was_alive) && !l.hello_quiet(&self.uplink, now) {
                next = next.min(l.next_hello_us);
            }
        }
        if let Some(t) = self.uplink.next_link_change_us(now) {
            next = next.min(t);
        }
        if let Some(t) = self.net.as_ref().and_then(net_test::NetShaper::next_due_us) {
            next = next.min(t);
        }
        if let Some(t) = self.next_blocked_check_us(now) {
            next = next.min(t);
        }
        let mut paced = None;
        if self.state != State::Connecting {
            if let Some(t) = self.uplink.next_timeout() {
                next = next.min(t);
            }
            if let Some(t) = self.bitrate.next_timeout() {
                next = next.min(t);
            }
            paced = self.uplink.next_send_us();
        }
        if next > now {
            Duration::from_micros(next - now)
        } else if paced.is_some_and(|t| t <= now) {
            // A token is there: send at once. The next pump sends at least
            // one datagram (or drops what is stale), so this cannot spin.
            Duration::ZERO
        } else {
            MIN_WAIT
        }
    }

    /// The rounds of `CMD_SESSION_END` not sent yet, on every link,
    /// [`END_SPACING`] apart (blocks this thread up to 40 ms). Copies, so
    /// one lost datagram does not leave the ingest waiting for its idle
    /// timeout; each one is a fresh authenticated packet.
    pub(super) fn send_session_end(&mut self) {
        // The end must reach the ingest whatever the bad-connection test does.
        self.net = None;
        if self.shared.skip_end.load(Ordering::Relaxed) {
            return;
        }
        while self.ends_sent < END_COPIES {
            if self.ends_sent > 0 {
                thread::sleep(END_SPACING);
            }
            self.ends_sent += 1;
            for i in 0..self.links.len() {
                let id = self.links[i].id;
                match self.uplink.session_end_on(id) {
                    Ok(Some(o)) => self.out.push(o),
                    Ok(None) => {}
                    // Counter exhaustion: nothing more can go out.
                    Err(_) => return,
                }
            }
            self.flush();
        }
    }

    /// The next due round of `CMD_LATENCY_RESET` on every link, like the
    /// session end's copies but spread over ticks ([`END_SPACING`] apart)
    /// so the stream does not block.
    fn send_latency_reset(&mut self, now: u64) {
        if self.resets_left == 0 || now < self.next_reset_us {
            return;
        }
        self.resets_left -= 1;
        self.next_reset_us = now + END_SPACING.as_micros() as u64;
        for i in 0..self.links.len() {
            // Not on a silent standby link (SWIRL-477).
            if self.uplink.link_dormant(self.links[i].id) {
                continue;
            }
            match self
                .uplink
                .latency_reset_on(self.links[i].id, self.reset_seen_ms)
            {
                Ok(Some(o)) => self.out.push(o),
                Ok(None) => {}
                Err(_) => return,
            }
        }
        self.flush();
    }

    pub(super) fn send_hello(&mut self, link_id: u8, now: u64) -> Result<(), Fatal> {
        if let Some(hello) = self.uplink.hello_on(link_id, now)? {
            self.out.push(hello);
            self.flush();
        }
        Ok(())
    }

    /// Each link's `LINK_HELLO`: every hello interval until its socket is
    /// answered, every reconnect interval while it is dead, and once when
    /// it comes back from dead.
    pub(super) fn link_hellos(&mut self, now: u64) -> Result<(), Fatal> {
        for i in 0..self.links.len() {
            let id = self.links[i].id;
            // A silent standby link is not dead: its state is left as it
            // was until it wakes.
            if self.links[i].hello_quiet(&self.uplink, now) {
                continue;
            }
            let alive = self.state != State::Connecting && self.uplink.link_alive(id, now);
            let l = &mut self.links[i];
            let mut due = false;
            if alive && l.lost {
                // Back from dead.
                l.lost = false;
                due = l.answered;
            }
            if !alive && l.was_alive {
                l.lost = true;
                l.next_hello_us = now;
            }
            l.was_alive = alive;
            let interval = if !l.answered {
                Some(self.hello_interval_us)
            } else if !alive {
                Some(self.reconnect_hello_us)
            } else {
                None
            };
            if let Some(iv) = interval
                && now >= l.next_hello_us
            {
                due = true;
                l.next_hello_us = now + iv;
            }
            if due {
                self.send_hello(id, now)?;
            }
        }
        Ok(())
    }

    pub(super) fn add_link(&mut self, mut l: DLink) -> Result<(), Fatal> {
        if self.uplink.add_link(l.id, l.kind).is_err() {
            // Checked in `Sender::add_link`; cannot happen.
            l.rx.join();
            return Ok(());
        }
        let now = self.now();
        l.next_hello_us = now;
        l.hello_since_us = now;
        self.links.push(l);
        self.link_hellos(now)
    }

    pub(super) fn remove_link(&mut self, link_id: u8) {
        if !self.uplink.remove_link(link_id) {
            return;
        }
        if let Some(i) = self.links.iter().position(|l| l.id == link_id) {
            let l = self.links.remove(i);
            l.rx.signal();
            // As in rebind: drop finished ones, or a stream whose links
            // come and go piles up a thread handle per cycle (SWIRL-445).
            self.retired_rx
                .retain(|t| t.handle.as_ref().is_some_and(|h| !h.is_finished()));
            self.retired_rx.push(l.rx);
        }
    }
}
