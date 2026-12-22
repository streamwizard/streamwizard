// SPDX-License-Identifier: MIT
//! The exchange client against a local mock rest-api (plain http on
//! loopback, port 0). No environment variables are set: every client is
//! built from values.

mod exchange_feeds;
mod exchange_limits;
mod exchange_token_file;
mod mock;

use std::fs;
use std::io::ErrorKind;
use std::net::TcpListener;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use mock::{Mock, Reply, json, response, response_until_close};
use plugin_auth::{
    Client, Config, Error, FileTokenSource, IngestEndpoint, MAX_ANSWER_BYTES, Token, TokenError,
    TokenSource, TransportKind,
};

const TOKEN: &str = "swlp_Q0ZHSEpLTE1OUFFSU1RVVldYWVpbXF1eX2BhYmNkZWY";
const TOKEN_B: &str = "swlp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
/// 32 bytes 0x00..0x1f as base64url.
const SECRET: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
const SECRET_HEX: &str = "000102030405060708090a0b0c0d0e0f";

fn session_json(patch: impl FnOnce(&mut serde_json::Value)) -> String {
    let mut v = serde_json::json!({
        "session_id": "00000000000000a1",
        "session_secret": SECRET,
        "protocol_version": 1,
        "ingest": [{"host": "ingest.example", "port": 7001}, {"host": "10.0.0.2", "port": 7002}],
        "expires_at": "2026-11-27T10:00:00.000Z",
        "expires_in": 86400,
        "latency_ms": 300,
        "instance": {"id": "6f1c2b9e-0000-4000-8000-000000000001", "name": "Cloud OBS 1"},
        "account": {"display_name": "Streamer Ä"},
        "unknown_field": {"ignored": true}
    });
    patch(&mut v);
    v.to_string()
}

/// A token source with a fixed token that counts `forget` calls.
#[derive(Default)]
struct Fixed {
    forgot: AtomicUsize,
}

impl TokenSource for Fixed {
    fn load(&self) -> Result<Token, TokenError> {
        Token::parse(TOKEN)
    }
    fn forget(&self) {
        self.forgot.fetch_add(1, Ordering::SeqCst);
    }
}

fn config(url: &str) -> Config {
    Config::new(Some(url), false, None)
        .with_timeouts(Duration::from_secs(2), Duration::from_secs(5))
}

fn client(url: &str) -> (Client, Arc<Fixed>) {
    let tokens = Arc::new(Fixed::default());
    let c = Client::with_token_source(config(url), tokens.clone()).unwrap();
    (c, tokens)
}

fn create_with(reply: Vec<u8>) -> Result<plugin_auth::Session, Error> {
    let m = Mock::once(reply);
    client(&m.url()).0.create_session()
}

// ---- results -------------------------------------------------------------

#[test]
fn create_session_returns_every_field() {
    let m = Mock::once(json(201, &session_json(|_| {})));
    let (c, tokens) = client(&m.url());
    let s = c.create_session().unwrap();
    assert_eq!(s.session_id, 0xa1);
    let want: Vec<u8> = (0..32).collect();
    assert_eq!(&s.secret()[..], &want[..]);
    assert_eq!(s.protocol_version, 1);
    assert_eq!(
        s.ingest,
        vec![
            IngestEndpoint {
                host: "ingest.example".into(),
                port: 7001
            },
            IngestEndpoint {
                host: "10.0.0.2".into(),
                port: 7002
            },
        ]
    );
    assert_eq!(s.expires_at, "2026-11-27T10:00:00.000Z");
    assert_eq!(s.expires_in, Duration::from_secs(86_400));
    assert_eq!(s.latency_ms, 300);
    assert_eq!(s.instance.id, "6f1c2b9e-0000-4000-8000-000000000001");
    assert_eq!(s.instance.name, "Cloud OBS 1");
    assert_eq!(s.account.display_name, "Streamer Ä");
    assert_eq!(tokens.forgot.load(Ordering::SeqCst), 0);

    // The request: POST, exact path, the token only in the header.
    let r = m.request();
    assert_eq!(r.method, "POST");
    assert_eq!(r.target, "/api/obs-plugin/sessions");
    assert_eq!(r.header("authorization"), Some(&*format!("Bearer {TOKEN}")));
    // The build the rest-api's minimum-version check reads (SWIRL-149).
    assert_eq!(
        r.header("user-agent"),
        Some(concat!(
            "streamwizard-obs-plugin/",
            env!("CARGO_PKG_VERSION")
        ))
    );
    assert!(r.body.is_empty());
    assert!(!r.target.contains("swlp_"));
    let raw = String::from_utf8_lossy(&r.raw);
    assert_eq!(raw.matches(TOKEN).count(), 1, "the token is sent once");
    assert!(m.no_more_requests());
}

#[test]
fn base_url_path_is_kept() {
    let m = Mock::once(json(201, &session_json(|_| {})));
    let (c, _) = client(&format!("{}/rest/", m.url()));
    c.create_session().unwrap();
    assert_eq!(m.request().target, "/rest/api/obs-plugin/sessions");
}

