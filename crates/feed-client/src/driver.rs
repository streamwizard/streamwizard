// SPDX-License-Identifier: MIT
//! The blocking UDP driver around [`Downlink`]: what the OBS plugin runs.
//!
//! # Threads
//!
//! - **Client thread** (`swl-feed`): owns the [`Downlink`] (keys, receiver,
//!   timers) and the socket's send side. It blocks on one event queue with
//!   a timeout equal to the next timer, so it sleeps when nothing is due.
//!   **All [`Callbacks`] run on this thread.**
//! - **Receive thread** (`swl-feed-rx`): blocks in `recv_from` (100 ms read
//!   timeout to notice a stop) and forwards each datagram into the same
//!   queue. Opening happens on the client thread.
//! - **Callers** ([`Client::set_subscriptions`],
//!   [`Client::request_keyframe`], [`Client::stats`]) from any thread:
//!   validate and enqueue, never block on the network.
//!
//! [`Client::stop`] (or dropping the client) joins both threads: after it
//! returns no callback runs. Called from a callback it only signals the
//! stop (the thread cannot join itself).
//!
//! # Failure
//!
//! The client thread fails ([`RunState::Failed`]) when sealing fails (the
//! transmit counter is exhausted) or on a caught panic. It then publishes
//! the run state, tells the receive thread to end, calls
//! [`Callbacks::on_failed`] once as its last callback and ends. The
//! [`Client`] still has to be stopped (which is then quick: both threads
//! have ended or are about to). A failed client cannot be restarted: its
//! transmit counter is gone with it, so the same secret must never be used
//! again (§4.3); a new client needs a new session.
//!
//! The ingest address is resolved once, before start ([`resolve`]); the
//! client keeps sending there. A changed DNS answer needs a new client
//! (and a new session: the secret is one-shot, §4.3).

use std::fmt;
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs, UdpSocket};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use protocol::{
    ConfigError, Frame, Invalid, MAX_DATAGRAM, SESSION_SECRET_LEN, SlotState, SubscribeSet,
    Subscription,
};
use zeroize::Zeroizing;

use crate::downlink::{Connection, Downlink, DownlinkConfig, DownlinkStats, Event, FrameClock};

mod core_loop;

const RX_POLL: Duration = Duration::from_millis(100);
const MAX_PENDING_DATAGRAMS: usize = 1024;
const MIN_WAIT: Duration = Duration::from_millis(1);

/// Called on the client thread. Must not block for long and must not call
/// [`Client::stop`] expecting a join. Every method has a no-op default.
pub trait Callbacks: Send {
    fn on_connection(&mut self, _connection: Connection) {}
    /// A subscribed slot's state changed.
    fn on_feed_state(&mut self, _slot: u8, _state: SlotState) {}
    /// A released frame: `feed_id` is the slot. The data is only borrowed.
    fn on_frame(&mut self, _frame: &Frame, _timing: &FrameTiming) {}
    /// The client thread failed ([`RunState::Failed`], already published
    /// in [`Client::stats`]): called once, after every other callback;
    /// nothing is sent or received any more. Not called on a stop. A panic
    /// in here is caught.
    fn on_failed(&mut self) {}
}

/// A frame's timing as [`Callbacks::on_frame`] gets it (SWIRL-101).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FrameTiming {
    /// The phone's original `capture_ts` (phone clock, µs), once the
    /// ingest's `CLOCK_MAP` for the slot is in.
    pub original_capture_ts: Option<u64>,
    /// Time since the phone captured the frame, at the moment of the
    /// callback, in µs on this host's clock. Needs the phone clock in sync
    /// at the ingest and the ingest clock in sync here. Signed, not
    /// clamped.
    pub capture_age_us: Option<i64>,
    /// Error bound of this end's sync with the ingest clock (µs), with
    /// `capture_age_us`; the ingest↔phone bound is not included.
    pub sync_uncertainty_us: Option<u64>,
}

impl FrameTiming {
    /// The timing of a frame handed over at local time `now_us`.
    pub fn at(clock: &FrameClock, now_us: u64) -> Self {
        Self {
            original_capture_ts: clock.original_capture_ts,
            capture_age_us: clock.capture_age_us(now_us),
            sync_uncertainty_us: clock.sync_uncertainty_us,
        }
    }
}

#[derive(Debug, Default, Clone, Copy)]
pub struct NoCallbacks;

impl Callbacks for NoCallbacks {}

/// Run state of the client thread. The `u8` values are the C codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(u8)]
pub enum RunState {
    #[default]
    Running = 0,
    Stopped = 1,
    /// Transmit counter exhausted or an internal error (a caught panic).
    Failed = 2,
}

/// Counters and state, from any thread.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ClientStats {
    pub run: RunState,
    pub connection: Connection,
    pub downlink: DownlinkStats,
    /// `send_to` failures (no route, port unreachable); the datagram is lost.
    pub send_errors: u64,
    /// Datagrams dropped before opening (oversized, queue full).
    pub rx_dropped: u64,
    pub srtt_us: u64,
}

