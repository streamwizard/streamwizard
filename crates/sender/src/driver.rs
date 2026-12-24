//! The blocking UDP driver around [`Uplink`]: what the app runs.
//!
//! # Threads
//!
//! - **Sender thread** (`swl-sender`): owns the [`Uplink`] (keys,
//!   retransmit buffer, RTT, pacer), the UDP socket's send side and every
//!   timer. It blocks on one event queue with a timeout equal to the next
//!   timer (`Uplink::next_timeout`, which includes the pacer's next token,
//!   hello, idle, stats), so it sleeps when nothing is due. Each frame moves
//!   from the event queue into the uplink at once; its datagrams go out as
//!   the pacer allows (§4.5 "Pacing"). All [`Callbacks`] run on this
//!   thread.
//! - **Receive thread** (`swl-rx-<link id>`, one per socket): blocks in
//!   `recv_from` (100 ms read timeout to notice a stop) and forwards each
//!   datagram into the same event queue. It parses nothing; opening and
//!   authenticating happen on the sender thread.
//! - **Callers** ([`Sender::send_frame`], from any thread, e.g. the video
//!   and audio encoder threads): validate, check the queue limits, copy the
//!   frame once and enqueue it. Never blocks.
//!
//! A second thread only for receiving is what lets a std `UdpSocket` wake
//! the sender for both a new frame and a datagram without polling: std has
//! no `poll(2)` over a socket and a queue.
//!
//! # Connection
//!
//! `LINK_HELLO` (with `first_seq`) every [`SenderConfig::hello_interval`]
//! until the first authentic datagram from the ingest
//! ([`State::Connecting`] → [`State::Connected`]). Frames handed in before
//! that are dropped and counted (the ingest only learns `first_seq` from the
//! hello, §5.3). Without an authentic datagram for
//! [`SenderConfig::idle_timeout`] the state is [`State::Disconnected`]:
//! media keeps flowing and a hello goes out every
//! [`SenderConfig::reconnect_hello_interval`] until the ingest answers again.
//!
//! # Drops
//!
//! A frame is dropped, never blocking the caller, when the queue is over
//! its frame or byte limit, or before the first answer. The queue counts a
//! frame until it starts sending (the uplink's pacer queue included), so the
//! limits bound memory. The uplink drops a frame that waited longer than
//! `min(latency / 4, 500 ms)` before it started ([`Stats::frames_dropped_pacer`]).
//! A dropped video frame breaks decoding until the next keyframe (the
//! ingest cannot see the gap: the frame never got a `frame_seq`), so after
//! one, delta frames are dropped too until a keyframe is accepted, and the
//! encoder is asked for a keyframe ([`Callbacks::on_keyframe_request`], at
//! most once per second).
//!
//! # Bitrate
//!
//! [`BitrateControl`] (sans-IO, see [`crate::bitrate`]) turns `FEEDBACK`
//! targets and the local fallback into [`Callbacks::on_bitrate_target`]
//! calls, all through one internal call point (`Core::bitrate_changed`).
//! It sets no pacing rate: the pacer stays automatic (why: at
//! `Core::bitrate_changed` and §4.7). Its "media is being sent" clock and
//! [`Stats::send_rate_kbps`] follow the real sends out of the pacer, so a
//! frame dropped as stale before it started counts as nothing sent. Its
//! timer runs only once the ingest has answered (frames before that are
//! dropped, so nothing is sent and nothing is owed).
//!
//! # Links (SWIRL-201)
//!
//! A session can send over several links at once ([`SenderConfig::links`],
//! [`Sender::add_link`]). Each link has its own UDP socket and receive
//! thread, its own remote address (default the session's), its own
//! `LINK_HELLO` (every [`SenderConfig::hello_interval`] until a datagram
//! arrives on its socket, again after a rebind and when it comes back from
//! dead, every [`SenderConfig::reconnect_hello_interval`] while dead), its
//! own probes and RTT, and its own alive state ([`crate::links`]). Any
//! authentic datagram on any link's socket is handled. The [`Uplink`]'s
//! scheduler routes every `DATA` packet ([`crate::links::Auto`], the
//! automatic split with per-link limits from [`Sender::set_link_limits`],
//! SWIRL-37; [`crate::links::Shares`] after [`Sender::set_link_shares`],
//! SWIRL-212).
//! With one link (the default) everything is as before.
//!
//! Sends never wait for a socket. A link whose send buffer is full is
//! blocked: its `DATA` goes on the other links and it is used again once
//! its socket takes datagrams (checked every 10 ms). With no other link the
//! frames wait in the pacer queue.
//!
//! A [`SocketSetup`] hook runs on every freshly bound socket (also after a
//! rebind) before it is used, e.g. to bind it to an Android `Network`.
//!
//! # Frame trace
//!
//! With [`SenderConfig::frame_trace`] every frame's way through the sender
//! (queued, first and last fragment out, or dropped and why) goes to a
//! JSON-lines file ([`crate::frame_trace`], SWIRL-194): the callers and the
//! sender thread only queue a fixed-size record, a writer thread writes.

