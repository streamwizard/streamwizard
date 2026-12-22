//! One task per plugin session (architecture §5.3).
//!
//! The task owns the connection's keys (`Role::PluginServer`), the
//! `SUBSCRIBE_SET` assembler, the applied subscriptions with a start gate
//! per slot, and one reliability [`Sender`] (plugin latency profile; the
//! budget is the connection's own `latency_ms` from its credentials, else
//! `SWL_PLUGIN_LATENCY_MS`, 300 ms by default; RTT probes only while media
//! flows).
//!
//! - **Heartbeat.** Every `PROBE` request is answered with a `PROBE` reply
//!   and a `FEED_STATE`. An idle connection sends nothing else.
//! - **`FEED_STATE`** also goes out when a set is applied, when a stale
//!   part arrives (so the plugin learns what is applied), and when the
//!   state of a subscribed slot changes (session start, first frame, end).
//! - **`KEYFRAME_REQUEST`** asks the phone session behind each listed slot
//!   that is subscribed and live for a keyframe, through the path a new
//!   subscriber uses (the session sends `FEEDBACK`, at most once per
//!   second), unless a plugin request for that feed is still pending
//!   (`kf_pending`: until its keyframe has had time to reach the plugin).
//!   Other slots are ignored.
//! - **Media.** Frames from the sessions' [`PluginFeed`](super::PluginFeed)s
//!   become `DATA` with `feed_id` = slot and `capture_ts` = the frame's
//!   scheduled release on the ingest clock (µs since the connection task
//!   started): one clock for all feeds of the connection, and the relative
//!   timing within a feed is the phone's. A frame in decode order with a
//!   `pts_offset` (an SRT sender's B-frames, SWIRL-174) keeps it only if
//!   the applied set has [`CAP_PTS_OFFSET`]. An older plugin gets the
//!   decode-time stamp alone: every frame arrives and decodes, but it
//!   shows each picture on its own frame's decode time, so B-frame streams
//!   stutter there (pictures late or stamped backwards). PTS stamps would
//!   not cure it: its jitter buffer releases in `frame_seq` order, holding
//!   each B-frame behind the later-shown frame decoded before it (about
//!   2 of 3 pictures late by up to 87 ms with 3 B-frames, never 10 late in
//!   a row to re-anchor). ACK and NACK from the plugin go to the `Sender`.
//! - **`CLOCK_MAP`** (SWIRL-101, [`clock_map`](super::clock_map)): per
//!   slot the way from the re-stamped `capture_ts` back to the phone's
//!   original and to the phone clock, before the first media of a slot and
//!   its feed, on every change of 1 ms or more, about once per second
//!   while media flows and with every heartbeat reply (slots with a
//!   mapping only), so a lost one repairs itself without ACKs.
//! - **Peer.** The first authentic packet's address; a newer authentic
//!   packet (higher `tx_counter`) from another address moves it there only
//!   after a path check (SWIRL-509, [`PathCheck`]): a `PROBE` request with
//!   id `0x8000_0000 | n` goes to the candidate, and the peer moves on its
//!   reply from there.
//! - **Idle.** After `plugin_idle_timeout` (30 s) without authentic packets
//!   the connection is forgotten: subscriptions, applied version and peer
//!   are cleared. The keys, the transmit counter and the replay window stay
//!   (the secret is one-shot per plugin run, so the plugin's counter keeps
//!   rising across a reconnect; deriving again would reset the window and
//!   accept replays of old packets). The next authentic packet brings it
//!   back; the plugin then sees version 0 (or an older one) in
//!   `FEED_STATE` and resends its set.
//!
//! **Looked-up connections** (SWIRL-222; from a rest-api lookup, not the
//! dev file) can end; the task then returns its id and a [`ConnEndReason`]
//! and the dispatcher spends the id:
//!
//! - **Re-check** every `plugin_recheck_interval` (30 s) while served and
//!   not idle; every `plugin_idle_recheck_interval` (300 s) while idle, so
//!   a revoked idle connection does not hold its slot until `expires_at`
//!   (SWIRL-459). An idle re-check that finds the session does not serve
//!   the connection again (see *return from idle*). One struct is
//!   applied in one place ([`RecheckInfo`], as for phone sessions): a
//!   moved `expires_at`, and changed account keys
//!   ([`PluginHub::set_conn_keys`]: a slot whose key left is an unknown key
//!   and its media stops at once, a slot whose key came in is offline or
//!   live; `FEED_STATE` goes out before any media of the change, and the
//!   changed slots start over at a keyframe with new clock maps; frame
//!   numbers go on, SWIRL-465). The connection's `latency_ms`, user and instance are not
//!   applied (a different value is a debug line). A 404 ends it
//!   (revoked). A re-check that gets no answer (unreachable, timeout, 5xx,
//!   429, bad body) changes nothing: fail open until `expires_at`.
//!   A feed that drops one of the account's keys (its own re-check saw a
//!   rotation first) starts the periodic re-check of a served connection
//!   now, so both sides move to the new key together; an unchanged answer
//!   triggers nothing (SWIRL-474).
//! - **Expiry:** at `expires_at` one last re-check, also when idle (the
//!   SWIRL-140 rules of [`live`](crate::live)): only a later `expires_at`
//!   keeps the connection; a 404, the same expiry or no answer within the
//!   lookup timeout + 0.5 s end it. A re-check already in flight before
//!   the expiry is asked again once. The connection keeps serving while
//!   that check runs.
//! - **Return from idle:** the first authentic packet after an idle reset
//!   starts a re-check, and the connection serves nothing (no `PROBE`
//!   reply, `FEED_STATE`, `SUBSCRIBE_SET` or media; counted in
//!   `unserved`) until a re-check started after the reset answers with
//!   the session. A 404 ends it. A failed one keeps the connection and its
//!   keys but leaves it unserved; an authentic packet `negative_ttl` later
//!   tries again (a session cannot resume while rest-api is down, as for
//!   phones).
//! - **Unused:** a connection without any authentic packet for
//!   `plugin_idle_timeout` after its start ends (SWIRL-459): junk
//!   datagrams for a fresh session id cannot hold a slot.
//! - **Superseded:** the dispatcher ends a connection when a newer session
//!   of its instance is looked up (it drops the queue; counted as
//!   revoked).
//!
//! Dev connections have none of this: no re-check, no expiry, no
//! revocation. They end only after `plugin_dev_idle_end` (1 h) without
//! authentic packets (since the last one, or since the start;
//! [`ConnEndReason::DevIdle`], SWIRL-503); the dev source spent the id at
//! pick-up, so it does not come back.

