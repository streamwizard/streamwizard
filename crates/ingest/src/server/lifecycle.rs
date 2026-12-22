use super::*;

impl Server {
    /// Validates the config, binds the UDP socket, starts the SRT output
    /// listener and binds the plugin socket with its dev sessions (each if
    /// configured).
    pub async fn bind(config: ServerConfig, client: SessionClient) -> Result<Self, ServerError> {
        // Before the socket exists: a session created after this cannot
        // have been used by an earlier process on this port.
        let process_start = config.process_start.unwrap_or_else(OffsetDateTime::now_utc);
        config.validate()?;
        let socket = UdpSocket::bind(config.listen)
            .await
            .map_err(|source| ServerError::Bind {
                addr: config.listen,
                source,
            })?;
        // Both links of every session arrive here: room for a stall of the
        // process (SWIRL-268).
        let recv_buffer =
            udp_socket::set_recv_buffer(&socket, config.udp_rcvbuf_bytes).map_err(|source| {
                ServerError::Bind {
                    addr: config.listen,
                    source,
                }
            })?;
        udp_socket::log_recv_buffer(recv_buffer);
        let stats = Arc::new(ServerStats::default());
        stats
            .udp_rcvbuf_bytes
            .store(recv_buffer.granted as u64, Ordering::Relaxed);
        let srt = match config.srt_output {
            Some(addr) => {
                let (latency, queue, lead, caps, stats) = (
                    config.srt_latency,
                    config.srt_queue,
                    config.srt_caller_lead,
                    config.srt_caller_caps,
                    stats.clone(),
                );
                // Binding and listening block briefly in libsrt.
                let out = tokio::task::spawn_blocking(move || {
                    SrtOutput::start(addr, latency, queue, lead, caps, stats)
                })
                .await
                .expect("SRT output start does not panic")?;
                info!(
                    timestamps = config.srt_timestamps.as_str(),
                    video_outage = config.srt_video_outage.mode.as_str(),
                    video_outage_ms = config.srt_video_outage.threshold.as_millis() as u64,
                    caller_lead_ms = config.srt_caller_lead.as_millis() as u64,
                    max_callers = config.srt_caller_caps.per_key,
                    max_callers_node = config.srt_caller_caps.node,
                    handover_grid = config.srt_handover_grid.as_str(),
                    handover_early_ms = config.srt_handover_early.as_millis() as u64,
                    "SRT output settings (SWL_SRT_TIMESTAMPS, SWL_SRT_VIDEO_OUTAGE, SWL_SRT_VIDEO_OUTAGE_MS, SWL_SRT_CALLER_LEAD_MS, SWL_SRT_MAX_CALLERS, SWL_SRT_MAX_CALLERS_NODE, SWL_SRT_HANDOVER_GRID, SWL_SRT_HANDOVER_EARLY_MS)"
                );
                Some(Arc::new(out))
            }
            None => None,
        };
        let client = Arc::new(client);
        // One control plane (SWIRL-421): rest-api and its ws-server.
        info!(
            url = %client.base_url(),
            "sessions are opened, ended and batched at rest-api; 1 s stats go to ws-server"
        );
        let control = Some(Arc::new(StatsBridge::new(client.clone(), &config.report)));
        let config = Arc::new(config);
        // Before the SRT input: its sessions are plugin feeds too (SWIRL-165).
        let plugin = PluginListener::bind(&config, &stats, &client, process_start).await?;
        let plugin_addr = match &plugin {
            Some(p) => Some(p.local_addr().map_err(|source| ServerError::Bind {
                addr: config.plugin_listen.unwrap_or(config.listen),
                source,
            })?),
            None => None,
        };
        let srt_input = match (&control, input_listeners(&config)) {
            (_, listeners) if listeners.is_empty() => None,
            (Some(control), listeners) => {
                let (mut settings, output) = (config.srt_input_settings.clone(), srt.clone());
                // One setting for both kinds of session (SWIRL-164).
                settings.video_outage = config.srt_video_outage;
                settings.handover_grid = config.srt_handover_grid;
                settings.handover_early = config.srt_handover_early;
                settings.stats_interval = config.stats_interval;
                settings.recheck_interval = config.recheck_interval;
                settings.udp_rcvbuf_bytes = config.udp_rcvbuf_bytes;
                let hub = plugin.as_ref().map(PluginListener::hub);
                let (control, stats) = (control.clone(), stats.clone());
                let runtime = tokio::runtime::Handle::current();
                // Binding and listening block briefly in libsrt.
                let input = tokio::task::spawn_blocking(move || {
                    SrtInput::start(&listeners, settings, output, hub, control, stats, runtime)
                })
                .await
                .expect("SRT input start does not panic")?;
                Some(input)
            }
            // Not reached: with an input on there is always a bridge.
            (None, _) => None,
        };
        let recordings = if config.record {
            let (dir, max_total) = (config.output_dir.clone(), config.record_max_total_bytes);
            let cleanup = config.record_cleanup;
            // Scanning the output directory reads the disk.
            let budget =
                tokio::task::spawn_blocking(move || DiskBudget::open(&dir, max_total, cleanup))
                    .await
                    .expect("the output directory scan does not panic");
            info!(
                dir = %config.output_dir.display(),
                used_mib = budget.used() / (1024 * 1024),
                max_total_mib = config.record_max_total_bytes / (1024 * 1024),
                max_session_mib = config.record_max_session_bytes / (1024 * 1024),
                cleanup = config.record_cleanup,
                "recording on (SWL_RECORD); cleanup = delete old recordings at the total cap (SWL_RECORD_CLEANUP)"
            );
            Some(Arc::new(budget))
        } else {
            None
        };
        log_listeners(
            socket.local_addr().map_err(|source| ServerError::Bind {
                addr: config.listen,
                source,
            })?,
            srt.as_ref().map(|s| s.local_addr()),
            plugin_addr,
            config.srtla_input,
            config.plugin_dev_sessions.is_some(),
            recordings.as_deref(),
        );
        if let Some(input) = &srt_input {
            for (protocol, addr) in input.local_addrs() {
                info!(protocol = ?protocol, addr = %addr, "ingest listeners: SRT input");
            }
            if let Some(addr) = input.srtla_front_addr() {
                info!(addr = %addr, "ingest listeners: SRTLA front");
            }
        }
        Ok(Self {
            srt_input,
            socket: Arc::new(socket),
            config,
            client,
            stats,
            srt,
            plugin,
            plugin_addr,
            recordings,
            process_start,
            control,
            recv_buffer,
        })
    }

