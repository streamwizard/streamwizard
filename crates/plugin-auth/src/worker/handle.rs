// SPDX-License-Identifier: MIT
use super::*;

impl Worker {
    /// The worker with the cloud token file (`SWL_PLUGIN_TOKEN_FILE`).
    /// Starts the thread `swl-auth`; nothing is sent before
    /// [`Worker::request`]. Without `SWL_API_URL` or the token file, or
    /// with a bad or insecure URL: no thread, the error says why (a fixed
    /// text for one log line), and `cell` is left as it was.
    pub fn start(
        config: Config,
        timing: Timing,
        log: LogSink,
        cell: &'static StatusCell,
    ) -> Result<Worker, StartError> {
        if config.api_url.is_none() {
            return Err(Error::NotConfigured(ENV_API_URL).into());
        }
        let path = config
            .token_file
            .clone()
            .ok_or(Error::NotConfigured(ENV_TOKEN_FILE))?;
        Self::with_token_source(
            config,
            Arc::new(FileTokenSource::new(path)),
            timing,
            log,
            cell,
        )
    }

    /// The worker with any token source (tests, later the home stores).
    /// The plain-http warning of the config goes to `log`, once.
    pub fn with_token_source(
        config: Config,
        tokens: Arc<dyn TokenSource>,
        timing: Timing,
        log: LogSink,
        cell: &'static StatusCell,
    ) -> Result<Worker, StartError> {
        let guard = Arc::new(TokenGuard::new(tokens));
        let mut end_config = config
            .clone()
            .with_timeouts(timing.end_connect_timeout, timing.end_total_timeout);
        end_config.warn = None;
        let hook_log = log.clone();
        let main_config = config.with_warn_hook(Arc::new(move |w| hook_log(LogLevel::Warning, w)));
        let client = Client::with_token_source(main_config, guard.clone())?;
        let end_client = Client::with_token_source(end_config, guard.clone())?;
        epoch();
        let shared = Arc::new(Shared {
            cell,
            live: Mutex::new(true),
            ready: Mutex::new(None),
            stopping: AtomicBool::new(false),
            done: Mutex::new(false),
            done_cv: Condvar::new(),
            feeds: Mutex::new(FeedList::new()),
        });
        cell.store(State::Idle, Failure::None, 0, None);
        let (tx, rx) = mpsc::channel();
        let stop_wait = timing.stop_wait;
        let run = Run {
            shared: shared.clone(),
            rx,
            client,
            end_client,
            guard,
            error_wait: timing.error_wait_first,
            timing,
            log: log.clone(),
            state: State::Idle,
            failure: Failure::None,
            http: 0,
            error_nb: None,
            churn_nb: None,
            streak: 0,
            pending: None,
            current: None,
        };
        let thread = std::thread::Builder::new()
            .name("swl-auth".into())
            .spawn(move || run.run())
            .map_err(|_| {
                cell.set_not_configured();
                StartError::Thread
            })?;
        Ok(Worker {
            shared,
            tx,
            thread: Some(thread),
            stop_wait,
            log,
        })
    }

    /// The current status. Atomics only.
    pub fn status(&self) -> Status {
        self.shared.cell.load()
    }

    /// Asks for a new session; returns at once with the state. A no-op
    /// while one is being fetched, one is ready, or `retry_in` has not
    /// passed. A new session revokes this instance's open one, so ask only
    /// when a new client is really needed: a fetched session must be used.
    pub fn request(&self) -> State {
        let cell = self.shared.cell;
        let st = cell.load();
        match st.state {
            State::Fetching | State::Ready | State::NotConfigured => return st.state,
            _ if !st.retry_in.is_zero() => return st.state,
            _ => {}
        }
        let live = lock(&self.shared.live);
        if !*live {
            return st.state;
        }
        if let Err(now) = cell.state.compare_exchange(
            st.state as u8,
            State::Fetching as u8,
            Ordering::AcqRel,
            Ordering::Acquire,
        ) {
            return State::from_u8(now);
        }
        drop(live);
        if self.tx.send(Cmd::Request).is_err() {
            // The thread is gone: nothing will answer.
            self.shared.publish(
                State::Error,
                Failure::None,
                0,
                Some(Instant::now() + MAX_WAIT),
            );
            return State::Error;
        }
        State::Fetching
    }

    /// Hands the ready session out, once. From then on the worker renews it
    /// (while the [`Reporter`] says its client is connected) and ends it at
    /// [`Worker::stop`]. `None` when no session is ready.
    pub fn take(&self) -> Option<(Session, Reporter)> {
        let live = lock(&self.shared.live);
        let session = lock(&self.shared.ready).take()?;
        if *live {
            self.shared
                .cell
                .state
                .store(State::Idle as u8, Ordering::Release);
        }
        drop(live);
        let session_id = session.session_id;
        let _ = self.tx.send(Cmd::Taken(session_id));
        Some((
            session,
            Reporter {
                tx: self.tx.clone(),
                session_id,
            },
        ))
    }

    /// Ends the newest session (best effort: its own client, 1 s to connect
    /// and 1 s in all; a session that a newer one replaced is not ended)
    /// and stops the thread. Returns within [`Timing::stop_wait`] (1.5 s)
    /// whatever the network does: true when the thread ended, false when it
    /// was left behind in a hanging call (it then ends by itself and never
    /// writes the status again).
    pub fn stop(mut self) -> bool {
        self.shutdown()
    }

    pub(super) fn shutdown(&mut self) -> bool {
        let Some(thread) = self.thread.take() else {
            return true;
        };
        self.shared.stopping.store(true, Ordering::Release);
        let _ = self.tx.send(Cmd::Stop);
        let deadline = Instant::now() + self.stop_wait;
        let mut done = lock(&self.shared.done);
        while !*done {
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            done = self
                .shared
                .done_cv
                .wait_timeout(done, deadline - now)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        let finished = *done;
        drop(done);
        *lock(&self.shared.live) = false;
        if finished {
            let _ = thread.join();
        } else {
            (self.log)(
                LogLevel::Warning,
                "plugin session worker did not stop in time (an HTTP call hangs); it ends by \
                 itself when that call returns",
            );
        }
        finished
    }
}
