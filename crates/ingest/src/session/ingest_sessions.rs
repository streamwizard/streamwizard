//! Ingest sessions at rest-api (SWIRL-413, SWIRL-421): the node's control
//! plane ([`control`](crate::control)), through this node's
//! [`SessionClient`] (its HTTP client, base URL, node key, timeouts, no
//! redirects, body cap).
//!
//! | rest-api (`/api/ingest-nodes`) | answer |
//! |---|---|
//! | `POST /sessions` `{protocol, stream_key, remote_ip}` (SRT, SRTLA) or `{protocol: "swl", live_session_id, remote_ip}` (phone) | 201; 403 invalid key or session; 429 rate limited |
//! | `GET /sessions/:id` (SRT/SRTLA re-check, SWIRL-457) | 200 `{output_keys, srt_passphrase}` still valid; 404 `{revoked: true}` ended, key inactive or rotated, plan gone (any other 404 is an error: a rest-api without the route must not end streams) |
//! | `POST /srt-passphrase` `{stream_key}` (SWIRL-502) | 200 `{srt_passphrase}` (`null`: none); 403 invalid key; 429 rate limited |
//! | `POST /sessions/:id/end` `{last_bitrate_kbps}` | 200; 404 unknown |
//! | `POST /sessions/:id/privacy-scene` `{scene_uuid}` (SWIRL-441) | 200 switched; 4xx final |
//! | `POST /session-stats` `{rows}`, at most [`MAX_ROWS_PER_CALL`] | 202 |
//! | `POST /me/ws-token` | 200 `{token, ws_server_url}`; 404 no ws-server or node gone |
//! | `POST /me/sessions/end-open` `{}` | 200 `{ended}`: every open session of this node ended (SWIRL-428) |
//! | `PATCH /me` `{ingest_version}` | 200 (node row, ignored); 400 invalid version (SWIRL-425) |
//!
//! rest-api keeps stats rows of a session that already ended (the last
//! batch usually lands after the end), so a batch needs no ordering
//! against the end.

use reqwest::Method;
use reqwest::header::CONTENT_TYPE;
use serde::{Deserialize, Serialize};

use super::*;
use crate::control::{
    Authorization, AuthorizeRequest, ControlError, Credential, Protocol, SessionEndReason,
    StatsReport, plausible_id, secret_opt, status_error,
};
use crate::stats_bridge::{END_ATTEMPTS, RETRY_FIRST};

/// rest-api's OBS deadline for a privacy scene is 7 s, after its database
/// reads: well over the client's default timeout.
const PRIVACY_TIMEOUT: Duration = Duration::from_secs(15);

/// rest-api's limit of rows per `session-stats` call (`.max(5000)`).
pub(crate) const MAX_ROWS_PER_CALL: usize = 5000;

/// Exactly one of `stream_key` (SRT, SRTLA) and `live_session_id` (`swl`).
#[derive(Serialize)]
struct OpenBody<'a> {
    protocol: Protocol,
    #[serde(skip_serializing_if = "Option::is_none")]
    stream_key: Option<&'a str>,
    /// The wire id, 16 lowercase hex digits (rest-api's `wireIdSchema`).
    #[serde(skip_serializing_if = "Option::is_none")]
    live_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    remote_ip: Option<String>,
}

/// `POST /me/ws-token`'s answer. `Debug` redacts the token.
pub(crate) struct WsToken {
    pub token: SecretString,
    pub ws_server_url: String,
}

#[derive(Deserialize)]
struct WsTokenBody {
    token: String,
    ws_server_url: String,
}

impl fmt::Debug for WsToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("WsToken")
            .field("token", &"[REDACTED]")
            .field("ws_server_url", &self.ws_server_url)
            .finish()
    }
}

/// `GET /sessions/:id`'s answer (SWIRL-457). Other fields are ignored.
#[derive(Deserialize)]
struct LookupBody {
    output_keys: Vec<String>,
    #[serde(default, deserialize_with = "secret_opt")]
    srt_passphrase: Option<Option<SecretString>>,
}

/// A re-check's 200: the session is still valid with these. Secrets.
pub(crate) struct SessionLookup {
    pub output_keys: Zeroizing<Vec<String>>,
    /// `Some(None)`: no passphrase. `None`: the field is missing (an
    /// older rest-api): the re-check compares and caches nothing.
    pub srt_passphrase: Option<Option<SecretString>>,
}

/// `POST /srt-passphrase`'s body and answer (SWIRL-502).
#[derive(Serialize)]
struct PassphraseBody<'a> {
    stream_key: &'a str,
}

