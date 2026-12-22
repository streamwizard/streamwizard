// SPDX-License-Identifier: MIT
//! The exchange worker (SWIRL-223 part 2, architecture §11.2 and §11.4):
//! one thread, `swl-auth`, owns the [`Client`] and makes every HTTP call.
//! Everything else only talks to it:
//!
//! - [`Worker::request`] asks for a new session and returns at once;
//! - [`Worker::status`] (or [`StatusCell::load`]) reads atomics only, cheap
//!   enough for a call per video frame;
//! - [`Worker::take`] hands a ready session out once, with a [`Reporter`]
//!   through which the client's connection state comes back;
//! - [`Worker::stop`] ends the newest session (best effort) and stops the
//!   thread, bounded in time whatever the network does.
//!
//! The worker decides when a request may go out (the "not before" time,
//! shown as [`Status::retry_in`]), renews the current session by the
//! phone's rule (§6, "Session renewal") and spaces sessions that die young
//! (the churn guard). Logs are fixed texts with status codes, session ids,
//! the ingest address, latency and lifetimes; never a token, a secret or a
//! body.

use std::fmt;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

use crate::answer::Session;
use crate::client::Client;
use crate::config::{Config, ENV_API_URL, ENV_TOKEN_FILE};
use crate::error::{Error, TokenError};
use crate::token::{FileTokenSource, Token, TokenSource};

mod feeds;
mod handle;
mod run;

pub use feeds::{FeedList, FeedsState};

/// Transport error, 5xx, any other status or a bad answer: the first wait
/// before the next session request; it doubles up to [`ERROR_WAIT_MAX`]
/// and goes back to this after a success.
pub const ERROR_WAIT_FIRST: Duration = Duration::from_secs(2);
pub const ERROR_WAIT_MAX: Duration = Duration::from_secs(30);
/// 429 without a usable `Retry-After`.
pub const RATE_LIMITED_WAIT: Duration = Duration::from_secs(10);
/// 403: the account has no access. The token is kept.
pub const FORBIDDEN_WAIT: Duration = Duration::from_secs(60);
/// 401: after this, a request reads the token again (no HTTP while it is
/// the refused one).
pub const TOKEN_RECHECK_WAIT: Duration = Duration::from_secs(10);
/// Churn guard: after a session whose client was not connected for
/// [`HEALTHY_AFTER`], the next create waits this long after it, doubling
/// for every further such session up to [`CHURN_GAP_MAX`].
pub const CHURN_GAP_FIRST: Duration = Duration::from_secs(5);
pub const CHURN_GAP_MAX: Duration = Duration::from_secs(60);
/// A session whose client was connected this long ends the churn guard.
pub const HEALTHY_AFTER: Duration = Duration::from_secs(30);
/// A failed renewal is tried again after this, doubling up to
/// [`RENEW_RETRY_MAX`] (the phone's 5, 10, 20, 40, 60 s), never past the
/// session's expiry.
pub const RENEW_RETRY_FIRST: Duration = Duration::from_secs(5);
pub const RENEW_RETRY_MAX: Duration = Duration::from_secs(60);
/// The renewal comes `min(1 h, E / 2)` before the end of a lifetime `E`.
pub const RENEW_MARGIN_MAX_S: u32 = 3600;
/// The `end` call at stop: its own client with these timeouts.
pub const END_CONNECT_TIMEOUT: Duration = Duration::from_secs(1);
pub const END_TOTAL_TIMEOUT: Duration = Duration::from_secs(1);
/// [`Worker::stop`] waits at most this long for the thread.
pub const STOP_WAIT: Duration = Duration::from_millis(1500);

/// No wait is longer than this (an `Instant` never overflows).
const MAX_WAIT: Duration = Duration::from_secs(7 * 86_400);

