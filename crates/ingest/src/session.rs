//! Stream session lookup against rest-api (SWIRL-46).
//!
//! The phone creates a session through rest-api and gets a `session_id` plus a
//! 256-bit `session_secret` (architecture §4.2). The ingest node fetches the
//! same session with `GET /api/ingest-nodes/live-sessions/:session_id`,
//! authenticated with its node API key as `Authorization: Bearer <key>` (the
//! header rest-api's `createNodeKeyAuth` checks).
//!
//! Plugin sessions (SWIRL-146, SWIRL-222) come the same way from
//! `GET /api/ingest-nodes/plugin-sessions/:session_id`
//! ([`SessionClient::lookup_plugin`]), with the same client, header,
//! timeouts, body limit and secret handling.
//!
//! Ingest sessions (SRT inputs SWIRL-413, phone sessions SWIRL-421) are
//! opened, ended and reported through the same client
//! (`/api/ingest-nodes/sessions` and `/session-stats`,
//! `session/ingest_sessions.rs`).
//!
//! Secret handling: the node API key and the session secret live in
//! `secrecy` types, are never formatted by `Debug` or `Display`, never go into
//! a URL, and no error message carries their value. The response body is read
//! into a zeroizing buffer and the secret is decoded straight into its
//! zeroizing box. Copies inside hyper's and serde_json's own buffers are
//! outside our control; this is best effort, not a guarantee.

use std::env::VarError;
use std::fmt;
use std::str::FromStr;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use protocol::reliability::{PLUGIN_MAX_LATENCY_US, PLUGIN_MIN_LATENCY_US};
use reqwest::header::{ACCEPT, AUTHORIZATION, HeaderValue, RETRY_AFTER};
use reqwest::{StatusCode, Url};
use secrecy::{ExposeSecret, SecretBox, SecretString};
use serde::Deserialize;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tracing::{debug, warn};
use zeroize::Zeroizing;

use crate::keyring::MAX_SESSION_LIFETIME;
use crate::outage::OutageThresholds;

mod client;
mod ingest_sessions;
#[cfg(test)]
mod tests;
mod wire;

pub(crate) use ingest_sessions::{MAX_ROWS_PER_CALL, SessionLookup, StatsRow};

use wire::{parse_plugin_session, parse_session};

/// Environment variable holding the rest-api base URL, e.g. `http://localhost:8080`.
pub const ENV_REST_API_URL: &str = "SWL_REST_API_URL";
/// Environment variable holding this node's API key.
pub const ENV_NODE_API_KEY: &str = "SWL_NODE_API_KEY";

/// Length of the session secret in bytes (256 bits).
pub const SESSION_SECRET_LEN: usize = 32;
/// Length of the secret as base64url without padding.
const SESSION_SECRET_B64_LEN: usize = 43;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
/// Longest a [`SessionClient::lookup`] takes before it fails: the whole
/// request, connect to the end of the body (reqwest's total timeout).
pub(crate) const LOOKUP_TIMEOUT: Duration = REQUEST_TIMEOUT;
/// A session response is a few hundred bytes; anything far larger is wrong.
const MAX_BODY_BYTES: usize = 64 * 1024;

// ---------------------------------------------------------------------------
// SessionId

/// 64-bit wire session id. Text form is exactly 16 lowercase hex characters.
/// Zero is never issued by rest-api and is rejected.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct SessionId(u64);

impl SessionId {
    /// Wraps a wire id. Returns `None` for zero.
    pub fn new(raw: u64) -> Option<Self> {
        (raw != 0).then_some(Self(raw))
    }

    pub fn get(self) -> u64 {
        self.0
    }
}

impl fmt::Display for SessionId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:016x}", self.0)
    }
}

impl fmt::Debug for SessionId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "SessionId({self})")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("session id must be 16 lowercase hex characters and not all zero")]
pub struct ParseSessionIdError;

impl FromStr for SessionId {
    type Err = ParseSessionIdError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let ok = s.len() == 16 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
        if !ok {
            return Err(ParseSessionIdError);
        }
        let raw = u64::from_str_radix(s, 16).map_err(|_| ParseSessionIdError)?;
        Self::new(raw).ok_or(ParseSessionIdError)
    }
}

// ---------------------------------------------------------------------------
// Session

