//! Stats bridge (SWIRL-139, SWIRL-413, SWIRL-421): session open, per-second
//! stats and session end of every ingest session (SRT, SRTLA and phone) to
//! the node's control plane ([`control`](crate::control)), without ever
//! slowing a session.
//!
//! A session task gets a [`SessionReport`] from [`StatsBridge::start`] and
//! only ever calls two non-blocking methods on it: [`SessionReport::stats`]
//! once per [`ControlConfig::stats_interval`] and [`SessionReport::end`]
//! once. Everything that waits on the network runs on one worker task per
//! report:
//!
//! 1. The open at rest-api (`POST /api/ingest-nodes/sessions`). Transient
//!    failures (rest-api down, 5xx, timeout) are retried with backoff (1,
//!    2, 4 … 30 s) for as long as the session lives; a rejection (400, 401,
//!    403, 429) is logged once for the session, which then goes unreported.
//!    The call is never cancelled half-way: an answer may already have
//!    opened an `ingest_sessions` row, which must get its end.
//! 2. Each sample, in order, becomes a row of the node's next stats batch
//!    (posted every 30 s and on [`StatsBridge::drain`], [`batch`]) and an
//!    `ingest_stats` frame on the node's ws-server socket
//!    ([`ws_report`](crate::ws_report)). Samples wait in a bounded queue
//!    ([`ControlConfig::stats_queue`], default 2) until the session is
//!    open; a full queue drops the new sample, and a sample older than
//!    [`ControlConfig::stats_max_age`] when its turn comes is dropped (the
//!    auto switcher counts each sample as one poll, so a burst of old ones
//!    would mislead it). Drops are counted ([`ControlStats`]).
//! 3. The end (`POST /api/ingest-nodes/sessions/:id/end`), retried twice on
//!    a transient failure.
//!
//! A phone session also hands [`StatsBridge::start`] its command channel:
//! from the open until the end, ws-server's commands for its
//! `ingest_sessions` id reach it ([`Routes`](crate::ws_report::Routes),
//! SWIRL-426).
//!
//! When rest-api is slow or down the bridge warns **once** (and once more,
//! at info, when it answers again), whatever the number of sessions; the
//! streams themselves are never affected. On shutdown the server waits a
//! bounded time for the reports to end ([`StatsBridge::drain`]).
//!
//! The SRT listener (SWIRL-87) uses the same bridge: it opens the session
//! inline with [`StatsBridge::client`] (it must accept or reject the caller
//! on the answer) and hands the result to [`StatsBridge::authorized`].
//!
//! A phone session's privacy button (SWIRL-441) goes to rest-api through
//! its own task per live session ([`PrivacyPoster`], [`privacy`]), so it
//! never delays samples, the open or the end, and outlives a report.
//!
//! [`swl_stats`] maps a live session's counters onto ingest-media's stats
//! names; the table of what is the same quantity, an equivalent or not
//! available is in architecture §5.4.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::sync::{mpsc, oneshot};
use tracing::{info, warn};

use crate::control::{
    Authorization, AuthorizeRequest, ControlConfig, ControlError, Protocol, SessionEndReason,
    StatsReport,
};
use crate::error_chain;
use crate::server::lock;
use crate::session::SessionClient;
use crate::ws_report::{LiveCommand, WsReport};

mod batch;
mod mapping;
mod privacy;
#[cfg(test)]
mod tests;

pub(crate) use mapping::{
    MIN_RATE_WINDOW, SwlCounters, SwlGauges, average_kbps, srt_stats, swl_stats,
};
pub(crate) use privacy::{PrivacyIds, PrivacyPoster};

/// Backoff of authorize retries.
pub(crate) const RETRY_FIRST: Duration = Duration::from_secs(1);
const RETRY_MAX: Duration = Duration::from_secs(30);
/// Attempts of a session end (and of the start-up `end-open`) on
/// transient failures.
pub(crate) const END_ATTEMPTS: u32 = 3;

