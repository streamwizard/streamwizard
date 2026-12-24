use super::approvals::Session;
use super::av_sync::AvSync;
use super::late_open::LateOpen;
use super::passphrase::{self, InUse, key_id};
use super::pending_source::SourceSlot;
use super::recheck::{Change, Link, Recheck};
use super::*;

/// Runs on a libsrt thread during the handshake: only cheap checks.
pub(super) fn handshake_filter(
    shared: Arc<Shared>,
    protocol: Protocol,
    front: Option<Arc<SrtlaFront>>,
) -> AcceptFilter {
    Arc::new(move |req: &ConnectRequest<'_>| {
        // The address the refused-key budget counts: none behind srtla_rec.
        let charged = match &front {
            Some(f) => req.peer.and_then(|p| f.creator_addr(p)),
            None => req.peer.filter(|_| protocol == Protocol::Srt),
        };
        let key = parse_stream_key(req.stream_id);
        let (counter, code, why) = if key.is_empty() {
            (
                &shared.stats.srt_in_rejected_streamid,
                RejectCode::BAD_REQUEST,
                "no stream key in the streamid",
            )
        } else if shared.stop.load(Ordering::SeqCst) || shared.busy() {
            (
                &shared.stats.srt_in_rejected_busy,
                RejectCode::OVERLOAD,
                "at the session cap or too many authorizations in flight",
            )
        } else if charged.is_some_and(|p| !lock(&shared.refused).allows(p.ip(), Instant::now())) {
            (
                &shared.stats.srt_in_rejected_rate_limited,
                RejectCode::OVERLOAD,
                "too many refused stream keys from this address",
            )
        } else if charged.is_some_and(|p| {
            !shared
                .pending_sources
                .take(req.socket, p.ip(), Instant::now())
        }) {
            // SWIRL-508: held until the authorize answers or the socket goes.
            (
                &shared.stats.srt_in_rejected_pending_source,
                RejectCode::OVERLOAD,
                "too many authorizations in flight from this address",
            )
        } else {
            // SWIRL-502: the key's cached passphrase (none on a miss: the
            // authorize enforces it); a miss or stale entry is looked up
            // meanwhile.
            let now = Instant::now();
            let id = key_id(key);
            let (pass, fetch) = shared.passphrases.handshake(&id, now);
            if fetch {
                passphrase::fetch(&shared, id, key, charged);
            }
            shared.passphrases.record(req.socket, pass.clone(), now);
            return Ok(pass);
        };
        inc(counter);
        if shared.log_allowed() {
            info!(peer = ?charged.or(req.peer), protocol = ?protocol, reason = why, "SRT input: sender rejected in the handshake");
        }
        Err(code)
    })
}

pub(super) fn accept_loop(
    listener: SrtListener,
    protocol: Protocol,
    shared: Arc<Shared>,
    front: Option<Arc<SrtlaFront>>,
) {
    let mut log = LogLimiter::new(5);
    while !shared.stop.load(Ordering::SeqCst) {
        let (socket, peer) = match listener.accept_timeout(ACCEPT_POLL) {
            Ok(Some(c)) => c,
            Ok(None) => continue,
            Err(e) => {
                if log.allow(Instant::now()) {
                    warn!(error = %e, protocol = ?protocol, "SRT input: accept failed");
                }
                std::thread::sleep(Duration::from_millis(50));
                continue;
            }
        };
        inc(&shared.stats.srt_in_accepted);
        let used = shared.passphrases.take(socket.id());
        // Given back when dropped: on every `continue` below, or by `connection`.
        let slot = shared.pending_sources.claim(socket.id());
        // The handshake check raced other handshakes; this one counts.
        if shared.busy() {
            inc(&shared.stats.srt_in_rejected_busy);
            if log.allow(Instant::now()) {
                info!(peer = ?peer, protocol = ?protocol, "SRT input: at capacity; sender closed");
            }
            continue;
        }
        // The front's group behind this caller. The internal listener is on
        // 127.0.0.1 and only the front's groups may call it.
        let group = front.as_ref().map(|f| peer.and_then(|p| f.claim(p)));
        if group.as_ref().is_some_and(Option::is_none) {
            inc(&shared.stats.srtla_callers_unclaimed);
            if log.allow(Instant::now()) {
                info!(peer = ?peer, "SRTLA front: caller of the internal listener is no group; closed");
            }
            continue;
        }
        let group = group.flatten();
        shared.pending.fetch_add(1, Ordering::SeqCst);
        let n = shared.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let s = shared.clone();
        let spawned = std::thread::Builder::new()
            .name(format!("srt-in-{n}"))
            .spawn(move || connection(s, socket, peer, protocol, n, group, used, slot));
        let mut threads = lock(&shared.threads);
        threads.retain(|t| !t.is_finished());
        match spawned {
            Ok(t) => threads.push(t),
            Err(_) => {
                shared.pending.fetch_sub(1, Ordering::SeqCst);
                warn!("SRT input: could not start a session thread; sender closed");
            }
        }
    }
}

