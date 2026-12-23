use super::*;
use serde_json::json;
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const ID: &str = "9f3c2a71e04b5d18";
const KEY: &str = "node-key-for-tests-7c1f";
/// Secret bytes 0..32.
fn secret_bytes() -> [u8; 32] {
    std::array::from_fn(|i| i as u8)
}
fn secret_b64() -> String {
    URL_SAFE_NO_PAD.encode(secret_bytes())
}
fn id() -> SessionId {
    ID.parse().unwrap()
}

fn body(secret: &str, session_id: &str, expires_at: &str) -> serde_json::Value {
    json!({
        "session_id": session_id,
        "session_secret": secret,
        "protocol_version": 1,
        "user_id": "4b1d7c2e-0000-4000-8000-000000000001",
        "stream_key_id": "4b1d7c2e-0000-4000-8000-000000000002",
        "output_keys": ["out-1", "out-2"],
        "created_at": "2026-11-20T09:59:58.123Z",
        "expires_at": expires_at,
        "latency_ms": 4000,
    })
}
fn valid_body() -> serde_json::Value {
    body(&secret_b64(), ID, "2999-01-01T00:00:00.000Z")
}

/// rest-api's 404 of both lookups: the session is over.
fn revoked_body() -> serde_json::Value {
    json!({ "error": "Session not found", "revoked": true })
}

/// 404s that are not rest-api's: plain text, empty, JSON without
/// `revoked: true`.
fn foreign_404s() -> [ResponseTemplate; 4] {
    [
        ResponseTemplate::new(404).set_body_string("404 Not Found"),
        ResponseTemplate::new(404),
        ResponseTemplate::new(404).set_body_json(json!({ "error": "Not Found" })),
        ResponseTemplate::new(404).set_body_json(json!({ "revoked": false })),
    ]
}

fn vars(url: Option<&str>, key: Option<&str>) -> impl Fn(&str) -> Result<String, VarError> {
    let url = url.map(str::to_owned);
    let key = key.map(str::to_owned);
    move |name| {
        let v = match name {
            ENV_REST_API_URL => url.clone(),
            ENV_NODE_API_KEY => key.clone(),
            _ => None,
        };
        v.ok_or(VarError::NotPresent)
    }
}

fn client(server: &MockServer) -> SessionClient {
    SessionClient::from_lookup(vars(Some(&server.uri()), Some(KEY))).unwrap()
}

async fn serve(status: u16, body: Option<serde_json::Value>) -> MockServer {
    let server = MockServer::start().await;
    let mut resp = ResponseTemplate::new(status);
    if let Some(b) = body {
        resp = resp.set_body_json(b);
    }
    Mock::given(method("GET"))
        .and(path(format!("/api/ingest-nodes/live-sessions/{ID}")))
        .respond_with(resp)
        .mount(&server)
        .await;
    server
}

mod lookup;
mod plugin_session;