macro_rules! control_counters {
    ($( $(#[$doc:meta])* $name:ident, )*) => {
        /// Counters of the stats bridge (atomics, readable while it runs).
        #[derive(Debug, Default)]
        pub struct ControlStats {
            $( $(#[$doc])* pub $name: AtomicU64, )*
        }

        /// A copy of [`ControlStats`] at one moment.
        #[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
        pub struct ControlStatsSnapshot {
            $( $(#[$doc])* pub $name: u64, )*
        }

        impl ControlStats {
            pub fn snapshot(&self) -> ControlStatsSnapshot {
                ControlStatsSnapshot {
                    $( $name: self.$name.load(Ordering::Relaxed), )*
                }
            }
        }
    };
}

control_counters! {
    /// Reports started (one per session, and one more per resume after a
    /// gap).
    reports_started,
    /// Gauge, not a total: session reports running now (sessions open at
    /// rest-api, or being opened). Up at
    /// [`StatsBridge::start`]/[`StatsBridge::authorized`], down when the
    /// [`SessionReport`] ends or is dropped. A phone that resumes after a
    /// [`ControlConfig::report_gap`] counts once: its old report ended
    /// first. Not what a drain cuts: a phone silent past the gap and an SRT
    /// sender whose open is in flight have no report (that is the server's
    /// `sessions_running`).
    sessions_open,
    /// Opens answered 201: rest-api opened the session.
    sessions_authorized,
    /// Open attempts that failed transiently (retried).
    authorize_failed,
    /// Open rejected (400, 401, 403, 429): that report is given up.
    authorize_refused,
    /// Stats rows posted in batches.
    stats_sent,
    /// Stats rows of batches that failed (not retried).
    stats_failed,
    /// Stats samples never posted: queue full, too old when their turn
    /// came, the report has no session (not open yet, or refused), or the
    /// batch overflowed.
    stats_dropped,
    /// Session ends delivered.
    sessions_ended,
    /// Session ends given up after [`END_ATTEMPTS`] or a rejection.
    end_failed,
    /// ws-server socket opened (the first time and every reconnect).
    ws_connects,
    /// ws-server dials that failed (token fetch, handshake or timeout).
    ws_failed,
    /// `ingest_stats` frames sent to ws-server.
    ws_sent,
    /// `ingest_stats` frames dropped: queue full, or the socket was down.
    ws_dropped,
    /// Privacy scenes posted to rest-api (SWIRL-441).
    privacy_sent,
    /// Privacy scenes given up: refused (4xx), or not delivered within 30 s.
    privacy_failed,
}

fn inc(c: &AtomicU64) {
    c.fetch_add(1, Ordering::Relaxed);
}

/// Warns once when the control plane is in trouble, and says when it is
/// back.
#[derive(Debug, Default)]
struct Health {
    troubled: AtomicBool,
}

impl Health {
    fn trouble(&self, what: &'static str, err: Option<&ControlError>) {
        if !self.troubled.swap(true, Ordering::Relaxed) {
            let error = err.map(|e| error_chain(e)).unwrap_or_default();
            warn!(
                what,
                error = %error,
                "rest-api is slow or unreachable; session reports are delayed or dropped \
                 (counted) until it answers again; streams are not affected"
            );
        }
    }

    fn ok(&self, stats: &ControlStats) {
        if self.troubled.swap(false, Ordering::Relaxed) {
            let s = stats.snapshot();
            info!(
                stats_dropped = s.stats_dropped,
                stats_failed = s.stats_failed,
                authorize_failed = s.authorize_failed,
                "rest-api answers again (counters since start)"
            );
        }
    }
}

struct Ctx {
    client: Arc<SessionClient>,
    stats: Arc<ControlStats>,
    health: Arc<Health>,
    max_age: Duration,
    /// The node's stats batch.
    batch: batch::Batch,
    /// The node's ws-server socket.
    ws: WsReport,
}

/// Reports sessions to rest-api and ws-server. See the module docs.
pub struct StatsBridge {
    ctx: Arc<Ctx>,
    config: ControlConfig,
    /// Each worker holds a clone; [`Self::drain`] drops this one and waits
    /// until the receiver sees every clone gone.
    workers: Mutex<Option<mpsc::Sender<()>>>,
    done: Mutex<Option<mpsc::Receiver<()>>>,
    /// Stops the batch task, which then flushes once more.
    flusher: Mutex<Option<batch::Flusher>>,
}

impl std::fmt::Debug for StatsBridge {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StatsBridge")
            .field("config", &self.config)
            .finish_non_exhaustive()
    }
}

impl StatsBridge {
    /// Reports through the node's session client. Spawns the batch and
    /// ws-server tasks: needs a tokio runtime.
    pub fn new(session: Arc<SessionClient>, config: &ControlConfig) -> Self {
        let (tx, rx) = mpsc::channel(1);
        let stats = Arc::<ControlStats>::default();
        let ctx = Arc::new(Ctx {
            ws: WsReport::spawn(session.clone(), stats.clone()),
            client: session,
            stats,
            health: Arc::default(),
            max_age: config.stats_max_age,
            batch: batch::Batch::new(),
        });
        let flusher = batch::spawn(&ctx, config.batch_interval);
        Self {
            ctx,
            config: config.clone(),
            workers: Mutex::new(Some(tx)),
            done: Mutex::new(Some(rx)),
            flusher: Mutex::new(Some(flusher)),
        }
    }

    pub fn config(&self) -> &ControlConfig {
        &self.config
    }

    pub fn stats(&self) -> Arc<ControlStats> {
        self.ctx.stats.clone()
    }

    /// The node's ws-server socket (the `node_health` frames, SWIRL-424).
    pub(crate) fn ws(&self) -> WsReport {
        self.ctx.ws.clone()
    }

    /// The client, for a caller that must wait for the open's answer (the
    /// SRT listener, SWIRL-87).
    pub(crate) fn client(&self) -> Arc<SessionClient> {
        self.ctx.client.clone()
    }

    /// Starts a report that opens the session on its worker; ws-server's
    /// commands for it go to `commands` while it is open, and its rest-api
    /// session id to `privacy` once open. Never blocks; needs a tokio
    /// runtime.
    pub(crate) fn start(
        &self,
        req: AuthorizeRequest,
        commands: Option<mpsc::Sender<LiveCommand>>,
        privacy: Option<PrivacyIds>,
    ) -> SessionReport {
        self.spawn(Begin::Authorize(req), commands, privacy)
    }

    /// Starts a report for a session the caller already opened.
    pub fn authorized(&self, auth: Authorization, protocol: Protocol) -> SessionReport {
        self.spawn(Begin::Authorized(auth, protocol), None, None)
    }

    /// A live session's privacy poster (SWIRL-441, [`privacy`]). Needs a
    /// tokio runtime.
    pub(crate) fn privacy(&self) -> PrivacyPoster {
        PrivacyPoster::spawn(self.ctx.clone())
    }

    fn spawn(
        &self,
        begin: Begin,
        commands: Option<mpsc::Sender<LiveCommand>>,
        privacy: Option<PrivacyIds>,
    ) -> SessionReport {
        inc(&self.ctx.stats.reports_started);
        inc(&self.ctx.stats.sessions_open);
        let (tx, rx) = mpsc::channel(self.config.stats_queue);
        let (end_tx, end_rx) = oneshot::channel();
        let guard = lock(&self.workers).clone();
        tokio::spawn(worker(
            self.ctx.clone(),
            begin,
            commands,
            privacy,
            rx,
            end_rx,
            guard,
        ));
        SessionReport {
            tx,
            end: Some(end_tx),
            ctx: self.ctx.clone(),
        }
    }

    /// Waits up to `deadline` for every report whose end was given to
    /// deliver it (or give up). Call once, after the sessions ended; `false`
    /// when the deadline passed first (the rest is abandoned). Then posts
    /// the last batch, within another `deadline`.
    pub async fn drain(&self, deadline: Duration) -> bool {
        drop(lock(&self.workers).take());
        // The guard must not live across the await (Send).
        let done = lock(&self.done).take();
        let ended = match done {
            Some(mut done) => tokio::time::timeout(deadline, done.recv()).await.is_ok(),
            None => true,
        };
        self.stop_flusher(deadline).await && ended
    }
}

enum Begin {
    Authorize(AuthorizeRequest),
    Authorized(Authorization, Protocol),
}

struct Sample {
    at: Instant,
    report: StatsReport,
    /// Sent at once on a change ([`SessionReport::stats_now`]).
    at_once: bool,
}

/// What the end carries: the average bitrate and the reason.
type End = (Option<u32>, Option<SessionEndReason>);

/// One session's report: a handle to its worker. Dropping it without
/// [`Self::end`] ends the report too (without a bitrate).
pub struct SessionReport {
    tx: mpsc::Sender<Sample>,
    end: Option<oneshot::Sender<End>>,
    ctx: Arc<Ctx>,
}

impl std::fmt::Debug for SessionReport {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SessionReport").finish_non_exhaustive()
    }
}

impl SessionReport {
    /// Queues one sample. Never blocks: a full queue drops it (counted).
    pub fn stats(&self, report: StatsReport) {
        self.send(report, false);
    }

    /// Queues an extra sample, sent at once on a feed state change: only
    /// to ws-server, as kind `ingest_stats_now` (ws-server broadcasts it as
    /// `streamwizard.ingest_stats_now`, so a consumer that counts the 1 s
    /// samples as polls never sees it), never into the batch. Its window
    /// overlaps the next 1 s sample's. Only when the queue is empty, so it
    /// never takes the place of a 1 s sample; else dropped (counted).
    pub fn stats_now(&self, report: StatsReport) {
        if self.tx.capacity() < self.tx.max_capacity() {
            inc(&self.ctx.stats.stats_dropped);
            return;
        }
        self.send(report, true);
    }

    fn send(&self, report: StatsReport, at_once: bool) {
        let sample = Sample {
            at: Instant::now(),
            report,
            at_once,
        };
        match self.tx.try_send(sample) {
            Ok(()) => {}
            Err(mpsc::error::TrySendError::Full(_)) => {
                inc(&self.ctx.stats.stats_dropped);
                self.ctx.health.trouble("stats queue full", None);
            }
            // The worker gave up (refused); already logged.
            Err(mpsc::error::TrySendError::Closed(_)) => inc(&self.ctx.stats.stats_dropped),
        }
    }

    /// Ends the report: the worker posts the session end with this average
    /// bitrate (kbit/s) and reason. Never blocks.
    pub fn end(mut self, last_bitrate_kbps: Option<u32>, reason: Option<SessionEndReason>) {
        if let Some(end) = self.end.take() {
            let _ = end.send((last_bitrate_kbps, reason));
        }
    }
}

impl Drop for SessionReport {
    fn drop(&mut self) {
        // Runs once per report, after `end` too.
        self.ctx.stats.sessions_open.fetch_sub(1, Ordering::Relaxed);
        if let Some(end) = self.end.take() {
            let _ = end.send((None, None));
        }
    }
}

async fn worker(
    ctx: Arc<Ctx>,
    begin: Begin,
    commands: Option<mpsc::Sender<LiveCommand>>,
    privacy: Option<PrivacyIds>,
    mut rx: mpsc::Receiver<Sample>,
    mut end_rx: oneshot::Receiver<End>,
    _guard: Option<mpsc::Sender<()>>,
) {
    let (auth, protocol) = match begin {
        Begin::Authorized(auth, protocol) => (auth, protocol),
        Begin::Authorize(req) => match authorize(&ctx, &req, &mut end_rx).await {
            Some(auth) => (auth, req.protocol),
            None => return,
        },
    };
    if let Some(ids) = privacy {
        ids.send_replace(Some(auth.session_id.clone()));
    }
    // Until the end (dropped on every way out, a cancelled task too).
    let route = commands.map(|tx| ctx.ws.routes().register(auth.session_id.clone(), tx));
    let end = loop {
        tokio::select! {
            biased;
            end = &mut end_rx => break end.unwrap_or_default(),
            sample = rx.recv() => match sample {
                Some(sample) => ctx.record(&auth, protocol, &sample),
                None => break (None, None),
            },
        }
    };
    // Samples queued before the end (the last one of a stopped session
    // carries its final packets, SWIRL-137) still count.
    while let Ok(sample) = rx.try_recv() {
        ctx.record(&auth, protocol, &sample);
    }
    drop(route);
    post_end(&ctx, &auth, end).await;
}

/// The open, retried on transient errors until it succeeds, is refused, or
/// the report ends while waiting to retry. `None`: no session (nothing to
/// end).
async fn authorize(
    ctx: &Ctx,
    req: &AuthorizeRequest,
    end_rx: &mut oneshot::Receiver<End>,
) -> Option<Authorization> {
    let mut wait = RETRY_FIRST;
    loop {
        match ctx.client.open_ingest_session(req).await {
            Ok(auth) => {
                inc(&ctx.stats.sessions_authorized);
                ctx.health.ok(&ctx.stats);
                return Some(auth);
            }
            Err(e) if e.is_transient() => {
                inc(&ctx.stats.authorize_failed);
                ctx.health.trouble("session open", Some(&e));
                tokio::select! {
                    biased;
                    _ = &mut *end_rx => return None,
                    () = tokio::time::sleep(wait) => {}
                }
                wait = (wait * 2).min(RETRY_MAX);
            }
            Err(e) => {
                inc(&ctx.stats.authorize_refused);
                warn!(
                    credential = ?req.credential,
                    protocol = ?req.protocol,
                    error = %error_chain(&e),
                    "rest-api did not open the session; it is not reported (the stream is not \
                     affected)"
                );
                return None;
            }
        }
    }
}

async fn post_end(ctx: &Ctx, auth: &Authorization, (last_bitrate_kbps, reason): End) {
    let mut wait = RETRY_FIRST;
    for attempt in 1..=END_ATTEMPTS {
        match ctx
            .client
            .end_ingest_session(auth, last_bitrate_kbps, reason)
            .await
        {
            Ok(()) => {
                inc(&ctx.stats.sessions_ended);
                ctx.health.ok(&ctx.stats);
                return;
            }
            Err(e) if e.is_transient() && attempt < END_ATTEMPTS => {
                ctx.health.trouble("session end", Some(&e));
                tokio::time::sleep(wait).await;
                wait *= 2;
            }
            Err(e) => {
                inc(&ctx.stats.end_failed);
                warn!(
                    ingest_session = %auth.session_id,
                    error = %error_chain(&e),
                    "session end not delivered to rest-api; the session stays open there"
                );
                return;
            }
        }
    }
}
