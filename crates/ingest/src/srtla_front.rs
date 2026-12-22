//! Built-in SRTLA front (SWIRL-469; settings and SRT input side:
//! `docs/live/architecture/05-responsibilities-6-srt-input.md`; "design" and
//! bare § numbers here: research note `srtla-receiver`). Replaces BELABOX
//! `srtla_rec` in front of the SRT input when `SWL_SRTLA_LISTEN` is set.
//!
//! Bonded senders (IRL Pro, Moblin, BELABOX) register their links on the
//! public UDP socket. The protocol logic is the `srtla` crate (no I/O):
//! [`Registry`] for registration, groups, links and timeouts; per group an
//! [`AckBatch`](srtla::ack::AckBatch) per link, a
//! [`ReturnPath`](srtla::route::ReturnPath) and a
//! [`ReorderBuffer`](srtla::reorder::ReorderBuffer). This module only moves
//! datagrams:
//!
//! - **Public socket → libsrt.** Every datagram goes to the registry. A
//!   source that is not a registered link pays a token per datagram first
//!   (§4.7 rule 4, burst 20, 5/s per IPv4 address or IPv6 /64). SRT packets
//!   of a link are ACKed per link on arrival (one SRTLA ACK per 10 data
//!   packets, on that link), go through the reorder buffer (original data
//!   in sequence order; control and retransmissions at once) and leave on
//!   the group's own UDP socket on 127.0.0.1, connected to the internal SRT
//!   listener (`SRTO_LOSSMAXTTL` 0, periodic NAK report on). A group not
//!   yet authorized holds at most 64 packets in its buffer and, until
//!   libsrt accepted its connection ([`SrtlaFront::claim`]), forwards at
//!   most 200 packets per second (§4.2, §4.7 rule 5).
//!   A new handshake initial sequence number resets the reorder buffer.
//! - **libsrt → links.** Packets from a group's local socket go back
//!   unchanged on the link(s) [`ReturnPath`](srtla::route::ReturnPath)
//!   picks (ACK on every fresh link, the rest on the last delivering link,
//!   handshake answers on the handshake's link).
//! - **Timers.** One task sleeps until the earliest reorder deadline or the
//!   1 s registry poll (link and group timeouts), whichever comes first.
//! - **SRT input.** A caller of the internal listener is a group's local
//!   port: [`SrtlaFront::claim`] names the group and its REG1 creator
//!   address, which is the session's `remote_ip` and what the refused-key
//!   budget counts (the creator had to receive the receiver's half of the
//!   id). Any other caller is
//!   closed. Authorized: the group is no longer pending. When the session
//!   ends the [`FrontGroup`] is dropped and the group is pending again, so
//!   the sender's SRT can reconnect through it (§4.3); when its authorize
//!   never happened (refused, failed, no key) the group is removed (the
//!   sender registers again). Its 1 s stats post carries [`SrtlaReport`].
//!
//! Tasks: one reads the public socket, one per group reads its local
//! socket, one runs the timers. All state is behind one lock; sends are
//! non-blocking (`try_send`) under it, so packets reach libsrt in the order
//! the buffer released them. A send that fails counts
//! (`srtla_send_failed`); a datagram the internal listener's UDP buffer
//! cannot hold is dropped by the kernel uncounted, so that buffer is as
//! large as the public one (`SWL_UDP_RCVBUF_MIB`). A panicking task is
//! logged and stops the whole front; the ingest goes on.
//!
//! Never logged (§4.8): stream ids, group ids, packet bytes. Groups are
//! named by their internal number; links by number and source address.

use std::collections::HashMap;
use std::fmt::Display;
use std::future::Future;
use std::io;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use srtla::registry::{Config, GroupNum, Registry};
use srtla::reorder::ReorderConfig;
use tokio::net::UdpSocket;
use tokio::runtime::Handle;
use tokio::sync::Notify;
use tokio::task::AbortHandle;
use tracing::{error, info, warn};

use crate::server::{LogLimiter, ServerStats, lock};
use crate::srt_in::SrtInputSettings;

mod report;
mod state;
#[cfg(test)]
mod tests;

pub use report::{LinkReport, SrtlaReport};
use state::State;