/// A live session as rest-api returns it to the ingest node.
pub struct Session {
    pub id: SessionId,
    /// HKDF input key material for the per-direction keys (architecture §4.3).
    pub secret: SecretBox<[u8; SESSION_SECRET_LEN]>,
    pub protocol_version: u8,
    pub user_id: String,
    pub stream_key_id: String,
    /// Keys the media is published under for OBS pull. Debug shows only the count.
    pub output_keys: Zeroizing<Vec<String>>,
    /// When rest-api created the session. `None` when the response has no
    /// `created_at` (a rest-api older than SWIRL-132): the key ring then
    /// refuses to derive the session's keys (fails closed, §4.3).
    pub created_at: Option<OffsetDateTime>,
    /// At most [`MAX_SESSION_LIFETIME`] after the lookup: a later one is
    /// clamped (see [`SessionClient::lookup`]).
    pub expires_at: OffsetDateTime,
    /// rest-api's `expires_at` was more than [`MAX_SESSION_LIFETIME`] ahead
    /// and `expires_at` is the clamped value. Each lookup then moves it on
    /// by the time since the last one, so a re-check does not report that
    /// as a renewal (SWIRL-140).
    pub expires_at_clamped: bool,
    /// The session's latency budget in milliseconds (SWIRL-133): the phone
    /// takes the same value from its create-session response, so both ends
    /// use one budget. `None` when the lookup has no `latency_ms` (a
    /// rest-api older than SWIRL-133): the ingest then falls back to
    /// `SWL_LATENCY_MS`. Not range-checked here; the server refuses a
    /// session outside 800..=10000.
    pub latency_ms: Option<u32>,
    /// Auto-grow cap in milliseconds (SWIRL-375, opt-in): the delay may grow
    /// up to this during an outage, never shrinks by itself. `None`: the
    /// delay is fixed. The server refuses a session unless
    /// `latency_ms <= latency_max_ms <= 10000`.
    pub latency_max_ms: Option<u32>,
    /// The streamer's maximum video bitrate (SWIRL-118; rest-api does not
    /// send it yet): the ceiling of the session's bitrate control (§4.7).
    /// Absent, null or not a whole number of kbit/s: the ingest uses
    /// `SWL_BITRATE_MAX_KBPS`. The range is checked by the server, which
    /// falls back to the env default too (a session is never refused for
    /// it).
    pub max_bitrate_kbps: MaxBitrate,
    /// The streamer's outage thresholds (SWIRL-40): `outage_degraded_ms`,
    /// `outage_down_ms`, `outage_back_ms`, each optional. Absent: the
    /// defaults; any one not a whole number or out of range
    /// ([`OutageThresholds::from_lookup`]): the defaults for all three
    /// and a warning (the lookup never fails for them).
    pub outage: OutageThresholds,
}

/// A session lookup's `max_bitrate_kbps` (see [`Session::max_bitrate_kbps`]).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum MaxBitrate {
    /// No field, or `null`.
    #[default]
    Absent,
    Kbps(u32),
    /// Present but not a whole number that fits `u32` (a string, negative,
    /// fractional, too big).
    Invalid,
}

impl MaxBitrate {
    fn from_json(v: Option<serde_json::Value>) -> Self {
        match v {
            None | Some(serde_json::Value::Null) => Self::Absent,
            Some(serde_json::Value::Number(n)) => n
                .as_u64()
                .and_then(|k| u32::try_from(k).ok())
                .map_or(Self::Invalid, Self::Kbps),
            Some(_) => Self::Invalid,
        }
    }
}

impl fmt::Debug for Session {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Session")
            .field("id", &self.id)
            .field("secret", &"[REDACTED]")
            .field("protocol_version", &self.protocol_version)
            .field("user_id", &self.user_id)
            .field("stream_key_id", &self.stream_key_id)
            .field(
                "output_keys",
                &format_args!("[{} redacted]", self.output_keys.len()),
            )
            .field("created_at", &self.created_at)
            .field("expires_at", &self.expires_at)
            .field("expires_at_clamped", &self.expires_at_clamped)
            .field("latency_ms", &self.latency_ms)
            .field("latency_max_ms", &self.latency_max_ms)
            .field("max_bitrate_kbps", &self.max_bitrate_kbps)
            .field("outage", &self.outage)
            .finish()
    }
}