/// Decrements a counter when dropped.
struct Count<'a>(&'a AtomicUsize);

impl Drop for Count<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// One of an account's [`SrtInputSettings::max_sessions_per_account`] slots,
/// given back when dropped.
struct KeySlot<'a> {
    shared: &'a Shared,
    user: String,
}

impl<'a> KeySlot<'a> {
    fn take(shared: &'a Shared, user: &str) -> Option<Self> {
        let mut map = lock(&shared.per_key);
        let n = map.entry(user.to_owned()).or_default();
        if *n >= shared.settings.max_sessions_per_account {
            return None;
        }
        *n += 1;
        Some(Self {
            shared,
            user: user.to_owned(),
        })
    }
}

impl Drop for KeySlot<'_> {
    fn drop(&mut self) {
        let mut map = lock(&self.shared.per_key);
        if let Some(n) = map.get_mut(&self.user) {
            *n -= 1;
            if *n == 0 {
                map.remove(&self.user);
            }
        }
    }
}

/// One sender: authorize, then relay until it goes.
#[allow(clippy::too_many_arguments)]
fn connection(
    shared: Arc<Shared>,
    socket: SrtSocket,
    peer: Option<SocketAddr>,
    protocol: Protocol,
    n: u64,
    group: Option<FrontGroup>,
    used: Option<SecretString>,
    slot: Option<SourceSlot>,
) {
    let _running = Running::new(shared.stats.clone());
    // Behind the front: the group's REG1 creator is the sender.
    let charge = protocol == Protocol::Srt || group.is_some();
    let peer = group.as_ref().and_then(|g| g.addr).or(peer);
    let pending = Count(&shared.pending);
    let owner = RouteOwner::SrtInput(n);
    let socket = match SrtReceiver::new(socket) {
        Ok(s) => s,
        Err(e) => {
            warn!(session = %owner, error = %e, "SRT input: could not set up the receive; sender closed");
            return;
        }
    };
    let (req, id) = {
        let sid = Zeroizing::new(socket.socket().stream_id().unwrap_or_default());
        let key = parse_stream_key(&sid);
        if key.is_empty() {
            inc(&shared.stats.srt_in_rejected_streamid);
            return;
        }
        let req = AuthorizeRequest {
            protocol,
            credential: Credential::StreamKey(SecretString::from(key)),
            // A listener on `::` sees IPv4 senders as mapped addresses.
            remote_ip: peer.map(|p| p.ip().to_canonical()),
        };
        (req, key_id(key))
    };
    debug!(session = %owner, peer = ?peer, protocol = ?protocol, "SRT input: sender connected, authorizing");
    let (tx, rx) = std::sync::mpsc::channel();
    let client = shared.control.client();
    let started = Instant::now();
    shared.runtime.spawn(async move {
        let answer = client.open_ingest_session(&req).await;
        let _ = tx.send((req, answer));
    });
    let answer = rx.recv();
    // Any answer (ok, refused, error, timeout) frees the source's slot.
    drop(slot);
    let auth_ms = started.elapsed().as_millis() as u64;
    let now = Instant::now();
    let mut session = match answer {
        Ok((_, Ok(auth))) => {
            shared.approvals.approve(id, (&auth).into(), started);
            if let Some(pass) = &auth.srt_passphrase {
                shared.passphrases.store(id, pass.clone(), now);
            }
            Session::Open(auth)
        }
        Ok((req, Err(e))) => {
            let approval = shared.approvals.get(&id, now);
            let Some(approval) = approval.filter(|_| e.is_unanswered()) else {
                if e.is_refusal() {
                    shared.approvals.refuse(&id, now);
                }
                rejected(&shared, &e, peer, charge, protocol, owner);
                return;
            };
            inc(&shared.stats.srt_in_remembered);
            if shared.log_allowed() {
                warn!(session = %owner, peer = ?peer, protocol = ?protocol, error = %error_chain(&e), "SRT input: rest-api does not answer; sender accepted on its stream key's last approval");
            }
            Session::Remembered(approval, req)
        }
        // The runtime is gone (process ending).
        Err(_) => return,
    };
    // `user=` on every line of this sender from here on (SWIRL-498).
    let span = tracing::info_span!(
        "srt_in",
        user = %session.user_id(),
        ingest_session = tracing::field::Empty
    )
    .entered();
    if let Some(id) = session.id() {
        span.record("ingest_session", id);
    }
    // SWIRL-502: the passphrase stays here, not in the report's copy.
    let pass = session.take_passphrase();
    if !passphrase::matches(&shared, &used, pass.as_ref(), owner, peer) {
        drop(pending);
        let _rt = shared.runtime.enter();
        session.end(&shared.control, protocol);
        return;
    }
    let Some(_slot) = KeySlot::take(&shared, session.user_id()) else {
        drop(pending);
        inc(&shared.stats.srt_in_rejected_per_key);
        // Slows a key holder's reconnect loop; never behind srtla_rec, whose one address all SRTLA senders share.
        if charge && let Some(p) = peer {
            lock(&shared.refused).charge(p.ip(), Instant::now());
        }
        if shared.log_allowed() {
            info!(session = %owner, peer = ?peer, protocol = ?protocol, max = shared.settings.max_sessions_per_account, "SRT input: account at its session cap; sender closed");
        }
        // Ends the ingest session the authorize just opened, as relay's end does.
        let _rt = shared.runtime.enter();
        session.end(&shared.control, protocol);
        return;
    };
    // The group timed out during the authorize: end the ingest session.
    if group.as_ref().is_some_and(|g| !g.authorize(owner)) {
        let _rt = shared.runtime.enter();
        session.end(&shared.control, protocol);
        return;
    }
    shared.sessions.fetch_add(1, Ordering::SeqCst);
    drop(pending);
    let _session = Count(&shared.sessions);
    inc(&shared.stats.srt_in_sessions);
    // A missing field (older rest-api): the handshake's passphrase.
    let in_use = InUse {
        id,
        user_id: session.user_id().to_owned(),
        pass: pass.unwrap_or(used),
    };
    relay(
        &shared,
        socket,
        peer,
        protocol,
        owner,
        session,
        auth_ms,
        group.as_ref(),
        in_use,
    );
}