#[derive(Deserialize)]
struct PassphraseAnswer {
    /// Required (`string | null`): a 200 without it is not the contract.
    #[serde(default, deserialize_with = "secret_opt")]
    srt_passphrase: Option<Option<SecretString>>,
}

/// `GET /sessions/:id`'s 404: only `revoked: true` is a revocation.
#[derive(Deserialize)]
struct NotFoundBody {
    #[serde(default)]
    revoked: bool,
}

#[derive(Serialize)]
struct VersionBody<'a> {
    ingest_version: &'a str,
}

#[derive(Deserialize)]
struct EndedBody {
    ended: u32,
}

/// rest-api wants the field, `null` when unknown.
#[derive(Serialize)]
struct EndBody {
    last_bitrate_kbps: Option<u32>,
    /// Left out when none fits (an older rest-api strips it anyway).
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<SessionEndReason>,
}

/// One row of rest-api's `session-stats` batch: the columns of
/// `ingest_session_stats`, built from a sample.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct StatsRow {
    session_id: String,
    protocol: Protocol,
    /// RFC 3339, UTC (`Z`).
    recorded_at: String,
    kbps: Option<f64>,
    mbps_recv_rate: Option<f64>,
    mbps_bandwidth: Option<f64>,
    rtt_ms: Option<f64>,
    pkt_recv_loss: Option<u64>,
    pkt_recv_drop: Option<u64>,
    pkt_recv_retrans: Option<u64>,
    pkt_recv_loss_total: Option<u64>,
    byte_recv_total: Option<u64>,
}

impl StatsRow {
    pub(crate) fn new(
        session: &Authorization,
        protocol: Protocol,
        s: &StatsReport,
        at: OffsetDateTime,
    ) -> Self {
        Self {
            session_id: session.session_id.clone(),
            protocol,
            recorded_at: at.format(&Rfc3339).unwrap_or_default(),
            kbps: s.kbps,
            mbps_recv_rate: s.mbps_recv_rate,
            mbps_bandwidth: s.mbps_bandwidth,
            rtt_ms: s.rtt_ms,
            pkt_recv_loss: s.pkt_recv_loss,
            pkt_recv_drop: s.pkt_recv_drop,
            pkt_recv_retrans: s.pkt_recv_retrans,
            pkt_recv_loss_total: s.pkt_recv_loss_total,
            byte_recv_total: s.byte_recv_total,
        }
    }
}

#[derive(Serialize)]
struct RowsBody<'a> {
    rows: &'a [StatsRow],
}

impl SessionClient {
    /// The rest-api base URL (for the direct mode's settings and logs).
    pub(crate) fn base_url(&self) -> &Url {
        &self.base_url
    }

    /// `POST /api/ingest-nodes/sessions`: authorizes the stream key (or
    /// the phone's live session) and opens the session.
    pub(crate) async fn open_ingest_session(
        &self,
        req: &AuthorizeRequest,
    ) -> Result<Authorization, ControlError> {
        let body = OpenBody {
            protocol: req.protocol,
            stream_key: match &req.credential {
                Credential::StreamKey(k) => Some(k.expose_secret()),
                Credential::LiveSession(_) => None,
            },
            live_session_id: match &req.credential {
                Credential::LiveSession(id) => Some(id.to_string()),
                Credential::StreamKey(_) => None,
            },
            remote_ip: req.remote_ip.map(|ip| ip.to_string()),
        };
        let mut json =
            Zeroizing::new(serde_json::to_vec(&body).expect("the open body always serializes"));
        // Moved, not copied: the zeroizing buffer is left empty.
        let answer = self
            .send_json(
                Method::POST,
                &["sessions"],
                std::mem::take(&mut *json),
                StatusCode::CREATED,
            )
            .await
            // Only the open's 429 is rest-api's miss limit; elsewhere it
            // stays transient (retried).
            .map_err(|e| match e {
                ControlError::UnexpectedStatus(StatusCode::TOO_MANY_REQUESTS) => {
                    ControlError::RateLimited
                }
                e => e,
            })?;
        // Unknown fields (`stream_key_id`, `label`) are ignored.
        let auth: Authorization =
            serde_json::from_slice(&answer).map_err(|_| ControlError::InvalidBody)?;
        if !plausible_id(&auth.session_id) || !plausible_id(&auth.user_id) {
            return Err(ControlError::InvalidBody);
        }
        Ok(auth)
    }

