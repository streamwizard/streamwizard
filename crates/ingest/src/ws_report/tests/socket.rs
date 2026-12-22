//! The socket task against a local ws-server stand-in: TLS, the pong
//! timeout, backoff and its warnings, and that the token never reaches a
//! log line.

use std::io::Write;
use std::sync::Mutex;

use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::*;

const NODE_KEY: &str = "node-key-ws-421";
const TOKEN: &str = "ws-token-must-not-leak-4a7c91";

/// What the stand-in does with a connection.
#[derive(Clone, Copy, PartialEq)]
enum Mode {
    /// Answers pings, keeps the socket.
    Serve,
    /// Never answers anything.
    Silent,
    /// Accepts the handshake, then closes at once.
    Drop,
    /// Refuses the handshake with 401.
    Refuse,
    /// Sends a `reset_latency` for an unknown and one for [`auth`]'s
    /// session, then serves.
    Reset,
}

struct Server {
    url: String,
    /// Handshakes accepted (with the right token) and frames received.
    accepted: Arc<Mutex<u32>>,
    frames: Arc<Mutex<Vec<String>>>,
}

/// A ws-server stand-in; with `tls`, behind TLS for `localhost`.
async fn ws_server(mode: Mode, tls: Option<tokio_rustls::TlsAcceptor>) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let scheme = if tls.is_some() { "wss" } else { "ws" };
    let (accepted, frames) = (
        Arc::<Mutex<u32>>::default(),
        Arc::<Mutex<Vec<String>>>::default(),
    );
    let (a, f) = (accepted.clone(), frames.clone());
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            let (a, f, tls) = (a.clone(), f.clone(), tls.clone());
            tokio::spawn(async move {
                match tls {
                    Some(tls) => {
                        if let Ok(s) = tls.accept(tcp).await {
                            connection(s, mode, a, f).await;
                        }
                    }
                    None => connection(tcp, mode, a, f).await,
                }
            });
        }
    });
    Server {
        url: format!("{scheme}://localhost:{port}"),
        accepted,
        frames,
    }
}

async fn connection<S>(s: S, mode: Mode, accepted: Arc<Mutex<u32>>, frames: Arc<Mutex<Vec<String>>>)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    #[allow(clippy::result_large_err)] // tungstenite's callback type
    let check = move |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
        let auth = req
            .headers()
            .get("authorization")
            .and_then(|v| v.to_str().ok());
        let ok = mode != Mode::Refuse
            && auth == Some(&format!("Bearer {TOKEN}"))
            && req.uri() == "/ws?role=ingest-node";
        if ok {
            Ok(resp)
        } else {
            let mut e = ErrorResponse::new(None);
            *e.status_mut() = tokio_tungstenite::tungstenite::http::StatusCode::UNAUTHORIZED;
            Err(e)
        }
    };
    let Ok(mut ws) = tokio_tungstenite::accept_hdr_async(s, check).await else {
        return;
    };
    *accepted.lock().unwrap() += 1;
    if mode == Mode::Drop {
        return;
    }
    if mode == Mode::Reset {
        for id in ["0d3f8a2e-0000-4000-8000-00000000dead", &auth().session_id] {
            let reset = serde_json::json!({"kind": "reset_latency", "session_id": id});
            let _ = ws.send(Message::text(reset.to_string())).await;
        }
    }
    while let Some(Ok(msg)) = ws.next().await {
        let Message::Text(t) = msg else { continue };
        let v: serde_json::Value = serde_json::from_str(&t).unwrap();
        if v["kind"] == "ping" {
            if mode != Mode::Silent {
                let pong = serde_json::json!({"kind": "pong", "ts": v["ts"]});
                let _ = ws.send(Message::text(pong.to_string())).await;
            }
        } else {
            frames.lock().unwrap().push(t.to_string());
        }
    }
}

