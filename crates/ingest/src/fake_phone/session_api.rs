use super::*;

// ---------------------------------------------------------------------------
// Session from rest-api

/// The phone's latency budget when the create-session response has no
/// `latency_ms` (a rest-api older than SWIRL-133): the app's fallback too.
pub const FALLBACK_LATENCY_US: u64 = DEFAULT_LATENCY_US;

/// A session as `POST /api/live/sessions` returns it to the phone. The
/// secret never appears in `Debug`.
pub struct IssuedSession {
    pub id: SessionId,
    pub secret: SecretBox<[u8; SESSION_SECRET_LEN]>,
    pub protocol_version: u8,
    pub ingest: Vec<(String, u16)>,
    pub expires_at: OffsetDateTime,
    /// Time left at `answered` (SWIRL-140): the response's `expires_in`,
    /// or `expires_at` - now (at least 0) from a rest-api without it.
    pub expires_in: Duration,
    /// When the response arrived (monotonic), the zero of `expires_in`.
    pub answered: Instant,
    /// The session's latency budget (SWIRL-133), 800..=10000 ms; the ingest
    /// gets the same value from its lookup. `None` when the response has
    /// none (an older rest-api): see [`Self::latency_us`].
    pub latency_ms: Option<u32>,
    /// Auto-grow cap (SWIRL-375): the ingest may grow its budget up to
    /// this, so the sender keeps its retransmit budget there.
    pub latency_max_ms: Option<u32>,
}

impl IssuedSession {
    /// The budget this session's sender uses: `latency_max_ms` when the
    /// delay may grow (SWIRL-375), else the session's `latency_ms`, else
    /// [`FALLBACK_LATENCY_US`].
    pub fn latency_us(&self) -> u64 {
        self.latency_max_ms
            .or(self.latency_ms)
            .map_or(FALLBACK_LATENCY_US, |ms| u64::from(ms) * 1000)
    }

    /// When this session expires, for [`FakePhoneConfig::session_expiry`].
    pub fn expiry(&self) -> SessionExpiry {
        SessionExpiry {
            answered: self.answered,
            expires_in: self.expires_in,
        }
    }
}

/// A session's expiry on the monotonic clock: `expires_in` from `answered`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionExpiry {
    pub answered: Instant,
    pub expires_in: Duration,
}

impl fmt::Debug for IssuedSession {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("IssuedSession")
            .field("id", &self.id)
            .field("secret", &"[REDACTED]")
            .field("protocol_version", &self.protocol_version)
            .field("ingest", &self.ingest)
            .field("expires_at", &self.expires_at)
            .field("expires_in", &self.expires_in)
            .field("answered", &self.answered)
            .field("latency_ms", &self.latency_ms)
            .field("latency_max_ms", &self.latency_max_ms)
            .finish()
    }
}