    /// `POST /api/ingest-nodes/srt-passphrase` (SWIRL-502): the stream
    /// key's SRT passphrase, `None` without one. 403 is
    /// [`ControlError::Refused`] (an invalid key), 429
    /// [`ControlError::RateLimited`] (rest-api's rate limit).
    pub(crate) async fn srt_passphrase(
        &self,
        stream_key: &SecretString,
    ) -> Result<Option<SecretString>, ControlError> {
        let body = PassphraseBody {
            stream_key: stream_key.expose_secret(),
        };
        let mut json =
            Zeroizing::new(serde_json::to_vec(&body).expect("the body always serializes"));
        let answer = self
            .send_json(
                Method::POST,
                &["srt-passphrase"],
                std::mem::take(&mut *json),
                StatusCode::OK,
            )
            .await
            .map_err(|e| match e {
                ControlError::UnexpectedStatus(StatusCode::TOO_MANY_REQUESTS) => {
                    ControlError::RateLimited
                }
                e => e,
            })?;
        let a: PassphraseAnswer =
            serde_json::from_slice(&answer).map_err(|_| ControlError::InvalidBody)?;
        a.srt_passphrase.ok_or(ControlError::InvalidBody)
    }

    /// `GET /api/ingest-nodes/sessions/:id`: the SRT/SRTLA session's
    /// re-check (SWIRL-457). Its output keys (secrets, zeroized on drop)
    /// and SRT passphrase on 200; `None` only on rest-api's 404 `{"revoked": true}` (ended, key
    /// inactive or rotated, plan gone). Any other 404 (a rest-api without
    /// the route, a proxy) is [`LookupError::UnexpectedStatus`], like every
    /// other error: the caller fails open on it.
    pub(crate) async fn lookup_ingest_session(
        &self,
        id: &str,
    ) -> Result<Option<SessionLookup>, LookupError> {
        let mut url = self.base_url.clone();
        url.path_segments_mut()
            .expect("base URL is checked to be a base in parse_base_url")
            .pop_if_empty()
            .extend(["api", "ingest-nodes", "sessions", id]);
        let response = self.get(url).await?;
        match response.status() {
            StatusCode::OK => {
                let body = client::read_body(response).await?;
                let b: LookupBody = serde_json::from_slice(&body)
                    .map_err(|e| LookupError::InvalidBody(e.into()))?;
                Ok(Some(SessionLookup {
                    output_keys: Zeroizing::new(b.output_keys),
                    srt_passphrase: b.srt_passphrase,
                }))
            }
            StatusCode::NOT_FOUND => {
                let body = client::read_body(response).await?;
                match serde_json::from_slice::<NotFoundBody>(&body) {
                    Ok(NotFoundBody { revoked: true }) => Ok(None),
                    _ => Err(LookupError::UnexpectedStatus(StatusCode::NOT_FOUND)),
                }
            }
            _ => Err(client::status_lookup_error(&response)),
        }
    }

    /// `POST /api/ingest-nodes/sessions/:id/end`.
    pub(crate) async fn end_ingest_session(
        &self,
        session: &Authorization,
        last_bitrate_kbps: Option<u32>,
        reason: Option<SessionEndReason>,
    ) -> Result<(), ControlError> {
        let json = serde_json::to_vec(&EndBody {
            last_bitrate_kbps,
            reason,
        })
        .expect("the end body always serializes");
        let path = ["sessions", session.session_id.as_str(), "end"];
        self.send_json(Method::POST, &path, json, StatusCode::OK)
            .await
            .map(drop)
    }

    /// `POST /api/ingest-nodes/sessions/:id/privacy-scene` (SWIRL-441):
    /// rest-api switches the session's cloud OBS to the scene `scene` (an
    /// OBS uuid, sent as lower-case 8-4-4-4-12). Its own longer timeout.
    pub(crate) async fn post_privacy_scene(
        &self,
        session_id: &str,
        scene: &[u8; 16],
    ) -> Result<(), ControlError> {
        let json = serde_json::to_vec(
            &serde_json::json!({ "scene_uuid": protocol::PrivacyCmd::scene_text(scene) }),
        )
        .expect("the privacy body always serializes");
        let path = ["sessions", session_id, "privacy-scene"];
        self.send_json_within(Method::POST, &path, json, StatusCode::OK, PRIVACY_TIMEOUT)
            .await
            .map(drop)
    }

    /// `POST /api/ingest-nodes/session-stats`: one batch, at most
    /// [`MAX_ROWS_PER_CALL`] rows (the caller keeps to it).
    pub(crate) async fn post_session_stats(&self, rows: &[StatsRow]) -> Result<(), ControlError> {
        let json = serde_json::to_vec(&RowsBody { rows }).expect("the stats rows always serialize");
        self.send_json(Method::POST, &["session-stats"], json, StatusCode::ACCEPTED)
            .await
            .map(drop)
    }