/// rest-api with the ws-token route: `ws_url`, or 404 without one.
async fn rest_api(ws_url: Option<&str>) -> MockServer {
    let mock = MockServer::start().await;
    let answer = match ws_url {
        Some(url) => ResponseTemplate::new(200)
            .set_body_json(serde_json::json!({"token": TOKEN, "ws_server_url": url})),
        None => ResponseTemplate::new(404)
            .set_body_json(serde_json::json!({"error": "No ws-server in this environment"})),
    };
    Mock::given(method("POST"))
        .and(path("/api/ingest-nodes/me/ws-token"))
        .respond_with(answer)
        .mount(&mock)
        .await;
    mock
}

fn timing() -> Timing {
    Timing {
        ping_every: Duration::from_millis(200),
        retry_first: Duration::from_millis(100),
        retry_max: Duration::from_millis(400),
        stable_after: Duration::from_secs(10),
    }
}

fn report(
    mock: &MockServer,
    timing: Timing,
    tls: Option<Arc<ClientConfig>>,
) -> (WsReport, Arc<ControlStats>) {
    let session = Arc::new(SessionClient::new(&mock.uri(), NODE_KEY).unwrap());
    let stats = Arc::<ControlStats>::default();
    (
        WsReport::spawn_with(session, stats.clone(), timing, tls),
        stats,
    )
}

fn push(r: &WsReport) {
    r.push(
        &auth(),
        Protocol::Srt,
        &StatsReport::default(),
        OffsetDateTime::now_utc(),
        false,
    );
}

