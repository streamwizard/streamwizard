// SPDX-License-Identifier: MIT
//! The HTTPS client: the three plugin routes of plan §4.1 and the feed
//! list (SWIRL-229).
//!
//! Copies of secrets this crate cannot zeroize: ureq's request buffer and
//! the `HeaderValue` (an `http::Bytes`) hold the `Authorization` header,
//! and ureq's input buffer and rustls' record buffers hold the received
//! answer (with the session secret) until they are reused or freed. What
//! this crate owns (token, header text, answer body, secret) is in
//! zeroizing buffers. ureq logs headers redacted through the `log` crate,
//! and the plugin installs no `log` backend.

use std::fmt;
use std::io::{ErrorKind, Read};
use std::sync::Arc;

use ureq::http::header::{AUTHORIZATION, RETRY_AFTER};
use ureq::http::{HeaderValue, Response, StatusCode};
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
use ureq::{Agent, Body};
use zeroize::Zeroizing;

use crate::answer::{self, Feed, Renewal, Session};
use crate::config::{
    BaseUrl, Config, ENV_API_URL, ENV_TOKEN_FILE, WARN_PLAIN_HTTP, parse_base_url,
};
use crate::error::{Error, MAX_ANSWER_BYTES, MAX_RETRY_AFTER, TokenError, body_read, transport};
use crate::token::{FileTokenSource, TokenSource};

const USER_AGENT: &str = concat!("streamwizard-obs-plugin/", env!("CARGO_PKG_VERSION"));

/// The exchange client. Blocking: run it on the core's worker thread, never
/// on an OBS graphics, audio or UI thread.
///
/// The token is loaded from its [`TokenSource`] at each call. The HTTP
/// agent:
/// - takes **no proxy from the environment** (`proxy(None)`), so an
///   `HTTP_PROXY`, `HTTPS_PROXY` or `ALL_PROXY` in OBS's environment changes
///   nothing;
/// - follows **no redirects** (`max_redirects(0)`: a 3xx comes back as
///   [`Error::UnexpectedStatus`] and the token is never sent to the
///   target);
/// - is `https_only` unless the base URL is plain http that was allowed;
/// - returns every status as a response (`http_status_as_error(false)`);
/// - keeps no idle connections between calls (calls are hours apart);
/// - checks certificates with the system's trust store, crypto by ring.
pub struct Client {
    agent: Agent,
    base: BaseUrl,
    tokens: Arc<dyn TokenSource>,
}

impl fmt::Debug for Client {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Client")
            .field("plain_http", &self.base.plain_http)
            .finish_non_exhaustive()
    }
}

impl Client {
    /// The client with the cloud token file (`SWL_PLUGIN_TOKEN_FILE`) as
    /// its token source.
    pub fn new(config: Config) -> Result<Client, Error> {
        let path = config
            .token_file
            .clone()
            .ok_or(Error::NotConfigured(ENV_TOKEN_FILE))?;
        Self::with_token_source(config, Arc::new(FileTokenSource::new(path)))
    }

    /// The client with any token source. Checks the base URL (scheme,
    /// loopback rule) before any connection; reports the plain-http
    /// warning to the config's hook.
    pub fn with_token_source(
        config: Config,
        tokens: Arc<dyn TokenSource>,
    ) -> Result<Client, Error> {
        let url = config
            .api_url
            .as_deref()
            .ok_or(Error::NotConfigured(ENV_API_URL))?;
        let base = parse_base_url(url, config.allow_http)?;
        if base.needs_warning
            && let Some(warn) = &config.warn
        {
            warn(WARN_PLAIN_HTTP);
        }
        let tls = TlsConfig::builder()
            .provider(TlsProvider::Rustls)
            .root_certs(RootCerts::PlatformVerifier)
            .unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .build();
        let agent: Agent = Agent::config_builder()
            .https_only(!base.plain_http)
            .http_status_as_error(false)
            .max_redirects(0)
            .redirect_auth_headers(ureq::config::RedirectAuthHeaders::Never)
            .proxy(None)
            .timeout_connect(Some(config.connect_timeout))
            .timeout_global(Some(config.total_timeout))
            .max_idle_connections(0)
            .max_idle_connections_per_host(0)
            .max_response_header_size(16 * 1024)
            .user_agent(USER_AGENT)
            .accept("application/json")
            .tls_config(tls)
            .build()
            .into();
        Ok(Client {
            agent,
            base,
            tokens,
        })
    }

    /// `POST /api/obs-plugin/sessions`: a new session (it revokes the
    /// instance's open ones). 201 with the session.
    pub fn create_session(&self) -> Result<Session, Error> {
        let mut resp = self.post("/api/obs-plugin/sessions")?;
        match resp.status() {
            StatusCode::CREATED => answer::parse_session(&read_body(&mut resp)?),
            _ => Err(self.status_error(&resp)),
        }
    }

