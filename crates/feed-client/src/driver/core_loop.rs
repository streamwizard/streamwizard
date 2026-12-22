// SPDX-License-Identifier: MIT
use super::*;

impl Core {
    pub(super) fn now(&self) -> u64 {
        self.epoch.elapsed().as_micros() as u64
    }

    pub(super) fn run(mut self, rx: mpsc::Receiver<Cmd>) {
        let result = catch_unwind(AssertUnwindSafe(|| self.event_loop(&rx)));
        let run = match result {
            Ok(true) => RunState::Stopped,
            Ok(false) | Err(_) => RunState::Failed,
        };
        self.shared.stop.store(true, Ordering::Relaxed);
        self.rx_stop.store(true, Ordering::Relaxed);
        self.publish(run);
        self.shared.finished.store(true, Ordering::Release);
        if run == RunState::Failed {
            // The callbacks may be what panicked; catch a second panic too.
            let _ = catch_unwind(AssertUnwindSafe(|| self.callbacks.on_failed()));
        }
        // `self.callbacks` drops here, on this thread.
    }

    pub(super) fn publish(&self, run: RunState) {
        let mut p = self
            .shared
            .published
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        *p = ClientStats {
            run,
            connection: self.downlink.connection(),
            downlink: self.downlink.stats(),
            send_errors: self.send_errors,
            rx_dropped: 0,
            srtt_us: self.downlink.srtt_us(),
        };
    }

    /// `true` on a stop, `false` when sealing failed (counter exhausted).
    pub(super) fn event_loop(&mut self, rx: &mpsc::Receiver<Cmd>) -> bool {
        loop {
            if self.shared.stop.load(Ordering::Relaxed) {
                return true;
            }
            let now = self.now();
            if self.fail_at.is_some_and(|t| now >= t)
                || self.downlink.poll(now, &mut self.out).is_err()
            {
                return false;
            }
            self.flush();
            while let Some(ev) = self.downlink.poll_event() {
                if self.shared.stop.load(Ordering::Relaxed) {
                    return true;
                }
                match ev {
                    Event::Connection(c) => self.callbacks.on_connection(c),
                    Event::State { slot, state } => self.callbacks.on_feed_state(slot, state),
                    Event::Frame(f, clock) => {
                        // The age at the call, not at the release.
                        let timing = FrameTiming::at(&clock, self.now());
                        self.callbacks.on_frame(&f, &timing);
                    }
                }
            }
            self.publish(RunState::Running);
            let now = self.now();
            let next = self
                .downlink
                .next_timeout()
                .min(self.fail_at.unwrap_or(u64::MAX));
            let wait = if next > now {
                Duration::from_micros(next - now)
            } else {
                MIN_WAIT
            };
            match rx.recv_timeout(wait) {
                Ok(Cmd::Stop) | Err(RecvTimeoutError::Disconnected) => return true,
                Ok(Cmd::Datagram(mut bytes)) => {
                    self.shared.queued_datagrams.fetch_sub(1, Ordering::Relaxed);
                    let now = self.now();
                    let _ = self.downlink.on_datagram(&mut bytes, now);
                    // Take what else is queued before the timers run.
                    while let Ok(cmd) = rx.try_recv() {
                        match cmd {
                            Cmd::Datagram(mut b) => {
                                self.shared.queued_datagrams.fetch_sub(1, Ordering::Relaxed);
                                let _ = self.downlink.on_datagram(&mut b, now);
                            }
                            Cmd::Subscribe(e) => self.subscribe(e),
                            Cmd::Keyframe(slot) => self.request_keyframe(slot),
                            #[cfg(feature = "fault-injection")]
                            Cmd::FailAfter(after) => self.fail_after(after),
                            Cmd::Stop => return true,
                        }
                    }
                }
                Ok(Cmd::Subscribe(e)) => self.subscribe(e),
                Ok(Cmd::Keyframe(slot)) => self.request_keyframe(slot),
                #[cfg(feature = "fault-injection")]
                Ok(Cmd::FailAfter(after)) => self.fail_after(after),
                Err(RecvTimeoutError::Timeout) => {}
            }
        }
    }

    pub(super) fn subscribe(&mut self, entries: Vec<Subscription>) {
        let now = self.now();
        // Validated by `Client::set_subscriptions`.
        let _ = self.downlink.set_subscriptions(entries, now);
    }

    pub(super) fn request_keyframe(&mut self, slot: u8) {
        let now = self.now();
        self.downlink.request_keyframe(slot, now);
    }

    #[cfg(feature = "fault-injection")]
    pub(super) fn fail_after(&mut self, after: Duration) {
        self.fail_at = Some(self.now().saturating_add(after.as_micros() as u64));
    }

    pub(super) fn flush(&mut self) {
        for d in self.out.drain(..) {
            if self.socket.send_to(&d, self.remote).is_err() {
                self.send_errors += 1;
            }
        }
    }
}
