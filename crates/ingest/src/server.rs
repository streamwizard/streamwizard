//! UDP receiver for the custom protocol, single link per session for now
//! (architecture §5.3).
//!
//! One dispatcher task owns the socket's receive side and the session
//! table. Per datagram it does only cheap work, in this order:
//!
//! 0. a region ping echo request (exactly 16 B, §4.4, SWIRL-314) is
//!    answered with its 16 B reply if the source and the node are within
//!    their echo budget ([`EchoLimiter`], a bounded per-source table),
//!    else dropped. Nothing else: no invalid-packet charge, no lookup;
//! 1. the clear header decodes and the datagram is at most `MAX_DATAGRAM`,
//!    and the `session_id` is not 0; else, if the source is within its
//!    invalid-packet budget ([`InvalidLimiter`]), charge it, and drop;
//! 2. the id is **held** (in the session table, or in the key ring: keys
//!    out, parked or spent). Its datagrams never meet the budget and are
//!    never charged (SWIRL-178), so what a neighbour on the same address
//!    (carrier NAT) sends never touches a running or resuming session:
//!    - a live session: hand the datagram to its task through a bounded
//!      queue (drop when full);
//!    - being looked up, or its task just ended (keys out): drop (the
//!      phone resends);
//!    - keys spent (used in this process and gone, see
//!      [`keyring`](mod@crate::keyring)): drop, no lookup;
//!    - parked: start its resume lookup (one in flight per id), unless the
//!      id is in the negative cache (its last resume lookup failed): then
//!      drop. A resume never meets the lookup budget of step 3;
//! 3. otherwise (a new id, or one in the negative cache: unknown, expired,
//!    revoked, refused or rate limited in the last
//!    [`ServerConfig::negative_ttl`]):
//!    1. drop if the source is over its invalid-packet budget, before any
//!       other work;
//!    2. a negative-cached id: charge the source, drop;
//!    3. a new id: if the server is at a capacity bound
//!       ([`ServerConfig::max_pending_lookups`],
//!       [`ServerConfig::max_sessions`], [`ServerConfig::max_negative_entries`],
//!       [`ServerConfig::max_known_sessions`]): charge, drop
//!       (`lookups_refused`);
//!    4. the **lookup budget** of new ids ([`LookupLimiter`],
//!       [`ServerConfig::lookup_limits`], SWIRL-179): per source (IPv4
//!       address, IPv6 /48) lookups in flight and misses, then the node's
//!       lookup rate. Over it: drop, **without** a charge and without a
//!       negative entry (`lookups_budget_dropped`), so the id is looked up
//!       when its source's budget is back (the phone resends its hello);
//!    5. charge the source and start one rest-api lookup.
//!
//! Which new-id lookups cost the source a miss token (a lookup that starts
//! a session never does): 404, another protocol version, an expired
//! session, a `latency_ms` out of range, a session refused at key checkout,
//! and a 429. A 429 counts because since SWIRL-180 rest-api answers it to a
//! miss over the node's miss limit (a servable session is always answered,
//! except under the route's load limit that real use never reaches), so the
//! per-source budget works the same over that limit. A lookup error
//! (rest-api down, 5xx, timeout, a bad answer, the node key refused) says
//! nothing about the id and is free, so an outage never drains a phone's
//! address.
//!
//! **A 429 is transient**: the id goes into the negative cache for
//! [`ServerConfig::negative_ttl`] only, never for its `Retry-After`
//! (`lookups_rate_limited`, a rate-limited warning); parked keys stay.
//!
//! A held id's datagrams can still be charged inside its session task
//! (failed tag, replay, too old; see [`live`](mod@crate::live)), which only
//! limits that source's unheld-id traffic. A new session waits until its
//! source is back within both budgets (invalid packets and lookup misses);
//! the phone keeps resending its hello. The session tasks' re-checks (see
//! [`live`](mod@crate::live)) go to rest-api from the task and never meet
//! the dispatcher's limits.
//!
//! No crypto happens in the dispatcher. When a lookup confirms the session,
//! the key ring hands out its keys: the parked ones if the session ended
//! idle earlier in this process, otherwise derived from the secret (once
//! per id per process). Each session task (see [`live`](mod@crate::live))
//! holds the keys, opens and handles its datagrams, drives the reliability
//! timers and writes the recording and trace; when it ends, the keys go
//! back to the key ring.

