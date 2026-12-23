//! The node's ws-server socket (SWIRL-421): one `ingest_stats` frame per
//! stats sample of every open session (SRT, SRTLA and phone), for the auto
//! scene switcher and the live status card. The 30 s batches to rest-api
//! ([`stats_bridge`](crate::stats_bridge)) stay; this is the live feed.
//!
//! One task per node. It dials at the first frame: before every dial it
//! fetches a fresh 60 s token from rest-api (`POST
//! /api/ingest-nodes/me/ws-token` with the node key, which also says where
//! ws-server is), then opens `{ws_server_url}/ws?role=ingest-node` with the
//! token in `Authorization: Bearer` (never in the URL). A failed fetch or
//! dial, a lost socket or a ping without a pong for [`PING_EVERY`] backs
//! off ([`RETRY_FIRST`] doubling to [`RETRY_MAX`]) and dials again. The
//! backoff starts over only after a socket stayed up [`STABLE_AFTER`], so a
//! ws-server that accepts and drops at once is dialed at most every 30 s;
//! one warning per trouble, one info line when the socket is back.
//!
//! TLS (`wss://`) uses an explicit rustls config with the aws-lc-rs
//! provider (the one reqwest uses) and the system's roots, never rustls'
//! process default: a binary with a second provider compiled in (`ring`,
//! through plugin-auth) would panic on the default.
//!
//! Frames never wait for the socket: [`WsReport::push`] is a `try_send` on
//! a bounded channel; a full channel drops the frame, and frames that
//! arrive while the socket is down are dropped too (both counted in
//! `ws_dropped`). Frames carry the `ingest_sessions` id rest-api returned
//! at the open, the protocol, the stats in [`StatsReport`] names (the same
//! as the `session-stats` rows) plus the loss, drop and retransmit rates
//! ingest-control used to add ([`frame::rates`]) and, next to them, a phone
//! feed's `feed_state` (ws-server's `ingestNodeStatsMessageSchema`).
//!
//! Node health (SWIRL-424): every [`NODE_HEALTH_EVERY`] a `node_health`
//! frame with `/health`'s alert fields ([`frame::node_health_frame`]), only
//! while `/health` would answer 200: the heartbeat age is read at each
//! send, so a hung dispatcher or a stopped process sends none, and
//! ws-server's missing `host_system` points fire `ingest.node_silent`. The
//! first one dials the socket at start, before any session. rest-api takes
//! the node's first token request as "ready for streams" (SW-829), so
//! nothing may dial before the listeners are up.
//!
//! Inbound ([`inbound`], SWIRL-426): besides `pong`, ws-server sends
//! `{"kind":"reset_latency","session_id":"<ingest_sessions id>"}` (the
//! streamer's dashboard reset of an auto-grown delay, §4.5). The socket
//! task hands it, without waiting, to the phone session that reported
//! that id ([`Routes`]); unknown ids and other frames are ignored.

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use reqwest::Url;
use rustls::{ClientConfig, RootCertStore};
use secrecy::ExposeSecret;
use time::OffsetDateTime;
use tokio::sync::mpsc;
use tokio::time::Instant;
use tokio_tungstenite::Connector;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::http::header::AUTHORIZATION;
use tokio_tungstenite::tungstenite::{self, Message};
use tracing::{info, warn};
use zeroize::Zeroizing;

use crate::control::{Authorization, ControlError, Protocol, StatsReport};
use crate::error_chain;
use crate::server::ServerStats;
use crate::session::SessionClient;
use crate::stats_bridge::ControlStats;

mod frame;
mod inbound;
use frame::{node_health_frame, ping_frame, stats_frame};
pub(crate) use inbound::{LiveCommand, Routes};

/// First wait before a new dial; doubles up to [`RETRY_MAX`].
pub const RETRY_FIRST: Duration = Duration::from_secs(2);
pub const RETRY_MAX: Duration = Duration::from_secs(30);
/// A ping goes out this often; one still unanswered at the next ping
/// drops the socket.
pub const PING_EVERY: Duration = Duration::from_secs(10);
/// The backoff starts over after a socket stayed up this long.
pub const STABLE_AFTER: Duration = Duration::from_secs(30);
/// Token fetch plus WebSocket handshake; also bounds one frame's send.
const DIAL_TIMEOUT: Duration = Duration::from_secs(10);
/// Frames waiting for the socket: a few seconds of 64 sessions.
const QUEUE: usize = 256;
/// Frames queued during a dial longer than this are dropped, not sent.
const STALE_AFTER: Duration = Duration::from_secs(2);
/// A `node_health` frame goes out this often (ingest-control's `/health`
/// probe interval).
pub(crate) const NODE_HEALTH_EVERY: Duration = Duration::from_secs(10);

/// Handle to the node's socket task. Cheap to share; dropping every handle
/// ends the task.
#[derive(Debug, Clone)]
pub(crate) struct WsReport {
    tx: mpsc::Sender<String>,
    stats: Arc<ControlStats>,
    routes: Routes,
}

