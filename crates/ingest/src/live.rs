//! One task per live session (architecture §5.3).
//!
//! The task holds the session's keys as a [`SessionLease`] from the
//! dispatcher's [`KeyRing`](crate::keyring::KeyRing): the
//! [`Opener`](protocol::Opener) (phone → server) and the
//! [`Sealer`](protocol::Sealer) (server → phone). It also owns the
//! reliability [`Receiver`] (gaps, NACK/ACK, reassembly, jitter buffer,
//! probes). The dispatcher hands it datagrams
//! through a bounded queue; it opens them, feeds the receiver, sends what
//! the receiver wants to send and hands released frames to the recording
//! (if `SWL_RECORD` is on; a [`RecordingHandle`] to a writer thread, so the
//! disk never delays the session) and to the session's MPEG-TS
//! output for OBS ([`SessionOutput`], if the SRT output is on and the
//! session has output keys). OBS callers for the session's output keys
//! arrive through the SRT output's registration; each one wants a keyframe
//! (a join; when a request goes out: [`crate::keyframe_policy`], SWIRL-144).
//! When a newer session takes one of the keys, the
//! registration wakes the task, which closes its callers of that key. A
//! re-check may change the keys (see below).
//!
//! Bitrate control (SWIRL-38, §4.7): every authentic `DATA` packet goes to
//! the session's [`BitrateControl`]; the task sends a `FEEDBACK` with the
//! video target every 100 ms and at once on a cut of 3 % or more. The
//! first second of a session carries target 0 (no target). A keyframe
//! request rides on the next `FEEDBACK` or goes out at once on its own,
//! never waiting for the 100 ms timer; every `FEEDBACK` carries the
//! current target and the link's stats. With `SWL_BITRATE_FIXED_KBPS`
//! (SWIRL-159) every `FEEDBACK` carries that target instead, and the cuts
//! the controller would have made are logged as not applied. With
//! `SWL_BITRATE_TRACE_DIR` the control's inputs and decisions go to a
//! [`BitrateTrace`] (a writer thread, like the recording) for the replay
//! tool.
//!
//! Links: a link is its `link_id` from authentic packets, not the source
//! address. A newer authentic packet (highest `tx_counter`) from another
//! address moves the link there after a path check (SWIRL-509,
//! `rebind.rs`), so a NAT rebinding moves the link to the new port, while
//! reordered packets from the old one or a datagram replayed from
//! elsewhere don't. Any authentic packet registers a link; `LINK_HELLO`
//! adds the link kind and client version.
//!
//! Several links (SWIRL-202): every link gets its own `PROBE`s (its own
//! prober and RTT), and a probe request is answered on the link it arrived
//! on. `ACK`, `NACK` and `FEEDBACK` go on the *reply link*: the alive link
//! with the lowest smoothed RTT, kept until another alive link is clearly
//! faster (by a quarter of its RTT and at least 5 ms) or the reply link
//! dies. A `NACK` and a `FEEDBACK` that carries a cut or a keyframe request
//! also go on the second-best alive link: they are small, rare and costly
//! to lose. A link is dead after [`LINK_DEAD_AFTER`] without an authentic
//! packet while another link is alive (a single-link session never has a
//! dead link and keeps its idle rules) and alive again at its next one.
//! The clock sync and the receiver's RTT (NACK timing) take the reply
//! link's probes only, so two paths of different delay are never mixed;
//! when the fast link dies, the slower one's samples look like a standing
//! queue to the clock sync, which holds its line (§4.8 "Limits"). The
//! bitrate estimator keeps a delay baseline per link (see
//! [`crate::bitrate::Estimator`]); duplicates (the same seq received on
//! another link) do not count in its rates nor in the media bitrate.
//!
//! Reporting (SWIRL-139, SWIRL-421): the first authentic packet starts a
//! [`SessionReport`] (session open at rest-api, protocol `swl`, the wire id
//! and the phone's address). Every
//! [`ControlConfig::stats_interval`](crate::control::ControlConfig::stats_interval)
//! (1 s) the task hands it a sample in ingest-media's stats names
//! ([`stats_bridge::swl_stats`]), separate from the `session stats` log
//! line, which goes to ws-server and into the 30 s batch. After [`ControlConfig::report_gap`](crate::control::ControlConfig::report_gap)
//! (5 s) without authentic packets the report ends (as an SRT peer idle
//! timeout ends an ingest-media session, so the auto switcher sees the
//! stream go away), and the next authentic packet starts a new one. The
//! session end ends it too. The task never waits on rest-api or ws-server.
//!
//! Every `recheck_interval` (60 s) the task looks the session up again;
//! a later `expires_at` moves the end (session renewal, SWIRL-140: the
//! phone extends its session in place). When `expires_at` arrives the task
//! does not end at once: it starts a final re-check (unless one is in
//! flight) and keeps serving until it answers, at most the lookup timeout.
//! A later `expires_at` continues the session; anything else (the same
//! expiry, a 404, a transient error, no answer in time) ends it, failing
//! closed.
//!
//! Output keys (SWIRL-143): the session starts with the lookup's
//! `output_keys`, and every re-check that answers (the final one at the
//! expiry too) takes over the keys it returns, in
//! [`Live::apply_recheck`]. The same set (any order, duplicates, as each
//! output normalises it) changes nothing. Otherwise a removed key stops
//! routing to this session at once: new OBS callers of it are rejected (or
//! go to an older session that still has it) and the session's callers of
//! it are closed; plugin slots of it go offline (or to the older feed) and
//! get no more of its frames. An added key routes here at once, as for a
//! new session (the newest registration of a key wins; a session that
//! loses it is told). Callers and plugin slots of kept keys see nothing.
//! A session without keys has no SRT output and no plugin feed (nothing
//! to do per frame): they are opened when a re-check gives it keys and
//! closed when one takes all of them away; the session itself goes on. A
//! failed re-check (rest-api down) keeps the keys, as it keeps the expiry
//! (fail open until `expires_at`); `recheck_failures` counts it.
//!
//! The session ends at `expires_at` (after that final re-check), when a
//! re-check against rest-api answers 404 (revoked or ended), after
//! `idle_timeout` without authentic packets, or when the server shuts
//! down. Idle with an OBS SRT caller connected, it stays live instead (the
//! output's fill feeds the caller; packets that return just continue it)
//! until the last caller leaves or `idle_hold_max` past the idle point
//! (SWIRL-287); it then ends as idle. The keys go back to the key ring with the end reason: an idle
//! session's are parked, so its transmit counter and replay window
//! continue when it returns (SWIRL-128); any other end drops them.