use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::io;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use protocol::{
    ClearHeader, MAX_DATAGRAM, PROTOCOL_VERSION, ReliabilityConfig, SESSION_SECRET_LEN, echo_reply,
    echo_request,
};
use secrecy::SecretBox;
use serde::Serialize;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tokio::net::UdpSocket;
use tokio::sync::mpsc;
use tokio::task::{JoinError, JoinSet};
use tracing::{debug, error, info, warn};
use zeroize::Zeroizing;

use crate::config::{
    ENV_PLUGIN_DEV_SESSIONS, ENV_PLUGIN_LISTEN, ENV_SRT_OUTPUT, ENV_SRTLA_INPUT, ServerConfig,
    is_exposed,
};
use crate::control::Protocol;
use crate::keyring::{CheckIn, Checkout, KeyRing, KeyStatus, Refused, SessionLease};
use crate::live::{
    self, Budget, BudgetSource, Ceiling, CeilingSource, Datagram, EndReason, LiveParams, SessionEnd,
};
use crate::lookup_budget::{Cost, LookupLimiter, Ticket};
use crate::loop_stall::{self, HEARTBEAT, StallLog};
use crate::plugin::{PluginHub, PluginListener};
use crate::ratelimit::{EchoLimiter, EchoLimits, InvalidLimiter};
use crate::recorder::DiskBudget;
use crate::session::{LookupError, MaxBitrate, Session, SessionClient, SessionId};
use crate::srt_in::{InputListener, SrtInput, SrtInputError};
use crate::srt_out::{SrtOutput, SrtOutputError};
use crate::stats_bridge::{ControlStats, StatsBridge};
use crate::udp_socket::{self, DropCounter, RecvBuffer};

mod dispatch_input;
mod dispatch_session;
mod lifecycle;
mod stats;

pub(crate) use stats::Running;
pub use stats::{ServerStats, StatsSnapshot};

pub(crate) fn inc(c: &AtomicU64) {
    c.fetch_add(1, Ordering::Relaxed);
}

pub(crate) fn add(c: &AtomicU64, n: u64) {
    c.fetch_add(n, Ordering::Relaxed);
}

/// At most `per_second` log lines per second for one kind of event.
#[derive(Debug)]
pub(crate) struct LogLimiter {
    per_second: u32,
    window: Instant,
    count: u32,
}

impl LogLimiter {
    pub(crate) fn new(per_second: u32) -> Self {
        Self {
            per_second,
            window: Instant::now(),
            count: 0,
        }
    }

    pub(crate) fn allow(&mut self, now: Instant) -> bool {
        if now.saturating_duration_since(self.window) >= Duration::from_secs(1) {
            self.window = now;
            self.count = 0;
        }
        self.count += 1;
        self.count <= self.per_second
    }
}

/// Unknown, expired or revoked ids, each for one TTL. All entries share the
/// TTL, so insertion order is expiry order.
#[derive(Debug, Default)]
struct NegativeCache {
    until: HashMap<u64, Instant>,
    order: VecDeque<(u64, Instant)>,
}

impl NegativeCache {
    fn contains(&self, id: u64, now: Instant) -> bool {
        self.until.get(&id).is_some_and(|&t| now < t)
    }

    fn insert(&mut self, id: u64, until: Instant) {
        self.until.insert(id, until);
        self.order.push_back((id, until));
    }

    fn prune(&mut self, now: Instant) {
        while let Some(&(id, t)) = self.order.front() {
            if t > now {
                break;
            }
            self.order.pop_front();
            if self.until.get(&id).is_some_and(|&u| u <= now) {
                self.until.remove(&id);
            }
        }
    }

    fn len(&self) -> usize {
        self.until.len()
    }
}

#[derive(Debug)]
enum Entry {
    Active(mpsc::Sender<Datagram>),
    Pending,
}

/// A session that rest-api confirmed. The secret stays in its zeroizing
/// box until the key ring derives from it or drops it unused (parked keys).
struct Grant {
    secret: SecretBox<[u8; SESSION_SECRET_LEN]>,
    /// The session's owner: the key ring's per-user cap (SWIRL-460).
    user_id: String,
    created_at: Option<OffsetDateTime>,
    expires_at: OffsetDateTime,
    output_keys: Zeroizing<Vec<String>>,
    /// The session's `latency_ms` as rest-api sent it (the dispatcher checks
    /// the range), or `None` without the field.
    latency_ms: Option<u32>,
    /// The auto-grow cap (SWIRL-375); the dispatcher checks it.
    latency_max_ms: Option<u32>,
    /// The session's `max_bitrate_kbps` (SWIRL-118); the dispatcher checks
    /// the range.
    max_bitrate_kbps: MaxBitrate,
    /// The streamer's outage thresholds (SWIRL-40), checked by the lookup.
    outage: crate::outage::OutageThresholds,
}