    /// The phone socket's receive buffer, asked and granted (SWIRL-268).
    pub fn recv_buffer(&self) -> RecvBuffer {
        self.recv_buffer
    }

    /// Address of the plugin socket, if it is on.
    pub fn plugin_local_addr(&self) -> Option<SocketAddr> {
        self.plugin_addr
    }

    /// Plugin connections' shared state (per-connection counters), if the
    /// plugin socket is on.
    pub fn plugin_hub(&self) -> Option<Arc<PluginHub>> {
        self.plugin.as_ref().map(PluginListener::hub)
    }

    pub fn local_addr(&self) -> io::Result<SocketAddr> {
        self.socket.local_addr()
    }

    /// Address of the SRT output listener, if it is on.
    pub fn srt_local_addr(&self) -> Option<SocketAddr> {
        self.srt.as_ref().map(|s| s.local_addr())
    }

    /// Address of the SRT input listener of `protocol` (`Srt` or `Srtla`),
    /// if it is on.
    pub fn srt_input_addr(&self, protocol: Protocol) -> Option<SocketAddr> {
        self.srt_input.as_ref().and_then(|i| i.local_addr(protocol))
    }

    /// Public address of the built-in SRTLA front (`SWL_SRTLA_LISTEN`), if
    /// it is on.
    pub fn srtla_front_addr(&self) -> Option<SocketAddr> {
        self.srt_input.as_ref().and_then(SrtInput::srtla_front_addr)
    }

    pub fn stats(&self) -> Arc<ServerStats> {
        self.stats.clone()
    }

    /// Counters of the session reports (rest-api and ws-server).
    pub fn control_stats(&self) -> Option<Arc<ControlStats>> {
        self.control.as_ref().map(|c| c.stats())
    }