#[test]
fn create_session_error_statuses() {
    // 401: the token is dead, and the source is told to forget it.
    let m = Mock::once(json(401, r#"{"error":"unauthorized"}"#));
    let (c, tokens) = client(&m.url());
    assert_eq!(c.create_session().unwrap_err(), Error::Unauthorized);
    assert_eq!(tokens.forgot.load(Ordering::SeqCst), 1);

    let m = Mock::once(json(403, r#"{"error":"no access"}"#));
    let (c, tokens) = client(&m.url());
    assert_eq!(c.create_session().unwrap_err(), Error::Forbidden);
    assert_eq!(
        tokens.forgot.load(Ordering::SeqCst),
        0,
        "403 keeps the token"
    );

    let limited =
        |headers: &[(&str, &str)]| create_with(response(429, headers, b"{}")).unwrap_err();
    assert_eq!(
        limited(&[("Retry-After", "30")]),
        Error::RateLimited {
            retry_after: Some(Duration::from_secs(30))
        }
    );
    assert_eq!(
        limited(&[("Retry-After", "86400")]),
        Error::RateLimited {
            retry_after: Some(Duration::from_secs(3600))
        }
    );
    assert_eq!(limited(&[]), Error::RateLimited { retry_after: None });
    assert_eq!(
        limited(&[("Retry-After", "soon")]),
        Error::RateLimited { retry_after: None }
    );
    assert_eq!(
        limited(&[("Retry-After", "Fri, 27 Nov 2026 10:00:00 GMT")]),
        Error::RateLimited { retry_after: None }
    );

    let m = Mock::once(json(426, r#"{"error":"Update required"}"#));
    let (c, tokens) = client(&m.url());
    assert_eq!(c.create_session().unwrap_err(), Error::UpdateRequired);
    assert_eq!(
        tokens.forgot.load(Ordering::SeqCst),
        0,
        "426 keeps the token"
    );

    for status in [503, 500, 502, 200, 204, 400, 404] {
        assert_eq!(
            create_with(json(status, r#"{"error":"x"}"#)).unwrap_err(),
            Error::UnexpectedStatus(status),
            "{status}"
        );
    }
}

#[test]
fn renew_session() {
    let m = Mock::once(json(
        200,
        r#"{"session_id":"00000000000000a1","expires_at":"2026-11-28T10:00:00.000Z","expires_in":86400,"x":1}"#,
    ));
    let (c, _) = client(&m.url());
    let r = c.renew_session(0xa1).unwrap();
    assert_eq!(r.session_id, 0xa1);
    assert_eq!(r.expires_at, "2026-11-28T10:00:00.000Z");
    assert_eq!(r.expires_in, Duration::from_secs(86_400));
    let req = m.request();
    assert_eq!(req.method, "POST");
    assert_eq!(
        req.target,
        "/api/obs-plugin/sessions/00000000000000a1/renew"
    );
    assert_eq!(
        req.header("authorization"),
        Some(&*format!("Bearer {TOKEN}"))
    );

    let m = Mock::once(json(404, r#"{"error":"not found"}"#));
    assert_eq!(
        client(&m.url()).0.renew_session(0xa1).unwrap_err(),
        Error::NotFound
    );

    let m = Mock::once(response(429, &[("Retry-After", "5")], b""));
    assert_eq!(
        client(&m.url()).0.renew_session(0xa1).unwrap_err(),
        Error::RateLimited {
            retry_after: Some(Duration::from_secs(5))
        }
    );

    let m = Mock::once(json(401, "{}"));
    let (c, tokens) = client(&m.url());
    assert_eq!(c.renew_session(0xa1).unwrap_err(), Error::Unauthorized);
    assert_eq!(tokens.forgot.load(Ordering::SeqCst), 1);

    // A renewal of another session is a bad answer.
    let m = Mock::once(json(
        200,
        r#"{"session_id":"00000000000000a2","expires_at":"2026-11-28T10:00:00.000Z","expires_in":86400}"#,
    ));
    assert_eq!(
        client(&m.url()).0.renew_session(0xa1).unwrap_err(),
        Error::BadAnswer("session_id")
    );
}

#[test]
fn end_session() {
    let m = Mock::once(response(204, &[], b""));
    let (c, _) = client(&m.url());
    c.end_session(0x0123_4567_89ab_cdef).unwrap();
    let req = m.request();
    assert_eq!(req.method, "POST");
    assert_eq!(req.target, "/api/obs-plugin/sessions/0123456789abcdef/end");
    assert_eq!(
        req.header("authorization"),
        Some(&*format!("Bearer {TOKEN}"))
    );

    let m = Mock::once(json(404, "{}"));
    assert_eq!(
        client(&m.url()).0.end_session(1).unwrap_err(),
        Error::NotFound
    );

    let m = Mock::once(json(200, "{}"));
    assert_eq!(
        client(&m.url()).0.end_session(1).unwrap_err(),
        Error::UnexpectedStatus(200)
    );
}

#[test]
fn transport_errors() {
    // A closed port.
    let port = {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let (c, _) = client(&format!("http://127.0.0.1:{port}"));
    assert_eq!(
        c.create_session().unwrap_err(),
        Error::Transport(TransportKind::Connect)
    );

    // A server that never answers: the total timeout ends it.
    let m = Mock::start(vec![Reply::Hang]);
    let tokens = Arc::new(Fixed::default());
    let cfg = Config::new(Some(&m.url()), false, None)
        .with_timeouts(Duration::from_secs(2), Duration::from_millis(300));
    let c = Client::with_token_source(cfg, tokens).unwrap();
    let t0 = Instant::now();
    assert_eq!(
        c.create_session().unwrap_err(),
        Error::Transport(TransportKind::Timeout)
    );
    assert!(t0.elapsed() < Duration::from_secs(3), "{:?}", t0.elapsed());
    m.request();

    // A body that stops halfway: the total timeout covers the body too.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    std::thread::spawn(move || {
        use std::io::{Read, Write};
        let (mut s, _) = listener.accept().unwrap();
        let mut buf = [0u8; 4096];
        let _ = s.read(&mut buf);
        let _ = s.write_all(b"HTTP/1.1 201 Created\r\nContent-Length: 1000\r\n\r\n{\"session_id\"");
        std::thread::sleep(Duration::from_secs(3));
    });
    let cfg = Config::new(Some(&format!("http://{addr}")), false, None)
        .with_timeouts(Duration::from_secs(2), Duration::from_millis(300));
    let c = Client::with_token_source(cfg, Arc::new(Fixed::default())).unwrap();
    let t0 = Instant::now();
    assert_eq!(
        c.create_session().unwrap_err(),
        Error::Transport(TransportKind::Timeout)
    );
    assert!(t0.elapsed() < Duration::from_secs(2), "{:?}", t0.elapsed());

    // Not HTTP at all.
    let m = Mock::once(b"SSH-2.0-OpenSSH_9.6\r\n".to_vec());
    assert_eq!(
        client(&m.url()).0.create_session().unwrap_err(),
        Error::Transport(TransportKind::Other)
    );
}

// ---- secret hygiene ------------------------------------------------------

fn assert_clean(text: &str) {
    for needle in [TOKEN, &TOKEN[5..], SECRET, SECRET_HEX, "MARKER"] {
        assert!(!text.contains(needle), "{needle} leaked into {text:?}");
    }
}

#[test]
fn nothing_secret_is_printed() {
    let m = Mock::once(json(201, &session_json(|_| {})));
    let (c, _) = client(&m.url());
    let s = c.create_session().unwrap();
    assert_clean(&format!("{s:?}"));
    assert_clean(&format!("{s:#?}"));
    // The secret bytes in any Debug form.
    assert!(!format!("{s:?}").contains("[0, 1, 2, 3"));
    assert_clean(&format!("{c:?}"));
    assert_clean(&format!("{:?}", Token::parse(TOKEN).unwrap()));
    assert_clean(&format!("{:?}", config(&m.url())));
    let cfg = Config::new(
        Some(&format!("https://{TOKEN}@MARKER.example")),
        false,
        None,
    );
    assert_clean(&format!("{cfg:?}"));
    assert_clean(&format!("{:?}", FileTokenSource::new("/run/swl/token")));

    // Every error, in Debug and Display.
    let errors = [
        Error::NotConfigured("SWL_API_URL"),
        Error::Token(TokenError::BadFormat),
        Error::InsecureUrl,
        Error::BadUrl,
        Error::Unauthorized,
        Error::Forbidden,
        Error::RateLimited {
            retry_after: Some(Duration::from_secs(3)),
        },
        Error::NotFound,
        Error::UnexpectedStatus(503),
        Error::BadAnswer("session_secret"),
        Error::AnswerTooLarge,
        Error::Transport(TransportKind::Tls),
    ];
    for e in errors {
        assert_clean(&format!("{e:?} {e}"));
    }

    // A bad body with a marker (and the secret) never shows up in the
    // error.
    for body in [
        format!(r#"{{"session_id": "MARKER", "session_secret": "{SECRET}"}}"#),
        format!(r#"{{"MARKER": "{SECRET}" "#),
        session_json(|v| v["session_secret"] = "MARKERMARKER".into()),
        session_json(|v| v["account"]["display_name"] = serde_json::json!({"MARKER": SECRET})),
    ] {
        let e = create_with(json(201, &body)).unwrap_err();
        assert!(matches!(e, Error::BadAnswer(_)), "{e:?}");
        assert_clean(&format!("{e:?} {e}"));
    }
    // Nor does an error body.
    let e = create_with(json(500, &format!(r#"{{"error":"MARKER {TOKEN}"}}"#))).unwrap_err();
    assert_clean(&format!("{e:?} {e}"));
    // Nor a refused URL.
    let cfg = Config::new(
        Some(&format!("https://x:{TOKEN}@MARKER.example")),
        false,
        None,
    );
    let e = Client::with_token_source(cfg, Arc::new(Fixed::default())).unwrap_err();
    assert_clean(&format!("{e:?} {e}"));
}
