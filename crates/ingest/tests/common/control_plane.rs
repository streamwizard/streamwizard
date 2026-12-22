//! A fake control plane (SWIRL-421): rest-api's ingest-node routes on the
//! test's wiremock (open, end, stats rows, ws-token, with the node key) and
//! a real WebSocket server standing for ws-server's `role=ingest-node`
//! socket. Every call and frame is recorded with its arrival time.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{
    ErrorResponse, Request as WsRequest, Response,
};
use wiremock::matchers::{header, method, path_regex};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};

use super::NODE_KEY;

pub const OPEN: &str = "/api/ingest-nodes/sessions";
pub const ROWS: &str = "/api/ingest-nodes/session-stats";
pub const TOKEN: &str = "/api/ingest-nodes/me/ws-token";
/// Pseudo path of an `ingest_stats` frame on the socket.
pub const FRAME: &str = "ws:ingest_stats";
/// Pseudo path of a `node_health` frame (SWIRL-424).
pub const NODE_HEALTH: &str = "ws:node_health";
/// Pseudo path of a socket handshake: body `{uri, authorization}`.
pub const DIAL: &str = "ws:dial";
/// The `ingest_sessions` id the fake rest-api opens.
pub const INGEST_SESSION: &str = "0d3f8a2e-0000-4000-8000-000000000139";
pub const USER: &str = "4b1d7c2e-0000-4000-8000-000000000001";

pub fn end_path() -> String {
    format!("{OPEN}/{INGEST_SESSION}/end")
}

#[derive(Debug, Clone)]
pub struct Call {
    pub path: String,
    pub at: Instant,
    pub body: serde_json::Value,
}

#[derive(Clone, Default)]
pub struct Options {
    /// Delay of the open's answer.
    pub open_delay: Duration,
    /// Status of the open (201 when 0).
    pub open_status: u16,
    /// ws-server accepts TCP but never answers the handshake.
    pub hang_ws: bool,
}

#[derive(Clone)]
pub struct ControlPlane {
    calls: Arc<Mutex<Vec<Call>>>,
    ws: FakeWs,
}

/// The ws-server stand-in: records each handshake ([`DIAL`]), each
/// `ingest_stats` frame ([`FRAME`]) and each `node_health` frame
/// ([`NODE_HEALTH`]) into `calls`, answers pings. It issues
/// the ws tokens ([`FakeWs::token`]) and refuses a handshake (401) whose
/// bearer is not the last one issued.
#[derive(Clone)]
pub struct FakeWs {
    /// `ws://127.0.0.1:<port>`, for the ws-token answer.
    pub url: String,
    kick: Arc<watch::Sender<u32>>,
    tokens: Arc<AtomicU32>,
}

impl FakeWs {
    pub async fn start(calls: Arc<Mutex<Vec<Call>>>, hang: bool) -> Self {
        let (kick, _) = watch::channel(0u32);
        let kick = Arc::new(kick);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let tokens = Arc::<AtomicU32>::default();
        tokio::spawn(serve(listener, calls, kick.clone(), tokens.clone(), hang));
        Self { url, kick, tokens }
    }

    /// The ws-token answer: `tok-<n>` for the n-th call.
    pub fn token(&self) -> ResponseTemplate {
        let n = self.tokens.fetch_add(1, Ordering::SeqCst) + 1;
        ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "token": format!("tok-{n}"),
            "ws_server_url": self.url,
        }))
    }

    /// Drops every open socket (no close frame), as a restarted ws-server.
    pub fn kick(&self) {
        self.kick.send_modify(|n| *n += 1);
    }
}

#[derive(Clone)]
struct RestApi {
    calls: Arc<Mutex<Vec<Call>>>,
    ws: FakeWs,
    opts: Options,
}