/// Every time and wait of the worker. [`Timing::default`] has the
/// constants above; tests shrink them.
#[derive(Debug, Clone)]
pub struct Timing {
    pub error_wait_first: Duration,
    pub error_wait_max: Duration,
    pub rate_limited_wait: Duration,
    pub forbidden_wait: Duration,
    pub token_recheck_wait: Duration,
    pub churn_gap_first: Duration,
    pub churn_gap_max: Duration,
    pub healthy_after: Duration,
    pub renew_retry_first: Duration,
    pub renew_retry_max: Duration,
    /// The length of one second of the rest-api's times (`expires_in`,
    /// `Retry-After` and the 1 h renewal margin). 1 s.
    pub server_second: Duration,
    pub end_connect_timeout: Duration,
    pub end_total_timeout: Duration,
    pub stop_wait: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            error_wait_first: ERROR_WAIT_FIRST,
            error_wait_max: ERROR_WAIT_MAX,
            rate_limited_wait: RATE_LIMITED_WAIT,
            forbidden_wait: FORBIDDEN_WAIT,
            token_recheck_wait: TOKEN_RECHECK_WAIT,
            churn_gap_first: CHURN_GAP_FIRST,
            churn_gap_max: CHURN_GAP_MAX,
            healthy_after: HEALTHY_AFTER,
            renew_retry_first: RENEW_RETRY_FIRST,
            renew_retry_max: RENEW_RETRY_MAX,
            server_second: Duration::from_secs(1),
            end_connect_timeout: END_CONNECT_TIMEOUT,
            end_total_timeout: END_TOTAL_TIMEOUT,
            stop_wait: STOP_WAIT,
        }
    }
}

impl Timing {
    /// A duration the rest-api gave, in this timing's seconds.
    fn server(&self, d: Duration) -> Duration {
        let secs = u32::try_from(d.as_secs()).unwrap_or(u32::MAX);
        self.server_second.saturating_mul(secs).min(MAX_WAIT)
    }

    /// When the renewal of a lifetime `e` (already scaled) is due, counted
    /// from the answer: `e - min(1 h, e / 2)`.
    fn renew_after(&self, e: Duration) -> Duration {
        e - self
            .server_second
            .saturating_mul(RENEW_MARGIN_MAX_S)
            .min(e / 2)
    }

    /// The churn guard's gap after `streak` sessions in a row that died
    /// young: first, doubled per session, capped.
    fn churn_gap(&self, streak: u32) -> Duration {
        self.churn_gap_first
            .saturating_mul(1u32 << streak.min(16))
            .min(self.churn_gap_max)
    }
}

/// Log levels of the worker's lines.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogLevel {
    Info,
    Warning,
}

/// Where the worker's log lines go (the ffi layer: the core's log
/// callback). Called on the worker thread and from [`Worker::stop`].
pub type LogSink = Arc<dyn Fn(LogLevel, &str) + Send + Sync>;

/// The worker's state. The numbers are the C API's `SWIRL_AUTH_*`.
#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    /// No worker: `SWL_API_URL` or `SWL_PLUGIN_TOKEN_FILE` unset or
    /// unusable.
    NotConfigured = 0,
    /// Nothing asked for, or the last session was taken.
    Idle = 1,
    /// A request is on its way.
    Fetching = 2,
    /// A session waits for [`Worker::take`].
    Ready = 3,
    /// The last request failed; a new one can go out after `retry_in`.
    Error = 4,
    /// 401: the token is dead; nothing is sent until the token changes.
    Unauthorized = 5,
    /// 403: the account has no access; the token is kept.
    Forbidden = 6,
}

impl State {
    fn from_u8(v: u8) -> State {
        match v {
            1 => State::Idle,
            2 => State::Fetching,
            3 => State::Ready,
            4 => State::Error,
            5 => State::Unauthorized,
            6 => State::Forbidden,
            _ => State::NotConfigured,
        }
    }
}

/// The kind of the last failure (no text from outside).
#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    None = 0,
    /// The token could not be read (missing file, permissions, format).
    Token = 1,
    /// No HTTP answer (connect, timeout, TLS).
    Transport = 2,
    /// A status the route does not expect (5xx, 503 "no ingest", 3xx).
    Status = 3,
    /// The answer broke the contract or was too large.
    BadAnswer = 4,
    /// 429.
    RateLimited = 5,
    /// 401.
    Unauthorized = 6,
    /// 403.
    Forbidden = 7,
}

impl Failure {
    fn from_u8(v: u8) -> Failure {
        match v {
            1 => Failure::Token,
            2 => Failure::Transport,
            3 => Failure::Status,
            4 => Failure::BadAnswer,
            5 => Failure::RateLimited,
            6 => Failure::Unauthorized,
            7 => Failure::Forbidden,
            _ => Failure::None,
        }
    }
}

/// A snapshot of the worker's state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Status {
    pub state: State,
    /// The last failure, `None` after a success.
    pub failure: Failure,
    /// The HTTP status of the last failure; 0 = none or no HTTP answer.
    pub http_status: u16,
    /// No session request goes out before this has passed; zero = now.
    pub retry_in: Duration,
}

/// The process-wide start of the worker's monotonic nanoseconds.
static EPOCH: OnceLock<Instant> = OnceLock::new();

fn epoch() -> Instant {
    *EPOCH.get_or_init(Instant::now)
}

