use super::*;

/// How the fake phone gets a new session when the ingest stops answering
/// (architecture §6, SWIRL-132): [`create_session`] with the same
/// credentials as at stream start. `Debug` shows neither.
pub struct SessionRequest {
    pub base_url: String,
    pub access_token: SecretString,
    pub stream_key: SecretString,
    /// Send to this address instead of the new session's `ingest[0]`.
    pub to_override: Option<SocketAddr>,
    /// Wanted latency budget sent with each create (SWIRL-374); `None`
    /// sends none (the rest-api default).
    pub latency_ms: Option<u32>,
    /// This stream's id ([`random_stream_id`]), sent with each create while
    /// recovering (SW-882); `None` sends none, like an older app.
    pub stream_id: Option<String>,
}

impl fmt::Debug for SessionRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SessionRequest")
            .field("base_url", &self.base_url)
            .field("access_token", &"[REDACTED]")
            .field("stream_key", &"[REDACTED]")
            .field("to_override", &self.to_override)
            .field("latency_ms", &self.latency_ms)
            .field("stream_id", &self.stream_id)
            .finish()
    }
}

/// Settings of one fake phone run.
pub struct FakePhoneConfig {
    /// Ingest UDP address.
    pub to: SocketAddr,
    /// Local address to bind (port 0 for any).
    pub bind: SocketAddr,
    pub session_id: SessionId,
    pub secret: SecretBox<[u8; SESSION_SECRET_LEN]>,
    pub frames: Vec<MediaFrame>,
    /// Media time runs this many times faster than real time (capture
    /// timestamps are scaled the same way).
    pub speed: f64,
    /// Chance to drop each outgoing datagram after the handshake (the
    /// first `DATA` packets too: the ingest learns the first seq from
    /// `LINK_HELLO` and NACKs them). Applies to every session.
    pub loss: f64,
    /// Drop the first this many `DATA` packets (first sends, not
    /// retransmits) of every session on top of `loss`.
    pub drop_first_data: u64,
    /// Indexes into `frames` that never arrive: they get their frame
    /// number and packet seqs like any frame, but every `DATA` datagram of
    /// theirs (first sends and retransmits) is dropped, so the ingest gives
    /// them up at their deadline (lost). See [`every_nth_audio`]. First
    /// session only.
    pub withhold_frames: BTreeSet<usize>,
    pub seed: u64,
    /// Reliability tuning. `latency_us` is the first session's budget and
    /// must be that session's (`IssuedSession::latency_us`, as
    /// [`Self::for_session`] sets it); a session taken over by recovery
    /// uses its own response's budget.
    pub reliability: ReliabilityConfig,
    pub link_id: u8,
    pub link_kind: LinkKind,
    pub feed_id: u8,
    /// After this many frames, move to a new socket (new source port), as
    /// a NAT rebinding does.
    pub rebind_after_frames: Option<usize>,
    pub handshake_timeout: Duration,
    /// The phone's clock for capture timestamps and the sender (default
    /// [`sender::clock::now_us`], CLOCK_BOOTTIME). Tests can skew it by a
    /// constant to check that the ingest really estimates the phone clock
    /// (SWIRL-101).
    pub clock: fn() -> u64,
    /// The phone clock's rate error in ppm (SWIRL-145, see the module
    /// docs): it runs at `(1 + clock_ppm · 1e-6)` × real time, on top of
    /// `clock`. Default 0; at most ±100 000.
    pub clock_ppm: i64,
    /// Request a new session when the ingest stops answering
    /// ([`sender::Recovery`]); `None` turns recovery off (a frame the
    /// sender does not queue is then an error).
    pub recovery: Option<SessionRequest>,
    pub recovery_config: RecoveryConfig,
    /// Renew the session before it expires (SWIRL-140,
    /// [`sender::Renewal`]) with `recovery`'s rest-api URL and access
    /// token. On by default, so renewal runs whenever `recovery` is set;
    /// `false` turns it off.
    pub renew: bool,
    pub renewal_config: RenewalConfig,
    /// The first session's expiry ([`IssuedSession::expiry`];
    /// [`Self::for_session`] sets it). `None`: unknown, so the first
    /// session is not renewed (a session taken over by recovery is).
    pub session_expiry: Option<SessionExpiry>,
    /// Simulated network outages, `(start, length)` in real time from the
    /// stream start: every datagram is dropped both ways, and recovery sees
    /// the network as unusable. Outside them the network is usable.
    pub outages: Vec<(Duration, Duration)>,
    /// Video gaps, `(start, length)` in media time from the stream start
    /// (the frames' `ts_us`; real time at `speed` 1), SWIRL-161: the camera
    /// is taken away, so no video frame is sent while audio keeps flowing.
    /// After a gap the video restarts with a new CONFIG and a keyframe, like
    /// the app's new encoder; timestamps are not compressed (see
    /// [`plan_edits`]).
    pub video_gaps: Vec<(Duration, Duration)>,
    /// Audio mutes, `(start, length)` in media time like `video_gaps`: each
    /// audio frame in one is replaced by a silent AAC frame of the same
    /// format ([`crate::silence::silent_frame`]) at the same timestamp. A
    /// marker for measuring the output delay by ear or level meter.
    pub mutes: Vec<(Duration, Duration)>,
    /// Video sized to the ingest's bitrate target (SWIRL-38, see the module
    /// docs); `None` (default) sends `frames` as they are. Meant for
    /// `speed` 1.
    pub adaptive: Option<AdaptiveVideo>,
    /// `DATA` pacing of every session's sender (§4.5); on by default like
    /// the app's.
    pub pacing: PacingConfig,
    /// [`Sender::set_pacing_rate`] for every session's sender; 0 =
    /// automatic.
    pub pacing_rate_kbps: u32,
    /// A frame the sender does not queue (a stale frame it dropped, the
    /// deltas it then gates until the next keyframe, a full queue) is
    /// counted in [`FakePhoneReport::frames_dropped`] and the stream goes
    /// on, as the app does. Default off: without [`Self::recovery`] such a
    /// frame is an error ([`FakePhoneError::NotQueued`]). For long runs on
    /// a loaded machine (SWIRL-145).
    pub tolerate_drops: bool,
    /// The sender's per-frame timing trace (SWIRL-194,
    /// [`sender::frame_trace`]): one file per session in this directory;
    /// `None` (default) is off. The paths are in [`SessionRun::frame_trace`].
    pub frame_trace: Option<sender::FrameTraceConfig>,
    /// Shaped links (SWIRL-201, `--link`): one sender link per entry, link
    /// ids 0, 1, …, each through its own userspace relay ([`LinkShape`]).
    /// Empty (default): one unshaped link with `link_id` and `link_kind`,
    /// as before.
    pub links: Vec<LinkShape>,
    /// Manual link shares (SWIRL-212, [`Sender::set_link_shares`]):
    /// `(when, shares)` in real time from the stream start, in time order;
    /// each list is applied before the first frame at or after `when`, and
    /// the latest one also to the sender of a later session. An empty list
    /// is the failover again. Empty (default): the failover throughout.
    pub link_shares: Vec<(Duration, Vec<(u8, u8)>)>,
    /// Per-link limits (SWIRL-37, [`Sender::set_link_limits`]):
    /// `(link_id, max %)` and what happens when the other links are gone,
    /// set on every session's sender from its start. `None` (default): no
    /// limits.
    pub link_limits: Option<(Vec<(u8, u8)>, sender::WhenAlone)>,
    /// "Back to normal delay" (SWIRL-391, [`Sender::reset_latency`]): real
    /// times from the stream start, in order; each is sent before the
    /// first frame at or after it. Empty (default): never.
    pub latency_resets: Vec<Duration>,
    /// The privacy button (SWIRL-441, [`Sender::set_privacy`]): real times
    /// from the stream start with the scene (`None`: off), in order; each
    /// is sent before the first frame at or after it. Empty (default):
    /// never.
    pub privacy: Vec<(Duration, Option<[u8; 16]>)>,
}

