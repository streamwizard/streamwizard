use super::*;

/// Stops a sender off the runtime (joining its threads blocks up to
/// ~100 ms) and returns its final stats.
async fn stop_sender(sender: Sender) -> sender::Stats {
    tokio::task::spawn_blocking(move || sender.stop())
        .await
        .expect("sender stop does not panic")
}

/// The new session's ingest address.
async fn ingest_addr(req: &SessionRequest, issued: &IssuedSession) -> Option<SocketAddr> {
    if let Some(a) = req.to_override {
        return Some(a);
    }
    let (host, port) = issued.ingest.first()?;
    tokio::net::lookup_host((host.as_str(), *port))
        .await
        .ok()?
        .next()
}

type RequestTask = tokio::task::JoinHandle<Result<IssuedSession, CreateError>>;
type RenewTask = tokio::task::JoinHandle<Result<RenewedSession, RenewError>>;

/// Renewal state of a run (see [`sender::renewal`]).
struct Renew {
    req: Arc<SessionRequest>,
    policy: Renewal,
    /// The request in flight: its ticket and session.
    task: Option<(RenewTicket, SessionId, RenewTask)>,
    /// The 401 error was logged (once per run).
    refused_logged: bool,
}

/// Recovery state of a run (see [`sender::recovery`]).
struct Recover {
    req: Arc<SessionRequest>,
    policy: Recovery,
    task: Option<RequestTask>,
}

