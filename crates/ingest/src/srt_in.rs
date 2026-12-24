//! SRT input (SWIRL-87, architecture §5.1–§5.4): existing SRT senders (IRL
//! Pro, Moblin, Larix, BELABOX through `srtla_rec`, OBS) stream to the Rust
//! ingest under the same URLs as to the old ingest server (ingest-media).
//!
//! Where nothing else is said, the behaviour is ingest-media's:
//!
//! - **Listeners.** `SWL_SRT_INPUT` (protocol `srt`, ingest-media's public
//!   `INGEST_SRT_PORT` 8888) and `SWL_SRTLA_INPUT` (protocol `srtla`,
//!   ingest-media's `INGEST_SRTLA_SRT_PORT` 8889, fed by BELABOX
//!   `srtla_rec` over local UDP). Both off by default. The listener decides
//!   the protocol reported to rest-api, nothing else differs. With
//!   `SWL_SRTLA_LISTEN` a third listener on 127.0.0.1 (ephemeral port,
//!   protocol `srtla`) sits behind the built-in SRTLA front
//!   ([`srtla_front`](crate::srtla_front), SWIRL-469): its callers are the
//!   front's per-group sockets, and the front names the real sender. Live
//!   mode, payload 1316, too-late drop on, latency
//!   `SWL_SRT_INGRESS_LATENCY_MS` (4000, ingest-media's
//!   `INGEST_SRT_INGRESS_LATENCY_MS`; sets receive and peer latency, the
//!   larger of both sides wins), `SRTO_LOSSMAXTTL` per listener
//!   (`SWL_SRT_LOSSMAXTTL`, default 0 as ingest-media;
//!   `SWL_SRTLA_LOSSMAXTTL`, default 40 behind `srtla_rec` as the srtla
//!   README asks, SWIRL-154/193, which ingest-media never set).
//! - **Stream key.** The `streamid` is the key, or the `r=` value of
//!   `#!::r=<key>,...` ([`parse_stream_key`], ingest-media's
//!   `parse_stream_key`).
//! - **Authorization.** After the handshake, rest-api's
//!   `POST /api/ingest-nodes/sessions` with `{protocol, stream_key,
//!   remote_ip}` and the node API key (SWIRL-413; its 403 and 429 are a
//!   wrong key and charge the refused-key budget);
//!   any error (refused, unreachable, timeout, 5xx) closes the sender, as
//!   ingest-media does: a control-plane outage fails closed for new
//!   senders. While rest-api does not answer, a sender whose stream key it
//!   approved a short time ago gets in on that approval, and its session is
//!   opened once rest-api answers (SW-829, `srt_in/approvals.rs`,
//!   `srt_in/late_open.rs`). `remote_ip` is the peer address of the SRT connection: behind
//!   `srtla_rec` that is `srtla_rec`'s address, as for ingest-media; behind
//!   the built-in front the group's REG1 creator address (design §5.3),
//!   which the refused-key budget counts too. The answer's
//!   `srt_passphrase` must be the one the handshake set (below), else the
//!   sender is closed before it publishes and its ingest session ended
//!   (`srt_in_rejected_passphrase`).
//! - **Passphrase** (SWIRL-502, `srt_in/passphrase.rs`): a stream key may
//!   have an SRT passphrase. The handshake filter sets the key's cached
//!   passphrase on the new socket (`SRTO_PASSPHRASE`); libsrt's enforced
//!   encryption then refuses a caller with a wrong one, with none, or
//!   with one where the key has none. The filter never waits on rest-api:
//!   for a key not cached the handshake is provisional (no passphrase set;
//!   the authorize above enforces it before anything is published) and the
//!   key is looked up in the background
//!   (`POST /api/ingest-nodes/srt-passphrase`), so an encoder with a
//!   passphrase is refused once and gets in on its retry; an entry over 60 s old is
//!   still used and refreshed. Lookups are one per key, at most
//!   `max_pending` at once; the cache holds SHA-256 of the key, at most
//!   4096 keys (the oldest goes). A 403 or 429 charges the sender's address
//!   in the refused-key budget (as a refused authorize); these and other
//!   errors cache nothing. The authorize and every re-check's 200 update the cache.
//! - **Re-check** (SWIRL-457, [`SrtInputSettings::recheck_interval`], 60 s):
//!   a running session looks itself up again
//!   (`GET /api/ingest-nodes/sessions/:id`), off the relay thread. A 404
//!   (session ended, stream key deactivated or rotated, plan gone) ends it
//!   as `revoked` (the normal end below); a 200 takes over its
//!   `output_keys` as a phone session's re-check does, unless its
//!   `srt_passphrase` differs from the session's (turned on, off or
//!   changed, SWIRL-502): that ends it as `revoked` too (a removed key's
//!   OBS callers are closed, plugin slots move). Any other answer (429,
//!   5xx, timeout, network) keeps the session (fail open, counted in
//!   `srt_in_recheck_failures`) until the next interval. Limit: a session
//!   that started without output keys gets no SRT output or plugin feed
//!   from a later re-check; its sender's next connection does. A plugin
//!   connection whose re-check drops one of the session's keys (a
//!   rotation it saw first) starts the session's re-check now, so the
//!   plugin slot does not wait up to an interval for the feed to follow
//!   (SWIRL-474).
//! - **Relay** (SWIRL-186, `SWL_SRT_RELAY`, [`RelayMode`]). One thread per
//!   sender reads its messages (1316 bytes, 7 TS packets); OBS pulls
//!   `srt://<node>:9000?streamid=<output key>` under the authorized
//!   `output_keys` as before. The output's route stacks, per-caller queues
//!   and slow-caller handling are the ones of our own sessions.
//!   - `remux` (default): the session's release thread (next) demuxes the
//!     TS, releases the frames on the release scheduler's times and muxes
//!     them again ([`SessionOutput::new`], [`TsMuxer`](crate::ts::TsMuxer)
//!     on the release clock): one set of frames with release times feeds
//!     the plugin feed and the SRT output. So relayed streams get the
//!     protection of phone sessions' output: audio on a sample-continuous
//!     timeline with silent frames in holes, skip frames through video
//!     outages, the same start for every caller, continuous PCR and
//!     continuity counters, the output handed over to a sender that
//!     reconnects (newest wins). Measured (AV sync audit 2026-11-24, IRL
//!     Pro on an S21, uplink squeezed to 400 kbit/s): with the sender's
//!     bytes relayed, OBS's Media Source was 208 ms off after a 30 s
//!     squeeze and broken for good after 5 min, while the plugin feed of
//!     the same stream recovered each time. Streams it cannot carry fall
//!     back to passthrough for the rest of the session, with one warning
//!     line ([`crate::srt_feed`]).
//!   - `passthrough`: each message unchanged
//!     ([`SessionOutput::passthrough`]) from this thread, before the
//!     release thread reads it (SWIRL-87, the behaviour before).
//! - **Release thread and plugin feed** (SWIRL-165, `SWL_SRT_PLUGIN_FEED`,
//!   default on, with the plugin listener on): the session also registers
//!   its output keys with the [`PluginHub`] (keyframe-request timeout from
//!   its SRT latency) and its TS is demuxed ([`ts_demux`](crate::ts_demux))
//!   into protocol frames for subscribed StreamWizard OBS plugins, under the
//!   payload rules of §4.4 (SRT in, our protocol out). The relay only
//!   copies each message into a bounded channel; a release thread per
//!   session demuxes and hands every frame to the plugin path and the
//!   remuxed SRT output at its release time (start window, bounded slew,
//!   steps over queues and timestamp jumps, gaps in order), so the
//!   sender's TS interleaving reaches neither. It runs when the session
//!   has a plugin feed or a remuxed output. Details (scheduler, capture
//!   times from libsrt's `srctime`, loss, keyframe requests, B-frames →
//!   SWIRL-174, the fallbacks): [`srt_feed`](crate::srt_feed). When the
//!   session ends the queue is released on schedule (at most the SRT
//!   latency + 3 s, at once on shutdown), then the feed goes offline; a
//!   remuxed output with callers stays (filling) until then, so a sender
//!   that reconnects in time takes it and its callers over. A reconnect
//!   of the sender registers again and, newest wins, its feed takes the
//!   keys (as for the SRT output).
//! - **Reporting.** The authorize opens the session; then one stats sample
//!   per second ([`stats_bridge::srt_stats`](crate::stats_bridge), the
//!   `srt_bstats` fields ingest-media sends, plus its A/V skew sample of
//!   the incoming TS from `av_sync`, SWIRL-90), to ws-server at once and to
//!   rest-api in 30 s batches per node, and the end with the average
//!   bitrate to `POST /api/ingest-nodes/sessions/:id/end`, through the
//!   [`StatsBridge`], which never blocks the relay.
//! - **End.** The sender closes, or libsrt's peer idle timeout (5 s)
//!   breaks a silent connection: first what libsrt still holds of the
//!   sender's last SRT latency is read, each message at its play time
//!   (until its receive buffer is empty, at most the latency + 0.5 s;
//!   SWIRL-335: stopping at the break lost the stream's last latency, and
//!   libsrt 1.5.3's blocking receive one more message, so the relay waits
//!   in libsrt's epoll, [`SrtReceiver`]). Limit: the tail ends at its
//!   first hole. At the peer's shutdown libsrt 1.5.3 stops its TSBPD
//!   thread, so a hole is never skipped, a broken connection hands out
//!   only in-order packets and `SRTO_RCVDATA` counts up to the hole: on a
//!   lossy link (cellular, SRTLA) a packet still awaiting its
//!   retransmission at the close ends the tail there. Then the session's
//!   routes go (only its own, SWIRL-129), its OBS callers are closed and
//!   the end is reported. Shutdown ends every session at once.
//!
//! Where it differs, on purpose:
//!
//! - *Remux* (SWIRL-186, above): ingest-media relays the bytes.
//! - *Join at a keyframe* (passthrough: `SWL_SRT_KEYFRAME_GATE`, default
//!   on; the remuxed output always does): a new OBS caller starts at a
//!   random access point on the video PID with the PAT and PMT in front
//!   ([`ts_gate`](crate::ts_gate)), instead of wherever the stream is,
//!   which leaves OBS 0 to one keyframe interval behind for good (delay
//!   map 5d). Without a usable indicator within the bound it gets plain
//!   passthrough (logged once per session).
//! - *Video outage* (SWIRL-164, `SWL_SRT_VIDEO_OUTAGE`, as for phone
//!   sessions): the remuxed output fills with skip frames (`fill`); in
//!   passthrough, and in `close` mode, when the sender's video stops while
//!   audio goes on for more than `SWL_SRT_VIDEO_OUTAGE_MS`, the session's
//!   OBS callers are closed, and callers that come during the outage wait
//!   until video is back (then the join above). SWIRL-163: ffmpeg as SRT
//!   sender with a 3 s video hole left OBS distorted for the rest of the
//!   run, and only a new SRT connection cures that. ingest-media relays
//!   the audio-only TS. See [`srt_out`](crate::srt_out), "Video outage".
//! - *Abrupt reconnects keep OBS routed:* a sender that comes back before
//!   its old connection timed out takes the output keys (newest wins), the
//!   old session's OBS callers are closed so OBS reconnects to the new one,
//!   and the old session's end removes only its own routes.
//! - *Rejections in the handshake* where no lookup is needed: no stream key
//!   (code 1400), over the session cap or the cap of authorizations in
//!   flight, or a source with too many refused keys (1402).
//! - *Limits:* [`SrtInputSettings::max_sessions`],
//!   [`SrtInputSettings::max_pending`] and, per account,
//!   [`SrtInputSettings::max_sessions_per_account`] (SWIRL-456: one stream key
//!   cannot hold every slot); per source,
//!   [`SrtInputSettings::max_pending_per_source`] (SWIRL-508,
//!   `srt_in/pending_source.rs`: one address cannot hold every
//!   authorization slot while rest-api is slow).
//! - Sends to OBS use the full `srt_sendmsg2`.
//!
//! Secrets: the stream key goes from the socket's `streamid` (zeroized
//! after use) into a `SecretString` for the authorize and the passphrase
//! lookup only; the passphrase cache and the approvals key on its SHA-256. Passphrases live
//! in `SecretString`s (libsrt copies the bytes for the socket). Logs and
//! errors never carry a key or a passphrase, not even a prefix: a session
//! is named by its number and the sender's address.
//!
//! Nothing here touches the sessions of our own protocol: the SRT input
//! runs on its own threads and only shares the SRT output's route table.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use secrecy::SecretString;
use srt::{
    AcceptFilter, ConnectRequest, ErrorKind, Options, RejectCode, SrtListener, SrtReceiver,
    SrtSocket,
};
use tokio::runtime::Handle;
use tracing::{debug, info, warn};
use zeroize::Zeroizing;