use std::collections::{BTreeMap, BTreeSet};
use std::net::SocketAddr;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use protocol::reliability::{CLOCK_ERROR_WARN_US, Prober, RttEstimator, probe_reply};
use protocol::{
    Body, CMD_GONE, CMD_LATENCY_RESET, CMD_PRIVACY, CMD_SESSION_END, ClearHeader, ClockEstimate,
    ClockHealth, Feedback, LinkHello, LinkKind, LinkStats, MAX_DATAGRAM, MAX_FEEDBACK_LINKS,
    OpenError, Packet, PacketType, PrivacyCmd, Probe, Receiver, ReceiverEvent, ReliabilityConfig,
};
use time::OffsetDateTime;
use tokio::net::UdpSocket;
use tokio::sync::mpsc;
use tracing::{debug, error, info, warn};
use zeroize::Zeroizing;

use crate::bitrate::{BitrateControl, Cut, DataPacket, WindowSum};
use crate::bitrate_trace::{
    self, BitrateTrace, Event as TraceEvent, EventSink, PacketLine, TraceParams,
};
use crate::config::ServerConfig;
use crate::continuity::{VideoContinuity, VideoVerdict};
use crate::control::SessionEndReason;
use crate::control::{AuthorizeRequest, Credential, Protocol};
use crate::frame_grid::HandoverConfig;
use crate::keyframe_policy::{KeyframePolicy, Lag, PolicyConfig};
use crate::keyring::SessionLease;
use crate::loop_stall;
use crate::path_check::PathCheck;
use crate::plugin::audio::PhonePluginFeed;
use crate::plugin::{CaptureTime, PluginHub, valid_keys};
use crate::ratelimit::InvalidLimiter;
use crate::recorder::{DiskBudget, RecordingHandle, RecordingParams};
use crate::server::{LogLimiter, ServerStats, add, inc, lock};
use crate::session::{LOOKUP_TIMEOUT, LookupError, SessionClient, SessionId};
use crate::srt_out::{Incoming, Registration, SessionOutput, SrtOutput, unique_keys};
use crate::stats_bridge::{
    self, MIN_RATE_WINDOW, PrivacyPoster, SessionReport, StatsBridge, SwlCounters, SwlGauges,
};
use crate::trace::{
    Dir, FrameEvent, MediaFields, PacketTrace, Record, Verdict, frame_type_name, type_name,
};
use crate::ws_report::LiveCommand;
use protocol::reliability::FecControl;