#[derive(Debug, thiserror::Error)]
pub enum CreateError {
    #[error("rest-api URL is invalid")]
    BadUrl,
    #[error("access token or stream key is not a valid header/body value")]
    BadCredential,
    #[error("request to rest-api failed")]
    Request(#[source] reqwest::Error),
    #[error("rest-api answered HTTP {0}")]
    Status(StatusCode),
    /// HTTP 409 with code `live_elsewhere`: a recovering stream asked while
    /// another stream has the key's open session (SW-882).
    #[error("another phone is live with this stream key")]
    LiveElsewhere,
    /// HTTP 429; wait `retry_after` before the next request.
    #[error("rest-api rate limited the session request")]
    RateLimited { retry_after: Option<Duration> },
    /// Only the place is kept, never serde_json's message, which quotes a
    /// wrongly typed value ([`BodyPosition`]).
    #[error("session response is not valid JSON for the contract ({0})")]
    InvalidBody(BodyPosition),
    #[error(transparent)]
    InvalidSecret(SecretFormatError),
    #[error("session response has an invalid session_id or expires_at")]
    InvalidField,
    /// `latency_ms` outside 800..=10000: refused, not clamped (the ingest
    /// refuses such a session too).
    #[error("session response has a latency_ms outside 800..=10000 ({0})")]
    InvalidLatency(u32),
}

#[derive(Deserialize)]
pub(super) struct WireEndpoint {
    host: String,
    port: u16,
}

#[derive(Deserialize)]
pub(super) struct WireIssued {
    session_id: String,
    session_secret: SecretField,
    protocol_version: u8,
    ingest: Vec<WireEndpoint>,
    expires_at: String,
    /// Whole seconds until `expires_at`; missing in rest-api before
    /// SWIRL-140.
    #[serde(default)]
    expires_in: Option<u64>,
    /// Missing in rest-api before SWIRL-133.
    #[serde(default)]
    latency_ms: Option<u32>,
    /// SWIRL-375, opt-in.
    #[serde(default)]
    latency_max_ms: Option<u32>,
}

/// `expires_in` from a response, or `expires_at` - `now` (at least 0) when
/// it has none.
pub(super) fn expires_in(
    expires_in: Option<u64>,
    expires_at: OffsetDateTime,
    now: OffsetDateTime,
) -> Duration {
    expires_in.map_or_else(
        || Duration::try_from(expires_at - now).unwrap_or(Duration::ZERO),
        Duration::from_secs,
    )
}

/// The HTTP client of the session requests: 3 s connect, 10 s in total
/// (a timeout is a failed request), no redirects.
pub(super) fn session_http() -> Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
}

/// `Bearer <token>` as a sensitive header value; `None` if the token is
/// not a valid header value. The token never appears in an error.
pub(super) fn bearer(access_token: &SecretString) -> Option<HeaderValue> {
    let auth = Zeroizing::new(format!("Bearer {}", access_token.expose_secret()));
    let mut auth = HeaderValue::from_str(&auth).ok()?;
    auth.set_sensitive(true);
    Some(auth)
}

/// A 429's `Retry-After` in seconds.
pub(super) fn retry_after(response: &reqwest::Response) -> Option<Duration> {
    response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse().ok())
        .map(Duration::from_secs)
}

/// `{base}/api/live/sessions` plus `extra` path segments.
pub(super) fn sessions_url(base_url: &str, extra: &[&str]) -> Option<Url> {
    let mut url = Url::parse(base_url.trim()).ok()?;
    if url.cannot_be_a_base() {
        return None;
    }
    url.path_segments_mut()
        .ok()?
        .pop_if_empty()
        .extend(["api", "live", "sessions"])
        .extend(extra);
    Some(url)
}

/// Which stream asks for a session (SW-882).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamClaim<'a> {
    /// One UUID per go-live, the same for all its sessions.
    pub stream_id: &'a str,
    /// The phone asks by itself, not a person: refused with
    /// [`CreateError::LiveElsewhere`] when another stream has the key's open
    /// session.
    pub recovering: bool,
}

/// A random (v4) UUID for [`StreamClaim::stream_id`]; `None` without a
/// random source.
pub fn random_stream_id() -> Option<String> {
    let mut bytes = [0u8; 16];
    rustls::crypto::aws_lc_rs::default_provider()
        .secure_random
        .fill(&mut bytes)
        .ok()?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = format!("{:032x}", u128::from_be_bytes(bytes));
    Some(format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    ))
}

/// The create-session request body: `{"stream_key": …}`, plus the wanted
/// `latency_ms` when set (SWIRL-374; the rest-api may answer a lower one)
/// and the stream's `stream_id` and `recovering` (SW-882).
pub(super) fn create_body(
    stream_key: &SecretString,
    latency_ms: Option<u32>,
    stream: Option<StreamClaim<'_>>,
) -> serde_json::Value {
    let mut body = serde_json::json!({ "stream_key": stream_key.expose_secret() });
    if let Some(ms) = latency_ms {
        body["latency_ms"] = ms.into();
    }
    if let Some(s) = stream {
        body["stream_id"] = s.stream_id.into();
        body["recovering"] = s.recovering.into();
    }
    body
}