use crate::control::{AuthorizeRequest, ControlError, Credential, Protocol};
use crate::error_chain;
use crate::frame_grid::{HandoverConfig, HandoverGrid};
use crate::plugin::PluginHub;
use crate::ratelimit::{InvalidLimiter, RateLimit};
use crate::server::{LogLimiter, Running, ServerStats, add, inc, lock};
use crate::srt_feed::{FeedParts, RelayOutput, SrtClock, SrtFeed, take_notification};
use crate::srt_out::{
    GateConfig, MESSAGE_LEN, RouteOwner, SessionOutput, SrtOutput, VideoOutageConfig,
    parse_stream_key,
};
use crate::srtla_front::{FrontGroup, SrtlaFront};
use crate::stats_bridge::{StatsBridge, average_kbps, srt_stats};
use crate::ts::TimestampMode;
mod approvals;
mod av_sync;
mod conn;
mod input;
mod late_open;
mod passphrase;
mod pending_source;
mod recheck;

use conn::{accept_loop, handshake_filter};

/// ingest-media's `INGEST_SRT_INGRESS_LATENCY_MS` default.
pub const DEFAULT_INGRESS_LATENCY_MS: u64 = 4000;
/// `SRTO_LOSSMAXTTL` of the SRTLA listener (SWIRL-154, SWIRL-193): the
/// reorder tolerance the srtla README asks for behind `srtla_rec`.
pub const DEFAULT_SRTLA_LOSS_MAX_TTL: u32 = 40;
const ACCEPT_POLL: Duration = Duration::from_millis(200);
/// How long a relay waits in one receive before it looks at new OBS
/// callers, moved keys, the stats timer and shutdown.
const RECV_POLL: Duration = Duration::from_millis(100);
/// After the sender is gone, its last messages are read for at most the
/// SRT latency + this (libsrt's play time may drift a little past it).
const TAIL_SLACK: Duration = Duration::from_millis(500);
/// ...polling this often: a broken connection never waits for its next
/// message.
const TAIL_POLL: Duration = Duration::from_millis(5);
/// libsrt's listen backlog.
const BACKLOG: u16 = 64;

