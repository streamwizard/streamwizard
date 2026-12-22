use super::*;

impl SessionOutput {
    /// Handles what came through the registration: attaches a caller
    /// ([`Self::attach`]) or takes over an older session's output
    /// ([`Handover`]). Returns whether the phone should be asked for a
    /// keyframe.
    pub fn incoming(&mut self, incoming: Incoming, registration: &Registration) -> bool {
        match incoming {
            Incoming::Caller(c) => self.attach(c, registration),
            Incoming::Handover(h) => self.adopt(h),
        }
    }

    /// Takes over the output of an older session of the same keys: its
    /// muxer goes on with this session's media (its timeline, continuity
    /// counters and PCR carry on; video at the next keyframe) and its
    /// callers stay connected. Not when this output is relayed TS or
    /// already sends to a caller of its own: then the handed-over callers
    /// are closed, so OBS reconnects (the behaviour before SWIRL-185).
    pub(super) fn adopt(&mut self, h: Handover) -> bool {
        let Handover {
            from,
            muxer,
            subscribers,
            clock,
            fill_fallback,
        } = h;
        let busy = self.subscribers.iter().any(|s| s.started);
        let Source::Mux(_) = &self.source else {
            Self::close_handed_over(self.session, from, subscribers, "relayed TS");
            return false;
        };
        if busy {
            Self::close_handed_over(
                self.session,
                from,
                subscribers,
                "the new session has callers",
            );
            return false;
        }
        let mut muxer = *muxer;
        // This session's alignment for its media.
        muxer.set_handover(self.handover);
        muxer.continue_with_new_source();
        let callers = subscribers.len();
        self.source = Source::Mux(muxer);
        self.clock = clock;
        self.fill_fallback = fill_fallback;
        self.apply_fill();
        // Capture times of the new session.
        self.outage.last_video_us = None;
        self.outage.since_us = None;
        self.subscribers.extend(subscribers);
        self.handovers_in += 1;
        self.last_out = Some(Instant::now());
        info!(
            session = %self.session,
            from = %from,
            callers,
            "SRT output: took over the output of the session before; its callers stay, the timeline goes on"
        );
        true
    }

    pub(super) fn close_handed_over(
        session: RouteOwner,
        from: RouteOwner,
        subs: Vec<Subscriber>,
        why: &str,
    ) {
        for s in &subs {
            s.counters.set_close_reason(CloseReason::KeyMoved);
        }
        info!(session = %session, from = %from, callers = subs.len(), reason = why, "SRT output: output of the session before not taken over; its callers closed");
    }

    /// A newer session took one of this registration's keys (after
    /// [`Registration::key_moved`]). When it took all of them and this
    /// output is muxed on the release clock (SWIRL-185), the output with
    /// its callers goes to
    /// that session ([`Handover`]), so OBS sees one stream; otherwise the
    /// callers of the moved keys are closed ([`Self::drop_moved`]).
    /// Returns how many callers were handed over or closed.
    pub fn key_moved(&mut self, registration: &Registration) -> usize {
        // Release clock only: capture times of two phone sessions have no
        // common timeline.
        if let Some((to, tx)) = self.handover_target(registration)
            && let Source::Mux(_) = &self.source
            && self.timestamps() == TimestampMode::Release
            && !self.subscribers.is_empty()
        {
            let fresh = TsMuxer::with_timestamps(self.feed_id(), self.timestamps());
            let Source::Mux(muxer) = std::mem::replace(&mut self.source, Source::Mux(fresh)) else {
                unreachable!("checked above");
            };
            self.apply_fill();
            let subscribers = std::mem::take(&mut self.subscribers);
            let n = subscribers.len();
            let h = Handover {
                from: self.session,
                muxer: Box::new(muxer),
                subscribers,
                clock: self.clock,
                fill_fallback: self.fill_fallback,
            };
            match tx.try_send(Incoming::Handover(h)) {
                Ok(()) => {
                    self.handovers_out += 1;
                    info!(session = %self.session, to = %to, callers = n, "SRT output: output keys moved to a newer session; output and callers handed over");
                }
                Err(e) => {
                    if let Incoming::Handover(h) = e.into_inner() {
                        Self::close_handed_over(
                            to,
                            self.session,
                            h.subscribers,
                            "the new session does not take it",
                        );
                    }
                }
            }
            return n;
        }
        self.drop_moved(registration)
    }

    /// The one route that took every key of `registration`, if there is
    /// one.
    pub(super) fn handover_target(
        &self,
        registration: &Registration,
    ) -> Option<(RouteOwner, mpsc::Sender<Incoming>)> {
        let r = lock(&registration.routes);
        let mut target: Option<(u64, RouteOwner, mpsc::Sender<Incoming>)> = None;
        for k in registration.keys.iter() {
            let route = r.current(k)?;
            if route.registration == registration.id {
                return None;
            }
            match &target {
                Some((id, ..)) if *id != route.registration => return None,
                Some(_) => {}
                None => target = Some((route.registration, route.session, route.tx.clone())),
            }
        }
        target.map(|(_, session, tx)| (session, tx))
    }