impl Respond for RestApi {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let path = request.url.path().to_owned();
        let body = serde_json::from_slice(&request.body).unwrap_or_default();
        record(&self.calls, &path, body);
        match path.as_str() {
            OPEN if self.opts.open_status != 0 => ResponseTemplate::new(self.opts.open_status),
            OPEN => ResponseTemplate::new(201)
                .set_body_json(serde_json::json!({
                    "session_id": INGEST_SESSION,
                    "user_id": USER,
                    "stream_key_id": "9a9a9a9a-0000-4000-8000-000000000139",
                    "label": "Phone",
                    "output_keys": ["out-1"],
                }))
                .set_delay(self.opts.open_delay),
            ROWS => ResponseTemplate::new(202).set_body_json(serde_json::json!({"ok": true})),
            TOKEN => self.ws.token(),
            _ => ResponseTemplate::new(200).set_body_json(serde_json::json!({"ok": true})),
        }
    }
}

pub fn record(calls: &Mutex<Vec<Call>>, path: &str, body: serde_json::Value) {
    calls.lock().unwrap().push(Call {
        path: path.to_owned(),
        at: Instant::now(),
        body,
    });
}

impl ControlPlane {
    pub async fn mount(rest: &MockServer, opts: Options) -> Self {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let ws = FakeWs::start(calls.clone(), opts.hang_ws).await;
        Mock::given(method("POST"))
            .and(path_regex(
                r"^/api/ingest-nodes/(sessions|sessions/[^/]+/(end|privacy-scene)|session-stats|me/ws-token)$",
            ))
            .and(header(
                "authorization",
                format!("Bearer {NODE_KEY}").as_str(),
            ))
            .respond_with(RestApi {
                calls: calls.clone(),
                ws: ws.clone(),
                opts,
            })
            .mount(rest)
            .await;
        Self { calls, ws }
    }

    pub fn calls(&self, p: &str) -> Vec<Call> {
        let calls = self.calls.lock().unwrap();
        calls.iter().filter(|c| c.path == p).cloned().collect()
    }

    pub fn count(&self, p: &str) -> usize {
        self.calls(p).len()
    }

    pub fn all(&self) -> Vec<Call> {
        self.calls.lock().unwrap().clone()
    }

    pub fn kick(&self) {
        self.ws.kick();
    }
}

// tungstenite's handshake callback type has the large error.
#[allow(clippy::result_large_err)]
async fn serve(
    listener: TcpListener,
    calls: Arc<Mutex<Vec<Call>>>,
    kick: Arc<watch::Sender<u32>>,
    tokens: Arc<AtomicU32>,
    hang: bool,
) {
    let mut held = Vec::new();
    while let Ok((tcp, _)) = listener.accept().await {
        if hang {
            held.push(tcp);
            continue;
        }
        let (calls, mut kicked) = (calls.clone(), kick.subscribe());
        let issued = format!("Bearer tok-{}", tokens.load(Ordering::SeqCst));
        tokio::spawn(async move {
            let seen = Arc::new(Mutex::new(serde_json::Value::Null));
            let s = seen.clone();
            let callback = move |req: &WsRequest, resp: Response| {
                let auth = req
                    .headers()
                    .get("authorization")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or_default();
                *s.lock().unwrap() =
                    serde_json::json!({"uri": req.uri().to_string(), "authorization": auth});
                if auth != issued {
                    let mut e = ErrorResponse::new(None);
                    *e.status_mut() =
                        tokio_tungstenite::tungstenite::http::StatusCode::UNAUTHORIZED;
                    return Err(e);
                }
                Ok(resp)
            };
            let Ok(mut ws) = tokio_tungstenite::accept_hdr_async(tcp, callback).await else {
                return;
            };
            record(&calls, DIAL, seen.lock().unwrap().clone());
            loop {
                tokio::select! {
                    _ = kicked.changed() => return,
                    msg = ws.next() => {
                        let Some(Ok(Message::Text(t))) = msg else {
                            if matches!(msg, Some(Ok(_))) { continue }
                            return;
                        };
                        let v: serde_json::Value = serde_json::from_str(&t).unwrap();
                        match v["kind"].as_str() {
                            Some("ping") => {
                                let pong = serde_json::json!({"kind": "pong", "ts": v["ts"]});
                                let _ = ws.send(Message::text(pong.to_string())).await;
                            }
                            Some("node_health") => record(&calls, NODE_HEALTH, v),
                            _ => record(&calls, FRAME, v),
                        }
                    }
                }
            }
        });
    }
}
