use super::*;

// ---------------------------------------------------------------------------
// Public types

/// Connection state, reported through [`Callbacks::on_state`]. The `u8`
/// values are the JNI/C codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(u8)]
pub enum State {
    /// Sending `LINK_HELLO`, no answer yet. Frames are dropped.
    #[default]
    Connecting = 0,
    /// The ingest answers; media flows.
    Connected = 1,
    /// No authentic datagram for the idle timeout; media keeps flowing and
    /// hellos go out until the ingest answers again.
    Disconnected = 2,
    /// [`Sender::stop`] was called; the thread has ended.
    Stopped = 3,
    /// The thread ended on an error, see [`FailReason`].
    Failed = 4,
}

/// Why the sender thread ended in [`State::Failed`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(u8)]
pub enum FailReason {
    #[default]
    None = 0,
    /// No answer within [`SenderConfig::handshake_timeout`].
    NoAnswer = 1,
    /// The transmit counter is used up (§4.3): a new session is needed.
    CounterExhausted = 2,
    /// A bug: a panic inside the sender thread (caught; never crosses FFI).
    Internal = 3,
}

/// Called on the sender thread. Implementations must not block for long:
/// they hold up sending. Every method has a no-op default.
pub trait Callbacks: Send {
    fn on_state(&mut self, _state: State) {}
    /// The ingest asked for a keyframe (`FEEDBACK`), or frames were dropped
    /// locally and the stream needs a new keyframe to decode again.
    fn on_keyframe_request(&mut self) {}
    /// The bitrate the video encoder should use from now on: a `FEEDBACK`
    /// target (clamped to the config's limits) or a local fallback step
    /// ([`crate::bitrate`]). Only reported when it differs from the bitrate
    /// the encoder has (the start bitrate, then the last value reported).
    fn on_bitrate_target(&mut self, _kbps: u32) {}
    /// About every [`SenderConfig::stats_interval`].
    fn on_stats(&mut self, _stats: &Stats) {}
    /// Right after [`Self::on_stats`]: the per-link numbers.
    fn on_link_stats(&mut self, _links: &[LinkStats]) {}
}

/// Callbacks that ignore everything.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoCallbacks;

impl Callbacks for NoCallbacks {}

/// One datagram about to be sent, for [`SenderConfig::filter`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DatagramInfo {
    pub packet_type: PacketType,
    /// Media `seq` of a `DATA` packet.
    pub seq: Option<u32>,
    /// A retransmit (NACK or tail-loss probe) rather than a first send.
    pub retransmit: bool,
    /// For the first send of a `DATA` packet: the index of its frame among
    /// the frames this sender has sent (0 for the first).
    pub frame_index: Option<u64>,
    /// Datagram size in bytes.
    pub size: usize,
    /// The link it goes on.
    pub link_id: u8,
    /// A further copy of a packet on another link.
    pub duplicate: bool,
}

/// Runs on every freshly bound socket of a link (at start, on
/// [`Sender::add_link`] and after every rebind) before it is used: e.g.
/// `android_setsocknetwork` on its raw fd (`AsRawFd`). An error leaves the
/// link without that socket (start and `add_link` fail; a rebind keeps the
/// old socket and is tried again until it works).
pub type SocketSetup = Arc<dyn Fn(&UdpSocket) -> io::Result<()> + Send + Sync>;

/// One more link of a session ([`SenderConfig::links`],
/// [`Sender::add_link`]).
#[derive(Clone)]
pub struct LinkConfig {
    pub link_id: u8,
    pub kind: LinkKind,
    /// Ingest address for this link; default the session's
    /// ([`SenderConfig::remote`]). Two links may reach the same ingest
    /// through different addresses.
    pub remote: Option<SocketAddr>,
    /// Local address; default the unspecified address of the remote's
    /// family, any port.
    pub bind: Option<SocketAddr>,
    pub socket_setup: Option<SocketSetup>,
}

impl LinkConfig {
    pub fn new(link_id: u8, kind: LinkKind) -> Self {
        Self {
            link_id,
            kind,
            remote: None,
            bind: None,
            socket_setup: None,
        }
    }
}