/// Settings of the SRT input listeners (architecture §5.3 table,
/// [`config`](crate::config)).
#[derive(Debug, Clone, PartialEq)]
pub struct SrtInputSettings {
    /// `SWL_SRT_INGRESS_LATENCY_MS`: SRT receive and peer latency, 4000 ms
    /// by default like ingest-media. The delay map
    /// (research note `srt-delay-map` §6.2) recommends revisiting it:
    /// the end-to-end delay follows it one to one.
    pub latency: Duration,
    /// `SWL_SRT_LOSSMAXTTL`: `SRTO_LOSSMAXTTL` of the plain SRT listener,
    /// 0 by default as ingest-media (a gap is reported lost at once).
    ///
    /// What the option does in libsrt 1.5.3 (`srtcore/core.cpp`
    /// `processData`, `unlose`): it is the maximum reorder tolerance; a
    /// connection starts at that maximum, holds the immediate loss report
    /// of a gap until that many more packets have arrived, lowers the
    /// tolerance by one after 50 packets in a row arrive in order and
    /// raises it again, up to the maximum, to the distance of an
    /// originally sent (not retransmitted) packet that arrives out of
    /// order; the periodic NAK report (`SRTO_NAKREPORT`, on in live mode)
    /// is not held back and still asks for gaps inside the tolerance.
    pub srt_loss_max_ttl: u32,
    /// `SWL_SRTLA_LOSSMAXTTL`: `SRTO_LOSSMAXTTL` of the listener behind
    /// `srtla_rec`, [`DEFAULT_SRTLA_LOSS_MAX_TTL`] (40) by default as the
    /// srtla README asks (SWIRL-154); `0` turns it off. A bonded sender's
    /// links reorder its packets: with 0 every overtaken packet is
    /// reported lost at once and retransmitted. 40 holds those immediate
    /// reports back (SWIRL-193 test, links of 20 and 80 ms: loss reports
    /// 949 → about 270 of 2000 packets), but with upstream libsrt the
    /// periodic NAK report still asks for most of them (retransmissions
    /// about 1370 → 1210).
    pub srtla_loss_max_ttl: u32,
    /// `SWL_SRTLA_REORDER` (SWIRL-469): the built-in SRTLA front orders
    /// original data by sequence number and its internal listener runs
    /// with `SRTO_LOSSMAXTTL` 0. Off: arrival order, and the internal
    /// listener takes [`Self::srtla_loss_max_ttl`]. Default on.
    pub srtla_reorder: bool,
    /// `SWL_UDP_RCVBUF_MIB` (the server's `udp_rcvbuf_bytes`), for the
    /// built-in SRTLA front's public socket and its internal listener
    /// (`SRTO_UDP_RCVBUF`): every bonded sender arrives on them. 0: the
    /// kernel default.
    pub udp_rcvbuf_bytes: usize,
    /// `SWL_SRT_INPUT_MAX_SESSIONS`: SRT input sessions at most, both
    /// listeners together, authorizations in flight included. Default 64.
    pub max_sessions: usize,
    /// `SWL_SRT_INPUT_MAX_PENDING`: senders waiting for their authorize at
    /// most. Default 16.
    pub max_pending: usize,
    /// `SWL_SRT_INPUT_MAX_PENDING_PER_SOURCE` (SWIRL-508): of those, from
    /// one source at most (IPv4 address, IPv6 /64: the plain SRT peer, or
    /// behind the built-in SRTLA front the group's REG1 creator; behind
    /// `srtla_rec` only `max_pending` applies). More are rejected in the
    /// handshake (1402). Default 4: users behind carrier NAT share one
    /// address.
    pub max_pending_per_source: usize,
    /// `SWL_SRT_INPUT_MAX_PER_ACCOUNT` (SWIRL-456): authorized sessions of one
    /// account at most, both listeners together; one more is closed after
    /// its authorize and its ingest session ended. Default 2: one abrupt
    /// reconnect while the old socket times out. An SRTLA sender is one
    /// session (`srtla_rec` merges its links).
    pub max_sessions_per_account: usize,
    /// `SWL_SRT_KEYFRAME_GATE` and its wait bound.
    pub gate: GateConfig,
    /// Video outage handling of the relayed TS (SWIRL-164): the server sets
    /// it to [`ServerConfig::srt_video_outage`](crate::ServerConfig) (the
    /// same `SWL_SRT_VIDEO_OUTAGE`, `SWL_SRT_VIDEO_OUTAGE_MS` as phone
    /// sessions). Default `close` after 1.5 s.
    pub video_outage: VideoOutageConfig,
    /// How the remuxed output (`SWL_SRT_RELAY=remux`) aligns a sender's new
    /// timeline or a reconnecting sender: the server sets it to
    /// [`ServerConfig::srt_handover_grid`](crate::ServerConfig)
    /// (`SWL_SRT_HANDOVER_GRID`). Default `av`.
    pub handover_grid: HandoverGrid,
    /// The same output's shift earlier at most: the server sets it to
    /// [`ServerConfig::srt_handover_early`](crate::ServerConfig)
    /// (`SWL_SRT_HANDOVER_EARLY_MS`). Default 0.
    pub handover_early: Duration,
    /// `SRTO_PEERIDLETIMEO`: a sender silent this long is gone (libsrt's
    /// default, 5 s, which ingest-media relies on). Not from the
    /// environment.
    pub peer_idle_timeout: Duration,
    /// Refused stream keys a source address may cause (plain SRT listener
    /// only: behind `srtla_rec` every sender has its address). Not from the
    /// environment. Default burst 20, 1 per second.
    pub refused_limit: RateLimit,
    /// `SWL_SRT_PLUGIN_FEED` (SWIRL-165): each session is also a plugin feed
    /// under its output keys, when the plugin listener is on. Default on.
    pub plugin_feed: bool,
    /// `SWL_SRT_PLUGIN_HOLD_MS`: the plugin feed's release margin over the
    /// largest arrival − PTS of its start window ([`crate::srt_feed`]).
    /// Default 100 ms. The remuxed SRT output uses the same release times.
    pub plugin_hold: Duration,
    /// `SWL_SRT_RELAY` (SWIRL-186): how the sender's TS reaches the SRT
    /// output. Default [`RelayMode::Remux`].
    pub relay: RelayMode,
    /// Period of the `SRT input: session stats` log line: the server sets
    /// it to `SWL_STATS_INTERVAL_MS` (zero: off). Default 10 s.
    pub stats_interval: Duration,
    /// How often a session looks itself up at rest-api again (SWIRL-457):
    /// the server sets it to phone sessions' `recheck_interval`. Default
    /// 60 s.
    pub recheck_interval: Duration,
}