use std::fmt;
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, UdpSocket};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, TryRecvError};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use protocol::{
    CLEAR_HEADER_LEN, ConfigError, FrameType, LinkKind, MAX_DATAGRAM, MAX_FRAME_SIZE,
    MEDIA_HEADER_LEN, PacketType, ReliabilityConfig, SESSION_SECRET_LEN, SealError, TAG_LEN,
};
use zeroize::Zeroizing;

use crate::bitrate::{BitrateControl, BitrateLimits, RateMeter, encoder_kbps, encoder_share_moved};
use crate::frame_trace::{self, Dropped, Ev, FrameTraceConfig, Rec, RxRec, TraceLinks, Tracer};
use crate::links::{DEFAULT_LINK_TIMEOUT_US, LinkStats, MAX_LINKS, WhenAlone};
use crate::pacer::PacingConfig;
use crate::power::PowerConfig;
use crate::uplink::{DropReason, DroppedFrame, FrameMark, Incoming, Outgoing, StallConfig, Uplink};

mod batch_io;
mod blocked;
mod core_loop;
mod core_recv;
mod core_send;
mod net_test;
mod privacy;
mod public_types;
mod sender_api;
mod stats_struct;

pub use net_test::NetTest;
pub use public_types::{
    AddLinkError, Callbacks, DatagramInfo, FailReason, LinkConfig, NoCallbacks, Outcome,
    RecvFilter, SendError, SendFilter, SenderConfig, SocketFull, SocketSetup, StartError, State,
};
pub use stats_struct::Stats;

/// How often a receive thread wakes to check for a stop.
const RX_POLL: Duration = Duration::from_millis(100);
/// Datagrams received but not yet handled by the sender thread; more are
/// dropped (a flood must not grow memory).
const MAX_PENDING_DATAGRAMS: usize = 1024;
/// Local keyframe requests (after drops) are at most this often.
const LOCAL_KEYFRAME_INTERVAL_US: u64 = 1_000_000;
/// The sender thread never sleeps shorter than this when a timer did not
/// move forward after it ran (guards against a busy loop).
const MIN_WAIT: Duration = Duration::from_millis(1);
/// A sealed `DATA` datagram minus its media payload: clear header, media
/// header, AEAD tag (§4.4).
const DATA_OVERHEAD: usize = CLEAR_HEADER_LEN + MEDIA_HEADER_LEN + TAG_LEN;

// ---------------------------------------------------------------------------
// Sender

struct QueuedFrame {
    frame_type: FrameType,
    capture_ts: u64,
    data: Vec<u8>,
    /// When `send_frame` took it (its age for the pacer counts from here).
    queued_us: u64,
}