mod event_loop;
mod events;
mod fec;
mod finish;
mod grow;
mod health;
mod outputs;
mod privacy;
mod rebind;
mod receive;
mod recheck;
mod report;
mod reset;
mod session_run;
#[cfg(test)]
mod tests;

use recheck::RecheckResult;
pub(crate) use recheck::{
    EXPIRY_RECHECK_SLACK, ExpiryChange, RecheckInfo, expiry_change, expiry_instant,
};
pub(crate) use session_run::run;

/// A datagram for a session, as received.
#[derive(Debug)]
pub(crate) struct Datagram {
    pub buf: Vec<u8>,
    pub src: SocketAddr,
    /// The clear header the dispatcher decoded (unauthenticated).
    pub header: ClearHeader,
}

/// Why a session task ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EndReason {
    /// `expires_at` passed.
    Expired,
    /// rest-api answered 404 on a re-check (ended, revoked, key inactive).
    Revoked,
    /// No authentic packets for `idle_timeout`.
    Idle,
    Shutdown,
    /// The phone sent `CMD_SESSION_END` (the streamer pressed stop).
    Stopped,
    /// Sealing failed (transmit counter exhausted), or the phone's seqs
    /// kept jumping past the gap tracker (SWIRL-453).
    Failed,
}

impl EndReason {
    fn as_str(self) -> &'static str {
        match self {
            EndReason::Expired => "expired",
            EndReason::Revoked => "revoked",
            EndReason::Idle => "idle",
            EndReason::Shutdown => "shutdown",
            EndReason::Stopped => "stopped",
            EndReason::Failed => "failed",
        }
    }
}

#[derive(Debug)]
pub(crate) struct SessionEnd {
    pub id: SessionId,
    pub reason: EndReason,
    /// The keys, back for the key ring.
    pub lease: SessionLease,
    /// The latest `expires_at` (re-checks may have moved it).
    pub expires_at: OffsetDateTime,
}

/// Where a session's latency budget came from (SWIRL-133).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BudgetSource {
    /// The session lookup's `latency_ms`; the phone took the same value
    /// from its create-session response.
    Session,
    /// No `latency_ms` in the lookup: `SWL_LATENCY_MS`.
    EnvFallback,
}

impl BudgetSource {
    fn as_str(self) -> &'static str {
        match self {
            BudgetSource::Session => "session",
            BudgetSource::EnvFallback => "env_fallback",
        }
    }
}

/// The latency budget of one session (§4.5): the receiver releases frames
/// at `capture_ts + latency_us`. Range-checked by the dispatcher.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Budget {
    /// The start budget.
    pub latency_us: u64,
    /// Auto-grow cap (SWIRL-375); `None`: the budget is fixed.
    pub max_us: Option<u64>,
    pub source: BudgetSource,
}

/// Where a session's bitrate ceiling came from (SWIRL-118).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CeilingSource {
    /// The session lookup's `max_bitrate_kbps`.
    Session,
    /// `SWL_BITRATE_MAX_KBPS` (no usable value in the lookup).
    EnvFallback,
}

impl CeilingSource {
    fn as_str(self) -> &'static str {
        match self {
            CeilingSource::Session => "session",
            CeilingSource::EnvFallback => "env_fallback",
        }
    }
}

/// The video bitrate ceiling of one session, kbit/s. Range-checked by the
/// dispatcher.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Ceiling {
    pub kbps: u32,
    pub source: CeilingSource,
}