/// How an SRT input session's MPEG-TS reaches the SRT output
/// (`SWL_SRT_RELAY`, SWIRL-186; see the module docs).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum RelayMode {
    /// Demuxed, released by the session's release scheduler (the plugin
    /// feed's) and muxed again by [`TsMuxer`](crate::ts::TsMuxer) on the
    /// release clock, with the protection of phone sessions' output
    /// (silence in audio holes, skip frames through video outages, one
    /// continuous timeline); streams it cannot carry fall back to
    /// passthrough, logged once.
    #[default]
    Remux,
    /// The sender's TS unchanged (SWIRL-87, the behaviour before).
    Passthrough,
}

impl RelayMode {
    pub fn as_str(self) -> &'static str {
        match self {
            RelayMode::Remux => "remux",
            RelayMode::Passthrough => "passthrough",
        }
    }

    /// `remux` or `passthrough`, any case.
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "remux" => Some(RelayMode::Remux),
            "passthrough" => Some(RelayMode::Passthrough),
            _ => None,
        }
    }
}

impl Default for SrtInputSettings {
    fn default() -> Self {
        Self {
            latency: Duration::from_millis(DEFAULT_INGRESS_LATENCY_MS),
            srt_loss_max_ttl: 0,
            srtla_loss_max_ttl: DEFAULT_SRTLA_LOSS_MAX_TTL,
            srtla_reorder: true,
            udp_rcvbuf_bytes: (crate::config::DEFAULT_UDP_RCVBUF_MIB << 20) as usize,
            max_sessions: 64,
            max_pending: 16,
            max_pending_per_source: 4,
            max_sessions_per_account: 2,
            gate: GateConfig::default(),
            video_outage: VideoOutageConfig::default(),
            handover_grid: HandoverGrid::default(),
            handover_early: Duration::ZERO,
            peer_idle_timeout: Duration::from_secs(5),
            refused_limit: RateLimit {
                burst: 20,
                per_second: 1.0,
            },
            plugin_feed: true,
            plugin_hold: Duration::from_millis(100),
            relay: RelayMode::default(),
            stats_interval: Duration::from_secs(10),
            recheck_interval: Duration::from_secs(60),
        }
    }
}