/// Pushes a frame every 50 ms for `d` (the session tasks' role).
async fn feed(r: &WsReport, d: Duration) {
    let end = Instant::now() + d;
    while Instant::now() < end {
        push(r);
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Every log line of the test's thread, at trace level (reqwest, hyper and
/// tungstenite included).
#[derive(Clone, Default)]
struct Logs(Arc<Mutex<Vec<u8>>>);

impl Write for Logs {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(b);
        Ok(b.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Logs {
    fn capture(&self) -> tracing::subscriber::DefaultGuard {
        let logs = self.clone();
        let sub = tracing_subscriber::fmt()
            .with_max_level(tracing::Level::TRACE)
            .with_ansi(false)
            .with_writer(move || logs.clone())
            .finish();
        tracing::subscriber::set_default(sub)
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.0.lock().unwrap()).into_owned()
    }

    fn warns(&self, needle: &str) -> usize {
        self.text()
            .lines()
            .filter(|l| l.contains(" WARN ") && l.contains(needle))
            .count()
    }
}

/// `wss://` with our provider while ring is compiled in too: the frames
/// arrive over TLS.
#[tokio::test]
async fn wss_dial_uses_its_own_provider() {
    let cert = rcgen::generate_simple_self_signed(vec!["localhost".to_owned()]).unwrap();
    let key = rustls::pki_types::PrivatePkcs8KeyDer::from(cert.signing_key.serialize_der());
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let server = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![cert.cert.der().clone()], key.into())
        .unwrap();
    let ws = ws_server(
        Mode::Serve,
        Some(tokio_rustls::TlsAcceptor::from(Arc::new(server))),
    )
    .await;
    let mock = rest_api(Some(&ws.url)).await;
    let mut roots = RootCertStore::empty();
    roots.add(cert.cert.der().clone()).unwrap();
    let (r, stats) = report(&mock, timing(), Some(client_config(roots).unwrap()));
    feed(&r, Duration::from_millis(500)).await;
    assert_eq!(*ws.accepted.lock().unwrap(), 1);
    assert!(ws.frames.lock().unwrap().len() >= 3, "{stats:?}");
    assert_eq!(stats.snapshot().ws_connects, 1);
}

/// A ws-server that stops answering pings is dropped and dialed again.
#[tokio::test]
async fn no_pong_drops_the_socket() {
    let ws = ws_server(Mode::Silent, None).await;
    let mock = rest_api(Some(&ws.url)).await;
    let (r, stats) = report(&mock, timing(), None);
    feed(&r, Duration::from_millis(1500)).await;
    let s = stats.snapshot();
    assert!(s.ws_connects >= 2, "redialed after the missing pong: {s:?}");
    assert!(s.ws_sent >= 2, "{s:?}");
}

/// No ws-server (404 for the token): backoff, every attempt counted, one
/// warning.
#[tokio::test]
async fn token_404_backs_off_with_one_warning() {
    let logs = Logs::default();
    let _guard = logs.capture();
    let mock = rest_api(None).await;
    let (r, stats) = report(&mock, timing(), None);
    // Dials at 0, 0.1, 0.3, 0.7 and 1.1 s.
    feed(&r, Duration::from_millis(1300)).await;
    let s = stats.snapshot();
    assert!((4..=6).contains(&s.ws_failed), "{s:?}");
    assert_eq!(s.ws_connects, 0);
    assert!(s.ws_dropped >= 10, "{s:?}");
    assert_eq!(logs.warns("ws-server socket trouble"), 1, "{}", logs.text());
    assert!(logs.text().contains("status 404"), "{}", logs.text());
}

/// A ws-server that accepts and drops at once: the backoff keeps growing
/// (the socket never stayed up), one warning for it all; and the token
/// shows up in no log line, at any level, refused or accepted.
#[tokio::test]
async fn flapping_server_backs_off_and_the_token_never_logs() {
    let logs = Logs::default();
    let _guard = logs.capture();
    let ws = ws_server(Mode::Drop, None).await;
    let mock = rest_api(Some(&ws.url)).await;
    let (r, stats) = report(&mock, timing(), None);
    feed(&r, Duration::from_millis(1500)).await;
    let s = stats.snapshot();
    // Without the backoff: one dial every few ms.
    assert!((3..=6).contains(&s.ws_connects), "{s:?}");
    assert_eq!(logs.warns("ws-server socket trouble"), 1, "{}", logs.text());
    // A refused handshake (401) too.
    let ws = ws_server(Mode::Refuse, None).await;
    let mock = rest_api(Some(&ws.url)).await;
    let (r, stats) = report(&mock, timing(), None);
    feed(&r, Duration::from_millis(300)).await;
    assert!(stats.snapshot().ws_failed >= 1);
    let text = logs.text();
    assert!(
        text.contains("TRACE") || text.contains("DEBUG"),
        "trace level on"
    );
    assert!(!text.contains(TOKEN), "{text}");
    assert!(!text.contains(NODE_KEY), "{text}");
}

/// ws-server's `reset_latency` reaches the session registered under its
/// id, once; one for an id that is not here changes nothing.
#[tokio::test]
async fn reset_latency_reaches_the_registered_session() {
    let ws = ws_server(Mode::Reset, None).await;
    let mock = rest_api(Some(&ws.url)).await;
    let (r, stats) = report(&mock, timing(), None);
    let (tx, mut rx) = mpsc::channel(4);
    let route = r.routes().register(auth().session_id, tx);
    feed(&r, Duration::from_millis(500)).await;
    assert_eq!(rx.try_recv(), Ok(LiveCommand::ResetLatency));
    assert!(rx.try_recv().is_err(), "the unknown id went nowhere");
    assert_eq!(stats.snapshot().ws_connects, 1, "the socket stayed up");
    // The session ended: its entry is gone.
    drop(route);
    assert!(r.routes().is_empty());
}

/// The `node_health` task with no session: it dials on its own and the
/// frame reaches ws-server (a stale heartbeat: the frame unit test).
#[tokio::test]
async fn node_health_reaches_ws_server() {
    let ws = ws_server(Mode::Serve, None).await;
    let mock = rest_api(Some(&ws.url)).await;
    let (r, stats) = report(&mock, timing(), None);
    let server = Arc::new(ServerStats::default());
    server
        .lookup_errors
        .store(3, std::sync::atomic::Ordering::Relaxed);
    let task = tokio::spawn(
        r.clone()
            .node_health(server.clone(), Duration::from_millis(50)),
    );
    let end = Instant::now() + Duration::from_secs(5);
    while ws.frames.lock().unwrap().is_empty() && Instant::now() < end {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    task.abort();
    let frames = ws.frames.lock().unwrap().clone();
    assert!(!frames.is_empty(), "{stats:?}");
    let v: serde_json::Value = serde_json::from_str(&frames[0]).unwrap();
    assert_eq!(v["kind"], "node_health");
    assert_eq!(v["lookup_failures"], 3);
    assert_eq!(v["sessions_refused_full"], 0);
}