/// `charge`: `peer` is the sender's own address (not srtla_rec's).
fn rejected(
    shared: &Shared,
    e: &ControlError,
    peer: Option<SocketAddr>,
    charge: bool,
    protocol: Protocol,
    owner: RouteOwner,
) {
    if e.is_transient() {
        inc(&shared.stats.srt_in_auth_failed);
        if shared.log_allowed() {
            warn!(session = %owner, peer = ?peer, protocol = ?protocol, error = %error_chain(e), "SRT input: control plane unavailable; sender rejected (fail closed)");
        }
        return;
    }
    inc(&shared.stats.srt_in_auth_refused);
    // Only a wrong key is the sender's doing.
    if e.is_wrong_key()
        && charge
        && let Some(p) = peer
    {
        lock(&shared.refused).charge(p.ip(), Instant::now());
    }
    if shared.log_allowed() {
        info!(session = %owner, peer = ?peer, protocol = ?protocol, error = %error_chain(e), "SRT input: sender not authorized; closed");
    }
}

#[allow(clippy::too_many_arguments)]
fn relay(
    shared: &Shared,
    socket: SrtReceiver,
    peer: Option<SocketAddr>,
    protocol: Protocol,
    owner: RouteOwner,
    session: Session,
    auth_ms: u64,
    srtla: Option<&FrontGroup>,
    pass: InUse,
) {
    let latency = socket.socket().latency().unwrap_or(shared.settings.latency);
    let settings = &shared.settings;
    let remux = settings.relay == RelayMode::Remux;
    let routed = match &shared.output {
        Some(out) if !session.output_keys().is_empty() => {
            let (registration, callers) = out.register(owner, session.output_keys());
            Some((registration, callers, out.queue(), out.caller_lead()))
        }
        _ => None,
    };
    // Passthrough (`SWL_SRT_RELAY=passthrough`): this thread relays. Remux:
    // the release thread muxes, and serves the callers (SWIRL-186).
    let (mut passthrough, relay_output) = match routed {
        Some((registration, callers, queue, lead)) if remux => {
            let out = SessionOutput::new(owner, queue, shared.stats.clone())
                .with_timestamps(TimestampMode::Release)
                .with_video_outage(settings.video_outage)
                .with_handover(HandoverConfig::new(
                    settings.handover_grid,
                    settings.handover_early,
                    lead,
                ));
            let r = RelayOutput {
                out,
                registration,
                callers,
                gate: settings.gate,
            };
            (None, Some(r))
        }
        Some((registration, callers, queue, _)) => {
            let out = SessionOutput::passthrough(owner, queue, shared.stats.clone(), settings.gate)
                .with_video_outage(settings.video_outage);
            (Some((out, registration, callers)), None)
        }
        None => (None, None),
    };
    let remuxed = relay_output.is_some();
    // Sampled before the first message: srctime is on libsrt's clock.
    let clock = SrtClock::now();
    let plugin = shared
        .plugin
        .as_ref()
        .and_then(|hub| hub.register_feed(owner, session.output_keys(), latency));
    let plugin_feed = plugin.is_some();
    let recheck_now = plugin.as_ref().map(|p| p.recheck_wanted());
    let mut feed = if plugin.is_some() || relay_output.is_some() {
        let parts = FeedParts {
            plugin,
            relay: relay_output,
            hold: settings.plugin_hold,
            latency,
            clock,
            stats_interval: settings.stats_interval,
        };
        match SrtFeed::start(owner, parts, shared.stats.clone()) {
            Ok(p) => Some(p),
            Err(e) => {
                warn!(session = %owner, error = %e, "SRT input: could not start the release thread; no plugin feed and no remuxed SRT output");
                None
            }
        }
    } else {
        None
    };
    info!(
        session = %owner,
        ingest_session = session.id(),
        peer = ?peer,
        protocol = ?protocol,
        output_keys = session.output_keys().len(),
        routed = remuxed || passthrough.is_some(),
        relay = if remuxed { "remux" } else { "passthrough" },
        plugin_feed = plugin_feed && feed.is_some(),
        latency_ms = latency.as_millis() as u64,
        authorize_ms = auth_ms,
        "SRT input: session started"
    );
    let output_keys = Zeroizing::new(session.output_keys().to_vec());
    let (link, mut report) = match session {
        Session::Open(auth) => {
            let _rt = shared.runtime.enter();
            let id = auth.session_id.clone();
            (
                Link::Open(id),
                Some(shared.control.authorized(auth, protocol)),
            )
        }
        Session::Remembered(_, req) => (Link::Opening(LateOpen::start(shared, req)), None),
    };
    let mut recheck = Recheck::new(
        link,
        &output_keys,
        settings.recheck_interval,
        recheck_now,
        pass,
    );
    let moved = passthrough.as_ref().map(|(_, r, _)| r.key_moved());
    let interval = shared.control.config().stats_interval;
    let start = Instant::now();
    let mut next_stats = start + interval;
    let (mut window_start, mut window_bytes, mut total_bytes) = (start, 0u64, 0u64);
    let mut av = AvSync::default();
    let mut buf = [0u8; 1500];
    // Set when the sender is gone: what libsrt still holds of its last
    // latency comes out at its play time until then (SWIRL-335).
    let mut tail_until = None;
    let reason = loop {
        if shared.stop.load(Ordering::SeqCst) {
            break "shutdown";
        }
        let received = socket.recv_with_time(&mut buf, RECV_POLL);
        if let Some((out, reg, rx)) = passthrough.as_mut() {
            // OBS callers that came while waiting get this message already.
            while let Ok(c) = rx.try_recv() {
                out.incoming(c, reg);
            }
            if let Some(n) = moved.as_deref()
                && take_notification(n)
            {
                // A newer session (a reconnect of this sender, or a phone
                // of the same account) took an output key: its OBS callers
                // go there.
                out.drop_moved(reg);
            }
        }
        match received {
            Ok(r) if r.len == 0 => {}
            Ok(r) => {
                let len = r.len;
                total_bytes += len as u64;
                window_bytes += len as u64;
                inc(&shared.stats.srt_in_messages);
                add(&shared.stats.srt_in_bytes, len as u64);
                // The passthrough first, unchanged; then the release thread.
                if let Some((out, reg, _)) = passthrough.as_mut() {
                    // The first relayed message supersedes older sessions
                    // of its keys (SWIRL-137).
                    reg.supersede_older();
                    out.on_ts(&buf[..len]);
                }
                if let Some(p) = feed.as_mut() {
                    p.on_message(&buf[..len], r.srctime_us, r.pktseq, Instant::now());
                }
                av.feed(&buf[..len]);
            }
            Err(e) if e.kind() == ErrorKind::Timeout => {}
            Err(e) if e.kind() == ErrorKind::Disconnected => {
                let now = Instant::now();
                let until = *tail_until.get_or_insert(now + latency + TAIL_SLACK);
                // Nothing more to read: the sender's last message, or the
                // last one before a hole (module docs, "End").
                if now >= until || socket.buffered().unwrap_or(0) == 0 {
                    break "sender disconnected";
                }
                std::thread::sleep(TAIL_POLL);
            }
            Err(e) => {
                debug!(session = %owner, error = %e, "SRT input: receive failed");
                break "receive failed";
            }
        }
        let now = Instant::now();
        // A broken connection has no `srt_bstats`; the end report follows.
        if now >= next_stats && tail_until.is_none() {
            let s = socket.socket().bstats(true).ok();
            let mut sample = srt_stats(
                window_bytes,
                now.saturating_duration_since(window_start),
                s.as_ref(),
                latency,
            );
            av.sample(&mut sample);
            sample.srtla = srtla.and_then(FrontGroup::report);
            if let Some(g) = &sample.srtla {
                (sample.links, sample.links_alive) =
                    (Some(g.links_total as u64), Some(g.links_active as u64));
            }
            if let Some(report) = &report {
                report.stats(sample);
            }
            (window_start, window_bytes) = (now, 0);
            next_stats = (next_stats + interval).max(now);
        }
        // SWIRL-457: the session is looked up again; a 404 ends it.
        if tail_until.is_none() {
            match recheck.poll(shared, owner, now) {
                Some(Change::Revoked) => break "revoked",
                Some(Change::Opened(auth)) => {
                    let _rt = shared.runtime.enter();
                    report = Some(shared.control.authorized(auth, protocol));
                }
                Some(Change::Keys(keys)) => {
                    if let Some((out, reg, _)) = passthrough.as_mut() {
                        reg.set_keys(&keys);
                        out.drop_removed(reg);
                    }
                    if let Some(p) = feed.as_ref() {
                        p.set_keys(keys);
                    }
                }
                None => {}
            }
        }
    };
    let duration = start.elapsed();
    let pass = passthrough
        .as_ref()
        .and_then(|(o, ..)| o.passthrough_stats());
    let callers_left = passthrough.as_ref().map(|(o, ..)| o.callers());
    // ingest-media's order: unregister, close the OBS callers, then end.
    // The release thread releases what it holds (at most its offset, on
    // schedule; at once on shutdown), then the plugin feed goes offline; a
    // remuxed output keeps its callers (filling) until then, so a sender
    // that reconnects at once takes it over, and unregisters at its end.
    let passthrough = passthrough.map(|(out, registration, callers)| {
        drop(registration);
        (out, callers)
    });
    // A revoked session's queue is not released any more.
    let closing = feed.map(|p| p.close(matches!(reason, "shutdown" | "revoked")));
    drop(passthrough);
    drop(socket);
    let kbps = average_kbps(total_bytes, duration);
    let report = report.or_else(|| {
        let _rt = shared.runtime.enter();
        Some(shared.control.authorized(recheck.stop()?, protocol))
    });
    // No reason: libsrt does not say whether the sender closed or timed out.
    if let Some(report) = report {
        report.end(kbps, None);
    }
    let feed = closing.map(|c| c.join());
    inc(&shared.stats.srt_in_sessions_ended);
    let relay = feed.and_then(|f| f.relay);
    let pass = pass.or(relay.and_then(|r| r.pass)).unwrap_or_default();
    let ts = relay.filter(|r| r.fallback.is_none()).map(|r| r.out);
    info!(
        session = %owner,
        reason,
        duration_s = duration.as_secs(),
        bytes = total_bytes,
        avg_kbps = kbps.unwrap_or(0),
        relay = match relay {
            Some(r) if r.fallback.is_none() => "remux",
            _ => "passthrough",
        },
        relay_fallback = relay.and_then(|r| r.fallback),
        callers = callers_left.or(relay.map(|r| r.out.callers)),
        gate_starts = pass.gate_starts,
        plain_starts = pass.plain_starts,
        random_access = pass.gate.random_access,
        unaligned = pass.gate.unaligned,
        video_outages = pass.video_outages + relay.map_or(0, |r| r.out.video_outages),
        ts_video_frames = ts.map(|o| o.video_frames),
        ts_audio_frames = ts.map(|o| o.audio_frames),
        ts_audio_silence_frames = ts.map(|o| o.audio_silence_frames),
        ts_audio_gaps_unfilled = ts.map(|o| o.audio_gaps_unfilled),
        ts_audio_resyncs = ts.map(|o| o.audio_resyncs),
        ts_audio_drift_dropped = ts.map(|o| o.audio_drift_dropped),
        ts_audio_drift_inserted = ts.map(|o| o.audio_drift_inserted),
        ts_audio_fill_frames = ts.map(|o| o.audio_fill_frames),
        ts_video_fills = ts.map(|o| o.video_fills),
        ts_video_fill_frames = ts.map(|o| o.video_fill_frames),
        ts_handovers_in = ts.map(|o| o.handovers_in),
        ts_handovers_out = ts.map(|o| o.handovers_out),
        remux_late_dropped = relay.map(|r| r.late_dropped),
        release_steps_up = feed.map(|f| f.sched.steps_up),
        release_steps_down = feed.map(|f| f.sched.steps_down),
        release_step_skipped = feed.map(|f| f.sched.step_skipped),
        plugin_frames = feed.map(|f| f.frames),
        plugin_video_gaps = feed.map(|f| f.video_gaps),
        plugin_keyframe_requests = feed.map(|f| f.keyframe_requests),
        plugin_hold_now_ms = feed.map(|f| f.sched.hold_now_us / 1000),
        plugin_start_ms = feed.map(|f| f.sched.start_us / 1000),
        plugin_start_capped = feed.map(|f| f.sched.start_capped),
        plugin_start_spread_ms = feed.map(|f| f.sched.start_spread_us / 1000),
        plugin_late_frames = feed.map(|f| f.sched.late),
        plugin_slew_up_ms = feed.map(|f| f.sched.slew_up_us / 1000),
        plugin_slew_down_ms = feed.map(|f| f.sched.slew_down_us / 1000),
        plugin_discontinuities = feed.map(|f| f.sched.discontinuities),
        plugin_start_skipped = feed.map(|f| f.sched.start_skipped),
        plugin_overflow = feed.map(|f| f.sched.overflow + f.channel_dropped),
        plugin_jitter_max_us = feed.map(|f| f.jitter_max_us),
        plugin_jitter_mean_us = feed.map(|f| f.jitter_mean_us),
        plugin_audio_drift_dropped = feed.map(|f| f.audio.drift_dropped),
        plugin_audio_drift_inserted = feed.map(|f| f.audio.drift_inserted),
        plugin_audio_resyncs = feed.map(|f| f.audio.resyncs),
        lost_messages = feed.map(|f| f.lost_messages),
        ts_cc_errors = feed.map(|f| f.demux.cc_errors),
        ts_discontinuities = feed.map(|f| f.demux.discontinuities),
        ts_reordered_frames = feed.map(|f| f.demux.reordered_frames),
        ts_reorder_dropped = feed.map(|f| f.demux.reorder_dropped),
        "SRT input: session ended"
    );
}