#[derive(Debug, thiserror::Error)]
#[error("failed to start the SRT input on {addr}")]
pub struct SrtInputError {
    pub addr: SocketAddr,
    #[source]
    pub source: Box<dyn std::error::Error + Send + Sync>,
}

/// One listener to start: its address and the protocol it reports.
#[derive(Debug, Clone, Copy)]
pub struct InputListener {
    pub addr: SocketAddr,
    pub protocol: Protocol,
    /// The public address of a built-in SRTLA front in front of it
    /// (`SWL_SRTLA_LISTEN`); `addr` is then the internal 127.0.0.1 one.
    pub front: Option<SocketAddr>,
}

struct Shared {
    settings: SrtInputSettings,
    output: Option<Arc<SrtOutput>>,
    /// The plugin side; `None` with the plugin listener or
    /// `SWL_SRT_PLUGIN_FEED` off.
    plugin: Option<Arc<PluginHub>>,
    control: Arc<StatsBridge>,
    runtime: Handle,
    stats: Arc<ServerStats>,
    stop: AtomicBool,
    /// Authorized sessions running.
    sessions: AtomicUsize,
    /// Accepted senders waiting for their authorize.
    pending: AtomicUsize,
    /// Authorized sessions running per account (`user_id`); no zero entries.
    per_key: Mutex<HashMap<String, usize>>,
    next_id: AtomicU64,
    refused: Mutex<InvalidLimiter>,
    /// SRT passphrases per stream key (SWIRL-502).
    passphrases: passphrase::Passphrases,
    /// Stream keys rest-api approved a short time ago (SW-829).
    approvals: approvals::Approvals,
    /// Authorizations in flight per source (SWIRL-508).
    pending_sources: pending_source::PendingSources,
    threads: Mutex<Vec<JoinHandle<()>>>,
    log: Mutex<LogLimiter>,
}

