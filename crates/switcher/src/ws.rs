//! The two ws-server sockets: `role=consumer` (the feed in) and
//! `role=bot` (the status out). Each dial signs a fresh 60 s token for its
//! scope, sent in `Authorization: Bearer` (never in the URL). A WebSocket
//! ping goes out every [`Timing::ping_every`]; a socket that sent nothing
//! (no pong, no frame) by the next ping is half-open and is dropped. A
//! failed dial or a lost socket waits [`Timing::retry_first`], doubling to
//! [`Timing::retry_max`]; the wait starts over once a socket stayed up
//! [`Timing::stable_after`]. One warning per trouble, one info when back.
//!
//! TLS (`wss://`) uses rustls with the aws-lc-rs provider and the system's
//! roots, as the ingest's socket does.

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use reqwest::Url;
use rustls::{ClientConfig, RootCertStore};
use tokio::sync::mpsc;
use tokio::time::Instant;
use tokio_tungstenite::Connector;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::http::header::AUTHORIZATION;
use tokio_tungstenite::tungstenite::{Bytes, Message};
use tracing::{info, warn};
use zeroize::Zeroizing;

use crate::configs::ReloadAll;
use crate::feed::{self, Event};
use crate::health::Health;
use crate::runner::Msg;
use crate::status::Outbox;
use crate::token::{Scope, Signer};

#[derive(Debug, Clone, Copy)]
pub struct Timing {
    pub ping_every: Duration,
    pub retry_first: Duration,
    pub retry_max: Duration,
    pub stable_after: Duration,
    /// Token signing plus the handshake; also bounds one frame's send.
    pub dial_timeout: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            ping_every: Duration::from_secs(10),
            retry_first: Duration::from_secs(1),
            retry_max: Duration::from_secs(30),
            stable_after: Duration::from_secs(30),
            dial_timeout: Duration::from_secs(10),
        }
    }
}

type Socket =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// rustls with the aws-lc-rs provider and the system's roots (blocking).
pub fn native_tls() -> Result<Arc<ClientConfig>, rustls::Error> {
    let mut roots = RootCertStore::empty();
    let (added, _) =
        roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
    if added == 0 {
        warn!("no system TLS roots found; wss:// to ws-server will fail");
    }
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    Ok(Arc::new(
        ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_root_certificates(roots)
            .with_no_client_auth(),
    ))
}

/// Everything a socket needs to dial.
#[derive(Debug, Clone)]
pub struct Dialer {
    pub base: Url,
    pub signer: Arc<Signer>,
    pub tls: Arc<ClientConfig>,
    pub timing: Timing,
}

impl Dialer {
    async fn dial(&self, scope: Scope, query: &[(&str, &str)]) -> Result<Socket, String> {
        let mut url = self.base.clone();
        if !matches!(url.scheme(), "ws" | "wss") || url.cannot_be_a_base() {
            return Err("WS_SERVER_URL is not a ws:// or wss:// URL".into());
        }
        url.path_segments_mut()
            .map_err(|_| "bad WS_SERVER_URL")?
            .pop_if_empty()
            .push("ws");
        url.query_pairs_mut().clear().extend_pairs(query);
        let mut req = url
            .as_str()
            .into_client_request()
            .map_err(|e| e.to_string())?;
        let token = self.signer.token(scope).await.map_err(|e| e.to_string())?;
        let bearer = Zeroizing::new(format!("Bearer {}", token.as_str()));
        let mut value = HeaderValue::from_str(&bearer).map_err(|_| "token header")?;
        value.set_sensitive(true);
        req.headers_mut().insert(AUTHORIZATION, value);
        let connector = Connector::Rustls(self.tls.clone());
        let dial =
            tokio_tungstenite::connect_async_tls_with_config(req, None, false, Some(connector));
        match tokio::time::timeout(self.timing.dial_timeout, dial).await {
            Ok(Ok((s, _))) => Ok(s),
            // tungstenite's errors do not echo request headers.
            Ok(Err(e)) => Err(e.to_string()),
            Err(_) => Err("dial timed out".into()),
        }
    }
}

/// What a socket does: the feed in, or the status out.
pub enum Side {
    /// Frames to the runner (`FeedUp`/`FeedDown` around each socket),
    /// config pushes to the loader.
    Feed {
        tx: mpsc::Sender<Msg>,
        reload: mpsc::Sender<String>,
        /// Asked on every open: pushes sent while it was down are lost.
        reload_all: Arc<ReloadAll>,
        health: Arc<Health>,
    },
    /// Sends what the outbox holds.
    Status(Arc<Outbox>),
}