enum Outcome {
    Found(Grant),
    NotFound,
    Unsupported(u8),
    Failed(LookupError),
}

struct LookupDone {
    id: SessionId,
    /// A new id's lookup budget, given back when it finishes; `None` for a
    /// resume (never limited).
    ticket: Option<Ticket>,
    outcome: Outcome,
}

#[derive(Debug, thiserror::Error)]
pub enum ServerError {
    #[error("invalid configuration")]
    Config(#[from] crate::session::ConfigError),
    #[error("failed to bind the UDP socket on {addr}")]
    Bind {
        addr: SocketAddr,
        #[source]
        source: io::Error,
    },
    #[error(transparent)]
    Srt(#[from] SrtOutputError),
    #[error(transparent)]
    SrtInput(#[from] SrtInputError),
    #[error(transparent)]
    PluginSessions(#[from] crate::plugin::DevSessionsError),
}

/// The receiver. See the module docs.
pub struct Server {
    socket: Arc<UdpSocket>,
    config: Arc<ServerConfig>,
    client: Arc<SessionClient>,
    stats: Arc<ServerStats>,
    srt: Option<Arc<SrtOutput>>,
    plugin: Option<PluginListener>,
    plugin_addr: Option<SocketAddr>,
    /// Disk use of the recordings, if `SWL_RECORD` is on.
    recordings: Option<Arc<DiskBudget>>,
    /// Only sessions created at or after this get keys (§4.3).
    process_start: OffsetDateTime,
    /// Session reports to rest-api and ws-server (always set by `bind`).
    control: Option<Arc<StatsBridge>>,
    /// SRT and SRTLA input listeners (SWIRL-87), if configured.
    srt_input: Option<SrtInput>,
    /// The phone socket's receive buffer, asked and granted (SWIRL-268).
    recv_buffer: RecvBuffer,
}

/// Logs every listener's effective address and the recording setting, and
/// warns about an OBS-facing listener or the SRTLA input on an exposed
/// address (SWIRL-134, SWIRL-503), and about dev plugin sessions on a
/// plugin listener that is not loopback.
fn log_listeners(
    phone: SocketAddr,
    srt: Option<SocketAddr>,
    plugin: Option<SocketAddr>,
    srtla_input: Option<SocketAddr>,
    dev_sessions: bool,
    recordings: Option<&DiskBudget>,
) {
    let or_off = |a: Option<SocketAddr>| a.map_or_else(|| "off".to_owned(), |a| a.to_string());
    info!(
        phone = %phone,
        srt_output = %or_off(srt),
        plugin = %or_off(plugin),
        recording = recordings.is_some(),
        "ingest listeners"
    );
    for (what, var, addr) in [
        ("SRT output (plain SRT)", ENV_SRT_OUTPUT, srt),
        ("plugin listener", ENV_PLUGIN_LISTEN, plugin),
        ("SRTLA input (srtla_rec)", ENV_SRTLA_INPUT, srtla_input),
    ] {
        if let Some(addr) = addr.filter(|a| is_exposed(*a)) {
            warn!(
                addr = %addr,
                "{what} is not on a private address and may be reachable from the internet; \
                 set {var} to a private address (loopback, LAN or tailnet). \
                 Expected only in a container whose host publishes the port on a private address"
            );
        }
    }
    if let Some(addr) = plugin.filter(|a| dev_sessions && !a.ip().to_canonical().is_loopback()) {
        warn!(
            addr = %addr,
            "dev plugin sessions ({ENV_PLUGIN_DEV_SESSIONS}) are on and the plugin listener is not loopback; \
             dev sessions have no expiry or revocation: use them only for tests"
        );
    }
}

struct Dispatcher {
    socket: Arc<UdpSocket>,
    config: Arc<ServerConfig>,
    client: Arc<SessionClient>,
    stats: Arc<ServerStats>,
    srt: Option<Arc<SrtOutput>>,
    plugin: Option<Arc<PluginHub>>,
    recordings: Option<Arc<DiskBudget>>,
    control: Option<Arc<StatsBridge>>,
    limiter: Arc<Mutex<InvalidLimiter>>,
    /// Region ping echo budget (dispatcher only).
    echo: EchoLimiter,
    /// Lookup budget of new ids (dispatcher only; resumes and re-checks
    /// never meet it).
    lookup_budget: LookupLimiter,
    table: HashMap<u64, Entry>,
    /// Phone session keys: the only place that derives them (see
    /// [`keyring`](mod@crate::keyring)).
    keys: KeyRing,
    /// Session of each task, so a failed task's keys are known to be lost.
    tasks: HashMap<tokio::task::Id, SessionId>,
    pending: usize,
    /// Of `pending`, the new-id lookups (those with a ticket; SWIRL-261).
    pending_new: usize,
    negative: NegativeCache,
    lookup_tx: mpsc::Sender<LookupDone>,
    sessions: JoinSet<SessionEnd>,
    reject_log: LogLimiter,
    /// New-id lookups dropped by the lookup budget (one line per second).
    budget_log: LogLimiter,
    /// Lookups rest-api answered with 429 (one line per second).
    rate_limited_log: LogLimiter,
    last_summary: (Instant, StatsSnapshot),
    /// Dispatcher stall lines (one per second).
    stall_log: StallLog,
}

/// Reads the kernel's drop count of the phone socket every second into
/// `socket_drops`; a warning when it grew (at most one per 10 s, with the
/// growth since the last one). Runs until aborted.
async fn watch_drops(counter: DropCounter, stats: Arc<ServerStats>) {
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut logged: Option<(Instant, u64)> = None;
    loop {
        tick.tick().await;
        let Ok(Some(drops)) = tokio::task::spawn_blocking(move || counter.read()).await else {
            continue;
        };
        stats.socket_drops.store(drops, Ordering::Relaxed);
        let now = Instant::now();
        let base = logged.map_or(0, |(_, base)| base);
        let due = logged
            .is_none_or(|(at, _)| now.saturating_duration_since(at) >= Duration::from_secs(10));
        if drops > base && due {
            warn!(
                socket_drops = drops,
                d_socket_drops = drops - base,
                rcvbuf_bytes = stats.udp_rcvbuf_bytes.load(Ordering::Relaxed),
                "kernel dropped datagrams of the phone socket: its receive buffer was full (a stall, or more traffic than the ingest reads)"
            );
            logged = Some((now, drops));
        }
    }
}

/// Checks the protocol version and keeps what the session needs (the
/// latency budget is checked by the dispatcher). The key ring derives from
/// the secret, or drops it unused when the session has parked keys. Runs in
/// the lookup task.
fn grant(session: Session) -> Outcome {
    let Session {
        secret,
        protocol_version,
        user_id,
        created_at,
        expires_at,
        output_keys,
        latency_ms,
        latency_max_ms,
        max_bitrate_kbps,
        outage,
        ..
    } = session;
    if protocol_version != PROTOCOL_VERSION {
        return Outcome::Unsupported(protocol_version);
    }
    Outcome::Found(Grant {
        secret,
        user_id,
        created_at,
        expires_at,
        output_keys,
        latency_ms,
        latency_max_ms,
        max_bitrate_kbps,
        outage,
    })
}

/// The configured SRT input listeners.
fn input_listeners(config: &ServerConfig) -> Vec<InputListener> {
    let internal = SocketAddr::from(([127, 0, 0, 1], 0));
    [
        (config.srt_input, Protocol::Srt, None),
        (config.srtla_input, Protocol::Srtla, None),
        // The built-in SRTLA front feeds a listener only it can reach.
        (
            config.srtla_listen.map(|_| internal),
            Protocol::Srtla,
            config.srtla_listen,
        ),
    ]
    .into_iter()
    .filter_map(|(addr, protocol, front)| {
        addr.map(|addr| InputListener {
            addr,
            protocol,
            front,
        })
    })
    .collect()
}

pub(crate) fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    // A poisoned limiter is still a valid limiter.
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The dispatcher's order (module docs): which datagrams meet the source
/// budget and which are charged (SWIRL-178). The dispatcher is driven
/// directly; nothing reads its socket, and a started lookup goes to a port
/// nobody answers on (only the start is counted).
#[cfg(test)]
mod tests;