/// What a session hands its outputs on a video feed, for
/// [`ServerConfig::video_hook`] (tests only).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoEvent {
    /// A released video frame goes to the outputs.
    Frame { key: bool },
    /// A video frame was lost or late: the outputs skip deltas until the
    /// next keyframe.
    Gap,
}

/// Tests only: sees every [`VideoEvent`] of every session, with the feed.
#[derive(Clone)]
pub struct VideoHook(pub Arc<dyn Fn(u8, VideoEvent) + Send + Sync>);

impl std::fmt::Debug for VideoHook {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("VideoHook")
    }
}

pub(crate) struct LiveParams {
    pub id: SessionId,
    pub lease: SessionLease,
    pub expires_at: OffsetDateTime,
    /// Keys OBS pulls this session under (from the lookup; re-checks may
    /// change them, SWIRL-143).
    pub output_keys: Zeroizing<Vec<String>>,
    /// This session's latency budget (from the lookup, else the env).
    pub budget: Budget,
    /// This session's bitrate ceiling (from the lookup, else the env).
    pub ceiling: Ceiling,
    /// This session's outage thresholds (SWIRL-40).
    pub outage: crate::outage::OutageThresholds,
    pub srt: Option<Arc<SrtOutput>>,
    /// Plugin connections, if the plugin socket is on.
    pub plugin: Option<Arc<PluginHub>>,
    /// Disk use of the recordings, if `SWL_RECORD` is on.
    pub recordings: Option<Arc<DiskBudget>>,
    /// Session reports to rest-api and ws-server; `None` reports nothing.
    pub control: Option<Arc<StatsBridge>>,
    pub socket: Arc<UdpSocket>,
    pub client: Arc<SessionClient>,
    pub stats: Arc<ServerStats>,
    pub limiter: Arc<Mutex<InvalidLimiter>>,
    pub config: Arc<ServerConfig>,
}

/// A link of a session with several links is dead after this long
/// without an authentic packet on it while another link is alive (heard
/// within half of it; SWIRL-202). The phone sends probes and probe replies on every link
/// (about 8 a second without media), so a live link is never this quiet.
pub(crate) const LINK_DEAD_AFTER: Duration = Duration::from_millis(300);

/// Receive rate window of a link's stats (as the bitrate estimator's).
const LINK_RATE_WINDOW_US: u64 = 500_000;

#[derive(Debug)]
struct Link {
    addr: SocketAddr,
    kind: Option<LinkKind>,
    newest_counter: u64,
    packets: u64,
    /// The newest authentic packet on this link.
    last_auth: Instant,
    /// See [`LINK_DEAD_AFTER`].
    alive: bool,
    /// Silent for `idle_link_quiet`: no probes, no copies (SWIRL-477).
    quiet: bool,
    /// Times this link went dead / came back.
    downs: u64,
    ups: u64,
    /// This link's own probes and RTT.
    prober: Prober,
    rtt: RttEstimator,
    /// Authentic `DATA` on this link, and those of them the session
    /// already had from another link.
    data_packets: u64,
    duplicates: u64,
    /// `DATA` datagram bytes on this link over [`LINK_RATE_WINDOW_US`].
    recv: WindowSum,
    /// The check before `addr` moves (SWIRL-509, `rebind.rs`).
    path: PathCheck,
}

impl Link {
    fn state(&self) -> &'static str {
        if self.alive { "alive" } else { "dead" }
    }

    fn recv_kbps(&mut self, now_us: u64) -> u32 {
        (self.recv.per_s(now_us) * 8.0 / 1000.0) as u32
    }
}

/// Which link a body goes out on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Route {
    /// The reply link.
    Reply,
    /// The reply link and the second-best alive link, if there is one.
    ReplyAndBackup,
    /// This link (probes, probe replies).
    Link(u8),
    /// This link's path check, to its candidate address (SWIRL-509).
    To(u8, SocketAddr),
}

/// A link's probe ids carry its `link_id` in the top byte, so a reply is
/// matched with the prober that sent the request, whatever link it comes
/// back on. Link 0 uses the prober's ids as they are (single-link
/// sessions send exactly what they sent before). Exact while a link has
/// sent fewer than 2^24 probes (48 days at 4 per second); after that a
/// reply may miss its prober, which only costs that sample.
fn probe_wire_id(link_id: u8, prober_id: u32) -> u32 {
    prober_id.wrapping_add(u32::from(link_id) << 24)
}