/// Whether a 409's body says another phone is live. Any other 409 is an
/// ordinary failure, which recovery tries again.
pub(super) fn says_live_elsewhere(body: &[u8]) -> bool {
    serde_json::from_slice::<serde_json::Value>(body).is_ok_and(|b| b["code"] == "live_elsewhere")
}

/// Creates a session like the app: `POST {base}/api/live/sessions` with
/// the Supabase access token as Bearer and `{"stream_key": …}` (plus the
/// wanted `latency_ms` and the stream, if any). The token and key are never logged or put
/// in a URL.
pub async fn create_session(
    base_url: &str,
    access_token: &SecretString,
    stream_key: &SecretString,
    latency_ms: Option<u32>,
    stream: Option<StreamClaim<'_>>,
) -> Result<IssuedSession, CreateError> {
    let url = sessions_url(base_url, &[]).ok_or(CreateError::BadUrl)?;
    let auth = bearer(access_token).ok_or(CreateError::BadCredential)?;
    let body = Zeroizing::new(
        serde_json::to_vec(&create_body(stream_key, latency_ms, stream))
            .map_err(|_| CreateError::BadCredential)?,
    );
    let http = session_http().map_err(CreateError::Request)?;
    let response = http
        .post(url)
        .header(AUTHORIZATION, auth)
        .header(ACCEPT, "application/json")
        .header(CONTENT_TYPE, "application/json")
        .body(body.to_vec())
        .send()
        .await
        .map_err(CreateError::Request)?;
    let status = response.status();
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Err(CreateError::RateLimited {
            retry_after: retry_after(&response),
        });
    }
    if status == StatusCode::CONFLICT {
        // Without its body the answer is just a 409.
        let body = response.bytes().await.unwrap_or_default();
        return Err(if says_live_elsewhere(&body) {
            CreateError::LiveElsewhere
        } else {
            CreateError::Status(status)
        });
    }
    if status != StatusCode::CREATED && status != StatusCode::OK {
        return Err(CreateError::Status(status));
    }
    let bytes = Zeroizing::new(
        response
            .bytes()
            .await
            .map_err(CreateError::Request)?
            .to_vec(),
    );
    parse_issued(&bytes, Instant::now(), OffsetDateTime::now_utc())
}

/// The create-session response body (see [`create_session`]), answered at
/// `answered` (`now` on the wall clock).
pub(super) fn parse_issued(
    bytes: &[u8],
    answered: Instant,
    now: OffsetDateTime,
) -> Result<IssuedSession, CreateError> {
    let wire: WireIssued =
        serde_json::from_slice(bytes).map_err(|e| CreateError::InvalidBody(e.into()))?;
    let secret = wire.session_secret.0.map_err(CreateError::InvalidSecret)?;
    let id: SessionId = wire
        .session_id
        .parse()
        .map_err(|_| CreateError::InvalidField)?;
    let expires_at =
        OffsetDateTime::parse(&wire.expires_at, &Rfc3339).map_err(|_| CreateError::InvalidField)?;
    if let Some(ms) = wire.latency_ms
        && !(MIN_LATENCY_US..=MAX_LATENCY_US).contains(&(u64::from(ms) * 1000))
    {
        return Err(CreateError::InvalidLatency(ms));
    }
    if let Some(max) = wire.latency_max_ms
        && (max > (MAX_LATENCY_US / 1000) as u32
            || max
                < wire
                    .latency_ms
                    .unwrap_or((FALLBACK_LATENCY_US / 1000) as u32))
    {
        return Err(CreateError::InvalidLatency(max));
    }
    Ok(IssuedSession {
        id,
        secret,
        protocol_version: wire.protocol_version,
        ingest: wire.ingest.into_iter().map(|e| (e.host, e.port)).collect(),
        expires_at,
        expires_in: expires_in(wire.expires_in, expires_at, now),
        answered,
        latency_ms: wire.latency_ms,
        latency_max_ms: wire.latency_max_ms,
    })
}