pub struct ClientConfig {
    pub session_id: u64,
    /// Consumed by [`Client::start`]: the keys are derived and this copy is
    /// zeroized.
    pub secret: Zeroizing<[u8; SESSION_SECRET_LEN]>,
    /// The ingest's plugin address (`SWL_PLUGIN_LISTEN`).
    pub remote: SocketAddr,
    /// Default: the unspecified address of `remote`'s family, any port.
    pub bind: Option<SocketAddr>,
    pub downlink: DownlinkConfig,
}

impl ClientConfig {
    pub fn new(
        session_id: u64,
        secret: Zeroizing<[u8; SESSION_SECRET_LEN]>,
        remote: SocketAddr,
    ) -> Self {
        Self {
            session_id,
            secret,
            remote,
            bind: None,
            downlink: DownlinkConfig::default(),
        }
    }
}

impl fmt::Debug for ClientConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ClientConfig")
            .field("session_id", &format_args!("{:016x}", self.session_id))
            .field("secret", &"[REDACTED]")
            .field("remote", &self.remote)
            .field("bind", &self.bind)
            .field("downlink", &self.downlink)
            .finish()
    }
}

#[derive(Debug, thiserror::Error)]
pub enum StartError {
    #[error("invalid reliability config")]
    Config(#[from] ConfigError),
    #[error("cannot bind the UDP socket")]
    Bind(#[source] io::Error),
    #[error("cannot start the client thread")]
    Spawn(#[source] io::Error),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum SubscribeError {
    #[error(transparent)]
    Invalid(#[from] Invalid),
    #[error("the client has stopped")]
    Stopped,
}

/// The client has stopped (or failed).
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("the client has stopped")]
pub struct Stopped;

/// Resolves `host:port` once (first address of the answer).
pub fn resolve(host: &str, port: u16) -> io::Result<SocketAddr> {
    (host, port)
        .to_socket_addrs()?
        .next()
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "no address for the host"))
}

enum Cmd {
    Datagram(Vec<u8>),
    Subscribe(Vec<Subscription>),
    Keyframe(u8),
    /// Fault injection: fail after this long (tests only).
    #[cfg(feature = "fault-injection")]
    FailAfter(Duration),
    Stop,
}

#[derive(Default)]
struct Shared {
    stop: AtomicBool,
    finished: AtomicBool,
    queued_datagrams: AtomicUsize,
    rx_dropped: AtomicU64,
    published: Mutex<ClientStats>,
}

impl Shared {
    fn snapshot(&self) -> ClientStats {
        let mut s = *self
            .published
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        s.rx_dropped = self.rx_dropped.load(Ordering::Relaxed);
        s
    }
}

/// A running plugin connection. See the module docs. `Sync`.
pub struct Client {
    shared: Arc<Shared>,
    tx: mpsc::Sender<Cmd>,
    thread: Mutex<Option<JoinHandle<()>>>,
    rx_thread: Mutex<Option<(Arc<AtomicBool>, JoinHandle<()>)>>,
}

impl fmt::Debug for Client {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Client")
            .field("stats", &self.stats())
            .finish_non_exhaustive()
    }
}

impl Client {
    /// Derives the keys, binds the socket and starts the threads. The
    /// secret in `config` is zeroized before this returns. Callbacks may
    /// run before it returns.
    pub fn start(
        mut config: ClientConfig,
        callbacks: Box<dyn Callbacks>,
    ) -> Result<Self, StartError> {
        let downlink = Downlink::new(config.session_id, &config.secret, config.downlink)?;
        drop(std::mem::replace(
            &mut config.secret,
            Zeroizing::new([0; SESSION_SECRET_LEN]),
        ));
        let bind = config.bind.unwrap_or_else(|| {
            let ip = if config.remote.is_ipv4() {
                IpAddr::V4(Ipv4Addr::UNSPECIFIED)
            } else {
                IpAddr::V6(Ipv6Addr::UNSPECIFIED)
            };
            SocketAddr::new(ip, 0)
        });
        let socket = UdpSocket::bind(bind).map_err(StartError::Bind)?;
        socket
            .set_read_timeout(Some(RX_POLL))
            .map_err(StartError::Bind)?;
        let rx_socket = socket.try_clone().map_err(StartError::Bind)?;

        let shared = Arc::new(Shared::default());
        let (tx, rx) = mpsc::channel();
        let rx_stop = Arc::new(AtomicBool::new(false));
        let rx_handle = {
            let (stop, tx, shared) = (rx_stop.clone(), tx.clone(), shared.clone());
            thread::Builder::new()
                .name("swl-feed-rx".into())
                .spawn(move || rx_loop(&rx_socket, &stop, &tx, &shared))
                .map_err(StartError::Spawn)?
        };
        let core = Core {
            downlink,
            socket,
            remote: config.remote,
            callbacks,
            shared: shared.clone(),
            rx_stop: rx_stop.clone(),
            epoch: Instant::now(),
            out: Vec::new(),
            send_errors: 0,
            fail_at: None,
        };
        let thread = match thread::Builder::new()
            .name("swl-feed".into())
            .spawn(move || core.run(rx))
        {
            Ok(t) => t,
            Err(e) => {
                rx_stop.store(true, Ordering::Relaxed);
                let _ = rx_handle.join();
                return Err(StartError::Spawn(e));
            }
        };
        Ok(Self {
            shared,
            tx,
            thread: Mutex::new(Some(thread)),
            rx_thread: Mutex::new(Some((rx_stop, rx_handle))),
        })
    }