use std::collections::{BTreeMap, HashSet};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use protocol::plugin::MAX_CONTROL_PAYLOAD;
use protocol::{
    Assembled, Body, CAP_PTS_OFFSET, CMD_CLOCK_MAP, CMD_FEED_STATE, CMD_KEYFRAME_REQUEST,
    CMD_SUBSCRIBE_SET, ClockMapEntry, Control, FeedState, FrameInfo, HEARTBEAT_PROBE_BIT,
    KeyframeRequest, MAX_DATAGRAM, OpenError, Opener, OutputKey, Packet, Probe, ReliabilityConfig,
    Sealer, Sender, SubscribeAssembler, SubscribePart, Subscription, fragment,
};
use time::OffsetDateTime;
use tokio::net::UdpSocket;
use tokio::sync::{Notify, mpsc};
use tracing::{Instrument, debug, error, info, warn};

use super::clock_map::{self, ClockMaps, Mapping};
use super::gate::SlotGate;
use super::{
    ConnSetup, ConnSnapshot, ConnStats, FeedKeys, MediaMsg, PluginHub, feed_keys, resolve,
    valid_keys,
};
use crate::config::ServerConfig;
use crate::live::{
    Datagram, EXPIRY_RECHECK_SLACK, ExpiryChange, RecheckInfo, expiry_change, expiry_instant,
};
use crate::path_check::{PathCheck, Reply};
use crate::ratelimit::InvalidLimiter;
use crate::server::{LogLimiter, ServerStats, add, inc, lock};
use crate::session::{
    FeedRef, LOOKUP_TIMEOUT, LookupError, PluginSession, SessionClient, SessionId,
};

mod event_loop;
mod media_out;
mod receive;

/// Datagrams or media messages handled before the timers run again.
const BATCH: usize = 64;
/// Added to a released keyframe's way to the plugin (budget + RTT) before
/// a new plugin request for that feed counts as a loss again.
const KEYFRAME_HOLD_SLACK: Duration = Duration::from_millis(50);