/// A plugin session as rest-api returns it to the ingest node (SWIRL-146,
/// plan §4.5): shaped like [`Session`], every field required.
pub struct PluginSession {
    pub id: SessionId,
    /// HKDF input key material (`Role::PluginServer` keys, §4.3).
    pub secret: SecretBox<[u8; SESSION_SECRET_LEN]>,
    pub protocol_version: u8,
    pub user_id: String,
    /// The OBS instance the session belongs to (the unit of revocation).
    pub instance_id: String,
    /// The account's output keys: the keys this plugin may subscribe to.
    /// Debug shows only the count.
    pub output_keys: Zeroizing<Vec<String>>,
    /// The account's feeds (SWIRL-228): a slot may be subscribed by a feed
    /// id instead of its output key. Missing in rest-api before SWIRL-227
    /// (empty). Debug shows only the count.
    pub feeds: Vec<FeedRef>,
    /// When rest-api created the session (the restart rule, §4.3).
    pub created_at: OffsetDateTime,
    /// At most [`MAX_SESSION_LIFETIME`] after the lookup (clamped as for
    /// phone sessions).
    pub expires_at: OffsetDateTime,
    /// `expires_at` is the 24 h clamp (see [`Session::expires_at_clamped`]).
    pub expires_at_clamped: bool,
    /// The connection's latency budget, 100..=2000 ms (checked here: a
    /// lookup outside the range is [`LookupError::BadLatency`]).
    pub latency_ms: u32,
    /// The plugin's build (`client_build`, SWIRL-327): missing, null or
    /// not `x.y.z` is [`crate::features::UNKNOWN_BUILD`].
    pub client_build: protocol::ClientVersion,
}

impl fmt::Debug for PluginSession {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PluginSession")
            .field("id", &self.id)
            .field("secret", &"[REDACTED]")
            .field("protocol_version", &self.protocol_version)
            .field("user_id", &self.user_id)
            .field("instance_id", &self.instance_id)
            .field(
                "output_keys",
                &format_args!("[{} redacted]", self.output_keys.len()),
            )
            .field("feeds", &format_args!("[{} redacted]", self.feeds.len()))
            .field("created_at", &self.created_at)
            .field("expires_at", &self.expires_at)
            .field("expires_at_clamped", &self.expires_at_clamped)
            .field("latency_ms", &self.latency_ms)
            .field("client_build", &self.client_build)
            .finish()
    }
}

/// One feed of a plugin session's account (SWIRL-228): its id (not a
/// secret) and its output key (a secret). No `Debug`.
#[derive(Clone, PartialEq, Eq, serde::Deserialize)]
pub struct FeedRef {
    pub id: String,
    pub output_key: String,
}

// ---------------------------------------------------------------------------
// Errors

/// Configuration problems. Messages name the variable, never its value.
#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("environment variable {var} is not set")]
    Missing { var: &'static str },
    #[error("environment variable {var} is invalid: {reason}")]
    Invalid {
        var: &'static str,
        reason: &'static str,
    },
    #[error("failed to build the HTTP client")]
    Client(#[source] reqwest::Error),
}

/// Why `session_secret` was rejected. Carries no part of the value.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum SecretFormatError {
    #[error("session_secret has the wrong length (expected 32 bytes as base64url without padding)")]
    WrongLength,
    #[error("session_secret is not valid base64url without padding")]
    InvalidBase64,
}

/// Where a rest-api response body stopped being the contract's JSON.
///
/// The errors keep this instead of the `serde_json::Error`. serde_json's
/// message quotes a wrongly typed value (`invalid type: string "…", expected
/// a sequence`); when that value sits in `output_keys` it is an output key,
/// and the message would carry it into every log line, `Debug` output and
/// error chain built from the error (SWIRL-266). Line and column carry no
/// part of the body.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BodyPosition {
    line: usize,
    column: usize,
}

impl From<serde_json::Error> for BodyPosition {
    fn from(e: serde_json::Error) -> Self {
        Self {
            line: e.line(),
            column: e.column(),
        }
    }
}

impl fmt::Display for BodyPosition {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "line {}, column {}", self.line, self.column)
    }
}

