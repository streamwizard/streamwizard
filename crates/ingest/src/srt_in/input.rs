use super::*;

impl SrtInput {
    /// Binds every listener and starts accepting. Blocks briefly in libsrt
    /// (call it off the async threads). `output` is the SRT output OBS
    /// pulls from (none: sessions are authorized and reported but go to
    /// nobody, as an ingest-media session without output keys). `plugin`
    /// is the plugin listener's hub: with it (and
    /// [`SrtInputSettings::plugin_feed`]) every session is a plugin feed too.
    pub fn start(
        listeners: &[InputListener],
        settings: SrtInputSettings,
        output: Option<Arc<SrtOutput>>,
        plugin: Option<Arc<PluginHub>>,
        control: Arc<StatsBridge>,
        stats: Arc<ServerStats>,
        runtime: Handle,
    ) -> Result<Self, SrtInputError> {
        let shared = Arc::new(Shared {
            refused: Mutex::new(InvalidLimiter::new(
                settings.refused_limit,
                65_536,
                Instant::now(),
            )),
            passphrases: super::passphrase::Passphrases::new(settings.max_pending),
            approvals: super::approvals::Approvals::new(),
            pending_sources: super::pending_source::PendingSources::new(
                settings.max_pending_per_source,
            ),
            plugin: plugin.filter(|_| settings.plugin_feed),
            settings,
            output,
            control,
            runtime,
            stats,
            stop: AtomicBool::new(false),
            sessions: AtomicUsize::new(0),
            pending: AtomicUsize::new(0),
            per_key: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(0),
            threads: Mutex::new(Vec::new()),
            log: Mutex::new(LogLimiter::new(5)),
        });
        let mut bound = Vec::new();
        let mut sockets = Vec::new();
        let mut fronts = None;
        for l in listeners {
            let s = &shared.settings;
            let err = |source: Box<dyn std::error::Error + Send + Sync>| SrtInputError {
                addr: l.addr,
                source,
            };
            let front = match l.front {
                Some(public) => Some(
                    SrtlaFront::bind(public, s, shared.stats.clone(), &shared.runtime).map_err(
                        |source| SrtInputError {
                            addr: public,
                            source: source.into(),
                        },
                    )?,
                ),
                None => None,
            };
            // Behind the front's reorder buffer libsrt reports a gap at once
            // (design §4.4); without it the srtla_rec tolerance applies.
            let reorders = front.is_some() && s.srtla_reorder;
            let options = Options {
                latency: Some(s.latency),
                payload_size: Some(MESSAGE_LEN),
                loss_max_ttl: Some(match l.protocol {
                    Protocol::Srtla if reorders => 0,
                    Protocol::Srtla => s.srtla_loss_max_ttl,
                    _ => s.srt_loss_max_ttl,
                }),
                too_late_drop: Some(true),
                peer_idle_timeout: Some(s.peer_idle_timeout),
                // The front's loopback leg: libsrt drops what its UDP buffer
                // cannot hold, and nothing counts those (SWIRL-469).
                udp_receive_buffer: (front.is_some() && s.udp_rcvbuf_bytes > 0)
                    .then_some(s.udp_rcvbuf_bytes),
                ..Options::default()
            };
            let filter = handshake_filter(shared.clone(), l.protocol, front.clone());
            let e = |x: srt::Error| err(x.into());
            let listener = SrtListener::bind(l.addr, &options, BACKLOG, Some(filter)).map_err(e)?;
            let local = listener.local_addr().map_err(e)?;
            let applied = listener.settings().map_err(e)?;
            info!(
                addr = %local,
                protocol = ?l.protocol,
                latency_ms = applied.receive_latency.as_millis() as u64,
                loss_max_ttl = applied.loss_max_ttl,
                too_late_drop = applied.too_late_drop,
                payload_size = applied.payload_size,
                peer_idle_timeout_ms = applied.peer_idle_timeout.as_millis() as u64,
                keyframe_gate = shared.settings.gate.enabled,
                plugin_feed = shared.plugin.is_some(),
                plugin_hold_ms = shared.settings.plugin_hold.as_millis() as u64,
                video_outage = shared.settings.video_outage.mode.as_str(),
                video_outage_ms = shared.settings.video_outage.threshold.as_millis() as u64,
                "SRT input listening"
            );
            if let Some(f) = &front {
                f.start(local);
                fronts = Some(f.clone());
            } else {
                bound.push((l.protocol, local));
            }
            sockets.push((listener, l.protocol, front));
        }
        let accept_threads = sockets
            .into_iter()
            .map(|(listener, protocol, front)| {
                let shared = shared.clone();
                std::thread::Builder::new()
                    .name("srt-in-accept".into())
                    .spawn(move || accept_loop(listener, protocol, shared, front))
                    .expect("spawn the SRT input accept thread")
            })
            .collect();
        Ok(Self {
            shared,
            listeners: bound,
            accept_threads,
            front: fronts,
        })
    }

    /// The public address of the built-in SRTLA front, if it is on.
    pub fn srtla_front_addr(&self) -> Option<SocketAddr> {
        self.front.as_ref().map(|f| f.local_addr())
    }

    /// The bound addresses, per protocol.
    pub fn local_addrs(&self) -> &[(Protocol, SocketAddr)] {
        &self.listeners
    }

    /// The address of the first listener of `protocol`.
    pub fn local_addr(&self, protocol: Protocol) -> Option<SocketAddr> {
        self.listeners
            .iter()
            .find(|(p, _)| *p == protocol)
            .map(|(_, a)| *a)
    }

    /// Sessions running now (authorized).
    pub fn sessions(&self) -> usize {
        self.shared.sessions.load(Ordering::SeqCst)
    }

    /// Stops accepting, ends every session (routes, OBS callers, reports)
    /// and waits up to `deadline` for their threads (a sender in its
    /// authorize can take up to the control timeout). Blocking. Returns
    /// whether every thread finished.
    pub fn shutdown(&mut self, deadline: Duration) -> bool {
        self.shared.stop.store(true, Ordering::SeqCst);
        for t in self.accept_threads.drain(..) {
            let _ = t.join();
        }
        if let Some(f) = &self.front {
            f.stop();
        }
        let end = Instant::now() + deadline;
        loop {
            let threads = std::mem::take(&mut *lock(&self.shared.threads));
            let (done, running): (Vec<_>, Vec<_>) =
                threads.into_iter().partition(JoinHandle::is_finished);
            for t in done {
                let _ = t.join();
            }
            if running.is_empty() {
                return true;
            }
            lock(&self.shared.threads).extend(running);
            if Instant::now() >= end {
                return false;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}