impl FakePhoneConfig {
    pub fn new(
        to: SocketAddr,
        session_id: SessionId,
        secret: SecretBox<[u8; SESSION_SECRET_LEN]>,
        frames: Vec<MediaFrame>,
    ) -> Self {
        let bind = if to.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" };
        Self {
            to,
            bind: bind.parse().expect("valid bind address"),
            session_id,
            secret,
            frames,
            speed: 1.0,
            loss: 0.0,
            drop_first_data: 0,
            withhold_frames: BTreeSet::new(),
            seed: 1,
            reliability: ReliabilityConfig::default(),
            link_id: 0,
            link_kind: LinkKind::Wifi,
            feed_id: 0,
            rebind_after_frames: None,
            handshake_timeout: Duration::from_secs(10),
            clock: sender::clock::now_us,
            clock_ppm: 0,
            recovery: None,
            recovery_config: RecoveryConfig::default(),
            renew: true,
            renewal_config: RenewalConfig::default(),
            session_expiry: None,
            outages: Vec::new(),
            video_gaps: Vec::new(),
            mutes: Vec::new(),
            adaptive: None,
            pacing: PacingConfig::default(),
            pacing_rate_kbps: 0,
            tolerate_drops: false,
            frame_trace: None,
            links: Vec::new(),
            link_shares: Vec::new(),
            link_limits: None,
            latency_resets: Vec::new(),
            privacy: Vec::new(),
        }
    }