/// Streams `config.frames` to the ingest through the app's sender
/// ([`sender::Sender`], its own thread and a std UDP socket). See the
/// module docs.
///
/// 1. The sender sends `LINK_HELLO` every 100 ms until an authentic
///    datagram from the ingest arrives (the first one makes the ingest look
///    the session up).
/// 2. Each frame is handed over at its (scaled) media time, with the
///    capture time on the sender's clock (`clock`, CLOCK_BOOTTIME); the sender
///    answers `ACK`, `NACK` and `PROBE` and retransmits. With
///    [`FakePhoneConfig::recovery`], a session the ingest stops answering
///    is replaced as the app does (§6): a new session from rest-api, the
///    old sender stopped, a new one started, and frames skipped until the
///    next keyframe group (the fake phone's keyframe request: it cannot
///    encode one).
/// 3. After the last frame, waits until everything is ACKed or past its
///    deadline (one latency budget), then stops the sender.
pub async fn run(config: FakePhoneConfig) -> Result<FakePhoneReport, FakePhoneError> {
    let FakePhoneConfig {
        mut to,
        bind,
        session_id,
        secret,
        frames,
        speed,
        loss,
        drop_first_data,
        withhold_frames,
        seed,
        reliability,
        link_id,
        link_kind,
        feed_id,
        rebind_after_frames,
        handshake_timeout,
        clock,
        clock_ppm,
        recovery,
        recovery_config,
        renew: renew_on,
        renewal_config,
        session_expiry,
        outages,
        video_gaps,
        mutes,
        adaptive,
        pacing,
        pacing_rate_kbps,
        tolerate_drops,
        frame_trace,
        links,
        link_shares,
        link_limits,
        latency_resets,
        privacy,
    } = config;
    let (edits, mute_unsupported) = plan_edits(&frames, &video_gaps, &mutes, adaptive.is_some());
    if mute_unsupported > 0 {
        warn!(
            frames = mute_unsupported,
            "fake phone: no silent frame for this audio config (AAC-LC, 1 or 2 channels only); \
             those frames are sent unmuted"
        );
    }
    let speed = if speed.is_finite() && speed > 0.0 {
        speed
    } else {
        1.0
    };
    if clock_ppm.abs() > MAX_CLOCK_PPM {
        return Err(FakePhoneError::ClockPpm(clock_ppm));
    }
    // Kept until the run ends: the senders read it.
    let skewed_clock = match clock_ppm {
        0 => None,
        ppm => Some(SkewedClock::take(clock, ppm)?),
    };
    let clock = skewed_clock.as_ref().map_or(clock, SkewedClock::clock);
    // Real time per phone-clock time.
    let rate = 1.0 + clock_ppm as f64 * 1e-6;
    let link_epoch = Arc::new(OnceLock::new());
    let shapers = links
        .iter()
        .enumerate()
        .map(|(i, l)| {
            Shaper::start(
                l.clone(),
                to,
                seed ^ (0x5eed_0000 + i as u64),
                link_epoch.clone(),
            )
        })
        .collect::<std::io::Result<Vec<_>>>()
        .map_err(FakePhoneError::Link)?;
    let params = SenderParams {
        bind,
        reliability,
        link_id,
        link_kind,
        feed_id,
        clock,
        loss,
        drop_first_data,
        seed,
        pacing,
        pacing_rate_kbps,
        outage: Arc::new(AtomicBool::new(false)),
        frame_trace,
        link_kinds: links.iter().map(|l| l.kind).collect(),
        shapers,
        link_shares: Mutex::new(Vec::new()),
        link_limits,
    };
    let started = Instant::now();
    info!(
        session = %session_id,
        latency_ms = reliability.latency_us / 1000,
        adaptive = adaptive.is_some(),
        clock_ppm,
        "fake phone: starting"
    );
    let mut encoder = adaptive.map(|cfg| Encoder::new(cfg, &frames, seed));
    let mut sender = params.start(
        session_id,
        secret,
        reliability.latency_us,
        to,
        0,
        withhold_frames.clone(),
        Some(handshake_timeout),
        encoder.as_ref(),
    )?;
    let mut report = FakePhoneReport::default();
    let mut current = SessionRun {
        id: session_id,
        latency_us: reliability.latency_us,
        started,
        first_answer: None,
        stats: sender::Stats::default(),
        frame_trace: sender.frame_trace_path().map(Path::to_path_buf),
    };

    // 1. Handshake.
    loop {
        let st = sender.stats();
        match st.state {
            State::Connecting => {}
            State::Failed if st.fail_reason == sender::FailReason::NoAnswer => {
                return Err(FakePhoneError::NoAnswer(handshake_timeout));
            }
            State::Failed => return Err(FakePhoneError::Failed(st.fail_reason)),
            _ => break,
        }
        tokio::time::sleep(Duration::from_millis(2)).await;
    }

    // 2. Stream.
    let stream_start = tokio::time::Instant::now();
    let base_us = clock();
    report.capture_base_us = base_us;
    let scaled = |ts: u64| (ts as f64 / speed) as u64;
    // When the phone clock has advanced `scaled(ts)`, in real time.
    let real = |ts: u64| Duration::from_secs_f64(ts as f64 / speed / rate / 1e6);
    let mut recover = recovery.map(|req| Recover {
        req: Arc::new(req),
        policy: Recovery::new(recovery_config, base_us, Some(base_us)),
        task: None,
    });
    // A monotonic instant on the phone clock.
    let clock_at =
        |t: Instant| clock().saturating_sub(u64::try_from(t.elapsed().as_micros()).unwrap_or(0));
    let mut renew = recover.as_ref().filter(|_| renew_on).map(|rec| {
        let mut policy = Renewal::new(renewal_config);
        match session_expiry {
            Some(e) => policy.session_started(clock_at(e.answered), e.expires_in),
            None => info!(
                session = %session_id,
                "fake phone: the first session's expiry is unknown; it is not renewed"
            ),
        }
        Renew {
            req: rec.req.clone(),
            policy,
            task: None,
            refused_logged: false,
        }
    });
    let mut in_outage = false;
    // The next of `link_shares` to apply, of `latency_resets` to send.
    let mut next_shares = 0;
    let mut next_reset = 0;
    let mut next_privacy = 0;
    // Video gaps and mutes as they happen, for the log.
    let mut in_video_gap = false;
    let mut in_mute = false;
    // After a switch: skip frames until the next keyframe group.
    let mut await_keyframe = false;
    let mut last_ts = 0;
    let mut rebound = false;
    let stream_start_std = stream_start.into_std();
    report.stream_started = Some(stream_start_std);
    let _ = link_epoch.set(stream_start_std);
    if let Some(e) = &encoder {
        report.bitrate_applied.push((Duration::ZERO, e.kbps));
    }
    for (index, f) in frames.iter().enumerate() {
        if rebind_after_frames == Some(index) {
            // Queued in order with the frames: the link announces itself
            // from the new address before this frame.
            sender.rebind();
            rebound = true;
        }
        tokio::time::sleep_until(stream_start + real(f.ts_us)).await;
        last_ts = f.ts_us;

        let elapsed = stream_start.elapsed();
        while let Some((_, shares)) = link_shares
            .get(next_shares)
            .filter(|(at, _)| elapsed >= *at)
        {
            next_shares += 1;
            sender.set_link_shares(shares);
            info!(?shares, "fake phone: link shares");
            *params
                .link_shares
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = shares.clone();
        }
        while latency_resets
            .get(next_reset)
            .is_some_and(|&at| elapsed >= at)
        {
            next_reset += 1;
            sender.reset_latency();
            info!("fake phone: back to normal delay");
        }
        while let Some(&(_, scene)) = privacy.get(next_privacy).filter(|(at, _)| elapsed >= *at) {
            next_privacy += 1;
            sender.set_privacy(scene);
            info!(on = scene.is_some(), "fake phone: privacy");
        }
        let ingest_ms = sender.stats().ingest_latency_ms;
        if ingest_ms != report.ingest_latency_ms.last().map_or(0, |&(_, ms)| ms) {
            report.ingest_latency_ms.push((elapsed, ingest_ms));
        }
        let outage_now = outages
            .iter()
            .any(|&(s, len)| elapsed >= s && elapsed < s + len);
        if outage_now != in_outage {
            in_outage = outage_now;
            params.outage.store(outage_now, Ordering::Relaxed);
            info!(outage = outage_now, "fake phone: simulated network outage");
        }
        if let Some(rec) = &mut recover {
            rec.policy.on_network(!in_outage, clock());
            let st = sender.stats();
            rec.policy.on_state(st.state, clock());
            if current.first_answer.is_none() && st.handshake_us > 0 {
                current.first_answer =
                    Some(current.started + Duration::from_micros(st.handshake_us));
            }
            if rec.task.as_ref().is_some_and(|t| t.is_finished()) {
                let task = rec.task.take().expect("checked");
                let mut retry_after = None;
                // Without a definite answer rest-api may have created a
                // session and revoked ours (SWIRL-496).
                let mut unknown = true;
                let result = match task.await {
                    Ok(Err(CreateError::Status(s @ StatusCode::UNAUTHORIZED))) => {
                        rec.policy.pause();
                        // The fake phone has no login to refresh: stop.
                        stop_sender(sender).await;
                        return Err(FakePhoneError::NotSignedIn(s));
                    }
                    Ok(r) => r.map_err(|e| {
                        if let CreateError::RateLimited { retry_after: r } = &e {
                            retry_after = *r;
                        }
                        unknown = match &e {
                            CreateError::Request(_) => true,
                            CreateError::Status(s) => {
                                s.is_server_error() && *s != StatusCode::SERVICE_UNAVAILABLE
                            }
                            CreateError::LiveElsewhere => {
                                report.live_elsewhere = true;
                                false
                            }
                            CreateError::BadUrl
                            | CreateError::BadCredential
                            | CreateError::RateLimited { .. } => false,
                            // A body we cannot use: the session may exist.
                            CreateError::InvalidBody(_)
                            | CreateError::InvalidSecret(_)
                            | CreateError::InvalidField
                            | CreateError::InvalidLatency(_) => true,
                        };
                        crate::error_chain(&e)
                    }),
                    Err(e) => Err(e.to_string()),
                };
                let issued = match result {
                    Ok(issued) => match ingest_addr(&rec.req, &issued).await {
                        Some(addr) => Ok((issued, addr)),
                        None => Err("the new session lists no reachable ingest".to_owned()),
                    },
                    Err(e) => Err(e),
                };
                match issued {
                    Ok((issued, addr)) => {
                        // The old secret goes with the old sender (§4.3).
                        // No session end: the new session takes the output
                        // over, the old one idles out (SWIRL-137).
                        sender.skip_end();
                        current.stats = stop_sender(sender).await;
                        report.sessions.push(current);
                        to = addr;
                        let n = report.sessions.len() as u64;
                        // The new session's own budget: the one its
                        // ingest gets from the lookup.
                        let latency_us = issued.latency_us();
                        info!(
                            session = %issued.id,
                            ingest = %to,
                            latency_ms = latency_us / 1000,
                            "fake phone: switching to a new session"
                        );
                        if issued.latency_ms.is_none() {
                            warn!(
                                session = %issued.id,
                                "fake phone: the session response has no latency_ms (older \
                                 rest-api?); using the 2000 ms fallback"
                            );
                        }
                        let started = Instant::now();
                        let expiry = issued.expiry();
                        let IssuedSession { id, secret, .. } = issued;
                        sender = params.start(
                            id,
                            secret,
                            latency_us,
                            to,
                            n,
                            BTreeSet::new(),
                            None,
                            encoder.as_ref(),
                        )?;
                        rec.policy.session_started(clock());
                        if let Some(rn) = &mut renew {
                            // The old session's renewal is moot.
                            if let Some((_, _, task)) = rn.task.take() {
                                task.abort();
                            }
                            rn.policy
                                .session_started(clock_at(expiry.answered), expiry.expires_in);
                        }
                        current = SessionRun {
                            id,
                            latency_us,
                            started,
                            first_answer: None,
                            stats: sender::Stats::default(),
                            frame_trace: sender.frame_trace_path().map(Path::to_path_buf),
                        };
                        await_keyframe = true;
                    }
                    Err(e) => {
                        report.session_request_failures += 1;
                        warn!(error = %e, "fake phone: new session request failed");
                        if report.live_elsewhere {
                            rec.policy.live_elsewhere();
                        } else if unknown {
                            rec.policy.request_unknown(clock());
                        } else {
                            rec.policy.request_failed(clock(), retry_after);
                        }
                    }
                }
            }
            if rec.policy.should_request(clock()) {
                rec.policy.request_started();
                report.session_requests += 1;
                info!("fake phone: no answer from the ingest, requesting a new session");
                let req = rec.req.clone();
                rec.task = Some(tokio::spawn(async move {
                    create_session(
                        &req.base_url,
                        &req.access_token,
                        &req.stream_key,
                        req.latency_ms,
                        req.stream_id.as_deref().map(|stream_id| StreamClaim {
                            stream_id,
                            recovering: true,
                        }),
                    )
                    .await
                }));
            }
            if let Some(rn) = &mut renew {
                renewal_step(rn, &sender, current.id, clock, clock_at).await;
            }
        }

        let edit = edits[index];
        let media_s = f.ts_us as f64 / 1e6;
        if f.frame_type.is_video() {
            let gap_now = edit == Edit::Withhold;
            if gap_now != in_video_gap {
                in_video_gap = gap_now;
                if gap_now {
                    info!(media_s, "fake phone: video gap starts (no video frames)");
                }
            }
        } else if f.frame_type == FrameType::Audio {
            let mute_now = matches!(edit, Edit::Mute(_));
            if mute_now != in_mute {
                in_mute = mute_now;
                info!(media_s, muted = mute_now, "fake phone: audio mute marker");
            }
        }
        let mut restart_video = false;
        let mut audio_override: Option<&[u8]> = None;
        match edit {
            Edit::Keep => {}
            Edit::Withhold => {
                if matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta) {
                    report.video_gap_frames += 1;
                }
                continue;
            }
            Edit::Resume => {
                report.video_restarts += 1;
                restart_video = f.frame_type == FrameType::VideoDelta;
                info!(
                    media_s,
                    "fake phone: video gap ends; video restarts with CONFIG + keyframe"
                );
            }
            Edit::Mute(silent) => {
                report.audio_frames_muted += 1;
                audio_override = Some(silent);
            }
        }
        if await_keyframe {
            if matches!(
                f.frame_type,
                FrameType::AudioConfig | FrameType::VideoConfig | FrameType::VideoKey
            ) {
                await_keyframe = false;
            } else {
                report.frames_dropped += 1;
                continue;
            }
        }
        let capture = base_us + scaled(f.ts_us);
        let synthetic;
        let mut frame_type = f.frame_type;
        let mut data: &[u8] = audio_override.unwrap_or(&f.data);
        if let Some(e) = encoder.as_mut() {
            let now = Instant::now();
            if let Some(kbps) = e.tick(now) {
                report
                    .bitrate_applied
                    .push((now.saturating_duration_since(stream_start_std), kbps));
            }
            match f.frame_type {
                FrameType::VideoConfig => e.video_config = Some(f.data.clone()),
                FrameType::AudioConfig => e.audio_config = Some(f.data.clone()),
                _ => {}
            }
            if matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta) {
                let mut key = f.frame_type == FrameType::VideoKey;
                let requested = e.take_keyframe_request() && e.cfg.keyframe_on_request;
                if (requested || restart_video)
                    && !key
                    && let Some(video_config) = e.video_config.clone()
                {
                    // Config frames first, as before every keyframe (§4.4).
                    let configs = [
                        (FrameType::AudioConfig, e.audio_config.clone()),
                        (FrameType::VideoConfig, Some(video_config)),
                    ];
                    for (ft, cfg) in configs {
                        if let Some(cfg) = cfg {
                            let o = sender
                                .send_frame(ft, capture, &cfg)
                                .map_err(|source| FakePhoneError::InvalidFrame { index, source })?;
                            // Counted, so the linger below waits for them too.
                            report.frames_sent += u64::from(o == Outcome::Queued);
                        }
                    }
                    key = true;
                    if !restart_video {
                        report.forced_keyframes += 1;
                    }
                }
                frame_type = if key {
                    FrameType::VideoKey
                } else {
                    FrameType::VideoDelta
                };
                synthetic = e.frame(key);
                data = &synthetic;
            }
        }
        if frame_type.is_video() && frame_type != FrameType::VideoConfig {
            report.video_bytes += data.len() as u64;
        }
        let outcome = sender
            .send_frame(frame_type, capture, data)
            .map_err(|source| FakePhoneError::InvalidFrame { index, source })?;
        if outcome != Outcome::Queued {
            if recover.is_some() || tolerate_drops {
                report.frames_dropped += 1;
                continue;
            }
            let st = sender.stats();
            if st.state == State::Failed {
                return Err(FakePhoneError::Failed(st.fail_reason));
            }
            return Err(FakePhoneError::NotQueued { index, outcome });
        }
        if report.sessions.is_empty() && withhold_frames.contains(&index) {
            report.frames_withheld += 1;
        }
        report.frames_sent += 1;
    }
    // A request still in flight is abandoned with the stream.
    if let Some(task) = recover.as_mut().and_then(|r| r.task.take()) {
        task.abort();
    }
    if let Some((_, _, task)) = renew.as_mut().and_then(|r| r.task.take()) {
        task.abort();
    }

    // 3. Linger: answer NACKs until everything is ACKed or expired.
    let end = stream_start
        + real(last_ts)
        + Duration::from_micros(current.latency_us)
        + Duration::from_millis(200);
    loop {
        let st = sender.stats();
        // Nothing queued or in flight (sent or dropped by the pacer), and
        // everything ACKed.
        let done = st.queued_frames == 0 && st.pacer_queued_packets == 0 && st.unacked == 0;
        if done || tokio::time::Instant::now() >= end || st.state == State::Failed {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let link_stats = sender.link_stats();
    let st = stop_sender(sender).await;
    report.links = params
        .shapers
        .iter()
        .zip(&params.link_kinds)
        .enumerate()
        .map(|(i, (s, &kind))| LinkReport {
            link_id: i as u8,
            kind,
            shaper: s.counts(),
            stats: link_stats.iter().find(|l| l.link_id == i as u8).copied(),
        })
        .collect();
    if current.first_answer.is_none() && st.handshake_us > 0 {
        current.first_answer = Some(current.started + Duration::from_micros(st.handshake_us));
    }
    current.stats = st;
    report.sessions.push(current);
    if st.state == State::Failed && recover.is_none() {
        return Err(FakePhoneError::Failed(st.fail_reason));
    }
    report.handshake = Duration::from_micros(report.sessions[0].stats.handshake_us);
    for s in &report.sessions {
        let s = &s.stats;
        report.datagrams_sent += s.datagrams_sent;
        report.datagrams_dropped += s.datagrams_filtered;
        report.retransmits += s.retransmits;
        report.tail_probes += s.tail_probes;
        report.acks += s.acks;
        report.nacks += s.nacks;
        report.probes += s.probes;
        report.keyframe_requests += s.keyframe_requests;
        report.open_errors += s.open_errors;
        report.frames_dropped_pacer += s.frames_dropped_pacer;
    }
    report.received_after_rebind = if rebound { st.received_on_socket } else { 0 };
    if let Some(e) = encoder.as_mut() {
        e.tick(Instant::now());
        report.bitrate_targets = e
            .log
            .iter()
            .map(|&(at, k)| (at.saturating_duration_since(stream_start_std), k))
            .collect();
    }
    report.unacked_at_end = st.unacked as usize;
    report.srtt_us = st.srtt_us;
    report.session_switches = report.sessions.len().saturating_sub(1) as u64;
    report.current_session = report.sessions.last().map(|s| s.id);
    if let Some(rn) = &renew {
        report.renew_requests = rn.policy.requests();
        report.renewals = rn.policy.renewals();
        report.renew_failures = rn.policy.renew_failures();
    }
    Ok(report)
}

/// One renewal step of the run loop: takes a finished request's outcome
/// and starts the next one when it is due. `id` is the current session.
async fn renewal_step(
    rn: &mut Renew,
    sender: &Sender,
    id: SessionId,
    clock: fn() -> u64,
    clock_at: impl Fn(Instant) -> u64,
) {
    rn.policy.on_state(sender.stats().state);
    if rn.task.as_ref().is_some_and(|(_, _, t)| t.is_finished()) {
        let (ticket, of, task) = rn.task.take().expect("checked");
        let now = clock();
        match task.await {
            Ok(Ok(r)) => {
                if rn
                    .policy
                    .renewed(ticket, clock_at(r.answered), r.expires_in)
                {
                    info!(
                        session = %of,
                        expires_at = %r.expires_at,
                        expires_in_s = r.expires_in.as_secs(),
                        "fake phone: session renewed"
                    );
                }
            }
            Ok(Err(RenewError::Status(StatusCode::NOT_FOUND))) => {
                if rn.policy.gone(ticket) {
                    warn!(
                        session = %of,
                        "fake phone: rest-api no longer renews the session (404); renewal stops \
                         for it"
                    );
                }
            }
            Ok(Err(RenewError::Status(s @ StatusCode::UNAUTHORIZED))) => {
                if rn.policy.not_signed_in(ticket, now) && !rn.refused_logged {
                    rn.refused_logged = true;
                    error!(
                        session = %of,
                        status = %s,
                        "fake phone: rest-api refused the access token for the session renewal; \
                         renewal paused (the fake phone cannot refresh its login)"
                    );
                }
            }
            Ok(Err(e)) => {
                let retry_after = match &e {
                    RenewError::RateLimited { retry_after } => *retry_after,
                    _ => None,
                };
                if rn.policy.request_failed(ticket, now, retry_after) {
                    warn!(
                        session = %of,
                        error = %crate::error_chain(&e),
                        "fake phone: session renewal failed"
                    );
                }
            }
            Err(e) => {
                rn.policy.request_failed(ticket, now, None);
                warn!(session = %of, error = %e, "fake phone: session renewal task failed");
            }
        }
    }
    if rn.policy.should_request(clock()) {
        let ticket = rn.policy.request_started();
        let req = rn.req.clone();
        rn.task = Some((
            ticket,
            id,
            tokio::spawn(async move { renew_session(&req.base_url, &req.access_token, id).await }),
        ));
    }
}