enum Event {
    Frame(QueuedFrame),
    Datagram {
        bytes: Vec<u8>,
        link_id: u8,
        generation: u32,
    },
    /// `None`: every link.
    Rebind(Option<u8>),
    AddLink(Box<DLink>),
    RemoveLink(u8),
    /// [`Sender::set_link_shares`]: `(link_id, share)`; empty = the
    /// automatic split.
    LinkShares(Vec<(u8, u8)>),
    /// [`Sender::set_link_limits`].
    LinkLimits(Vec<(u8, u8)>, WhenAlone),
    /// Only wakes the sender thread (e.g. a new pacing rate).
    Wake,
    /// [`Sender::end`].
    End,
    /// [`Sender::reset_latency`].
    LatencyReset,
    /// [`Sender::set_privacy`].
    Privacy(Option<[u8; 16]>),
    /// [`Sender::set_net_test`].
    NetTest(Option<NetTest>),
    Stop,
}

/// State shared by callers, the sender thread and the receive threads.
#[derive(Default)]
struct Shared {
    stop: AtomicBool,
    finished: AtomicBool,
    connected_once: AtomicBool,
    /// [`Sender::skip_end`]: no session-end message.
    skip_end: AtomicBool,
    /// Drop delta frames until the next keyframe.
    video_gate: AtomicBool,
    /// A video keyframe was queued: drops from now on are stream loss.
    video_started: AtomicBool,
    keyframe_wanted: AtomicBool,
    queued_frames: AtomicUsize,
    queued_bytes: AtomicUsize,
    queued_datagrams: AtomicUsize,
    frames_accepted: AtomicU64,
    dropped_queue_full: AtomicU64,
    dropped_not_connected: AtomicU64,
    dropped_gated: AtomicU64,
    rejected: AtomicU64,
    dropped_startup: AtomicU64,
    rx_dropped: AtomicU64,
    recv_errors: AtomicU64,
    /// `send_frame` calls by kind (SWIRL-476), whatever their outcome.
    frames_in_video: AtomicU64,
    frames_in_audio: AtomicU64,
    /// [`Sender::set_pacing_rate`], read by the sender thread.
    pacing_rate_kbps: AtomicU32,
    /// The sender thread's part of the stats, refreshed every loop.
    published: Mutex<Stats>,
    published_links: Mutex<Vec<LinkStats>>,
    /// The ids of the links (added or starting), for `add_link`.
    link_ids: Mutex<Vec<u8>>,
}

impl Shared {
    fn snapshot(&self) -> Stats {
        let mut s = *self
            .published
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        // First, with Acquire: each start-up drop's reason count is then in
        // the reads below, so the start-up drops never exceed their reasons.
        s.frames_dropped_startup = self.dropped_startup.load(Ordering::Acquire);
        let r = Ordering::Relaxed;
        s.frames_accepted = self.frames_accepted.load(r);
        s.frames_dropped_queue_full = self.dropped_queue_full.load(r);
        s.frames_dropped_not_connected = self.dropped_not_connected.load(r);
        s.frames_dropped_gated = self.dropped_gated.load(r);
        s.frames_rejected = self.rejected.load(r);
        s.queued_frames = self.queued_frames.load(r) as u64;
        s.queued_bytes = self.queued_bytes.load(r) as u64;
        s.rx_dropped = self.rx_dropped.load(r);
        s.recv_errors = self.recv_errors.load(r);
        s.frames_in_video = self.frames_in_video.load(r);
        s.frames_in_audio = self.frames_in_audio.load(r);
        s
    }

    /// Counts a `send_frame` drop as a start-up drop while no keyframe was queued.
    fn startup_drop(&self) {
        if !self.video_started.load(Ordering::Relaxed) {
            // Release: after the reason counter's increment (see `snapshot`).
            self.dropped_startup.fetch_add(1, Ordering::Release);
        }
    }

    /// A video frame was dropped: gate deltas and ask for a keyframe.
    fn video_dropped(&self) {
        self.video_gate.store(true, Ordering::Relaxed);
        self.keyframe_wanted.store(true, Ordering::Relaxed);
    }
}