impl WsReport {
    /// Spawns the socket task (it dials at the first frame). Needs a tokio
    /// runtime.
    pub(crate) fn spawn(session: Arc<SessionClient>, stats: Arc<ControlStats>) -> Self {
        Self::spawn_with(session, stats, Timing::default(), None)
    }

    /// [`Self::spawn`] with other timing, and a TLS config instead of the
    /// one with the system's roots (tests).
    pub(crate) fn spawn_with(
        session: Arc<SessionClient>,
        stats: Arc<ControlStats>,
        timing: Timing,
        tls: Option<Arc<ClientConfig>>,
    ) -> Self {
        let (tx, rx) = mpsc::channel(QUEUE);
        let routes = Routes::default();
        tokio::spawn(run(session, rx, stats.clone(), routes.clone(), timing, tls));
        Self { tx, stats, routes }
    }

    /// Where inbound commands go, by `ingest_sessions` id.
    pub(crate) fn routes(&self) -> &Routes {
        &self.routes
    }

    /// Queues one sample's frame. Never blocks: dropped (counted) when the
    /// queue is full.
    pub(crate) fn push(
        &self,
        auth: &Authorization,
        protocol: Protocol,
        report: &StatsReport,
        at: OffsetDateTime,
        at_once: bool,
    ) {
        self.queue(stats_frame(auth, protocol, report, at, at_once));
    }

    fn queue(&self, frame: String) {
        if self.tx.try_send(frame).is_err() {
            inc(&self.stats.ws_dropped);
        }
    }

    /// Queues a `node_health` frame every `every` while `stats` says
    /// healthy at that moment; runs until aborted.
    pub(crate) async fn node_health(self, stats: Arc<ServerStats>, every: Duration) {
        let mut tick = tokio::time::interval(every);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            let now = std::time::Instant::now();
            if let Some(frame) = node_health_frame(&stats, now, OffsetDateTime::now_utc()) {
                self.queue(frame);
            }
        }
    }
}

fn inc(c: &std::sync::atomic::AtomicU64) {
    c.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
}

/// Timing of the socket task.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Timing {
    pub ping_every: Duration,
    pub retry_first: Duration,
    pub retry_max: Duration,
    pub stable_after: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            ping_every: PING_EVERY,
            retry_first: RETRY_FIRST,
            retry_max: RETRY_MAX,
            stable_after: STABLE_AFTER,
        }
    }
}

/// rustls with the aws-lc-rs provider and `roots`.
pub(crate) fn client_config(roots: RootCertStore) -> Result<Arc<ClientConfig>, rustls::Error> {
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    Ok(Arc::new(
        ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_root_certificates(roots)
            .with_no_client_auth(),
    ))
}

/// [`client_config`] with the system's roots (blocking: reads files).
fn native_client_config() -> Result<Arc<ClientConfig>, rustls::Error> {
    let mut roots = RootCertStore::empty();
    let found = rustls_native_certs::load_native_certs();
    let (added, _) = roots.add_parsable_certificates(found.certs);
    if added == 0 {
        warn!("no system TLS roots found; wss:// to ws-server will fail");
    }
    client_config(roots)
}

