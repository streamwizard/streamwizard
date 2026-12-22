//! The plugin socket and its dispatcher (architecture §5.3).
//!
//! The order of the phone socket since SWIRL-178 ([`server`](mod@crate::server)),
//! per datagram, before any crypto:
//!
//! 1. the clear header decodes and the datagram is at most `MAX_DATAGRAM`,
//!    and the `session_id` is not 0; else, if the source is within its
//!    invalid-packet budget, charge it, and drop;
//! 2. the id is **held**. Its datagrams never meet the budget and are never
//!    charged, so what a neighbour on the same address sends never touches
//!    a running connection:
//!    - it has a connection: the connection's bounded queue (drop when
//!      full);
//!    - it is spent (its connection ended, it was refused as created
//!      before the process start, or a dev id the dev file used or
//!      refused): drop, no lookup (`plugin_keys_spent_dropped`);
//!    - its rest-api lookup is in flight: drop (the plugin repeats its
//!      probe every second); the dev file is still asked, so a dev entry
//!      is not delayed by it;
//! 3. everything else (new or negative-cached ids): drop if the source is
//!    over its budget. Then, with `SWL_PLUGIN_DEV_SESSIONS` set, the
//!    [`DevSessionSource`] first (unchanged since SWIRL-172: a new eligible
//!    entry gets its connection and the datagram, uncharged; the file is
//!    read at most once per second, and a datagram that finds the read
//!    rate limited is dropped and charged without a rest-api lookup).
//!    Otherwise charge the source, and drop a negative-cached id, or start
//!    a rest-api lookup ([`lookup`](super::lookup)): one per id in flight,
//!    at most `max_pending_lookups`, at most `max_plugin_conns`
//!    connections, and connections + lookups + spent ids at most
//!    `max_known_sessions`; at a bound the id gets no lookup
//!    (`plugin_lookups_refused`). The datagram is dropped.
//!
//! A lookup runs in its own task and reports back over a channel; the
//! dispatcher never waits on HTTP. A found session is checked here, the one
//! place that derives rest-api plugin keys ([`lookup::derive`]): it is
//! dropped unused if the id got a connection meanwhile (a dev pick-up) or
//! is spent; another protocol version, or `max_plugin_conns` reached, is
//! refused (negative cache); `created_at` before the process start is
//! refused for good (logged once, `plugin_sessions_before_start`, spent).
//!
//! Per tenant (SWIRL-459), so one plugin-token holder cannot fill the
//! node-wide caps: a found session whose user has `max_spent_per_user`
//! spent ids is refused (negative cache); a newer session (`created_at`)
//! of an instance that has a looked-up connection ends that connection at
//! once (revoked, its id spent: rest-api keeps one open session per
//! instance), an older or as old one is refused for good (spent); a user
//! with `max_plugin_conns_per_user` looked-up connections gets no more
//! (negative cache). Refusals count in `plugin_lookups_refused`.
//! A 404 and every error go to the negative cache (`negative_ttl`; a 429's
//! `Retry-After` is only logged).
//!
//! A looked-up connection can end ([`conn`]); the dispatcher then removes
//! it from its table and the hub, and the id is spent: its datagrams get
//! no answer and no lookup, and it is never derived again in this process.
//!
//! The budget is the phone socket's setting with its own buckets.

use std::collections::HashMap;
use std::future::Future;
use std::io;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use protocol::{ClearHeader, MAX_DATAGRAM, PROTOCOL_VERSION};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tokio::net::UdpSocket;
use tokio::sync::mpsc;
use tokio::task::{JoinError, JoinSet};
use tracing::{debug, error, info, warn};

use super::conn::{self, ConnEnd, ConnEndReason, ConnParams, LookedUp};
use super::dev_sessions::{DevSessionSource, Lookup};
use super::lookup::{self, LookupDone, Lookups, Outcome};
use super::{ConnSetup, PluginHub};
use crate::config::ServerConfig;
use crate::live::Datagram;
use crate::ratelimit::InvalidLimiter;
use crate::server::{LogLimiter, ServerError, ServerStats, inc, lock};
use crate::session::{LookupError, PluginSession, SessionClient, SessionId};

mod conns;
mod tenants;

/// The bound plugin socket with its sessions, before [`Self::run`].
pub struct PluginListener {
    socket: Arc<UdpSocket>,
    hub: Arc<PluginHub>,
    setups: Vec<ConnSetup>,
    dev: Option<DevSessionSource>,
    config: Arc<ServerConfig>,
    stats: Arc<ServerStats>,
    client: Arc<SessionClient>,
    process_start: OffsetDateTime,
}