    pub(super) fn feed_id(&self) -> u8 {
        match &self.source {
            Source::Mux(m) => m.feed_id(),
            Source::Passthrough(_) => 0,
        }
    }

    pub(super) fn timestamps(&self) -> TimestampMode {
        match &self.source {
            Source::Mux(m) => m.timestamps(),
            Source::Passthrough(_) => TimestampMode::default(),
        }
    }

    /// Starts the sender thread of a new caller of `registration`. A caller
    /// whose key moved to another session while it was being accepted is
    /// handed on to that session instead (closing a just-accepted socket
    /// is not seen by a libsrt caller until its peer idle timeout).
    /// Returns whether it was attached here.
    pub fn attach(&mut self, caller: NewCaller, registration: &Registration) -> bool {
        if let Some(route) = registration.other_route(&caller.key.0) {
            let peer = caller.peer;
            match route.map(|(session, tx)| (session, tx.try_send(Incoming::Caller(caller)))) {
                Some((to, Ok(()))) => {
                    info!(session = %self.session, to = %to, peer = ?peer, "SRT output: output key moved while the caller was accepted; handed on");
                }
                _ => {
                    inc(&self.stats.srt_rejected);
                    info!(session = %self.session, peer = ?peer, "SRT output: output key moved while the caller was accepted; closed");
                }
            }
            return false;
        }
        let (tx, rx) = sync_channel::<Arc<[u8]>>(self.queue);
        let NewCaller {
            socket,
            peer,
            key,
            lead,
            slot,
        } = caller;
        // Accepted sockets inherit the listener's options; set it anyway so
        // a send can never stall the thread for long.
        let _ = socket.set_send_timeout(SEND_TIMEOUT);
        let stats = self.stats.clone();
        let session = self.session;
        let counters = Arc::new(QueueCounters::default());
        let thread_counters = counters.clone();
        let close_log = self.close_log.clone();
        let spawned = std::thread::Builder::new()
            .name(format!("srt-out-{}", socket.id()))
            .spawn(move || {
                // The caller counts against the caps while this thread runs.
                let _slot = slot;
                let (reason, sent) = send_loop(
                    &socket,
                    &rx,
                    &thread_counters,
                    (session, peer, &stats),
                    CALLER_STATS_EVERY,
                    lead,
                );
                if lock(&close_log).allow(Instant::now()) {
                    info!(session = %session, peer = ?peer, messages = sent, reason, "SRT output: caller closed");
                }
                // The socket closes here.
            });
        if spawned.is_err() {
            warn!(session = %self.session, "SRT output: could not start a sender thread; caller closed");
            return false;
        }
        self.subscribers.push(Subscriber {
            tx,
            peer,
            key,
            started: false,
            waiting_since: Instant::now(),
            dropped: 0,
            counters,
            audio_from: None,
            audio_dropping: false,
        });
        if self.attach_log.allow(Instant::now()) {
            info!(session = %self.session, peer = ?peer, callers = self.subscribers.len(), "SRT output: caller attached, waiting for a keyframe");
        }
        true
    }

    /// Closes the callers whose output key a newer session took (after
    /// [`Registration::key_moved`]), so OBS reconnects to that session.
    /// Callers of keys this registration still routes stay. Returns how
    /// many were closed.
    pub fn drop_moved(&mut self, registration: &Registration) -> usize {
        self.drop_unrouted(registration, CloseReason::KeyMoved)
    }

    /// Closes the callers whose output key a re-check took off this
    /// session ([`Registration::set_keys`], SWIRL-143), so OBS reconnects
    /// and is routed (or rejected) like any new caller. Callers of keys the
    /// registration still routes stay, untouched. Returns how many were
    /// closed.
    pub fn drop_removed(&mut self, registration: &Registration) -> usize {
        self.drop_unrouted(registration, CloseReason::KeyRemoved)
    }

    /// Closes the callers of keys `registration` no longer routes here.
    pub(super) fn drop_unrouted(
        &mut self,
        registration: &Registration,
        reason: CloseReason,
    ) -> usize {
        let current: Vec<&str> = {
            let r = lock(&registration.routes);
            registration
                .keys
                .iter()
                .filter(|k| {
                    r.current(k)
                        .is_some_and(|e| e.registration == registration.id)
                })
                .map(String::as_str)
                .collect()
        };
        let before = self.subscribers.len();
        let session = self.session;
        // Dropping a subscriber's queue ends its sender thread, which closes
        // the socket.
        self.subscribers.retain(|s| {
            let keep = current.contains(&s.key.0.as_str());
            if !keep {
                s.counters.set_close_reason(reason);
                match reason {
                    CloseReason::KeyRemoved => {
                        info!(session = %session, peer = ?s.peer, "SRT output: output key no longer the session's; caller closed");
                    }
                    _ => {
                        info!(session = %session, peer = ?s.peer, "SRT output: output key moved to a newer session; caller closed");
                    }
                }
            }
            keep
        });
        before - self.subscribers.len()
    }
}