pub(crate) struct ConnParams {
    pub setup: ConnSetup,
    pub hub: Arc<PluginHub>,
    pub socket: Arc<UdpSocket>,
    pub limiter: Arc<Mutex<InvalidLimiter>>,
    pub config: Arc<ServerConfig>,
    pub stats: Arc<ServerStats>,
    /// Set for a connection from a rest-api lookup (it is re-checked and
    /// can end); `None` for a dev connection.
    pub looked_up: Option<LookedUp>,
}

/// What a looked-up connection knows of its session besides its keys.
#[derive(Debug)]
pub(crate) struct LookedUp {
    pub client: Arc<SessionClient>,
    pub expires_at: OffsetDateTime,
    pub user_id: String,
    pub instance_id: String,
    /// The account's feeds (SWIRL-228; `OutputKey`'s `Debug` shows no key).
    pub feeds: FeedKeys,
}

/// Why a connection task returned.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ConnEndReason {
    /// At `expires_at`, after its final re-check.
    Expired,
    /// A re-check answered 404 (revoked, ended, account without access),
    /// or a newer session of its instance replaced it (the dispatcher
    /// dropped the queue, SWIRL-459).
    Revoked,
    /// No authentic packet within `plugin_idle_timeout` of its start
    /// (SWIRL-459).
    Unused,
    /// A dev connection without authentic packets for
    /// `plugin_dev_idle_end` (SWIRL-503).
    DevIdle,
    /// The dispatcher dropped the queue.
    Shutdown,
    /// The task failed: a join error, or sealing failed for good.
    Failed,
}

impl ConnEndReason {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Expired => "expired",
            Self::Revoked => "revoked",
            Self::Unused => "unused",
            Self::DevIdle => "dev_idle",
            Self::Shutdown => "shutdown",
            Self::Failed => "failed",
        }
    }
}

/// A connection task's result.
#[derive(Debug)]
pub(crate) struct ConnEnd {
    pub id: SessionId,
    pub reason: ConnEndReason,
}

type RecheckResult = Result<Option<RecheckInfo>, LookupError>;

/// The re-check state of a looked-up connection (module docs).
struct Recheck {
    client: Arc<SessionClient>,
    tx: mpsc::Sender<RecheckResult>,
    user_id: String,
    instance_id: String,
    expires_at: OffsetDateTime,
    expires: Instant,
    /// The next periodic re-check (slow while idle).
    next: Instant,
    in_flight: bool,
    /// When the last re-check started.
    started: Instant,
    /// `expires_at` arrived: the final re-check must answer before this.
    expiry_until: Option<Instant>,
    /// The connection went idle at this instant and is not served until
    /// a re-check started after it answers with the session.
    unserved_since: Option<Instant>,
    /// The last return re-check failed: the next one waits until then.
    retry_at: Option<Instant>,
    /// Set by the hub when a feed lost a key of this account: the next
    /// periodic re-check starts now (SWIRL-474).
    early: Arc<AtomicBool>,
}

impl Recheck {
    /// Starts a re-check in a task of its own; the answer comes back over
    /// `tx` (one in flight, so the send never waits).
    fn start(&mut self, id: SessionId, latency_ms: u64, stats: &ServerStats) {
        self.in_flight = true;
        self.started = Instant::now();
        inc(&stats.plugin_rechecks);
        let client = self.client.clone();
        let tx = self.tx.clone();
        let (user_id, instance_id) = (self.user_id.clone(), self.instance_id.clone());
        tokio::spawn(
            async move {
                // Only what the re-check applies is kept; the secret is
                // dropped here.
                let r = client.lookup_plugin(id).await.map(|s| {
                    s.map(|s| {
                        let PluginSession {
                            expires_at,
                            expires_at_clamped,
                            output_keys,
                            feeds,
                            user_id: u,
                            instance_id: i,
                            latency_ms: ms,
                            ..
                        } = s;
                        if u != user_id || i != instance_id || u64::from(ms) != latency_ms {
                            debug!(
                                plugin = %id,
                                user_id = %u,
                                instance_id = %i,
                                latency_ms = ms,
                                "plugin re-check: user, instance or latency_ms differs from the \
                                 connection's; not applied (fixed for the connection)"
                            );
                        }
                        RecheckInfo {
                            expires_at,
                            expires_at_clamped,
                            output_keys,
                            feeds,
                            outage: Default::default(),
                        }
                    })
                });
                let _ = tx.send(r).await;
            }
            // The connection's span: its lines name the user.
            .in_current_span(),
        );
    }
}