impl PluginListener {
    /// Loads the eligible entries of `SWL_PLUGIN_DEV_SESSIONS` (if set:
    /// created at or after `process_start`, SWIRL-172) and binds the
    /// socket. `None` when `plugin_listen` is off. Other plugin sessions
    /// are looked up at rest-api with `client`.
    pub(crate) async fn bind(
        config: &Arc<ServerConfig>,
        stats: &Arc<ServerStats>,
        client: &Arc<SessionClient>,
        process_start: OffsetDateTime,
    ) -> Result<Option<Self>, ServerError> {
        let Some(addr) = config.plugin_listen else {
            return Ok(None);
        };
        let mut dev = config
            .plugin_dev_sessions
            .as_ref()
            .map(|path| DevSessionSource::new(path.clone(), process_start, stats.clone()));
        let sessions = match &mut dev {
            Some(source) => {
                let s = source.load_all()?;
                let fallback_ms = config.plugin_reliability.latency_us / 1000;
                // `<id>:<budget ms>`; `(env)` marks the SWL_PLUGIN_LATENCY_MS
                // fallback (an entry without latency_ms).
                let ids: Vec<String> = s
                    .iter()
                    .map(|s| match s.latency_ms {
                        Some(ms) => format!("{}:{ms}", s.id),
                        None => format!("{}:{fallback_ms}(env)", s.id),
                    })
                    .collect();
                info!(
                    count = s.len(),
                    ids = %ids.join(","),
                    refused = stats.plugin_sessions_before_start.load(std::sync::atomic::Ordering::Relaxed),
                    "plugin dev sessions loaded (local development only; entries written later are \
                     picked up when their plugin sends)"
                );
                s
            }
            None => Vec::new(),
        };
        let socket = UdpSocket::bind(addr)
            .await
            .map_err(|source| ServerError::Bind { addr, source })?;
        let (hub, setups) = PluginHub::new(sessions, config.plugin_media_queue);
        Ok(Some(Self {
            socket: Arc::new(socket),
            hub,
            setups,
            dev,
            config: config.clone(),
            stats: stats.clone(),
            client: client.clone(),
            process_start,
        }))
    }

    pub fn local_addr(&self) -> io::Result<SocketAddr> {
        self.socket.local_addr()
    }

    pub fn hub(&self) -> Arc<PluginHub> {
        self.hub.clone()
    }

    /// Runs the connections and the dispatcher until `shutdown`.
    pub(crate) async fn run(self, shutdown: impl Future<Output = ()>) {
        let Self {
            socket,
            hub,
            setups,
            dev,
            config,
            stats,
            client,
            process_start,
        } = self;
        let limiter = Arc::new(Mutex::new(InvalidLimiter::new(
            config.invalid_limit,
            config.max_tracked_sources,
            Instant::now(),
        )));
        // At most `max_pending_lookups` lookups report at a time, so their
        // sends never wait.
        let (done_tx, mut done_rx) = mpsc::channel(config.max_pending_lookups.max(1));
        let mut d = Dispatch {
            table: HashMap::new(),
            tasks: JoinSet::new(),
            task_ids: HashMap::new(),
            owners: HashMap::new(),
            dev,
            lookups: Lookups::default(),
            client,
            done_tx,
            process_start,
            hub,
            socket: socket.clone(),
            config,
            limiter,
            stats,
            reject_log: LogLimiter::new(10),
        };
        for setup in setups {
            d.spawn(setup, None);
        }
        if let Ok(addr) = socket.local_addr() {
            info!(addr = %addr, sessions = d.table.len(), audio = d.config.plugin_audio.as_str(), "plugin connections listening (UDP; SWL_PLUGIN_AUDIO)");
        }
        tokio::pin!(shutdown);
        let mut buf = vec![0u8; MAX_DATAGRAM + 1];
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            enum Wake {
                Shutdown,
                Datagram(io::Result<(usize, SocketAddr)>),
                Lookup(LookupDone),
                Ended(Result<(tokio::task::Id, ConnEnd), JoinError>),
                Tick,
            }
            let wake = tokio::select! {
                () = &mut shutdown => Wake::Shutdown,
                r = socket.recv_from(&mut buf) => Wake::Datagram(r),
                Some(done) = done_rx.recv() => Wake::Lookup(done),
                Some(res) = d.tasks.join_next_with_id(), if !d.tasks.is_empty() => Wake::Ended(res),
                _ = tick.tick() => Wake::Tick,
            };
            match wake {
                Wake::Shutdown => break,
                Wake::Datagram(Ok((n, src))) => d.on_datagram(&buf[..n], src),
                Wake::Datagram(Err(e)) => debug!(error = %e, "plugin UDP receive error"),
                Wake::Lookup(done) => d.on_lookup(done),
                Wake::Ended(res) => d.on_conn_end(res),
                Wake::Tick => {
                    let now = Instant::now();
                    lock(&d.limiter).prune(now);
                    d.lookups.prune(now);
                }
            }
        }
        // Dropping the queues ends the connection tasks.
        d.table.clear();
        while d.tasks.join_next().await.is_some() {}
    }
}

/// What the dev file said about an id without a connection.
enum DevPick {
    /// No dev file.
    Off,
    /// A new entry: its connection now has the datagram.
    Found,
    /// Used or refused: held, dropped.
    Spent,
    /// Not read (the last read was less than a second ago).
    NotRead,
    /// Read, no eligible entry for it.
    NotFound,
}

struct Dispatch {
    table: HashMap<u64, mpsc::Sender<Datagram>>,
    tasks: JoinSet<ConnEnd>,
    /// Session of each connection task, for a task that fails.
    task_ids: HashMap<tokio::task::Id, SessionId>,
    /// The owner of each looked-up connection (SWIRL-459).
    owners: HashMap<u64, tenants::Owner>,
    /// The dev sessions file, for ids that have no connection yet.
    dev: Option<DevSessionSource>,
    lookups: Lookups,
    client: Arc<SessionClient>,
    done_tx: mpsc::Sender<LookupDone>,
    /// Only sessions created at or after this get keys (§4.3).
    process_start: OffsetDateTime,
    hub: Arc<PluginHub>,
    socket: Arc<UdpSocket>,
    config: Arc<ServerConfig>,
    limiter: Arc<Mutex<InvalidLimiter>>,
    stats: Arc<ServerStats>,
    reject_log: LogLimiter,
}