impl Shared {
    fn busy(&self) -> bool {
        let pending = self.pending.load(Ordering::SeqCst);
        pending >= self.settings.max_pending
            || pending + self.sessions.load(Ordering::SeqCst) >= self.settings.max_sessions
    }

    fn log_allowed(&self) -> bool {
        lock(&self.log).allow(Instant::now())
    }
}

/// The SRT input listeners and their sessions. [`Self::shutdown`] ends
/// them; dropping it stops the listeners too.
pub struct SrtInput {
    shared: Arc<Shared>,
    listeners: Vec<(Protocol, SocketAddr)>,
    accept_threads: Vec<JoinHandle<()>>,
    front: Option<Arc<SrtlaFront>>,
}

impl std::fmt::Debug for SrtInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SrtInput")
            .field("listeners", &self.listeners)
            .finish_non_exhaustive()
    }
}

impl Drop for SrtInput {
    fn drop(&mut self) {
        self.shared.stop.store(true, Ordering::SeqCst);
        for t in self.accept_threads.drain(..) {
            let _ = t.join();
        }
        if let Some(f) = &self.front {
            f.stop();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_match_ingest_media() {
        let s = SrtInputSettings::default();
        assert_eq!(s.latency, Duration::from_millis(4000));
        assert_eq!((s.srt_loss_max_ttl, s.srtla_loss_max_ttl), (0, 40));
        assert_eq!(s.peer_idle_timeout, Duration::from_secs(5));
        assert!(s.gate.enabled);
        assert_eq!(s.gate.timeout, Duration::from_secs(3));
        assert_eq!(s.video_outage, VideoOutageConfig::default());
        assert!(s.plugin_feed);
        assert_eq!(s.plugin_hold, Duration::from_millis(100));
    }
}