/// Per-session counters (the server-wide ones are in [`ServerStats`]).
#[derive(Debug, Default, Clone, Copy)]
struct Counters {
    datagrams: u64,
    opened: u64,
    auth_failed: u64,
    replayed: u64,
    too_old: u64,
    malformed: u64,
    decode_errors: u64,
    ignored: u64,
    sent: u64,
    send_failed: u64,
    frames: u64,
    lost: u64,
    late: u64,
    keyframe_requests: u64,
    rebinds: u64,
    /// Links that went dead / came back, reply link changes (SWIRL-202).
    link_downs: u64,
    link_ups: u64,
    reply_link_switches: u64,
    /// Payload bytes of authentic `DATA` packets (media bitrate); with
    /// several links without duplicates.
    data_bytes: u64,
    /// `FEEDBACK` datagrams sent (targets and keyframe requests).
    feedback: u64,
    /// Times this session's loop woke more than 50 ms late (SWIRL-268).
    loop_stalls: u64,
}

/// A running session report (SWIRL-139).
struct Report {
    handle: SessionReport,
    started: Instant,
    /// `Counters::data_bytes` at the start, for the average at the end.
    start_bytes: u64,
    /// Counters at the previous sample, and when it was taken.
    mark: SwlCounters,
    mark_at: Instant,
    /// The same at the sample before (for a sample at once just after one).
    prev: Option<(SwlCounters, Instant)>,
    next: Instant,
    /// The feed state changed: a sample at once (SWIRL-485).
    at_once: bool,
}

/// Values at the previous `session stats` line, for the deltas.
#[derive(Debug, Clone, Copy)]
struct StatsMark {
    at: Instant,
    counters: Counters,
    data_packets: u64,
    nack_packets: u64,
    recovered: u64,
    duplicates: u64,
    cuts: u64,
    /// The phone socket's kernel drop count (server-wide, SWIRL-268).
    socket_drops: u64,
}

/// What [`ClockWatch::check`] wants logged.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ClockAlert {
    /// The playout clock trails the window minimum by more than
    /// [`CLOCK_ERROR_WARN_US`].
    Behind,
    /// Back within half of it after a warning.
    Recovered,
}

/// Rate limit for the playout clock warning: at most one per
/// [`ClockWatch::REPEAT`] while the error stays above the threshold, and
/// one line when it drops below half of it again.
#[derive(Debug, Default)]
struct ClockWatch {
    warned_at: Option<Instant>,
    behind: bool,
}

impl ClockWatch {
    const REPEAT: Duration = Duration::from_secs(60);

    fn check(&mut self, now: Instant, health: Option<ClockHealth>) -> Option<ClockAlert> {
        let error = health?.offset_error_us.unsigned_abs();
        if error > CLOCK_ERROR_WARN_US {
            let due = self
                .warned_at
                .is_none_or(|t| now.saturating_duration_since(t) >= Self::REPEAT);
            if due {
                self.warned_at = Some(now);
                self.behind = true;
                return Some(ClockAlert::Behind);
            }
        } else if self.behind && error <= CLOCK_ERROR_WARN_US / 2 {
            self.behind = false;
            return Some(ClockAlert::Recovered);
        }
        None
    }
}

/// `-` for a value that is not known yet.
fn or_dash<T: std::fmt::Display>(v: Option<T>) -> String {
    v.map_or_else(|| "-".to_owned(), |v| v.to_string())
}

fn clock_error_ms(h: Option<ClockHealth>) -> String {
    or_dash(h.map(|h| format!("{:.1}", h.offset_error_us as f64 / 1000.0)))
}

/// The playout clock's drift; without one, `out_of_range` while the clock
/// sync's drift is (beyond ±1000 ppm, a broken clock: SWIRL-334, §4.8).
fn clock_drift_ppm(h: Option<ClockHealth>, sync: Option<ClockEstimate>) -> String {
    match h.and_then(|h| h.drift_ppm) {
        None if sync.is_some_and(|e| e.drift_out_of_range) => "out_of_range".to_owned(),
        drift => or_dash(drift),
    }
}