/// Dials, serves each socket, backs off between; returns when the runner
/// is gone.
pub async fn run(dialer: Dialer, side: Side) {
    let types = feed::TYPES.join(",");
    let (name, scope, query): (_, _, Vec<(&str, &str)>) = match &side {
        Side::Feed { health, .. } => {
            let mut query = vec![("role", "consumer"), ("types", types.as_str())];
            // ws-server reports two switchers that both act.
            if health.dry_run {
                query.push(("dry_run", "1"));
            }
            ("feed", Scope::Consumer, query)
        }
        Side::Status(_) => ("status", Scope::Bot, vec![("role", "bot")]),
    };
    let t = dialer.timing;
    let mut wait = t.retry_first;
    let mut troubled = false;
    loop {
        let problem = match dialer.dial(scope, &query).await {
            Ok(socket) => {
                if troubled || wait == t.retry_first {
                    info!(socket = name, "ws-server socket open");
                }
                let up = Instant::now();
                let Some(why) = side.serve(socket, t.ping_every).await else {
                    return;
                };
                if up.elapsed() >= t.stable_after {
                    troubled = false;
                    wait = t.retry_first;
                }
                format!("lost ({why})")
            }
            Err(e) => format!("could not be opened: {e}"),
        };
        if !troubled {
            troubled = true;
            warn!(socket = name, problem = %problem, "ws-server socket trouble; retrying with backoff");
        }
        tokio::time::sleep(wait).await;
        wait = (wait * 2).min(t.retry_max);
    }
}

impl Side {
    /// Serves one socket until it is lost (`Some(why)`) or the runner is
    /// gone (`None`).
    async fn serve(&self, socket: Socket, every: Duration) -> Option<String> {
        let Side::Feed {
            tx,
            health,
            reload_all,
            ..
        } = self
        else {
            return self.pump(socket, every).await;
        };
        tx.send(Msg::FeedUp).await.ok()?;
        reload_all.request();
        health.feed_up.store(true, Ordering::Relaxed);
        let why = self.pump(socket, every).await;
        health.feed_up.store(false, Ordering::Relaxed);
        tx.send(Msg::FeedDown).await.ok()?;
        why
    }

    /// A feed frame; `false` when the runner is gone.
    async fn on_text(&self, text: &str) -> bool {
        let Side::Feed {
            tx, reload, health, ..
        } = self
        else {
            return true;
        };
        feed::record(text);
        match feed::parse(text) {
            Ok(Some((user, Event::Reload))) => {
                // Full: the 5-minute reload catches it.
                let _ = reload.try_send(user);
                true
            }
            Ok(Some((user, Event::Input(input, at)))) => {
                tx.send(Msg::Feed { user, input, at }).await.is_ok()
            }
            Ok(None) => true,
            Err(reason) => {
                health.bad_frame(reason);
                true
            }
        }
    }

    async fn pump(&self, socket: Socket, every: Duration) -> Option<String> {
        let (mut sink, mut stream) = socket.split();
        let mut ping = tokio::time::interval_at(Instant::now() + every, every);
        let mut heard = true;
        let out = match self {
            Side::Status(o) => Some(o.as_ref()),
            Side::Feed { .. } => None,
        };
        loop {
            let ready = async {
                match out {
                    Some(o) => o.ready().await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                msg = stream.next() => {
                    heard = true;
                    match msg {
                        Some(Ok(Message::Text(t))) => {
                            if !self.on_text(t.as_str()).await {
                                return None;
                            }
                        }
                        Some(Ok(Message::Close(_)) | Err(_)) | None => {
                            return Some("closed by ws-server".into());
                        }
                        Some(Ok(_)) => {}
                    }
                }
                () = ready => {
                    let Some(o) = out else { continue };
                    if !send_batch(&mut sink, o, every).await {
                        return Some("send failed".into());
                    }
                }
                _ = ping.tick() => {
                    if !heard {
                        return Some("no pong".into());
                    }
                    heard = false;
                    let sent = tokio::time::timeout(every, sink.send(Message::Ping(Bytes::new()))).await;
                    if !matches!(sent, Ok(Ok(()))) {
                        return Some("ping send failed".into());
                    }
                }
            }
        }
    }
}

/// Sends what the outbox holds; on a failure puts that frame and every
/// one after it back (a newer frame of a user wins) and returns `false`.
async fn send_batch<S>(sink: &mut S, out: &Outbox, every: Duration) -> bool
where
    S: futures_util::Sink<Message> + Unpin,
{
    let mut frames = out.take().into_iter();
    while let Some((user, frame)) = frames.next() {
        let sent = tokio::time::timeout(every, sink.send(Message::text(frame.clone()))).await;
        if !matches!(sent, Ok(Ok(()))) {
            out.put_back(user, frame);
            for (u, f) in frames {
                out.put_back(u, f);
            }
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::status::STATUS;

    #[tokio::test]
    async fn a_failed_send_puts_the_whole_rest_of_the_batch_back() {
        let out = Outbox::default();
        for u in ["a", "b", "c"] {
            out.put(u, STATUS, serde_json::json!({}));
        }
        // Takes one frame, then fails.
        let mut sink = Box::pin(futures_util::sink::unfold(0, |n, _m: Message| async move {
            if n == 0 { Ok(1) } else { Err(()) }
        }));
        assert!(!send_batch(&mut sink, &out, Duration::from_secs(1)).await);
        assert_eq!(out.len(), 2, "the failed frame and the one after it");
    }
}