    /// Runs until `shutdown` completes, then ends every session (flushing
    /// recordings and traces) and returns.
    pub async fn run(self, shutdown: impl Future<Output = ()>) -> io::Result<()> {
        let (lookup_tx, mut lookup_rx) = mpsc::channel(self.config.max_pending_lookups);
        let now = Instant::now();
        let plugin_hub = self.plugin.as_ref().map(PluginListener::hub);
        let keys = KeyRing::new(
            self.config.max_known_sessions,
            self.config.max_known_sessions_per_user,
            self.config.max_parked_sessions,
            self.process_start,
        );
        let srt_input = self.srt_input;
        let (plugin_stop, plugin_stopped) = tokio::sync::oneshot::channel::<()>();
        let plugin_task = self.plugin.map(|p| {
            tokio::spawn(p.run(async move {
                let _ = plugin_stopped.await;
            }))
        });
        let mut d = Dispatcher {
            limiter: Arc::new(Mutex::new(InvalidLimiter::new(
                self.config.invalid_limit,
                self.config.max_tracked_sources,
                now,
            ))),
            echo: EchoLimiter::new(EchoLimits::default(), self.config.max_tracked_sources, now),
            lookup_budget: LookupLimiter::new(
                self.config.lookup_limits,
                self.config.max_tracked_sources,
                now,
            ),
            socket: self.socket,
            config: self.config,
            client: self.client,
            stats: self.stats,
            srt: self.srt,
            plugin: plugin_hub,
            recordings: self.recordings,
            control: self.control,
            table: HashMap::new(),
            keys,
            tasks: HashMap::new(),
            pending: 0,
            pending_new: 0,
            negative: NegativeCache::default(),
            lookup_tx,
            sessions: JoinSet::new(),
            reject_log: LogLimiter::new(10),
            budget_log: LogLimiter::new(1),
            rate_limited_log: LogLimiter::new(1),
            last_summary: (now, StatsSnapshot::default()),
            stall_log: StallLog::new(Duration::from_secs(1)),
        };
        info!(
            addr = %d.socket.local_addr()?,
            process_start = %self.process_start.format(&Rfc3339).unwrap_or_default(),
            "ingest listening (UDP); sessions created before process_start are refused"
        );
        // The kernel's drop count of the phone socket, once per second, off
        // the dispatcher (procfs reads block).
        let drop_watch = DropCounter::new(&d.socket)
            .map(|counter| tokio::spawn(watch_drops(counter, d.stats.clone())));
        if drop_watch.is_none() {
            info!("kernel drop count of the UDP socket not available (no /proc/self/net/udp)");
        }
        // ws-server's `host_system` point, only while the heartbeat below
        // is fresh (SWIRL-424).
        let node_health = d.control.as_ref().map(|c| {
            tokio::spawn(
                c.ws()
                    .node_health(d.stats.clone(), crate::ws_report::NODE_HEALTH_EVERY),
            )
        });

        tokio::pin!(shutdown);
        let mut buf = vec![0u8; MAX_DATAGRAM + 1];
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let socket = d.socket.clone();
        let mut next_beat = Instant::now() + HEARTBEAT;
        loop {
            enum Wake {
                Shutdown,
                Datagram(io::Result<(usize, SocketAddr)>),
                Lookup(LookupDone),
                Ended(Result<(tokio::task::Id, SessionEnd), JoinError>),
                Tick,
                Beat,
            }
            let armed = Instant::now();
            let wake = tokio::select! {
                () = &mut shutdown => Wake::Shutdown,
                r = socket.recv_from(&mut buf) => Wake::Datagram(r),
                Some(done) = lookup_rx.recv() => Wake::Lookup(done),
                Some(res) = d.sessions.join_next_with_id(), if !d.sessions.is_empty() => Wake::Ended(res),
                _ = tick.tick() => Wake::Tick,
                () = tokio::time::sleep_until(next_beat.into()) => Wake::Beat,
            };
            let woke = Instant::now();
            if let Some(late) = loop_stall::stall(armed, next_beat, woke) {
                d.on_stall(late, woke);
            }
            match wake {
                Wake::Shutdown => break,
                Wake::Datagram(Ok((n, src))) => d.on_datagram(&buf[..n], src),
                // Unconnected UDP sockets can report ICMP errors of earlier
                // sends on some platforms; they are not fatal.
                Wake::Datagram(Err(e)) => debug!(error = %e, "UDP receive error"),
                Wake::Lookup(done) => d.on_lookup(done),
                Wake::Ended(res) => d.on_session_end(res),
                Wake::Tick => d.housekeeping(),
                Wake::Beat => {
                    next_beat = woke + HEARTBEAT;
                    d.stats.health.beat(woke);
                }
            }
        }
        for t in [drop_watch, node_health].into_iter().flatten() {
            t.abort();
        }

        info!(sessions = d.sessions.len(), "shutting down");
        // Dropping the queues tells every session task to finish.
        d.table.clear();
        while let Some(res) = d.sessions.join_next_with_id().await {
            d.on_session_end(res);
        }
        // The SRT input's sessions end the same way (routes, OBS callers,
        // report ends); a sender in its authorize takes up to one call's
        // timeout.
        if let Some(mut input) = srt_input {
            let deadline = crate::control::DEFAULT_TIMEOUT + Duration::from_secs(1);
            let done = tokio::task::spawn_blocking(move || input.shutdown(deadline))
                .await
                .unwrap_or(false);
            if !done {
                warn!("SRT input sessions did not all end before shutdown");
            }
        }
        // Their reports' session ends, bounded: one call's timeout and a
        // second.
        if let Some(control) = d.control.take() {
            let deadline = crate::control::DEFAULT_TIMEOUT + Duration::from_secs(1);
            if !control.drain(deadline).await {
                warn!("rest-api did not take every session end before shutdown");
            }
        }
        // Parked keys are zeroized when the key ring is dropped.
        // Sessions are gone (their feeds are offline); now the plugin side.
        let _ = plugin_stop.send(());
        if let Some(t) = plugin_task
            && let Err(e) = t.await
        {
            error!(error = %e, "plugin listener task failed");
        }
        // Stopping the SRT listener joins its accept thread.
        if let Some(srt) = d.srt.take() {
            let _ = tokio::task::spawn_blocking(move || drop(srt)).await;
        }
        info!("shutdown complete");
        Ok(())
    }
}