/// Capture → release latency of the frames released since the previous
/// `session stats` line (SWIRL-101).
#[derive(Debug, Default)]
struct LatencyWatch {
    /// µs, at most [`Self::MAX`] per interval (the rest only counts for
    /// `last`).
    samples: Vec<i64>,
}

impl LatencyWatch {
    /// About 50 s of 30 fps video with AAC audio.
    const MAX: usize = 4096;

    fn record(&mut self, latency_us: i64) {
        if self.samples.len() < Self::MAX {
            self.samples.push(latency_us);
        }
    }

    /// `(median, max)` since the previous call; starts over.
    fn take(&mut self) -> Option<(i64, i64)> {
        let mut v = std::mem::take(&mut self.samples);
        if v.is_empty() {
            return None;
        }
        v.sort_unstable();
        Some((v[v.len() / 2], v[v.len() - 1]))
    }
}

/// Timing of one released frame on the session clock (SWIRL-101), once
/// the phone clock is synced.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FrameTiming {
    /// The phone's `capture_ts` converted to the session clock (µs since
    /// the session epoch; wrapping, so a capture before the epoch reads
    /// as a negative `i64`).
    pub captured_us: u64,
    /// Scheduled release (the playout clock's `release_at`).
    pub release_us: u64,
    /// `release_us − captured_us`: the true capture → release latency
    /// (budget + fastest one-way delay ± the clock-sync error).
    pub latency_us: i64,
    /// Error bound of the phone-clock estimate.
    pub uncertainty_us: u64,
}

/// Datagrams handled before the timers run again.
const BATCH: usize = 64;
/// The drain after the phone's stop ends at the latest one latency budget
/// plus this after it started (SWIRL-137).
const DRAIN_SLACK: Duration = Duration::from_millis(200);
const FLUSH_INTERVAL: Duration = Duration::from_secs(1);