    /// `POST /api/ingest-nodes/me/ws-token`: a 60 s token for the node's
    /// ws-server socket, and where to dial. Any error means "back off".
    pub(crate) async fn ws_token(&self) -> Result<WsToken, ControlError> {
        let answer = self
            .send_json(
                Method::POST,
                &["me", "ws-token"],
                b"{}".to_vec(),
                StatusCode::OK,
            )
            .await?;
        let body: WsTokenBody =
            serde_json::from_slice(&answer).map_err(|_| ControlError::InvalidBody)?;
        Ok(WsToken {
            // Moved (best effort: serde sizes the string exactly).
            token: SecretString::from(body.token),
            ws_server_url: body.ws_server_url,
        })
    }

    /// `POST /api/ingest-nodes/me/sessions/end-open`: ends every session
    /// rest-api still has open for this node (left by an earlier run that
    /// crashed or was killed; SWIRL-428). Only call it before this run
    /// opens any. Retried like a session end; the number ended.
    pub async fn end_open_sessions(&self) -> Result<u32, ControlError> {
        let answer = self
            .send_json_retried(Method::POST, &["me", "sessions", "end-open"], b"{}")
            .await?;
        let body: EndedBody =
            serde_json::from_slice(&answer).map_err(|_| ControlError::InvalidBody)?;
        Ok(body.ended)
    }

    /// `PATCH /api/ingest-nodes/me` `{ingest_version}`: this build's
    /// version for the admin panel's fleet list (SWIRL-425). Retried like
    /// [`Self::end_open_sessions`]; the answer (the node row) is ignored.
    pub async fn report_version(&self, version: &str) -> Result<(), ControlError> {
        let json = serde_json::to_vec(&VersionBody {
            ingest_version: version,
        })
        .expect("the version body always serializes");
        self.send_json_retried(Method::PATCH, &["me"], &json)
            .await
            .map(drop)
    }

    /// [`Self::send_json`] expecting 200, retried [`END_ATTEMPTS`] times
    /// on a transient error with a doubling wait from [`RETRY_FIRST`].
    async fn send_json_retried(
        &self,
        method: Method,
        path: &[&str],
        body: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, ControlError> {
        let mut wait = RETRY_FIRST;
        let mut attempt = 1;
        loop {
            match self
                .send_json(method.clone(), path, body.to_vec(), StatusCode::OK)
                .await
            {
                Err(e) if e.is_transient() && attempt < END_ATTEMPTS => {
                    tokio::time::sleep(wait).await;
                    wait *= 2;
                    attempt += 1;
                }
                r => return r,
            }
        }
    }

    /// Sends `body` (JSON) by `method` with the node key to
    /// `{base}/api/ingest-nodes/{path}`; the body of an `ok` answer in a
    /// zeroizing buffer (an open's answer carries output keys, a ws-token
    /// answer the token). Statuses map by [`status_error`].
    async fn send_json(
        &self,
        method: Method,
        path: &[&str],
        body: Vec<u8>,
        ok: StatusCode,
    ) -> Result<Zeroizing<Vec<u8>>, ControlError> {
        self.send_json_within(method, path, body, ok, REQUEST_TIMEOUT)
            .await
    }

    /// [`Self::send_json`] with its own total timeout.
    async fn send_json_within(
        &self,
        method: Method,
        path: &[&str],
        body: Vec<u8>,
        ok: StatusCode,
        timeout: Duration,
    ) -> Result<Zeroizing<Vec<u8>>, ControlError> {
        let mut url = self.base_url.clone();
        url.path_segments_mut()
            .expect("base URL is checked to be a base in parse_base_url")
            .pop_if_empty()
            .extend(["api", "ingest-nodes"])
            .extend(path);
        let mut response = self
            .http
            .request(method, url)
            .timeout(timeout)
            .header(AUTHORIZATION, self.auth_header())
            .header(CONTENT_TYPE, "application/json")
            .header(ACCEPT, "application/json")
            .body(body)
            .send()
            .await
            .map_err(ControlError::Request)?;
        match response.status() {
            s if s == ok => {}
            s => return Err(status_error(s)),
        }
        // Full capacity up front: the buffer never reallocates.
        let mut out = Zeroizing::new(Vec::with_capacity(MAX_BODY_BYTES));
        while let Some(chunk) = response.chunk().await.map_err(ControlError::Request)? {
            if out.len() + chunk.len() > MAX_BODY_BYTES {
                return Err(ControlError::BodyTooLarge);
            }
            out.extend_from_slice(&chunk);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests;