/// Sealing and sending; a field of its own so it can be used while the
/// `Sender` lends out a retransmit.
struct Tx {
    id: SessionId,
    sealer: Sealer,
    socket: Arc<UdpSocket>,
    stats: Arc<ConnStats>,
    out_buf: Vec<u8>,
    peer: Option<SocketAddr>,
    fatal: bool,
}

impl Tx {
    async fn send(&mut self, body: Body<'_>) -> bool {
        let Some(addr) = self.peer else {
            return false;
        };
        self.send_to(addr, body).await
    }

    /// Sends to `addr`, which may not be the peer yet (a path check).
    async fn send_to(&mut self, addr: SocketAddr, body: Body<'_>) -> bool {
        let packet = Packet {
            link_id: 0,
            session_id: self.id.get(),
            tx_counter: 0,
            body,
        };
        let sealed = match self.sealer.seal(&packet, &mut self.out_buf) {
            Ok(s) => s,
            Err(e) => {
                error!(plugin = %self.id, error = %e, "seal failed; plugin connection stops sending");
                self.fatal = true;
                return false;
            }
        };
        match self.socket.send_to(&self.out_buf[..sealed.len], addr).await {
            Ok(_) => {
                inc(&self.stats.datagrams_out);
                add(&self.stats.bytes_out, sealed.len as u64);
                true
            }
            Err(e) => {
                inc(&self.stats.send_failed);
                debug!(plugin = %self.id, addr = %addr, error = %e, "send failed");
                false
            }
        }
    }
}

struct Conn {
    id: SessionId,
    tx: Tx,
    opener: Opener,
    sender: Sender,
    hub: Arc<PluginHub>,
    limiter: Arc<Mutex<InvalidLimiter>>,
    config: Arc<ServerConfig>,
    /// This connection's latency budget.
    latency_us: u64,
    stats: Arc<ConnStats>,
    /// Server-wide counters (re-checks).
    server_stats: Arc<ServerStats>,
    /// A looked-up connection's re-check state; `None` for dev ones.
    recheck: Option<Recheck>,
    /// The account's keys (the registry has the same set): media goes only
    /// to slots of these keys, also frames queued before a change.
    allowed: HashSet<OutputKey>,
    /// The account's feeds (SWIRL-228): a slot asked for by one of these
    /// ids takes its output key. Empty for dev connections.
    feeds: FeedKeys,
    /// The applied set as the plugin sent it (feed ids unresolved), so a
    /// re-check can resolve it again.
    asked: Vec<Subscription>,
    overflow: Arc<AtomicBool>,
    epoch: Instant,
    /// The plugin's build: `FEED_STATE` states it may get (SWIRL-327).
    client_build: protocol::ClientVersion,
    assembler: SubscribeAssembler,
    /// The applied set's caps (SWIRL-174): with [`CAP_PTS_OFFSET`] frames
    /// keep their `pts_offset`.
    caps: u8,
    /// The applied set, resolved: slot → output key.
    subs: BTreeMap<u8, OutputKey>,
    gates: BTreeMap<u8, SlotGate>,
    /// Next `frame_seq` per slot (frames actually sent, so no gaps). Never
    /// reset while the connection lives, not even for a new key on the
    /// slot: the plugin's jitter buffer keeps its cursor per slot and drops
    /// lower numbers as stale, so a restart at 0 froze the slot until the
    /// count caught up (SWIRL-465). A new feed starts at a keyframe anyway.
    frame_seq: BTreeMap<u8, u32>,
    /// The `CLOCK_MAP` entry last sent per slot.
    clocks: ClockMaps,
    next_seq: u32,
    newest_counter: Option<u64>,
    /// The check before the peer moves (SWIRL-509).
    path: PathCheck,
    last_auth: Option<Instant>,
    last_state: Option<FeedState>,
    next_stats: Option<Instant>,
    stats_mark: ConnSnapshot,
    reject_log: LogLimiter,
}