/// Sends encoded frames to the ingest over UDP on its own thread. See the
/// module docs. `Sync`: frames may come from several threads. Dropping it
/// stops it.
pub struct Sender {
    shared: Arc<Shared>,
    tx: mpsc::Sender<Event>,
    /// The session's ingest address (default of new links).
    remote: SocketAddr,
    thread: Mutex<Option<JoinHandle<()>>>,
    max_queue_frames: usize,
    max_queue_bytes: usize,
    clock: fn() -> u64,
    tracer: Option<Tracer>,
    trace_writer: Mutex<Option<frame_trace::Writer>>,
    trace_path: Option<PathBuf>,
    trace_error: Option<String>,
}

impl fmt::Debug for Sender {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Sender")
            .field("stats", &self.stats())
            .finish_non_exhaustive()
    }
}

// ---------------------------------------------------------------------------
// Receive thread

struct RxThread {
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

/// One link's receive-thread counters, kept over rebinds (SWIRL-476).
#[derive(Default)]
struct RxCounters {
    wakes: AtomicU64,
    datagrams: AtomicU64,
}

impl RxThread {
    fn spawn(
        socket: &UdpSocket,
        link_id: u8,
        generation: u32,
        tx: mpsc::Sender<Event>,
        shared: Arc<Shared>,
        counters: Arc<RxCounters>,
    ) -> Result<Self, AddLinkError> {
        let socket = socket.try_clone().map_err(AddLinkError::Socket)?;
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        // Linux thread names hold 15 bytes: "swl-rx-255" fits.
        let handle = thread::Builder::new()
            .name(format!("swl-rx-{link_id}"))
            .spawn(move || {
                rx_loop(&socket, link_id, generation, &flag, &tx, &shared, &counters);
            })
            .map_err(AddLinkError::Spawn)?;
        Ok(Self {
            stop,
            handle: Some(handle),
        })
    }

    fn signal(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }

    fn join(&mut self) {
        self.signal();
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn rx_loop(
    socket: &UdpSocket,
    link_id: u8,
    generation: u32,
    stop: &AtomicBool,
    tx: &mpsc::Sender<Event>,
    shared: &Shared,
    counters: &RxCounters,
) {
    let r = Ordering::Relaxed;
    let mut buf = [0u8; 2048];
    while !stop.load(r) {
        let got = socket.recv_from(&mut buf);
        counters.wakes.fetch_add(1, r);
        match got {
            Ok((n, _from)) => {
                counters.datagrams.fetch_add(1, r);
                // Any source: the AEAD tag, not the address, says whether a
                // datagram is from the ingest (NAT may change the address).
                if n == 0 || n > MAX_DATAGRAM {
                    shared.rx_dropped.fetch_add(1, r);
                    continue;
                }
                if shared.queued_datagrams.fetch_add(1, r) >= MAX_PENDING_DATAGRAMS {
                    shared.queued_datagrams.fetch_sub(1, r);
                    shared.rx_dropped.fetch_add(1, r);
                    continue;
                }
                let ev = Event::Datagram {
                    bytes: buf[..n].to_vec(),
                    link_id,
                    generation,
                };
                if tx.send(ev).is_err() {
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
            Err(_) => {
                // E.g. ICMP errors surfacing on some platforms; don't spin.
                shared.recv_errors.fetch_add(1, r);
                thread::sleep(Duration::from_millis(10));
            }
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Binds a link's socket and runs its setup hook.
fn open_socket(bind: SocketAddr, setup: Option<&SocketSetup>) -> io::Result<UdpSocket> {
    let socket = UdpSocket::bind(bind)?;
    if let Some(f) = setup {
        f(&socket)?;
    }
    socket.set_read_timeout(Some(RX_POLL))?;
    Ok(socket)
}

fn default_bind(remote: SocketAddr) -> SocketAddr {
    let ip = if remote.is_ipv4() {
        IpAddr::V4(Ipv4Addr::UNSPECIFIED)
    } else {
        IpAddr::V6(Ipv6Addr::UNSPECIFIED)
    };
    SocketAddr::new(ip, 0)
}

/// One link as the sender thread drives it: its socket and hellos.
pub(crate) struct DLink {
    id: u8,
    kind: LinkKind,
    remote: SocketAddr,
    bind: SocketAddr,
    setup: Option<SocketSetup>,
    socket: UdpSocket,
    generation: u32,
    rx: RxThread,
    rx_counters: Arc<RxCounters>,
    received_on_socket: u64,
    /// A datagram showed this socket generation working.
    answered: bool,
    was_alive: bool,
    /// It died after it had been alive (a hello when it comes back).
    lost: bool,
    next_hello_us: u64,
    /// When this socket's first hello went (link added or rebound).
    hello_since_us: u64,
    datagrams: u64,
    bytes: u64,
    send_errors: u64,
    rebinds: u64,
    /// The last rebind failed: when to try it again.
    rebind_retry: Option<RebindRetry>,
    send_syscalls: u64,
}

/// A failed rebind waits this long for its next try, twice as long after
/// each further failure up to the maximum.
const REBIND_RETRY_US: u64 = 500_000;
const REBIND_RETRY_MAX_US: u64 = 8_000_000;

#[derive(Debug, Clone, Copy)]
struct RebindRetry {
    at_us: u64,
    delay_us: u64,
}

impl RebindRetry {
    fn after(last: Option<Self>, now: u64) -> Self {
        let delay_us = last.map_or(REBIND_RETRY_US, |r| {
            (r.delay_us * 2).min(REBIND_RETRY_MAX_US)
        });
        Self {
            at_us: now + delay_us,
            delay_us,
        }
    }
}

/// A silent standby link (SWIRL-477) that was never answered still gets
/// its hellos this long after its first one.
const DORMANT_HELLO_GRACE_US: u64 = 3_000_000;

impl DLink {
    /// No `LINK_HELLO` now: a silent standby link whose socket was
    /// answered, or that had [`DORMANT_HELLO_GRACE_US`] of hellos.
    fn hello_quiet(&self, uplink: &Uplink, now: u64) -> bool {
        uplink.link_dormant(self.id)
            && (self.answered || now >= self.hello_since_us + DORMANT_HELLO_GRACE_US)
    }

    fn open(
        c: &LinkConfig,
        session_remote: SocketAddr,
        tx: &mpsc::Sender<Event>,
        shared: &Arc<Shared>,
    ) -> Result<Self, AddLinkError> {
        let remote = c.remote.unwrap_or(session_remote);
        let bind = c.bind.unwrap_or_else(|| default_bind(remote));
        let socket = open_socket(bind, c.socket_setup.as_ref()).map_err(AddLinkError::Socket)?;
        let rx_counters = Arc::new(RxCounters::default());
        let rx = RxThread::spawn(
            &socket,
            c.link_id,
            0,
            tx.clone(),
            shared.clone(),
            rx_counters.clone(),
        )?;
        Ok(Self {
            id: c.link_id,
            kind: c.kind,
            remote,
            bind,
            setup: c.socket_setup.clone(),
            socket,
            generation: 0,
            rx,
            rx_counters,
            received_on_socket: 0,
            answered: false,
            was_alive: false,
            lost: false,
            next_hello_us: 0,
            hello_since_us: 0,
            datagrams: 0,
            bytes: 0,
            send_errors: 0,
            rebinds: 0,
            rebind_retry: None,
            send_syscalls: 0,
        })
    }
}

// ---------------------------------------------------------------------------
// Sender thread

/// Counters only the sender thread touches.
#[derive(Debug, Default, Clone, Copy)]
struct CoreStats {
    handshake_us: u64,
    frames_sent: u64,
    media_bytes_sent: u64,
    datagrams_sent: u64,
    datagrams_filtered: u64,
    send_errors: u64,
    acks: u64,
    nacks: u64,
    probes: u64,
    local_keyframe_requests: u64,
    rebinds: u64,
    frames_dropped_pacer: u64,
    /// Returns from the event queue wait (SWIRL-476).
    wakes: u64,
    send_syscalls: u64,
}

enum Fatal {
    NoAnswer,
    CounterExhausted,
}

impl From<SealError> for Fatal {
    fn from(_: SealError) -> Self {
        // `Encode` cannot happen for packets the uplink builds; treat every
        // seal failure as the end of this session's counter space.
        Fatal::CounterExhausted
    }
}

/// Copies of the session-end message per link, and the time between them;
/// all fit in [`Sender::stop`]'s ~100 ms budget.
const END_COPIES: u8 = 3;
const END_SPACING: Duration = Duration::from_millis(20);

struct Core {
    uplink: Uplink,
    links: Vec<DLink>,
    /// Receive threads of replaced sockets and removed links; joined at
    /// the end.
    retired_rx: Vec<RxThread>,
    link_buf: Vec<LinkStats>,
    feed_id: u8,
    callbacks: Box<dyn Callbacks>,
    filter: Option<SendFilter>,
    recv_filter: Option<RecvFilter>,
    full: Option<SocketFull>,
    shared: Arc<Shared>,
    tx: mpsc::Sender<Event>,
    clock: fn() -> u64,
    state: State,
    fail_reason: FailReason,
    out: Vec<Outgoing>,
    started_us: u64,
    last_rx_us: u64,
    next_stats_us: u64,
    next_local_keyframe_us: u64,
    hello_interval_us: u64,
    reconnect_hello_us: u64,
    idle_timeout_us: u64,
    stats_interval_us: u64,
    handshake_deadline_us: Option<u64>,
    /// Pacing rate last applied to the uplink.
    pacing_rate_kbps: u32,
    bitrate: BitrateControl,
    /// FEC overhead (‰) the encoder bitrate was last divided by
    /// (SWIRL-281).
    encoder_overhead: u32,
    send_rate: RateMeter,
    c: CoreStats,
    tracer: Option<Tracer>,
    /// First sends of the frame in flight that the filter dropped or
    /// `send_to` refused (frame trace).
    frame_filtered: u16,
    frame_failed: u16,
    /// Links of the frame in flight's first sends (frame trace).
    frame_links: TraceLinks,
    /// The fragment being traced went out on at least one link / failed on
    /// one.
    frag_ok: bool,
    frag_failed: bool,
    /// Rounds of the session-end message sent so far (of [`END_COPIES`]).
    ends_sent: u8,
    /// Rounds of `CMD_LATENCY_RESET` still to send, when the next is due,
    /// and the ingest delay they carry (SWIRL-391).
    resets_left: u8,
    next_reset_us: u64,
    reset_seen_ms: u16,
    /// `CMD_PRIVACY` rounds (SWIRL-441).
    privacy: privacy::Privacy,
    /// The bad-connection test (SWIRL-493); `None`: off, the plain send path.
    net: Option<net_test::NetShaper>,
}

/// What [`Core::send_all`] did with a datagram.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Sent {
    Ok,
    Filtered,
    Failed,
}

fn trace_size(len: usize) -> u32 {
    u32::try_from(len).unwrap_or(u32::MAX)
}

/// Media payload bytes of a sealed `DATA` datagram.
fn data_payload_len(o: &Outgoing) -> usize {
    o.bytes.len().saturating_sub(DATA_OVERHEAD)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_payload_len_is_the_frame_bytes() {
        let mut up = Uplink::new(
            1,
            &[5; SESSION_SECRET_LEN],
            0,
            LinkKind::Wifi,
            ReliabilityConfig::default(),
        )
        .unwrap();
        // Pacing off: `poll_send` hands out the whole frame at once.
        up.set_pacing(PacingConfig::off());
        for len in [1, 1_000, 3_000, 20_000] {
            up.queue_frame(0, FrameType::VideoKey, 0, vec![7; len], 0)
                .unwrap();
            let out: Vec<_> = std::iter::from_fn(|| up.poll_send(0).unwrap()).collect();
            assert!(!out.is_empty());
            assert!(out.iter().all(|o| o.packet_type == PacketType::Data));
            let sum: usize = out.iter().map(data_payload_len).sum();
            assert_eq!(sum, len);
        }
    }

    #[test]
    fn bitrate_source_codes() {
        use crate::BitrateSource;
        assert_eq!(BitrateSource::None as u64, 0);
        assert_eq!(BitrateSource::Ingest as u64, 1);
        assert_eq!(BitrateSource::Fallback as u64, 2);
    }
}
