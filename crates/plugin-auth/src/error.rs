// SPDX-License-Identifier: MIT
//! Typed results of an exchange. Every variant carries a status code or a
//! fixed text only: never any part of a body, URL, token or secret, so
//! `Debug` and `Display` are safe to log.

use std::fmt;
use std::time::Duration;

/// Why an exchange (or building the [`Client`](crate::Client)) failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    /// A setting is missing; names the environment variable.
    NotConfigured(&'static str),
    /// The plugin token could not be read.
    Token(TokenError),
    /// Plain `http://` to a host that is not a literal loopback IP, without
    /// `SWL_PLUGIN_ALLOW_HTTP=1`.
    InsecureUrl,
    /// The rest-api base URL is not `http(s)://host[:port][/path]` (or it
    /// has userinfo, a query or a fragment).
    BadUrl,
    /// 401: the token is dead (unknown, revoked or expired). Stop asking.
    Unauthorized,
    /// 403: the account has no access. Keep the token.
    Forbidden,
    /// 429, with the `Retry-After` header in whole seconds (capped at
    /// [`MAX_RETRY_AFTER`]), or `None` when it is missing or not an integer.
    RateLimited { retry_after: Option<Duration> },
    /// 404 on renew or end: the session is dead (every case is one 404).
    NotFound,
    /// 426 on create: this plugin build is below the rest-api's minimum
    /// (SWIRL-149). Only a new plugin (cloud OBS image) helps.
    UpdateRequired,
    /// Any other status (503 "no ingest configured", 5xx, an unexpected
    /// 2xx, any 3xx since redirects are never followed).
    UnexpectedStatus(u16),
    /// The answer is not what the contract says; names the field.
    BadAnswer(&'static str),
    /// The answer is larger than [`MAX_ANSWER_BYTES`].
    AnswerTooLarge,
    /// No HTTP answer (connect, timeout, TLS, broken HTTP).
    Transport(TransportKind),
}

/// Why the token could not be read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenError {
    /// The token file does not exist.
    MissingFile,
    /// The path is not a regular file (directory, FIFO, device).
    NotRegularFile,
    /// Group or others have a permission bit on the file.
    PermissionsTooOpen,
    /// The file is larger than [`MAX_TOKEN_FILE_BYTES`].
    TooLarge,
    /// Not `swlp_` + 43 base64url characters.
    BadFormat,
    /// Any other error opening or reading it.
    Io,
    /// The [`Worker`](crate::Worker)'s guard: this is the token a 401
    /// refused, so it is not sent again (no HTTP request is made).
    Refused,
}

/// The kind of a transport failure; the inner error is never kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportKind {
    /// Refused, unreachable, or the host name did not resolve.
    Connect,
    /// The connect or total timeout passed.
    Timeout,
    /// The TLS handshake failed (a certificate that does not verify, too).
    Tls,
    /// Anything else (the connection broke, not HTTP).
    Other,
}

/// The largest answer body read, in bytes (64 KiB).
pub const MAX_ANSWER_BYTES: usize = 64 * 1024;
/// The largest token file read, in bytes.
pub const MAX_TOKEN_FILE_BYTES: u64 = 512;
/// `Retry-After` is capped at one hour.
pub const MAX_RETRY_AFTER: Duration = Duration::from_secs(3600);

impl Error {
    /// A fixed text for the log.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::NotConfigured(_) => "not configured",
            Self::Token(e) => e.as_str(),
            Self::InsecureUrl => "plain http is only allowed to a loopback address",
            Self::BadUrl => "the rest-api URL must be http(s)://host[:port][/path]",
            Self::Unauthorized => "the plugin token was refused (401)",
            Self::Forbidden => "the account has no access (403)",
            Self::RateLimited { .. } => "rate limited (429)",
            Self::NotFound => "the session is gone (404)",
            Self::UpdateRequired => {
                "this plugin version is no longer supported (426); please update the plugin \
                 (a new cloud OBS image)"
            }
            Self::UnexpectedStatus(_) => "unexpected status",
            Self::BadAnswer(_) => "bad answer",
            Self::AnswerTooLarge => "answer too large",
            Self::Transport(k) => k.as_str(),
        }
    }
}

impl TokenError {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::MissingFile => "the plugin token file does not exist",
            Self::NotRegularFile => "the plugin token file is not a regular file",
            Self::PermissionsTooOpen => {
                "the plugin token file can be read by group or others (needs 0600 or 0400)"
            }
            Self::TooLarge => "the plugin token file is too large",
            Self::BadFormat => "the plugin token is not swlp_ + 43 base64url characters",
            Self::Io => "the plugin token file could not be read",
            Self::Refused => "the plugin token was refused before (401); waiting for a new token",
        }
    }
}

impl TransportKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Connect => "could not connect to the rest-api",
            Self::Timeout => "the rest-api did not answer in time",
            Self::Tls => "TLS with the rest-api failed",
            Self::Other => "the connection to the rest-api failed",
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotConfigured(var) => write!(f, "not configured: {var} is not set"),
            Self::RateLimited {
                retry_after: Some(d),
            } => write!(f, "rate limited (429), retry after {} s", d.as_secs()),
            Self::UnexpectedStatus(code) => write!(f, "unexpected status {code}"),
            Self::BadAnswer(field) => write!(f, "bad answer: {field}"),
            _ => f.write_str(self.as_str()),
        }
    }
}

impl fmt::Display for TokenError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl fmt::Display for TransportKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl std::error::Error for Error {}
impl std::error::Error for TokenError {}

impl From<TokenError> for Error {
    fn from(e: TokenError) -> Self {
        Self::Token(e)
    }
}

/// Maps a ureq error to a transport kind. The inner error (which can hold
/// a URL or a server's text) is dropped here.
pub(crate) fn transport(e: ureq::Error) -> Error {
    use std::io::ErrorKind as K;
    let kind = match &e {
        ureq::Error::Timeout(_) => TransportKind::Timeout,
        ureq::Error::HostNotFound | ureq::Error::ConnectionFailed => TransportKind::Connect,
        ureq::Error::Tls(_) | ureq::Error::Rustls(_) | ureq::Error::TlsRequired => {
            TransportKind::Tls
        }
        ureq::Error::BodyExceedsLimit(_) | ureq::Error::LargeResponseHeader(..) => {
            return Error::AnswerTooLarge;
        }
        ureq::Error::Io(io) => {
            if io
                .get_ref()
                .is_some_and(|inner| inner.is::<rustls::Error>())
            {
                TransportKind::Tls
            } else {
                match io.kind() {
                    K::TimedOut | K::WouldBlock => TransportKind::Timeout,
                    K::ConnectionRefused
                    | K::HostUnreachable
                    | K::NetworkUnreachable
                    | K::AddrNotAvailable => TransportKind::Connect,
                    _ => TransportKind::Other,
                }
            }
        }
        _ => TransportKind::Other,
    };
    Error::Transport(kind)
}

/// A read error from a response body: ureq wraps its own errors (a
/// timeout) in `io::Error`; unwrap them first.
pub(crate) fn body_read(e: std::io::Error) -> Error {
    transport(ureq::Error::from(e))
}