/// A renewed session as `POST /api/live/sessions/:id/renew` returns it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RenewedSession {
    pub id: SessionId,
    pub expires_at: OffsetDateTime,
    /// Time left at `answered` (as [`IssuedSession::expires_in`]).
    pub expires_in: Duration,
    pub answered: Instant,
}

#[derive(Debug, thiserror::Error)]
pub enum RenewError {
    #[error("rest-api URL is invalid")]
    BadUrl,
    #[error("access token is not a valid header value")]
    BadCredential,
    /// Network error or the 10 s timeout.
    #[error("renew request to rest-api failed")]
    Request(#[source] reqwest::Error),
    /// 404: the session can no longer be renewed (ended, revoked, expired,
    /// key rotated, plan lost); 401: the access token was refused.
    #[error("rest-api answered HTTP {0}")]
    Status(StatusCode),
    /// HTTP 429; wait `retry_after` before the next request.
    #[error("rest-api rate limited the renew request")]
    RateLimited { retry_after: Option<Duration> },
    /// Only the place is kept, as in [`CreateError::InvalidBody`].
    #[error("renew response is not valid JSON for the contract ({0})")]
    InvalidBody(BodyPosition),
    #[error("renew response has an invalid expires_at")]
    InvalidField,
    #[error("renew response is for another session")]
    WrongSession,
}

#[derive(Deserialize)]
pub(super) struct WireRenewed {
    session_id: String,
    expires_at: String,
    #[serde(default)]
    expires_in: Option<u64>,
}

/// Renews session `id` like the app (SWIRL-140):
/// `POST {base}/api/live/sessions/{id}/renew` with the access token as
/// Bearer and `{}`. Same handling as [`create_session`]: the token is never
/// logged, put in a URL or in an error; 10 s timeout.
pub async fn renew_session(
    base_url: &str,
    access_token: &SecretString,
    id: SessionId,
) -> Result<RenewedSession, RenewError> {
    let url = sessions_url(base_url, &[&id.to_string(), "renew"]).ok_or(RenewError::BadUrl)?;
    let auth = bearer(access_token).ok_or(RenewError::BadCredential)?;
    let http = session_http().map_err(RenewError::Request)?;
    let response = http
        .post(url)
        .header(AUTHORIZATION, auth)
        .header(ACCEPT, "application/json")
        .header(CONTENT_TYPE, "application/json")
        .body("{}")
        .send()
        .await
        .map_err(RenewError::Request)?;
    let status = response.status();
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Err(RenewError::RateLimited {
            retry_after: retry_after(&response),
        });
    }
    if status != StatusCode::OK {
        return Err(RenewError::Status(status));
    }
    let bytes = response.bytes().await.map_err(RenewError::Request)?;
    parse_renewed(&bytes, id, Instant::now(), OffsetDateTime::now_utc())
}

/// The renew response body (see [`renew_session`]) for session `id`.
pub(super) fn parse_renewed(
    bytes: &[u8],
    id: SessionId,
    answered: Instant,
    now: OffsetDateTime,
) -> Result<RenewedSession, RenewError> {
    let wire: WireRenewed =
        serde_json::from_slice(bytes).map_err(|e| RenewError::InvalidBody(e.into()))?;
    if wire.session_id.parse::<SessionId>().ok() != Some(id) {
        return Err(RenewError::WrongSession);
    }
    let expires_at =
        OffsetDateTime::parse(&wire.expires_at, &Rfc3339).map_err(|_| RenewError::InvalidField)?;
    Ok(RenewedSession {
        id,
        expires_at,
        expires_in: expires_in(wire.expires_in, expires_at, now),
        answered,
    })
}