#[derive(Debug, thiserror::Error)]
pub enum LookupError {
    /// Connect, timeout or transport failure. reqwest errors carry the URL,
    /// which holds only the base URL and the session id.
    #[error("request to rest-api failed")]
    Request(#[source] reqwest::Error),
    /// rest-api rejected this node's API key (401/403).
    #[error("rest-api rejected the node API key (HTTP {0})")]
    Unauthorized(StatusCode),
    /// This node exceeded rest-api's lookup miss limit.
    #[error("rest-api rate limited this node")]
    RateLimited { retry_after: Option<Duration> },
    #[error("unexpected HTTP status {0} from rest-api")]
    UnexpectedStatus(StatusCode),
    #[error("session response body is larger than {MAX_BODY_BYTES} bytes")]
    BodyTooLarge,
    /// The body is not the expected JSON shape. Only the place is kept
    /// ([`BodyPosition`]), never serde_json's own error: its message quotes
    /// a wrongly typed value, and in `output_keys` that is an output key.
    #[error("session response is not valid JSON for the contract ({0})")]
    InvalidBody(BodyPosition),
    #[error(transparent)]
    InvalidSecret(SecretFormatError),
    #[error("session response has an invalid session_id")]
    InvalidSessionId,
    #[error("session response is for a different session id")]
    SessionIdMismatch,
    #[error("session response has an invalid expires_at timestamp")]
    InvalidExpiry,
    #[error("session response has an invalid created_at timestamp")]
    InvalidCreatedAt,
    /// rest-api answers 404 for expired sessions, so a 200 with a past expiry
    /// means clock skew or a server bug. Reported as an error, not `None`, so
    /// the caller can tell it apart from "not found" in its logs.
    #[error("session response is already expired")]
    Expired,
    /// A plugin session's `latency_ms` outside 100..=2000 (rest-api's
    /// `LIVE_PLUGIN_LATENCY_MS` misconfigured?). The session is refused,
    /// not clamped: the plugin uses the value as it is.
    #[error("plugin session latency_ms {0} is outside 100..=2000")]
    BadLatency(u32),
}

impl LookupError {
    /// The error with its causes, for a log line. Every log line built from
    /// a `LookupError` uses this. A body that is not the contract's JSON
    /// gives only the line and column ([`BodyPosition`]): no variant keeps
    /// serde_json's message, which quotes a wrongly typed value (an output
    /// key, for one).
    pub fn log_text(&self) -> String {
        crate::error_chain(self)
    }
}

// ---------------------------------------------------------------------------
// Client

/// Looks up sessions for this ingest node.
pub struct SessionClient {
    http: reqwest::Client,
    base_url: Url,
    node_api_key: SecretString,
}

impl fmt::Debug for SessionClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SessionClient")
            .field("base_url", &self.base_url.as_str())
            .field("node_api_key", &"[REDACTED]")
            .finish()
    }
}

/// A base URL for one of the node's HTTP clients (`var` names the setting
/// in errors): http(s), a host, no credentials, query or fragment.
pub(crate) fn parse_base_url(raw: &str, var: &'static str) -> Result<Url, ConfigError> {
    let invalid = |reason| ConfigError::Invalid { var, reason };
    // The url crate's parse errors don't echo the input, but use fixed
    // reasons anyway so nothing about the value reaches a log.
    let url = Url::parse(raw).map_err(|_| invalid("not a valid URL"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(invalid("scheme must be http or https"));
    }
    if url.cannot_be_a_base() || url.host().is_none() {
        return Err(invalid("URL has no host"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(invalid("credentials do not belong in the URL"));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(invalid("URL must not have a query or fragment"));
    }
    Ok(url)
}

fn parse_node_api_key(raw: &str) -> Result<SecretString, ConfigError> {
    let invalid = |reason| ConfigError::Invalid {
        var: ENV_NODE_API_KEY,
        reason,
    };
    // rest-api trims the bearer token too; this tolerates a trailing newline.
    let key = raw.trim();
    if key.is_empty() {
        return Err(invalid("empty"));
    }
    if !key.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(invalid("must be printable ASCII without spaces"));
    }
    Ok(SecretString::from(key))
}

fn parse_retry_after(value: Option<&HeaderValue>) -> Option<Duration> {
    let secs: u64 = value?.to_str().ok()?.trim().parse().ok()?;
    Some(Duration::from_secs(secs))
}

/// Decodes base64url (no padding) of exactly 32 bytes straight into a
/// zeroizing box. Errors carry no part of the input.
pub(crate) fn decode_secret(
    encoded: &str,
) -> Result<SecretBox<[u8; SESSION_SECRET_LEN]>, SecretFormatError> {
    if encoded.len() != SESSION_SECRET_B64_LEN {
        return Err(SecretFormatError::WrongLength);
    }
    let mut result = Ok(0);
    let secret = SecretBox::init_with_mut(|buf: &mut [u8; SESSION_SECRET_LEN]| {
        result = URL_SAFE_NO_PAD.decode_slice(encoded, buf);
    });
    match result {
        Ok(SESSION_SECRET_LEN) => Ok(secret),
        Ok(_) | Err(base64::DecodeSliceError::OutputSliceTooSmall) => {
            Err(SecretFormatError::WrongLength)
        }
        Err(base64::DecodeSliceError::DecodeError(_)) => Err(SecretFormatError::InvalidBase64),
    }
}

/// `session_secret` field: accepts any JSON string and decodes it in place,
/// so a malformed secret never ends up quoted in a serde_json error.
pub(crate) struct SecretField(
    pub(crate) Result<SecretBox<[u8; SESSION_SECRET_LEN]>, SecretFormatError>,
);

impl<'de> Deserialize<'de> for SecretField {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Visitor;
        impl serde::de::Visitor<'_> for Visitor {
            type Value = SecretField;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a base64url string")
            }
            fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<SecretField, E> {
                Ok(SecretField(decode_secret(v)))
            }
        }
        deserializer.deserialize_str(Visitor)
    }
}