    /// Replaces the subscriptions: slots unique (any order), at most 64,
    /// keys valid output keys. Checked here; the set goes out on the client
    /// thread and is resent until the ingest echoes it.
    pub fn set_subscriptions(&self, mut entries: Vec<Subscription>) -> Result<(), SubscribeError> {
        entries.sort_by_key(|e| e.slot);
        // Only validated here; the downlink sets version and caps.
        let set = SubscribeSet {
            version: 1,
            entries,
            caps: 0,
        };
        set.validate()?;
        if self.shared.finished.load(Ordering::Acquire) || self.shared.stop.load(Ordering::Relaxed)
        {
            return Err(SubscribeError::Stopped);
        }
        self.tx
            .send(Cmd::Subscribe(set.entries))
            .map_err(|_| SubscribeError::Stopped)
    }

    /// Asks the ingest for a keyframe on `slot`, e.g. after a decoder
    /// error. Enqueued for the client thread, which sends it at once and
    /// again at most once per second while the slot waits, until a
    /// keyframe for the slot arrives. Ignored there unless the slot is
    /// subscribed and live.
    pub fn request_keyframe(&self, slot: u8) -> Result<(), Stopped> {
        if self.shared.finished.load(Ordering::Acquire) || self.shared.stop.load(Ordering::Relaxed)
        {
            return Err(Stopped);
        }
        self.tx.send(Cmd::Keyframe(slot)).map_err(|_| Stopped)
    }

    /// Fault injection (cargo feature `fault-injection`, tests only): the
    /// client thread fails `after` from now as if its transmit counter were
    /// exhausted. Ignored once the client has stopped.
    #[cfg(feature = "fault-injection")]
    pub fn inject_failure_after(&self, after: Duration) {
        let _ = self.tx.send(Cmd::FailAfter(after));
    }

    pub fn stats(&self) -> ClientStats {
        self.shared.snapshot()
    }

    pub fn is_running(&self) -> bool {
        !self.shared.finished.load(Ordering::Acquire)
    }

    /// Stops and joins both threads (at most about 100 ms), then returns
    /// the final stats. Idempotent. After it returns no callback runs
    /// (unless called from a callback: then it only signals the stop).
    pub fn stop(&self) -> ClientStats {
        self.shared.stop.store(true, Ordering::Relaxed);
        let _ = self.tx.send(Cmd::Stop);
        let me = thread::current().id();
        let handle = self
            .thread
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(h) = handle {
            if h.thread().id() == me {
                // Called from a callback: the thread ends after it returns.
                *self.thread.lock().unwrap_or_else(PoisonError::into_inner) = Some(h);
                return self.stats();
            }
            let _ = h.join();
        }
        if let Some((stop, h)) = self
            .rx_thread
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
        {
            stop.store(true, Ordering::Relaxed);
            let _ = h.join();
        }
        self.stats()
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        self.stop();
    }
}

fn rx_loop(socket: &UdpSocket, stop: &AtomicBool, tx: &mpsc::Sender<Cmd>, shared: &Shared) {
    let r = Ordering::Relaxed;
    let mut buf = [0u8; 2048];
    while !stop.load(r) {
        match socket.recv_from(&mut buf) {
            Ok((n, _)) => {
                // The AEAD tag, not the source address, decides.
                if n == 0 || n > MAX_DATAGRAM {
                    shared.rx_dropped.fetch_add(1, r);
                    continue;
                }
                if shared.queued_datagrams.fetch_add(1, r) >= MAX_PENDING_DATAGRAMS {
                    shared.queued_datagrams.fetch_sub(1, r);
                    shared.rx_dropped.fetch_add(1, r);
                    continue;
                }
                if tx.send(Cmd::Datagram(buf[..n].to_vec())).is_err() {
                    return;
                }
            }
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                ) => {}
            // ICMP port unreachable shows up here on some platforms
            // (Windows: ConnectionReset); don't spin.
            Err(_) => thread::sleep(Duration::from_millis(10)),
        }
    }
}

struct Core {
    downlink: Downlink,
    socket: UdpSocket,
    remote: SocketAddr,
    callbacks: Box<dyn Callbacks>,
    shared: Arc<Shared>,
    /// The receive thread's stop flag: set when this thread ends, so a
    /// failed client's receive thread ends without waiting for a stop.
    rx_stop: Arc<AtomicBool>,
    epoch: Instant,
    out: Vec<Vec<u8>>,
    send_errors: u64,
    /// Fault injection: fail at this time (µs since `epoch`).
    fail_at: Option<u64>,
}