/// The front: its public socket, tables and tasks. See the module docs.
pub struct SrtlaFront {
    socket: Arc<UdpSocket>,
    addr: SocketAddr,
    reorder: bool,
    state: Mutex<State>,
    /// Wakes the timer task when a reorder deadline came earlier.
    wake: Notify,
    stopped: AtomicBool,
    tasks: Mutex<Vec<AbortHandle>>,
    runtime: Handle,
}

impl std::fmt::Debug for SrtlaFront {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SrtlaFront")
            .field("addr", &self.addr)
            .finish_non_exhaustive()
    }
}

impl SrtlaFront {
    /// Binds the public socket; nothing runs until [`Self::start`].
    pub(crate) fn bind(
        public: SocketAddr,
        settings: &SrtInputSettings,
        stats: Arc<ServerStats>,
        runtime: &Handle,
    ) -> io::Result<Arc<Self>> {
        let std = std::net::UdpSocket::bind(public)?;
        std.set_nonblocking(true)?;
        let socket = {
            let _rt = runtime.enter();
            Arc::new(UdpSocket::from_std(std)?)
        };
        // All senders' links arrive here, as on the phone socket (SWIRL-268).
        let buf = crate::udp_socket::set_recv_buffer(&socket, settings.udp_rcvbuf_bytes)?;
        tracing::info_span!("srtla_front").in_scope(|| crate::udp_socket::log_recv_buffer(buf));
        let addr = socket.local_addr()?;
        // Design §4.1: twice the SRT input's session cap.
        let max_groups = 2 * settings.max_sessions;
        let registry = Registry::new(
            Config {
                max_groups,
                // Below the group cap, so pending groups cannot crowd out
                // authorized ones (§4.7 rule 5).
                max_pending_groups: (max_groups * 3 / 4).max(1),
                ..Config::default()
            },
            random_fill(),
        );
        let reorder = settings.srtla_reorder.then_some(settings.latency);
        Ok(Arc::new_cyclic(|me: &Weak<Self>| Self {
            state: Mutex::new(State::new(
                me.clone(),
                socket.clone(),
                registry,
                reorder,
                stats,
            )),
            socket,
            addr,
            reorder: settings.srtla_reorder,
            wake: Notify::new(),
            stopped: AtomicBool::new(false),
            tasks: Mutex::new(Vec::new()),
            runtime: runtime.clone(),
        }))
    }

    /// Starts the tasks; groups' local sockets connect to `internal`, the
    /// internal SRT listener.
    pub(crate) fn start(self: &Arc<Self>, internal: SocketAddr) {
        lock(&self.state).set_target(internal);
        let me = self.clone();
        let public = self.watch("public socket", me.public_loop());
        let me = self.clone();
        let timer = self.watch("timers", me.timer_loop());
        lock(&self.tasks).extend([public, timer]);
        info!(
            addr = %self.addr,
            internal = %internal,
            reorder = self.reorder,
            "SRTLA front listening"
        );
    }

    /// Stops every task and forgets every group. Idempotent.
    pub fn stop(&self) {
        if self.stopped.swap(true, Ordering::SeqCst) {
            return;
        }
        for t in lock(&self.tasks).drain(..) {
            t.abort();
        }
        lock(&self.state).clear();
    }

    /// The public address.
    pub fn local_addr(&self) -> SocketAddr {
        self.addr
    }

    /// For a caller of the internal listener (`peer`, a group's local
    /// socket): the group's REG1 creator address.
    pub fn creator_addr(&self, peer: SocketAddr) -> Option<SocketAddr> {
        lock(&self.state).lookup(peer).and_then(|(_, addr)| addr)
    }

    /// The group behind a caller of the internal listener, for its session;
    /// lifts the group's pending packet rate cap (libsrt checked its
    /// handshake cookie). `None` for a caller that is no group's socket (a
    /// local process, or a group removed since): close it.
    pub fn claim(self: &Arc<Self>, peer: SocketAddr) -> Option<FrontGroup> {
        let (group, addr, claim) = lock(&self.state).claim(Instant::now(), peer)?;
        Some(FrontGroup {
            front: self.clone(),
            group,
            addr,
            claim,
            authorized: AtomicBool::new(false),
        })
    }

