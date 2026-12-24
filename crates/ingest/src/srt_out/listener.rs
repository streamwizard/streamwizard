use super::key_budget::KeyBudget;
use super::*;

#[derive(Debug, thiserror::Error)]
#[error("failed to start the SRT output on {addr}")]
pub struct SrtOutputError {
    pub addr: SocketAddr,
    #[source]
    pub source: srt::Error,
}

/// The SRT listener and its accept thread. Dropping it stops both.
#[derive(Debug)]
pub struct SrtOutput {
    pub(super) routes: Arc<Mutex<Routes>>,
    pub(super) local_addr: SocketAddr,
    pub(super) latency: Duration,
    pub(super) queue: usize,
    pub(super) caller_lead: Duration,
    pub(super) caps: CallerCaps,
    pub(super) stop: Arc<AtomicBool>,
    pub(super) thread: Option<JoinHandle<()>>,
}

impl SrtOutput {
    /// Binds the listener and starts accepting. `queue` is the per-caller
    /// message queue; every caller gets `caller_lead` (module docs, zero:
    /// none); `caps` limits live callers (module docs).
    pub fn start(
        listen: SocketAddr,
        latency: Duration,
        queue: usize,
        caller_lead: Duration,
        caps: CallerCaps,
        stats: Arc<ServerStats>,
    ) -> Result<Self, SrtOutputError> {
        let routes = Arc::new(Mutex::new(Routes {
            caps,
            ..Routes::default()
        }));
        let filter = handshake_filter(routes.clone(), stats.clone());
        let options = Options {
            latency: Some(latency),
            payload_size: Some(MESSAGE_LEN),
            send_timeout: Some(SEND_TIMEOUT),
            ..Options::default()
        };
        let listener = SrtListener::bind(listen, &options, 64, Some(filter)).map_err(|source| {
            SrtOutputError {
                addr: listen,
                source,
            }
        })?;
        let local_addr = listener.local_addr().map_err(|source| SrtOutputError {
            addr: listen,
            source,
        })?;
        let stop = Arc::new(AtomicBool::new(false));
        let thread = {
            let (routes, stop) = (routes.clone(), stop.clone());
            std::thread::Builder::new()
                .name("srt-accept".into())
                .spawn(move || accept_loop(listener, routes, stats, caller_lead, stop))
                .expect("spawn the SRT accept thread")
        };
        info!(
            addr = %local_addr,
            latency_ms = latency.as_millis() as u64,
            caller_lead_ms = caller_lead.as_millis() as u64,
            max_callers = caps.per_key,
            max_callers_node = caps.node,
            "SRT output listening"
        );
        Ok(Self {
            routes,
            local_addr,
            latency,
            queue: queue.max(1),
            caller_lead,
            caps,
            stop,
            thread: Some(thread),
        })
    }

    pub fn local_addr(&self) -> SocketAddr {
        self.local_addr
    }

    pub fn latency(&self) -> Duration {
        self.latency
    }

    /// Per-caller queue length in messages.
    pub fn queue(&self) -> usize {
        self.queue
    }

    /// How long each caller's first messages are held (module docs).
    pub fn caller_lead(&self) -> Duration {
        self.caller_lead
    }

    /// Live caller caps (module docs).
    pub fn caller_caps(&self) -> CallerCaps {
        self.caps
    }

    /// Routes `keys` to `session` until the registration is dropped. A key
    /// registered by another session moves to this one (the newest session
    /// of a stream key wins), and that session is told to close its callers
    /// of the key. When this registration is dropped before its session
    /// released a frame, the key goes back to the newest one still
    /// registered; after that, older ones were superseded
    /// ([`Registration::supersede_older`], SWIRL-137) and the key goes only
    /// to a newer one, if any.
    pub fn register(
        &self,
        session: impl Into<RouteOwner>,
        keys: &[String],
    ) -> (Registration, mpsc::Receiver<Incoming>) {
        let session = session.into();
        let (tx, rx) = mpsc::channel(CALLER_QUEUE);
        let moved = Arc::new(Notify::new());
        let unique = Zeroizing::new(unique_keys(keys));
        let mut displaced: Vec<Arc<Notify>> = Vec::new();
        let mut r = lock(&self.routes);
        r.next += 1;
        let id = r.next;
        for k in unique.iter() {
            let stack = r.by_key.entry(k.clone()).or_default();
            if let Some(prev) = stack.last() {
                displaced.push(prev.moved.clone());
            }
            stack.push(Route {
                registration: id,
                session,
                tx: tx.clone(),
                moved: moved.clone(),
            });
        }
        drop(r);
        // Stored as a permit while the session is busy, so never lost.
        for n in displaced {
            n.notify_one();
        }
        (
            Registration {
                routes: self.routes.clone(),
                keys: unique,
                id,
                moved,
                superseded_older: false,
                session,
                tx,
            },
            rx,
        )
    }
}