    /// [`Self::new`] for a session from [`create_session`], with its
    /// latency budget (the one the ingest gets from its lookup) and its
    /// expiry (for renewal).
    pub fn for_session(to: SocketAddr, session: IssuedSession, frames: Vec<MediaFrame>) -> Self {
        let latency_us = session.latency_us();
        let expiry = session.expiry();
        let mut c = Self::new(to, session.id, session.secret, frames);
        c.reliability.latency_us = latency_us;
        c.session_expiry = Some(expiry);
        c
    }
}

/// One session of a run (a new one per recovery).
#[derive(Debug, Clone, PartialEq)]
pub struct SessionRun {
    pub id: SessionId,
    /// Its sender's latency budget.
    pub latency_us: u64,
    /// When its sender started.
    pub started: Instant,
    /// Its first authentic datagram from the ingest.
    pub first_answer: Option<Instant>,
    /// The sender's stats when it stopped.
    pub stats: sender::Stats,
    /// Its frame trace file ([`FakePhoneConfig::frame_trace`]).
    pub frame_trace: Option<std::path::PathBuf>,
}

/// What happened during a run. Counters are summed over all sessions.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct FakePhoneReport {
    pub handshake: Duration,
    pub frames_sent: u64,
    pub datagrams_sent: u64,
    /// Datagrams dropped on purpose (`loss`, `drop_first_data`,
    /// `withhold_frames`, outages).
    pub datagrams_dropped: u64,
    /// Frames of `withhold_frames` that were sent (and never delivered).
    pub frames_withheld: u64,
    pub retransmits: u64,
    /// Retransmits that were tail-loss probes (included in `retransmits`).
    pub tail_probes: u64,
    pub acks: u64,
    pub nacks: u64,
    pub probes: u64,
    pub keyframe_requests: u64,
    pub open_errors: u64,
    /// Authentic datagrams received on the socket opened by the rebind.
    pub received_after_rebind: u64,
    pub unacked_at_end: usize,
    pub srtt_us: u64,
    /// The phone clock when streaming started: frame `f` was sent with
    /// `capture_ts = capture_base_us + f.ts_us / speed` (µs, truncated).
    pub capture_base_us: u64,
    /// Frames not sent with recovery on: the sender did not queue them
    /// (no answer yet on a new session), or they came after a switch
    /// before the next keyframe group.
    pub frames_dropped: u64,
    /// Frames the sender's pacer dropped because they waited too long
    /// (`Stats::frames_dropped_pacer`), e.g. a clip queued at a very high
    /// `speed`.
    pub frames_dropped_pacer: u64,
    /// New sessions requested from rest-api (recovery).
    pub session_requests: u64,
    pub session_request_failures: u64,
    /// Recovery ended because another phone is live with the stream key.
    pub live_elsewhere: bool,
    /// Recovery switches to a new session (`sessions.len() - 1`).
    pub session_switches: u64,
    /// The session the run ended on.
    pub current_session: Option<SessionId>,
    /// Session renewal (SWIRL-140), over all sessions: requests started,
    /// successful renewals, and requests that failed (any outcome but
    /// success, including 404 and 401).
    pub renew_requests: u64,
    pub renewals: u64,
    pub renew_failures: u64,
    /// The sessions in order; the first is the configured one.
    pub sessions: Vec<SessionRun>,
    /// When the stream started (after the handshake): the zero of the
    /// durations below.
    pub stream_started: Option<Instant>,
    /// Adaptive video: bitrate targets as the sender reported them (only
    /// changes), from the stream start.
    pub bitrate_targets: Vec<(Duration, u32)>,
    /// Adaptive video: the encoder rate in effect, one entry per change,
    /// the first at the stream start.
    pub bitrate_applied: Vec<(Duration, u32)>,
    /// Adaptive video: delta frames turned into keyframes on request.
    pub forced_keyframes: u64,
    /// Video payload bytes handed to the sender.
    pub video_bytes: u64,
    /// Video frames (keyframes and deltas) not sent because of a video gap,
    /// including those skipped after it until the video restarted.
    pub video_gap_frames: u64,
    /// Video restarts after a gap (CONFIG + keyframe).
    pub video_restarts: u64,
    /// Audio frames replaced by silence (`mutes`).
    pub audio_frames_muted: u64,
    /// Per shaped link ([`FakePhoneConfig::links`]), at the end of the run
    /// (the sender numbers are the last session's).
    pub links: Vec<LinkReport>,
    /// The ingest's current delay budget in ms as the sender reported it
    /// (`Stats::ingest_latency_ms`, auto-grow, SWIRL-391), from the stream
    /// start, one entry per change, checked once per frame. Empty: the
    /// ingest never sent one.
    pub ingest_latency_ms: Vec<(Duration, u64)>,
}