    /// `POST /api/obs-plugin/sessions/:id/renew`. 200 with the new expiry;
    /// [`Error::NotFound`] when the session is dead.
    pub fn renew_session(&self, session_id: u64) -> Result<Renewal, Error> {
        let mut resp = self.post(&format!("/api/obs-plugin/sessions/{session_id:016x}/renew"))?;
        match resp.status() {
            StatusCode::OK => answer::parse_renewal(&read_body(&mut resp)?, session_id),
            StatusCode::NOT_FOUND => Err(Error::NotFound),
            _ => Err(self.status_error(&resp)),
        }
    }

    /// `POST /api/obs-plugin/sessions/:id/end`. 204; [`Error::NotFound`]
    /// when it was already dead.
    pub fn end_session(&self, session_id: u64) -> Result<(), Error> {
        let resp = self.post(&format!("/api/obs-plugin/sessions/{session_id:016x}/end"))?;
        match resp.status() {
            StatusCode::NO_CONTENT => Ok(()),
            StatusCode::NOT_FOUND => Err(Error::NotFound),
            _ => Err(self.status_error(&resp)),
        }
    }

    /// `GET /api/obs-plugin/feeds` (SWIRL-229): the account's feeds. 200
    /// with `{"feeds":[{"id","name"}]}`.
    pub fn list_feeds(&self) -> Result<Vec<Feed>, Error> {
        let url = format!("{}/api/obs-plugin/feeds", self.base.prefix);
        let mut resp = self
            .agent
            .get(&url)
            .header(AUTHORIZATION, self.authorization()?)
            .call()
            .map_err(transport)?;
        match resp.status() {
            StatusCode::OK => answer::parse_feeds(&read_body(&mut resp)?),
            _ => Err(self.status_error(&resp)),
        }
    }

    /// One POST with an empty body and the token in the `Authorization`
    /// header (never in the URL).
    fn post(&self, route: &str) -> Result<Response<Body>, Error> {
        let url = format!("{}{route}", self.base.prefix);
        self.agent
            .post(&url)
            .header(AUTHORIZATION, self.authorization()?)
            .send_empty()
            .map_err(transport)
    }

    /// `Bearer <token>`, marked sensitive.
    fn authorization(&self) -> Result<HeaderValue, Error> {
        let token = self.tokens.load()?;
        let mut header = Zeroizing::new(String::with_capacity(7 + token.as_str().len()));
        header.push_str("Bearer ");
        header.push_str(token.as_str());
        // Token::parse allows only printable ASCII, so this cannot fail.
        let mut value = HeaderValue::from_str(&header).map_err(|_| TokenError::BadFormat)?;
        value.set_sensitive(true);
        Ok(value)
    }

    /// The error for a status the route does not expect. A 401 makes the
    /// token source forget the token.
    fn status_error(&self, resp: &Response<Body>) -> Error {
        match resp.status() {
            StatusCode::UNAUTHORIZED => {
                self.tokens.forget();
                Error::Unauthorized
            }
            StatusCode::FORBIDDEN => Error::Forbidden,
            StatusCode::UPGRADE_REQUIRED => Error::UpdateRequired,
            StatusCode::TOO_MANY_REQUESTS => Error::RateLimited {
                retry_after: resp
                    .headers()
                    .get(RETRY_AFTER)
                    .and_then(|v| parse_retry_after(v.as_bytes())),
            },
            s => Error::UnexpectedStatus(s.as_u16()),
        }
    }
}

/// `Retry-After` as whole seconds (the HTTP-date form is not used by the
/// rest-api and gives `None`), capped at one hour.
fn parse_retry_after(v: &[u8]) -> Option<std::time::Duration> {
    let v = v.trim_ascii();
    if v.is_empty() || !v.iter().all(u8::is_ascii_digit) {
        return None;
    }
    // All digits: only an overflow fails, and that is more than the cap.
    let secs = std::str::from_utf8(v)
        .ok()?
        .parse::<u64>()
        .unwrap_or(u64::MAX);
    Some(std::time::Duration::from_secs(secs).min(MAX_RETRY_AFTER))
}