    /// Spawns `fut`; a panic in it is logged and stops the front.
    fn watch(
        self: &Arc<Self>,
        what: &'static str,
        fut: impl Future<Output = ()> + Send + 'static,
    ) -> AbortHandle {
        let task = self.runtime.spawn(fut);
        let abort = task.abort_handle();
        let me = Arc::downgrade(self);
        self.runtime.spawn(async move {
            if let Err(e) = task.await
                && e.is_panic()
            {
                error!(
                    task = what,
                    "SRTLA front: a task panicked; the front stops (bonded senders cannot stream until the ingest restarts)"
                );
                if let Some(f) = me.upgrade() {
                    f.stop();
                }
            }
        });
        abort
    }

    /// Reads a group's local socket: libsrt's packets for the sender.
    fn spawn_reader(self: &Arc<Self>, group: GroupNum, socket: Arc<UdpSocket>) -> AbortHandle {
        let me = self.clone();
        self.watch("group socket", async move {
            let mut buf = vec![0u8; 2048];
            loop {
                match socket.recv(&mut buf).await {
                    Ok(n) => lock(&me.state).on_local(Instant::now(), group, &buf[..n]),
                    // A refused send to a closed listener shows up here.
                    Err(_) => tokio::time::sleep(Duration::from_millis(10)).await,
                }
            }
        })
    }

    async fn public_loop(self: Arc<Self>) {
        let mut buf = vec![0u8; 2048];
        let mut log = LogLimiter::new(1);
        loop {
            match self.socket.recv_from(&mut buf).await {
                Ok((n, from)) => {
                    let wake = lock(&self.state).on_public(Instant::now(), from, &buf[..n]);
                    if wake {
                        self.wake.notify_one();
                    }
                }
                Err(e) => {
                    if log.allow(Instant::now()) {
                        warn!(error = %e, "SRTLA front: receive failed");
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            }
        }
    }

    async fn timer_loop(self: Arc<Self>) {
        loop {
            let at = lock(&self.state).timer_at();
            tokio::select! {
                () = tokio::time::sleep_until(at.into()) => {
                    lock(&self.state).on_timer(Instant::now());
                }
                () = self.wake.notified() => {}
            }
        }
    }
}

/// A session's SRTLA group. Dropping it puts the group back to pending
/// once no authorized session of it is left, and removes one that was
/// never authorized, unless a newer session of the group claimed it since.
pub struct FrontGroup {
    front: Arc<SrtlaFront>,
    group: GroupNum,
    /// The group's REG1 creator address: the real sender.
    pub addr: Option<SocketAddr>,
    claim: u64,
    /// Its authorize succeeded: counted in the group's authorized sessions.
    authorized: AtomicBool,
}

impl std::fmt::Debug for FrontGroup {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FrontGroup")
            .field("group", &self.group.0)
            .field("addr", &self.addr)
            .finish()
    }
}

impl FrontGroup {
    /// The session is authorized: the group is no longer pending. False
    /// when the group was removed during the authorize (timeouts): close
    /// the session.
    pub fn authorize(&self, session: impl Display) -> bool {
        // Count a session once: a second call would keep the group authorized forever.
        if self.authorized.load(Ordering::Relaxed) {
            return true;
        }
        let ok = lock(&self.front.state).authorize(self.group);
        if ok {
            self.authorized.store(true, Ordering::Relaxed);
            info!(group = self.group.0, session = %session, "SRTLA: group is an authorized session");
        } else {
            info!(group = self.group.0, session = %session, "SRTLA: group removed during the authorize; session closed");
        }
        ok
    }

    /// The group's part of the session's 1 s stats post.
    pub fn report(&self) -> Option<SrtlaReport> {
        lock(&self.front.state).report(self.group, Instant::now())
    }
}

impl Drop for FrontGroup {
    fn drop(&mut self) {
        lock(&self.front.state).release(
            Instant::now(),
            self.group,
            self.claim,
            *self.authorized.get_mut(),
        );
    }
}

/// The registry's random source: the OS CSPRNG through aws-lc-rs (already
/// in the tree for rustls). The group id is the only thing that keeps
/// others out of a group.
fn random_fill() -> impl FnMut(&mut [u8]) + Send + 'static {
    let rng = rustls::crypto::aws_lc_rs::default_provider().secure_random;
    move |buf: &mut [u8]| rng.fill(buf).expect("the system random source works")
}