fn mono_ns(t: Instant) -> u64 {
    u64::try_from(t.saturating_duration_since(epoch()).as_nanos()).unwrap_or(u64::MAX)
}

/// The worker's status in atomics: [`StatusCell::load`] never blocks and
/// never takes a lock, so it can run on a graphics thread every frame.
/// `const`-constructible, so the C API keeps one in a `static`.
#[derive(Debug)]
pub struct StatusCell {
    state: AtomicU8,
    failure: AtomicU8,
    http_status: AtomicU32,
    /// Monotonic ns (see [`epoch`]) of the "not before" time; 0 = none.
    not_before_ns: AtomicU64,
}

impl Default for StatusCell {
    fn default() -> Self {
        Self::new()
    }
}

impl StatusCell {
    pub const fn new() -> Self {
        Self {
            state: AtomicU8::new(State::NotConfigured as u8),
            failure: AtomicU8::new(Failure::None as u8),
            http_status: AtomicU32::new(0),
            not_before_ns: AtomicU64::new(0),
        }
    }

    /// The current status. Atomics only.
    pub fn load(&self) -> Status {
        let state = State::from_u8(self.state.load(Ordering::Acquire));
        let failure = Failure::from_u8(self.failure.load(Ordering::Acquire));
        let http_status = u16::try_from(self.http_status.load(Ordering::Acquire)).unwrap_or(0);
        let nb = self.not_before_ns.load(Ordering::Acquire);
        let retry_in = if nb == 0 {
            Duration::ZERO
        } else {
            Duration::from_nanos(nb.saturating_sub(mono_ns(Instant::now())))
        };
        Status {
            state,
            failure,
            http_status,
            retry_in,
        }
    }

    /// Back to "not configured" (no worker runs).
    pub fn set_not_configured(&self) {
        self.store(State::NotConfigured, Failure::None, 0, None);
    }

    fn store(&self, state: State, failure: Failure, http: u16, not_before: Option<Instant>) {
        let nb = not_before.map_or(0, |t| mono_ns(t).max(1));
        self.not_before_ns.store(nb, Ordering::Release);
        self.failure.store(failure as u8, Ordering::Release);
        self.http_status.store(u32::from(http), Ordering::Release);
        self.state.store(state as u8, Ordering::Release);
    }
}

/// Why the worker did not start.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartError {
    /// A setting is missing or unusable (the `Error`'s text says which).
    Config(Error),
    /// The thread could not be spawned.
    Thread,
}

impl fmt::Display for StartError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Config(e) => fmt::Display::fmt(e, f),
            Self::Thread => f.write_str("the worker thread could not be started"),
        }
    }
}

impl std::error::Error for StartError {}

impl From<Error> for StartError {
    fn from(e: Error) -> Self {
        Self::Config(e)
    }
}

#[derive(Debug, Clone, Copy)]
enum ConnEvent {
    Connected,
    NotConnected,
    Stopped,
}

enum Cmd {
    Request,
    Taken(u64),
    Conn {
        session_id: u64,
        event: ConnEvent,
        at: Instant,
    },
    Stop,
    Feeds,
}

/// Tells the worker how the client of one taken session is doing. Every
/// call is a non-blocking channel send (fine on the client thread); a
/// report after the worker stopped goes nowhere.
#[derive(Clone)]
pub struct Reporter {
    tx: Sender<Cmd>,
    session_id: u64,
}

impl fmt::Debug for Reporter {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Reporter")
            .field("session_id", &format_args!("{:016x}", self.session_id))
            .finish()
    }
}

impl Reporter {
    pub fn session_id(&self) -> u64 {
        self.session_id
    }

    /// The client hears the ingest (an authentic datagram).
    pub fn connected(&self) {
        self.send(ConnEvent::Connected);
    }

    /// The client lost the ingest or failed.
    pub fn not_connected(&self) {
        self.send(ConnEvent::NotConnected);
    }

    /// The client was stopped (or never started).
    pub fn stopped(&self) {
        self.send(ConnEvent::Stopped);
    }