/// The answer body, at most [`MAX_ANSWER_BYTES`], into one zeroizing
/// buffer that never reallocates. A larger `Content-Length` is refused
/// before reading; without one, one byte more than the limit is read to
/// tell.
fn read_body(resp: &mut Response<Body>) -> Result<Zeroizing<Vec<u8>>, Error> {
    if resp
        .body()
        .content_length()
        .is_some_and(|n| n > MAX_ANSWER_BYTES as u64)
    {
        return Err(Error::AnswerTooLarge);
    }
    let mut buf = Zeroizing::new(vec![0u8; MAX_ANSWER_BYTES + 1]);
    let mut reader = resp.body_mut().as_reader();
    let mut n = 0;
    while n < buf.len() {
        match reader.read(&mut buf[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(e) => return Err(body_read(e)),
        }
    }
    if n > MAX_ANSWER_BYTES {
        return Err(Error::AnswerTooLarge);
    }
    // Keeps the capacity, so the whole buffer is zeroed on drop.
    buf.truncate(n);
    Ok(buf)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::token::Token;
    use std::time::Duration;

    struct Fixed;
    impl TokenSource for Fixed {
        fn load(&self) -> Result<Token, TokenError> {
            Token::parse("swlp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")
        }
    }

    fn client(url: &str, allow_http: bool) -> Client {
        Client::with_token_source(Config::new(Some(url), allow_http, None), Arc::new(Fixed))
            .unwrap()
    }

    #[test]
    fn agent_settings() {
        for (url, allow, https_only) in [
            ("https://api.example", false, true),
            ("http://127.0.0.1:7100", false, false),
            ("http://192.0.2.1", true, false),
        ] {
            let c = client(url, allow);
            let cfg = c.agent.config();
            assert_eq!(cfg.https_only(), https_only, "{url}");
            assert!(cfg.proxy().is_none(), "no proxy from the environment");
            assert_eq!(cfg.max_redirects(), 0);
            assert!(!cfg.http_status_as_error());
            assert_eq!(cfg.max_idle_connections(), 0);
            assert_eq!(cfg.timeouts().connect, Some(Duration::from_secs(3)));
            assert_eq!(cfg.timeouts().global, Some(Duration::from_secs(10)));
        }
    }

    #[test]
    fn retry_after() {
        let s = |n| Some(Duration::from_secs(n));
        assert_eq!(parse_retry_after(b"30"), s(30));
        assert_eq!(parse_retry_after(b" 7 "), s(7));
        assert_eq!(parse_retry_after(b"0"), s(0));
        assert_eq!(parse_retry_after(b"3601"), s(3600));
        assert_eq!(parse_retry_after(b"99999999999999999999999"), s(3600));
        for bad in [
            &b""[..],
            b"-1",
            b"1.5",
            b"soon",
            b"Wed, 21 Oct 2026 07:28:00 GMT",
            b"1 2",
        ] {
            assert_eq!(parse_retry_after(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn not_configured() {
        let e = Client::new(Config::new(Some("https://api.example"), false, None)).unwrap_err();
        assert_eq!(e, Error::NotConfigured("SWL_PLUGIN_TOKEN_FILE"));
        let e =
            Client::with_token_source(Config::new(None, false, None), Arc::new(Fixed)).unwrap_err();
        assert_eq!(e, Error::NotConfigured("SWL_API_URL"));
    }

    /// A TLS server on 127.0.0.1:0 (rustls, ring) with a self-signed
    /// certificate for 127.0.0.1. Serves `conns` connections; for each it
    /// reports whether it ever read plaintext (an HTTP request).
    fn self_signed_server(conns: usize) -> (String, std::sync::mpsc::Receiver<bool>) {
        use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
        let ck = rcgen::generate_simple_self_signed(vec!["127.0.0.1".to_owned()]).unwrap();
        let cert = CertificateDer::from(ck.cert.der().to_vec());
        let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(ck.signing_key.serialize_der()));
        let server_config = Arc::new(
            rustls::ServerConfig::builder_with_provider(Arc::new(
                rustls::crypto::ring::default_provider(),
            ))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![cert], key)
            .unwrap(),
        );
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("https://{}", listener.local_addr().unwrap());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for _ in 0..conns {
                let (mut tcp, _) = listener.accept().unwrap();
                tcp.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut conn = rustls::ServerConnection::new(server_config.clone()).unwrap();
                let mut plaintext = false;
                while conn.complete_io(&mut tcp).is_ok_and(|io| io != (0, 0)) {
                    let mut buf = [0u8; 256];
                    if conn.reader().read(&mut buf).is_ok_and(|n| n > 0) {
                        plaintext = true;
                        break;
                    }
                }
                let _ = tx.send(plaintext);
            }
        });
        (url, rx)
    }

    /// Certificates are checked: a self-signed one gives a TLS transport
    /// error, rustls says why (the certificate, not the connection), and
    /// the server never reads a request (so never the token).
    #[test]
    fn self_signed_certificate_is_refused() {
        let (url, rx) = self_signed_server(2);
        let c = client(&url, false);
        assert_eq!(
            c.create_session().unwrap_err(),
            Error::Transport(crate::TransportKind::Tls)
        );
        assert!(!rx.recv_timeout(Duration::from_secs(5)).unwrap());

        // The same agent, the raw ureq error: a certificate error.
        let raw = c
            .agent
            .post(format!("{}/api/obs-plugin/sessions", c.base.prefix))
            .send_empty()
            .unwrap_err();
        let cert_error = match &raw {
            ureq::Error::Io(io) => io
                .get_ref()
                .and_then(|i| i.downcast_ref::<rustls::Error>())
                .is_some_and(|e| matches!(e, rustls::Error::InvalidCertificate(_))),
            ureq::Error::Rustls(e) => matches!(e, rustls::Error::InvalidCertificate(_)),
            _ => false,
        };
        assert!(cert_error, "{raw:?}");
        assert!(!rx.recv_timeout(Duration::from_secs(5)).unwrap());
    }
}