impl fmt::Debug for LinkConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LinkConfig")
            .field("link_id", &self.link_id)
            .field("kind", &self.kind)
            .field("remote", &self.remote)
            .field("bind", &self.bind)
            .field("socket_setup", &self.socket_setup.is_some())
            .finish()
    }
}

/// [`Sender::add_link`] refused.
#[derive(Debug, thiserror::Error)]
pub enum AddLinkError {
    #[error("link {0} exists already")]
    Exists(u8),
    #[error("at most {MAX_LINKS} links")]
    TooMany,
    #[error("cannot set up the link's UDP socket")]
    Socket(#[source] io::Error),
    #[error("cannot start the link's receive thread")]
    Spawn(#[source] io::Error),
    #[error("the sender has stopped")]
    Stopped,
}

/// Decides per datagram whether it goes out (`true`) or is dropped. For
/// loss simulation in tests and the fake phone; the app sets none.
pub type SendFilter = Box<dyn FnMut(&DatagramInfo) -> bool + Send>;

/// Decides per received datagram whether it is handled (`true`) or dropped
/// unread, as if it never arrived. For network outage simulation in tests
/// and the fake phone; the app sets none.
pub type RecvFilter = Box<dyn FnMut() -> bool + Send>;

/// Whether the send buffer of this link's socket counts as full now (`true`:
/// the socket takes nothing), by link id. For tests; the app sets none.
pub type SocketFull = Box<dyn FnMut(u8) -> bool + Send>;

/// Settings of one [`Sender`].
pub struct SenderConfig {
    pub session_id: u64,
    /// Session secret (HKDF input, §4.3). Consumed by [`Sender::start`]:
    /// the keys are derived and this copy is zeroized.
    pub secret: Zeroizing<[u8; SESSION_SECRET_LEN]>,
    /// Ingest UDP address (of the first link, and the default of the
    /// others).
    pub remote: SocketAddr,
    /// Local address; default the unspecified address of `remote`'s family,
    /// any port.
    pub bind: Option<SocketAddr>,
    /// Must match the ingest's latency budget.
    pub reliability: ReliabilityConfig,
    /// First media `seq` of the session (announced in `LINK_HELLO`).
    pub first_seq: u32,
    /// The first link.
    pub link_id: u8,
    pub link_kind: LinkKind,
    /// [`SocketSetup`] of the first link's sockets.
    pub socket_setup: Option<SocketSetup>,
    /// More links from the start (SWIRL-201); default none.
    pub links: Vec<LinkConfig>,
    /// With two or more links, a link without a round trip over it (a
    /// reply to a probe sent on it) for this long is dead while another is
    /// alive (default 300 ms; see [`crate::links`]).
    pub link_timeout: Duration,
    pub feed_id: u8,
    /// Queue limits between [`Sender::send_frame`] and the sender thread.
    /// The byte limit is at least `MAX_FRAME_SIZE`, so any valid frame fits
    /// an empty queue.
    pub max_queue_frames: usize,
    pub max_queue_bytes: usize,
    /// `LINK_HELLO` interval while connecting.
    pub hello_interval: Duration,
    /// `LINK_HELLO` interval while disconnected.
    pub reconnect_hello_interval: Duration,
    /// `None`: keep trying forever (the app decides when to give up).
    pub handshake_timeout: Option<Duration>,
    /// Connected → disconnected after this long without an authentic
    /// datagram (the ingest probes every 250 ms).
    pub idle_timeout: Duration,
    pub stats_interval: Duration,
    /// Video bitrate the encoder has when this sender starts, in kbit/s:
    /// the app's start bitrate, or the encoder's current one after a
    /// session switch. Default 2500 (§4.7).
    pub start_bitrate_kbps: u32,
    /// Floor for targets and fallback steps, kbit/s. Default 500.
    pub min_bitrate_kbps: u32,
    /// The streamer's maximum, kbit/s; targets above it are clamped.
    /// Default 6000.
    pub max_bitrate_kbps: u32,
    /// `DATA` pacing (§4.5); on by default. [`Sender::set_pacing_rate`]
    /// sets a top speed at runtime.
    pub pacing: PacingConfig,
    /// The clock for the reliability layer and timers. It must be the clock
    /// of the `capture_ts` values handed to [`Sender::send_frame`] (§4.5).
    /// Default [`crate::clock::now_us`] (CLOCK_BOOTTIME on Android).
    pub clock: fn() -> u64,
    pub filter: Option<SendFilter>,
    pub recv_filter: Option<RecvFilter>,
    pub full: Option<SocketFull>,
    /// Per-frame timing trace ([`crate::frame_trace`]); `None` (default)
    /// is off. A file that cannot be created leaves it off
    /// ([`Sender::frame_trace_error`]); streaming is not affected.
    pub frame_trace: Option<FrameTraceConfig>,
    /// Reactions to an uplink stall (SWIRL-208 spike, [`StallConfig`]);
    /// default all off.
    pub stall: StallConfig,
    /// Power test switches (SWIRL-476); default today's behaviour.
    /// Clamped at start.
    pub power: PowerConfig,
}

impl SenderConfig {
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
            reliability: ReliabilityConfig::default(),
            first_seq: 0,
            link_id: 0,
            link_kind: LinkKind::Wifi,
            socket_setup: None,
            links: Vec::new(),
            link_timeout: Duration::from_micros(DEFAULT_LINK_TIMEOUT_US),
            feed_id: 0,
            max_queue_frames: 512,
            max_queue_bytes: 8 * 1024 * 1024,
            hello_interval: Duration::from_millis(100),
            reconnect_hello_interval: Duration::from_secs(1),
            handshake_timeout: None,
            idle_timeout: Duration::from_secs(3),
            stats_interval: Duration::from_secs(1),
            start_bitrate_kbps: BitrateLimits::DEFAULT_START_KBPS,
            min_bitrate_kbps: BitrateLimits::DEFAULT_MIN_KBPS,
            max_bitrate_kbps: BitrateLimits::DEFAULT_MAX_KBPS,
            pacing: PacingConfig::default(),
            clock: crate::clock::now_us,
            filter: None,
            recv_filter: None,
            full: None,
            frame_trace: None,
            stall: StallConfig::default(),
            power: PowerConfig::default(),
        }
    }
}