    fn send(&self, event: ConnEvent) {
        let _ = self.tx.send(Cmd::Conn {
            session_id: self.session_id,
            event,
            at: Instant::now(),
        });
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What the worker thread and the callers share.
struct Shared {
    cell: &'static StatusCell,
    /// True while this worker may write `cell`; false once stop returned,
    /// so a worker left behind never writes over a newer one. Lock order:
    /// `live` before `ready`.
    live: Mutex<bool>,
    ready: Mutex<Option<Session>>,
    stopping: AtomicBool,
    done: Mutex<bool>,
    done_cv: Condvar,
    /// The feed list (SWIRL-229), separate from the session status.
    feeds: Mutex<FeedList>,
}

impl Shared {
    /// Writes the status. While a session waits in `ready` the state is
    /// `Ready` whatever `state` says.
    fn publish(&self, state: State, failure: Failure, http: u16, nb: Option<Instant>) {
        let live = lock(&self.live);
        if !*live {
            return;
        }
        let state = match (lock(&self.ready).is_some(), state) {
            (true, _) => State::Ready,
            (false, State::Ready) => State::Idle,
            (false, s) => s,
        };
        self.cell.store(state, failure, http, nb);
    }

    /// Puts a new session into `ready` and shows `Ready`, in one step for
    /// [`Worker::take`].
    fn put_ready(&self, session: Session, nb: Option<Instant>) {
        let live = lock(&self.live);
        *lock(&self.ready) = Some(session);
        if *live {
            self.cell.store(State::Ready, Failure::None, 0, nb);
        }
    }
}

const DEAD_TOKEN_LABEL: &[u8] = b"swl/1 plugin dead-token fingerprint\0";

/// The worker's token source: the real one behind a check that refuses the
/// token a 401 refused (SHA-256 fingerprint, in memory only), so a dead
/// token is never sent twice, on any route. A different token goes
/// through.
struct TokenGuard {
    inner: Arc<dyn TokenSource>,
    dead: Mutex<Option<[u8; 32]>>,
    /// The fingerprint of the token handed out last (the one a 401 refers
    /// to: the worker makes one call at a time).
    last: Mutex<Option<[u8; 32]>>,
}

impl TokenGuard {
    fn new(inner: Arc<dyn TokenSource>) -> Self {
        Self {
            inner,
            dead: Mutex::new(None),
            last: Mutex::new(None),
        }
    }

    fn fingerprint(t: &Token) -> [u8; 32] {
        Sha256::new()
            .chain_update(DEAD_TOKEN_LABEL)
            .chain_update(t.as_str().as_bytes())
            .finalize()
            .into()
    }

    /// Reads the token as a call would, without any HTTP.
    fn check(&self) -> Result<(), TokenError> {
        self.load().map(drop)
    }
}

impl TokenSource for TokenGuard {
    fn load(&self) -> Result<Token, TokenError> {
        let token = self.inner.load()?;
        let fp = Self::fingerprint(&token);
        if *lock(&self.dead) == Some(fp) {
            return Err(TokenError::Refused);
        }
        *lock(&self.last) = Some(fp);
        Ok(token)
    }

    fn forget(&self) {
        *lock(&self.dead) = *lock(&self.last);
        self.inner.forget();
    }
}

/// The exchange worker: see the module docs.
pub struct Worker {
    shared: Arc<Shared>,
    tx: Sender<Cmd>,
    thread: Option<JoinHandle<()>>,
    stop_wait: Duration,
    log: LogSink,
}

impl fmt::Debug for Worker {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Worker")
            .field("status", &self.status())
            .finish_non_exhaustive()
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// A created session that was not taken yet.
struct Pending {
    id: u64,
    received_at: Instant,
    /// Scaled `expires_in`.
    expires_in: Duration,
}

/// The taken session whose client runs (or ran).
struct Current {
    id: u64,
    expiry: Instant,
    renew_due: Instant,
    renew_wait: Duration,
    renew_stopped: bool,
    /// Since when its client is connected; `None` while it is not.
    connected_since: Option<Instant>,
    /// Its client was connected for `healthy_after` at some point.
    healthy: bool,
}

/// The worker thread's state.
struct Run {
    shared: Arc<Shared>,
    rx: Receiver<Cmd>,
    client: Client,
    end_client: Client,
    guard: Arc<TokenGuard>,
    timing: Timing,
    log: LogSink,
    /// The state as the worker last decided it (a bounced request goes
    /// back to it).
    state: State,
    failure: Failure,
    http: u16,
    error_wait: Duration,
    error_nb: Option<Instant>,
    churn_nb: Option<Instant>,
    /// Sessions in a row whose client was not connected for
    /// `healthy_after` (the churn guard).
    streak: u32,
    pending: Option<Pending>,
    current: Option<Current>,
}

fn secs(d: Duration) -> f64 {
    d.as_secs_f64()
}

/// ` (status N)` for a failure with an HTTP status, else nothing.
fn status_suffix(http: u16) -> String {
    if http == 0 {
        String::new()
    } else {
        format!(" (status {http})")
    }
}

#[cfg(test)]
mod tests;
