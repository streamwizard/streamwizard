use super::*;

/// Runs the session until it ends. See the module docs.
pub(crate) async fn run(params: LiveParams, rx: mpsc::Receiver<Datagram>) -> SessionEnd {
    let (recheck_tx, recheck_rx) = mpsc::channel(1);
    let (commands_tx, commands_rx) = mpsc::channel(4);
    let now = Instant::now();
    let started = OffsetDateTime::now_utc();
    let LiveParams {
        id,
        lease,
        expires_at,
        output_keys,
        budget,
        ceiling,
        outage,
        srt,
        plugin,
        recordings,
        control,
        socket,
        client,
        stats,
        limiter,
        config,
    } = params;
    // The node's reliability tuning with this session's budget; the
    // dispatcher validated exactly this config.
    let reliability = ReliabilityConfig {
        latency_us: budget.latency_us,
        ..config.reliability
    };
    // SWIRL-375: a session with `latency_max_ms` may grow up to it.
    let mut receiver =
        Receiver::with_latency_max(reliability, budget.max_us.unwrap_or(budget.latency_us))
            .expect("session reliability config is validated");
    // Probes go per link (SWIRL-202).
    receiver.set_external_probing();
    let trace = config.trace_dir.as_ref().and_then(|dir| {
        PacketTrace::create(dir, id, started, config.max_trace_bytes)
            .inspect(|t| info!(session = %id, path = %t.path().display(), "packet trace on"))
            .inspect_err(|e| warn!(session = %id, error = %e, "packet trace could not be created"))
            .ok()
    });
    let recording = recordings.and_then(|budget| {
        RecordingHandle::start(RecordingParams {
            root: config.output_dir.clone(),
            session: id,
            started,
            max_session: config.record_max_session_bytes,
            queue: config.record_queue,
            budget,
            stats: stats.clone(),
            hook: config.record_write_hook.clone(),
        })
    });
    // The session clock starts at 0 now.
    let bitrate = BitrateControl::new(config.bitrate.session_config(ceiling.kbps), 0);
    let bitrate_trace = config.bitrate_trace_dir.as_ref().and_then(|dir| {
        BitrateTrace::start(TraceParams {
            dir: dir.clone(),
            session: id,
            started,
            max_bytes: config.bitrate_trace_max_bytes,
            queue: config.bitrate_trace_queue,
            header: bitrate_trace::header(id, started, ceiling.source.as_str(), bitrate.config())
                .with_tuning_preset(config.bitrate.tuning_preset),
        })
    });
    let socket_drops = stats.socket_drops.load(Ordering::Relaxed);
    let mut live = Live {
        id,
        lease,
        receiver,
        bitrate,
        fec: FecControl::default(),
        fec_rebuilt_seen: 0,
        ceiling,
        socket,
        client,
        stats,
        limiter,
        recording,
        trace,
        bitrate_trace,
        output_keys: Zeroizing::new(unique_keys(&output_keys)),
        srt,
        hub: plugin,
        obs: None,
        obs_callers: None,
        plugin: None,
        outage: crate::outage::FeedOutage::new(outage),
        obs_keyframe_wanted: false,
        jump_gate: None,
        epoch: now,
        links: BTreeMap::new(),
        reply_link: None,
        pending: Vec::new(),
        expires_at,
        expires: expiry_instant(expires_at, now),
        last_auth: now,
        next_recheck: now + config.recheck_interval,
        recheck_in_flight: false,
        recheck_started: now,
        recheck_tx,
        commands_tx,
        expiry_recheck_until: None,
        keyframe_pending: BTreeSet::new(),
        continuity: BTreeMap::new(),
        video: Default::default(),
        keyframes: KeyframePolicy::new(PolicyConfig {
            min_interval: config.keyframe_request_interval,
            join_burst: config.keyframe_join_burst,
            join_refill: config.keyframe_join_refill,
        }),
        next_flush: now + FLUSH_INTERVAL,
        next_stats: (!config.stats_interval.is_zero()).then(|| now + config.stats_interval),
        stats_mark: StatsMark {
            at: now,
            counters: Counters::default(),
            data_packets: 0,
            nack_packets: 0,
            recovered: 0,
            duplicates: 0,
            cuts: 0,
            socket_drops,
        },
        clock_watch: ClockWatch::default(),
        latency: LatencyWatch::default(),
        control,
        report: None,
        privacy: None,
        privacy_change: 0,
        newest_capture: None,
        backlog_edge: None,
        sync_logged: false,
        sync_resets: 0,
        gap_resets: (Instant::now(), 0),
        gap_resets_seen: 0,
        too_early_logged: (0, None),
        fatal: false,
        stopped: false,
        drain_until: None,
        idle_hold: false,
        counters: Counters::default(),
        reject_log: LogLimiter::new(5),
        link_cap_log: LogLimiter::new(1),
        out_buf: vec![0u8; MAX_DATAGRAM],
        config,
        budget,
    };
    drop(output_keys);
    live.open_srt_output();
    live.open_plugin_feed();
    info!(
        session = %id,
        expires_at = %expires_at,
        latency_ms = budget.latency_us / 1000,
        latency_source = budget.source.as_str(),
        latency_max_ms = %or_dash(budget.max_us.map(|us| us / 1000)),
        bitrate_control = live.bitrate.config().enabled,
        bitrate_fixed_kbps = %or_dash(live.bitrate.fixed_target()),
        bitrate_tuning = live.config.bitrate.tuning_preset,
        max_bitrate_kbps = ceiling.kbps,
        max_bitrate_source = ceiling.source.as_str(),
        srt_output = live.obs.is_some(),
        session_report = live.control.is_some(),
        "session started"
    );
    live.run(rx, recheck_rx, commands_rx).await
}