/// Runs the connection until the dispatcher drops its queue (shutdown) or,
/// for a looked-up one, its session ends (module docs).
pub(crate) async fn run(params: ConnParams, mut rx: mpsc::Receiver<Datagram>) -> ConnEnd {
    let ConnParams {
        setup,
        hub,
        socket,
        limiter,
        config,
        stats: server_stats,
        looked_up,
    } = params;
    let ConnSetup {
        session,
        mut media,
        state_changed,
        overflow,
        stats,
        recheck: early,
    } = setup;
    let id = session.id;
    let now = Instant::now();
    // The connection's own budget (range-checked when the dev sessions
    // file was loaded), else SWL_PLUGIN_LATENCY_MS; the rest validated in
    // ServerConfig::validate.
    let latency_us = session
        .latency_ms
        .map_or(config.plugin_reliability.latency_us, |ms| {
            u64::from(ms) * 1000
        });
    let reliability = ReliabilityConfig {
        latency_us,
        ..config.plugin_reliability
    };
    let sender = Sender::new(reliability).expect("plugin reliability config is validated");
    stats.latency_ms.store(latency_us / 1000, Ordering::Relaxed);
    let (recheck_tx, mut recheck_rx) = mpsc::channel(1);
    let feeds = looked_up
        .as_ref()
        .map(|l| l.feeds.clone())
        .unwrap_or_default();
    let recheck = looked_up.map(|l| Recheck {
        client: l.client,
        tx: recheck_tx,
        expires: expiry_instant(l.expires_at, now),
        expires_at: l.expires_at,
        user_id: l.user_id,
        instance_id: l.instance_id,
        next: now + config.plugin_recheck_interval,
        in_flight: false,
        started: now,
        expiry_until: None,
        unserved_since: None,
        retry_at: None,
        early,
    });
    match &recheck {
        Some(r) => info!(
            plugin = %id,
            instance_id = %r.instance_id,
            user_id = %r.user_id,
            expires_at = %r.expires_at,
            latency_ms = latency_us / 1000,
            output_keys = session.output_keys.len(),
            client_build = %format_args!(
                "{}.{}.{}",
                session.client_build.major,
                session.client_build.minor,
                session.client_build.patch
            ),
            "plugin connection ready (looked up)"
        ),
        None => info!(
            plugin = %id,
            latency_ms = latency_us / 1000,
            latency_source = if session.latency_ms.is_some() { "credentials" } else { "env_fallback" },
            "plugin connection ready"
        ),
    }
    let mut conn = Conn {
        allowed: session.output_keys.iter().cloned().collect(),
        feeds,
        asked: Vec::new(),
        server_stats,
        recheck,
        id,
        tx: Tx {
            id,
            sealer: session.keys.sealer,
            socket,
            stats: stats.clone(),
            out_buf: vec![0u8; MAX_DATAGRAM],
            peer: None,
            fatal: false,
        },
        opener: session.keys.opener,
        sender,
        hub,
        limiter,
        latency_us,
        stats,
        overflow,
        epoch: now,
        client_build: session.client_build,
        assembler: SubscribeAssembler::new(),
        caps: 0,
        subs: BTreeMap::new(),
        gates: BTreeMap::new(),
        frame_seq: BTreeMap::new(),
        clocks: ClockMaps::default(),
        next_seq: 0,
        newest_counter: None,
        // Above the server prober's ids (which count from 0); the plugin
        // echoes any request id.
        path: PathCheck::new(HEARTBEAT_PROBE_BIT, !HEARTBEAT_PROBE_BIT),
        last_auth: None,
        last_state: None,
        next_stats: (!config.stats_interval.is_zero()).then(|| now + config.stats_interval),
        stats_mark: ConnSnapshot::default(),
        reject_log: LogLimiter::new(5),
        config,
    };
    let reason = conn
        .run(&mut rx, &mut media, &state_changed, &mut recheck_rx)
        .await;
    let s = conn.stats.snapshot();
    info!(
        plugin = %id,
        reason = reason.as_str(),
        datagrams_in = s.datagrams_in,
        datagrams_out = s.datagrams_out,
        frames_out = s.frames_out,
        retransmits = s.retransmits,
        media_dropped = s.media_dropped,
        "plugin connection stopped"
    );
    // The keys go with `conn`.
    ConnEnd { id, reason }
}