struct Live {
    id: SessionId,
    lease: SessionLease,
    receiver: Receiver,
    socket: Arc<UdpSocket>,
    client: Arc<SessionClient>,
    stats: Arc<ServerStats>,
    limiter: Arc<Mutex<InvalidLimiter>>,
    config: Arc<ServerConfig>,
    budget: Budget,
    ceiling: Ceiling,
    /// Estimator, controller and `FEEDBACK` timing (SWIRL-38).
    bitrate: BitrateControl,
    /// FEC parity for the phone (SWIRL-281).
    fec: FecControl,
    /// `FecRxStats::rebuilt` already added to the server stats.
    fec_rebuilt_seen: u64,
    epoch: Instant,
    links: BTreeMap<u8, Link>,
    /// Where `ACK`, `NACK` and `FEEDBACK` go (see the module docs): the
    /// first link, then the best alive one.
    reply_link: Option<u8>,
    /// Probe replies (on their arrival link) and path checks waiting for
    /// the next send.
    pending: Vec<(Route, Body<'static>)>,
    expires_at: OffsetDateTime,
    expires: Instant,
    last_auth: Instant,
    next_recheck: Instant,
    recheck_in_flight: bool,
    /// When the re-check in flight (or the last one) started.
    recheck_started: Instant,
    recheck_tx: mpsc::Sender<RecheckResult>,
    /// Handed to each session report: ws-server's commands (SWIRL-426).
    commands_tx: mpsc::Sender<LiveCommand>,
    /// `expires` has passed and the final re-check runs: the session ends
    /// at this instant unless it answers with a later `expires_at` first.
    expiry_recheck_until: Option<Instant>,
    recording: Option<RecordingHandle>,
    trace: Option<PacketTrace>,
    /// Bitrate control input recording (SWIRL-159).
    bitrate_trace: Option<BitrateTrace>,
    /// The session's output keys as the last lookup gave them: non-empty,
    /// each once (SWIRL-143).
    output_keys: Zeroizing<Vec<String>>,
    /// The SRT output and the plugin connections, if they are on: a
    /// re-check that gives a session without keys some opens its output
    /// and its feed (SWIRL-143).
    srt: Option<Arc<SrtOutput>>,
    hub: Option<Arc<PluginHub>>,
    /// MPEG-TS for OBS, with the registration of the output keys (dropped
    /// with the session, which closes the callers). Only while the
    /// session has output keys.
    obs: Option<(SessionOutput, Registration)>,
    /// New OBS callers through `obs`'s registration.
    obs_callers: Option<mpsc::Receiver<Incoming>>,
    /// The output keys registered with the plugin connections (dropped
    /// with the session, which makes the feed offline), with the audio
    /// stamps (SWIRL-183). Only while the session has valid output keys.
    plugin: Option<PhonePluginFeed>,
    /// The feed's outage state (SWIRL-40).
    outage: crate::outage::FeedOutage,
    /// The outputs want a keyframe of feed 0: a new OBS caller or plugin
    /// subscriber within its join budget, or a repair (a plugin's
    /// `KEYFRAME_REQUEST`, the SRT output's outage and filler cases).
    /// Cleared by a request or a released feed-0 keyframe.
    obs_keyframe_wanted: bool,
    /// After a latency reset, until feed 0's next keyframe (SWIRL-426).
    jump_gate: Option<reset::JumpGate>,
    keyframe_pending: BTreeSet<u8>,
    /// Per feed: decides whether a lost frame of unknown type was video.
    continuity: BTreeMap<u8, VideoContinuity>,
    /// Feed 0's picture for the samples (SWIRL-485).
    video: crate::video_meter::VideoMeter,
    /// When a wish becomes a keyframe request (SWIRL-144).
    keyframes: KeyframePolicy,
    next_flush: Instant,
    /// Next `session stats` line; `None` when `SWL_STATS_INTERVAL_MS` is 0.
    next_stats: Option<Instant>,
    stats_mark: StatsMark,
    clock_watch: ClockWatch,
    latency: LatencyWatch,
    /// Session reports (SWIRL-139), and the running report.
    control: Option<Arc<StatsBridge>>,
    report: Option<Report>,
    /// The privacy button's posts (SWIRL-441), made with the first report;
    /// the newest `CMD_PRIVACY` change handled.
    privacy: Option<PrivacyPoster>,
    privacy_change: u32,
    /// `capture_ts` of the newest media that arrived (phone clock), for
    /// the buffered media in the report.
    newest_capture: Option<u64>,
    /// An outage episode of the auto-grow (SWIRL-444): the newest capture
    /// before the silence; gaps from up to it are the outage backlog.
    backlog_edge: Option<u64>,
    /// Phone-clock sync was logged as established.
    sync_logged: bool,
    /// Clock-sync window restarts already logged.
    sync_resets: u64,
    /// Start of the current window of gap-tracker resets and their count
    /// in it (SWIRL-453).
    gap_resets: (Instant, u32),
    /// The receiver's gap-tracker resets already counted.
    gap_resets_seen: u64,
    /// `too_early_packets` at the last too-early warning and when it was
    /// logged (SWIRL-454).
    too_early_logged: (u64, Option<Instant>),
    fatal: bool,
    /// An authentic `CMD_SESSION_END` came in: the session drains (no
    /// new media, what is held goes out) and ends [`EndReason::Stopped`].
    stopped: bool,
    /// The drain's hard deadline (set by the first `check_end` after
    /// `stopped`).
    drain_until: Option<Instant>,
    /// Past `idle_timeout`, kept live for OBS callers (SWIRL-287).
    idle_hold: bool,
    counters: Counters,
    reject_log: LogLimiter,
    /// Packets over the link cap (`receive::MAX_LINKS`).
    link_cap_log: LogLimiter,
    out_buf: Vec<u8>,
}

/// The next OBS caller (or an older session's output handed over), or
/// never without an SRT registration.
async fn next_caller(rx: &mut Option<mpsc::Receiver<Incoming>>) -> Option<Incoming> {
    match rx {
        Some(rx) => rx.recv().await,
        None => std::future::pending().await,
    }
}

/// Resolves when notified (a plugin subscriber joins the live feed, a
/// newer session takes an SRT output key), or never.
async fn notified(n: &Option<Arc<tokio::sync::Notify>>) {
    match n {
        Some(n) => n.notified().await,
        None => std::future::pending().await,
    }
}