/// One shaped link at the end of a run.
#[derive(Debug, Clone, PartialEq)]
pub struct LinkReport {
    pub link_id: u8,
    pub kind: LinkKind,
    /// What the relay did (loss, rate cap, outages).
    pub shaper: ShaperCounts,
    /// The sender's view of the link.
    pub stats: Option<sender::LinkStats>,
}

#[derive(Debug, thiserror::Error)]
pub enum FakePhoneError {
    #[error("cannot start the sender")]
    Start(#[from] sender::StartError),
    #[error("no authentic answer from the ingest within {0:?}")]
    NoAnswer(Duration),
    #[error("the sender failed ({0:?})")]
    Failed(sender::FailReason),
    #[error("invalid frame {index}")]
    InvalidFrame {
        index: usize,
        #[source]
        source: sender::SendError,
    },
    #[error("frame {index} was not queued ({outcome:?})")]
    NotQueued { index: usize, outcome: Outcome },
    #[error("cannot start a shaped link")]
    Link(#[source] std::io::Error),
    #[error("clock_ppm {0} is outside ±{MAX_CLOCK_PPM}")]
    ClockPpm(i64),
    #[error(
        "too many fake phones with a clock_ppm in this process at once (at most {CLOCK_SLOTS})"
    )]
    ClockSlots,
    /// Recovery: rest-api refused the access token for a new session. The
    /// app pauses recovery until the login is refreshed; the fake phone
    /// stops.
    #[error("not signed in: rest-api refused the access token for a new session (HTTP {0})")]
    NotSignedIn(StatusCode),
}