/// Why a dial failed. Carries no token: the URL has none, and tungstenite's
/// errors do not echo request headers.
#[derive(Debug, thiserror::Error)]
enum DialError {
    #[error("ws-server token from rest-api")]
    Token(#[source] ControlError),
    #[error("rest-api's ws_server_url is not a ws:// or wss:// base URL")]
    Url,
    #[error("ws-server handshake")]
    Ws(#[source] tungstenite::Error),
    #[error("token fetch and handshake took over {DIAL_TIMEOUT:?}")]
    Timeout,
}

type Socket =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn dial(session: &SessionClient, tls: &Arc<ClientConfig>) -> Result<Socket, DialError> {
    let token = session.ws_token().await.map_err(DialError::Token)?;
    let mut url = Url::parse(&token.ws_server_url).map_err(|_| DialError::Url)?;
    if !matches!(url.scheme(), "ws" | "wss")
        || url.cannot_be_a_base()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(DialError::Url);
    }
    url.path_segments_mut()
        .map_err(|_| DialError::Url)?
        .pop_if_empty()
        .push("ws");
    url.set_query(Some("role=ingest-node"));
    url.set_fragment(None);
    let mut req = url.as_str().into_client_request().map_err(DialError::Ws)?;
    let bearer = Zeroizing::new(format!("Bearer {}", token.token.expose_secret()));
    let mut value = HeaderValue::from_str(&bearer).map_err(|_| DialError::Url)?;
    value.set_sensitive(true);
    req.headers_mut().insert(AUTHORIZATION, value);
    let connector = Connector::Rustls(tls.clone());
    let (socket, _) =
        tokio_tungstenite::connect_async_tls_with_config(req, None, false, Some(connector))
            .await
            .map_err(DialError::Ws)?;
    Ok(socket)
}

/// Dials at the first frame, then keeps the socket up until every handle
/// is gone.
async fn run(
    session: Arc<SessionClient>,
    mut rx: mpsc::Receiver<String>,
    stats: Arc<ControlStats>,
    routes: Routes,
    timing: Timing,
    tls: Option<Arc<ClientConfig>>,
) {
    let Some(first) = rx.recv().await else {
        return;
    };
    let tls = match tls {
        Some(tls) => tls,
        None => match tokio::task::spawn_blocking(native_client_config).await {
            Ok(Ok(tls)) => tls,
            _ => {
                warn!("no TLS config for the ws-server socket; live session stats are not sent");
                return;
            }
        },
    };
    let mut pending = Some(first);
    let mut wait = timing.retry_first;
    // A warning went out for the current trouble; cleared by a socket that
    // stayed up (and announced once by the next open).
    let mut troubled = false;
    let mut announce = true;
    loop {
        let dialed = Instant::now();
        let warning = match tokio::time::timeout(DIAL_TIMEOUT, dial(&session, &tls)).await {
            Ok(Ok(socket)) => {
                inc(&stats.ws_connects);
                // A slow dial queued old frames: a burst of them would read
                // as many polls to the switcher.
                if dialed.elapsed() > STALE_AFTER {
                    if pending.take().is_some() {
                        inc(&stats.ws_dropped);
                    }
                    while rx.try_recv().is_ok() {
                        inc(&stats.ws_dropped);
                    }
                }
                if announce {
                    announce = false;
                    info!("ws-server socket open (role ingest-node); live session stats flow");
                }
                let up = Instant::now();
                let Some(why) =
                    serve(socket, &mut rx, pending.take(), &stats, &routes, timing).await
                else {
                    return;
                };
                if up.elapsed() >= timing.stable_after {
                    troubled = false;
                    wait = timing.retry_first;
                }
                format!("ws-server socket lost ({why})")
            }
            result => {
                inc(&stats.ws_failed);
                let error = match result {
                    Ok(Err(e)) => error_chain(&e),
                    _ => error_chain(&DialError::Timeout),
                };
                format!("ws-server socket could not be opened: {error}")
            }
        };
        if !troubled {
            troubled = true;
            announce = true;
            warn!(
                problem = %warning,
                "ws-server socket trouble; retrying with backoff, live session stats are \
                 dropped (counted) meanwhile; streams are not affected"
            );
        }
        if pending.take().is_some() {
            inc(&stats.ws_dropped);
        }
        let sleep = tokio::time::sleep(wait);
        tokio::pin!(sleep);
        loop {
            tokio::select! {
                () = &mut sleep => break,
                f = rx.recv() => match f {
                    None => return,
                    Some(_) => inc(&stats.ws_dropped),
                },
            }
        }
        wait = (wait * 2).min(timing.retry_max);
    }
}

/// Sends frames and pings until the socket is lost (`Some(reason)`) or
/// every handle is gone (`None`).
async fn serve(
    socket: Socket,
    rx: &mut mpsc::Receiver<String>,
    pending: Option<String>,
    stats: &ControlStats,
    routes: &Routes,
    timing: Timing,
) -> Option<&'static str> {
    let (mut sink, mut stream) = socket.split();
    let send = async |sink: &mut futures_util::stream::SplitSink<Socket, Message>,
                      frame: String| {
        matches!(
            tokio::time::timeout(DIAL_TIMEOUT, sink.send(Message::text(frame))).await,
            Ok(Ok(()))
        )
    };
    if let Some(frame) = pending {
        if !send(&mut sink, frame).await {
            inc(&stats.ws_dropped);
            return Some("send failed");
        }
        inc(&stats.ws_sent);
    }
    let every = timing.ping_every;
    let mut ping = tokio::time::interval_at(Instant::now() + every, every);
    let mut awaiting_pong = false;
    loop {
        tokio::select! {
            frame = rx.recv() => {
                let Some(frame) = frame else {
                    let _ = sink.close().await;
                    return None;
                };
                if !send(&mut sink, frame).await {
                    inc(&stats.ws_dropped);
                    return Some("send failed");
                }
                inc(&stats.ws_sent);
            }
            msg = stream.next() => match msg {
                Some(Ok(Message::Text(t))) => {
                    if inbound::on_text(routes, &t) {
                        awaiting_pong = false;
                    }
                }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => {
                    return Some("closed by ws-server");
                }
                Some(Ok(_)) => {}
            },
            _ = ping.tick() => {
                if awaiting_pong {
                    return Some("no pong");
                }
                if !send(&mut sink, ping_frame()).await {
                    return Some("send failed");
                }
                awaiting_pong = true;
            }
        }
    }
}

#[cfg(test)]
mod tests;