impl fmt::Debug for SenderConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SenderConfig")
            .field("session_id", &format_args!("{:016x}", self.session_id))
            .field("secret", &"[REDACTED]")
            .field("remote", &self.remote)
            .field("bind", &self.bind)
            .field("reliability", &self.reliability)
            .field("first_seq", &self.first_seq)
            .field("link_id", &self.link_id)
            .field("link_kind", &self.link_kind)
            .field("links", &self.links)
            .field("feed_id", &self.feed_id)
            .field("max_queue_frames", &self.max_queue_frames)
            .field("max_queue_bytes", &self.max_queue_bytes)
            .field("handshake_timeout", &self.handshake_timeout)
            .field("start_bitrate_kbps", &self.start_bitrate_kbps)
            .field("min_bitrate_kbps", &self.min_bitrate_kbps)
            .field("max_bitrate_kbps", &self.max_bitrate_kbps)
            .field("pacing", &self.pacing)
            .field("filter", &self.filter.is_some())
            .field("recv_filter", &self.recv_filter.is_some())
            .field("full", &self.full.is_some())
            .field("frame_trace", &self.frame_trace)
            .field("stall", &self.stall)
            .field("power", &self.power)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, thiserror::Error)]
pub enum StartError {
    #[error("invalid reliability config")]
    Config(#[from] ConfigError),
    #[error("cannot bind the UDP socket")]
    Bind(#[source] io::Error),
    #[error("invalid link list (a link id twice, or more than MAX_LINKS)")]
    Links,
    #[error("cannot start the sender thread")]
    Spawn(#[source] io::Error),
}

/// A frame [`Sender::send_frame`] refused as invalid.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum SendError {
    #[error("frame is empty")]
    Empty,
    #[error("frame of {0} bytes exceeds MAX_FRAME_SIZE")]
    TooLarge(usize),
}

/// What [`Sender::send_frame`] did with a valid frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Queued,
    /// The queue was over its frame or byte limit.
    DroppedQueueFull,
    /// No answer from the ingest yet.
    DroppedNotConnected,
    /// A delta frame after a dropped video frame, before the next keyframe.
    DroppedGated,
    /// The sender has stopped or failed.
    DroppedStopped,
}

impl Outcome {
    pub fn is_queued(self) -> bool {
        self == Outcome::Queued
    }
}