impl Drop for SrtOutput {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

fn handshake_filter(routes: Arc<Mutex<Routes>>, stats: Arc<ServerStats>) -> AcceptFilter {
    let log = Mutex::new(LogLimiter::new(5));
    let budget = Mutex::new(KeyBudget::new(Instant::now()));
    Arc::new(move |req: &ConnectRequest<'_>| {
        let key = parse_stream_key(req.stream_id);
        let ip = req.peer.map(|p| p.ip());
        let now = Instant::now();
        let allowed = ip.is_none_or(|ip| lock(&budget).allows(ip, key, now));
        let verdict = if !allowed {
            Err((
                RejectCode::OVERLOAD,
                "too many wrong output keys from this address",
            ))
        } else if key.is_empty() {
            Err((
                RejectCode::BAD_REQUEST,
                "no streamid (set the output key as SRT stream ID)",
            ))
        } else {
            let r = lock(&routes);
            if r.current(key).is_none() {
                Err((
                    RejectCode::NOT_FOUND,
                    "unknown output key or no live session",
                ))
            } else if !r.caller_room(key) {
                Err((RejectCode::OVERLOAD, "too many callers (key or node cap)"))
            } else {
                Ok(())
            }
        };
        // Only a wrong key is the caller's doing (SWIRL-503), not a cap.
        if let Some(ip) = ip.filter(|_| allowed) {
            let wrong = verdict.is_err_and(|(code, _)| code != RejectCode::OVERLOAD);
            lock(&budget).looked_up(ip, key, wrong, now);
        }
        if let Err((code, why)) = verdict {
            inc(&stats.srt_rejected);
            if lock(&log).allow(Instant::now()) {
                info!(peer = ?req.peer, reason = why, "SRT output: caller rejected");
            }
            return Err(code);
        }
        // No passphrase on this listener: publish it on a private network only.
        Ok(None)
    })
}

fn accept_loop(
    listener: SrtListener,
    routes: Arc<Mutex<Routes>>,
    stats: Arc<ServerStats>,
    lead: Duration,
    stop: Arc<AtomicBool>,
) {
    let mut log = LogLimiter::new(5);
    let mut connected_log = LogLimiter::new(5);
    while !stop.load(Ordering::Relaxed) {
        let (socket, peer) = match listener.accept_timeout(ACCEPT_POLL) {
            Ok(Some(c)) => c,
            Ok(None) => continue,
            Err(e) => {
                if log.allow(Instant::now()) {
                    warn!(error = %e, "SRT output: accept failed");
                }
                std::thread::sleep(Duration::from_millis(50));
                continue;
            }
        };
        let sid = socket.stream_id().unwrap_or_default();
        let key = parse_stream_key(&sid);
        // The session may have ended since the handshake. If the key moves
        // to a newer session before this one attaches the caller, the
        // session hands it on (`SessionOutput::attach`).
        let route = lock(&routes)
            .current(key)
            .map(|r| (r.session, r.tx.clone()));
        let Some((session, tx)) = route else {
            inc(&stats.srt_rejected);
            debug!(peer = ?peer, "SRT output: session gone before accept; closed");
            continue;
        };
        // Handshakes can pass the filter together: the cap holds here.
        let Some(slot) = CallerSlot::take(&routes, key) else {
            inc(&stats.srt_rejected);
            if log.allow(Instant::now()) {
                info!(peer = ?peer, "SRT output: too many callers (key or node cap); closed");
            }
            continue;
        };
        let key = CallerKey(Zeroizing::new(key.to_owned()));
        let caller = NewCaller {
            socket,
            peer,
            key,
            lead,
            slot,
        };
        match tx.try_send(Incoming::Caller(caller)) {
            Ok(()) => {
                inc(&stats.srt_callers);
                if connected_log.allow(Instant::now()) {
                    info!(session = %session, peer = ?peer, "SRT output: caller connected");
                }
            }
            Err(_) => {
                inc(&stats.srt_rejected);
                if log.allow(Instant::now()) {
                    warn!(session = %session, peer = ?peer, "SRT output: session not taking callers; closed");
                }
            }
        }
    }
}
