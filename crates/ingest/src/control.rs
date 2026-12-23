//! The node's control plane (SWIRL-139, SWIRL-413, SWIRL-421): one path,
//! straight to rest-api and ws-server. There is no ingest-control between
//! the ingest and rest-api any more.
//!
//! | What | Where | When |
//! |---|---|---|
//! | session open | rest-api `POST /api/ingest-nodes/sessions` (201) | an SRT/SRTLA sender connects (stream key), or a phone session's first authentic packet (`swl`, wire id) |
//! | session re-check | rest-api `GET /api/ingest-nodes/sessions/:id` (200 `{output_keys, srt_passphrase}`, 404 `{"revoked": true}`) | every `recheck_interval` (60 s) per SRT/SRTLA session (SWIRL-457; that 404 ends it, so does another `srt_passphrase` (SWIRL-502), other errors fail open) |
//! | SRT passphrase | rest-api `POST /api/ingest-nodes/srt-passphrase` `{stream_key}` (200 `{srt_passphrase}`; 403 invalid key; 429 miss limit) | a handshake with a stream key the SRT input has not cached, or cached over 60 s ago, in the background (SWIRL-502, [`srt_in`](crate::srt_in)) |
//! | session end | rest-api `POST /api/ingest-nodes/sessions/:id/end` | the sender or phone leaves (or is silent [`DEFAULT_REPORT_GAP`]); retried for [`END_RETRY_FOR`] |
//! | stats rows | rest-api `POST /api/ingest-nodes/session-stats` | one batch per node every [`BATCH_INTERVAL`] (feeds `ingest_session_stats`) |
//! | live stats | ws-server `/ws?role=ingest-node`, `ingest_stats` frames | every [`DEFAULT_STATS_INTERVAL`] per open session (auto scene switcher, live status card) |
//!
//! All rest-api calls go through the node's
//! [`SessionClient`](crate::session::SessionClient) with the node key
//! (`SWL_REST_API_URL`, `SWL_NODE_API_KEY`; the calls are in
//! [`session::ingest_sessions`](crate::session)). The ws-server socket
//! ([`ws_report`](crate::ws_report)) dials with a 60 s token rest-api
//! issues for the node (`POST /api/ingest-nodes/me/ws-token`), fetched
//! fresh before every dial. No InfluxDB points and no version report come
//! from the Rust ingest (follow-ups; architecture §5.4).
//!
//! An SRT or SRTLA sender opens its session with its stream key
//! ([`Credential::StreamKey`]); a session of our own protocol has no stream
//! key at the ingest, so it opens with its wire session id
//! ([`Credential::LiveSession`], protocol `swl`): rest-api created it with
//! the stream key and owner already checked.
//!
//! The SRT listener waits for the open (it must accept or reject the caller
//! on it). A session task never waits on the control plane: it uses
//! [`StatsBridge`](crate::stats_bridge::StatsBridge), which runs these calls
//! on a worker task per session and drops stats when rest-api or ws-server
//! is slow or down.
//!
//! Secret handling follows [`session`](crate::session): the node key, a
//! stream key and the ws-server token live in `secrecy` types, are never
//! formatted by `Debug` or `Display`, never go into a URL or a log line,
//! and no error carries them (reqwest errors carry the URL, which holds
//! only the base URL and the path). The open body with a stream key is
//! built in a zeroizing buffer; copies inside hyper are outside our
//! control (best effort).

use std::fmt;
use std::net::IpAddr;
use std::time::Duration;

use reqwest::StatusCode;
use secrecy::SecretString;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::session::{ConfigError, SessionId};

/// Bound for one call when waiting on the control plane at shutdown (the
/// session client's own timeouts apply to each call).
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(5);

/// Period of the stats samples of a session (ingest-media's
/// `_STATS_INTERVAL`): each one is an `ingest_stats` frame to ws-server
/// and a row of the next batch.
pub const DEFAULT_STATS_INTERVAL: Duration = Duration::from_secs(1);
/// A session's report ends after this long without authentic packets and
/// starts again (a new open) when they return: what libsrt's default
/// peer idle timeout (`SRTO_PEERIDLETIMEO`, 5 s) does to an SRT session
/// (see [`StatsBridge`](crate::stats_bridge::StatsBridge)).
pub const DEFAULT_REPORT_GAP: Duration = Duration::from_secs(5);
/// Period of the stats batch posts to rest-api (the old ingest-control's
/// `FLUSH_INTERVAL_MS`).
pub const BATCH_INTERVAL: Duration = Duration::from_secs(30);
/// How long a session end is retried: longer than a rest-api redeploy. An
/// end that never arrives leaves the session open until the database closes
/// it after an hour without stats.
pub const END_RETRY_FOR: Duration = Duration::from_secs(600);

// ---------------------------------------------------------------------------
// Settings

/// Timing of the session reports. Not read from the environment: the
/// defaults are the production values; tests shorten them.
#[derive(Debug, Clone)]
pub struct ControlConfig {
    /// Period of the stats samples per session. Default 1 s.
    pub stats_interval: Duration,
    /// See [`DEFAULT_REPORT_GAP`]. Default 5 s.
    pub report_gap: Duration,
    /// Stats samples queued per session while its worker is busy; more
    /// are dropped (and counted). Default 2.
    pub stats_queue: usize,
    /// A queued sample older than this when its turn comes is dropped
    /// (the switcher counts every sample as a poll). Default 3 s.
    pub stats_max_age: Duration,
    /// Period of the stats batch posts. Default 30 s.
    pub batch_interval: Duration,
    /// See [`END_RETRY_FOR`]. Default 10 min.
    pub end_retry_for: Duration,
}

impl Default for ControlConfig {
    fn default() -> Self {
        Self {
            stats_interval: DEFAULT_STATS_INTERVAL,
            report_gap: DEFAULT_REPORT_GAP,
            stats_queue: 2,
            stats_max_age: Duration::from_secs(3),
            batch_interval: BATCH_INTERVAL,
            end_retry_for: END_RETRY_FOR,
        }
    }
}

impl ControlConfig {
    pub fn validate(&self) -> Result<(), ConfigError> {
        if self.stats_interval.is_zero()
            || self.report_gap.is_zero()
            || self.stats_queue == 0
            || self.stats_max_age.is_zero()
            || self.batch_interval.is_zero()
            || self.end_retry_for.is_zero()
        {
            return Err(ConfigError::Invalid {
                var: "session report config",
                reason: "intervals and the queue must be positive",
            });
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Call shapes

/// The `protocol` field of every call (rest-api, the database and the
/// ws-server schemas also know `rtmp`, which this ingest does not take).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    /// Plain SRT on the public port.
    Srt,
    /// SRT behind `srtla_rec`.
    Srtla,
    /// StreamWizard Live, our own protocol.
    Swl,
}

/// Why a session's report ended, in the session end (SWIRL-485, §17.3);
/// left out when no reason fits (revoked, shutdown, a failure, an SRT
/// sender gone: libsrt does not say whether it closed or timed out).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionEndReason {
    /// The phone ended it (the streamer pressed stop).
    Stopped,
    /// No packets: the report gap, or the session's idle timeout.
    Idle,
    /// The session's `expires_at` passed without a renewal.
    Expired,
    /// A newer session took this one's output keys.
    Replaced,
}

/// What a sender authorizes with. `Debug` redacts a stream key.
pub enum Credential {
    /// The stream key from an SRT `streamid` (ingest-media's form).
    StreamKey(SecretString),
    /// A StreamWizard Live session, by its wire id: rest-api created it
    /// with the stream key and owner already checked (§4.2).
    LiveSession(SessionId),
}

impl fmt::Debug for Credential {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Credential::StreamKey(_) => f.write_str("StreamKey([REDACTED])"),
            Credential::LiveSession(id) => write!(f, "LiveSession({id})"),
        }
    }
}

/// A session open.
#[derive(Debug)]
pub struct AuthorizeRequest {
    pub protocol: Protocol,
    pub credential: Credential,
    /// The sender's address, stored on the `ingest_sessions` row.
    pub remote_ip: Option<IpAddr>,
}

/// rest-api's answer to an open: the session the later calls
/// report for. `Debug` shows only the number of output keys.
#[derive(Clone, Deserialize)]
pub struct Authorization {
    /// The `ingest_sessions` row id (a UUID). Not our wire session id.
    pub session_id: String,
    /// The owner (a UUID).
    pub user_id: String,
    /// Keys OBS pulls the session under. May be empty. Secrets: zeroized
    /// on drop, as the stream keys.
    #[serde(default)]
    pub output_keys: Zeroizing<Vec<String>>,
    /// The stream key's SRT passphrase (SWIRL-502): `Some(None)` without
    /// one (`null`), `None` when the field is missing (an older rest-api:
    /// nothing is compared or cached). Never in `Debug`.
    #[serde(default, deserialize_with = "secret_opt")]
    pub srt_passphrase: Option<Option<SecretString>>,
}

#[cfg(test)]
impl PartialEq for Authorization {
    fn eq(&self, o: &Self) -> bool {
        use secrecy::ExposeSecret;
        let pass = |a: &Self| {
            a.srt_passphrase
                .as_ref()
                .map(|p| p.as_ref().map(|p| p.expose_secret().to_owned()))
        };
        (
            &self.session_id,
            &self.user_id,
            &self.output_keys,
            pass(self),
        ) == (&o.session_id, &o.user_id, &o.output_keys, pass(o))
    }
}

/// A present `string | null` into `Some` of a `SecretString` (the string
/// is moved, not copied); with `#[serde(default)]` a missing field stays
/// `None`, so the two can be told apart.
pub(crate) fn secret_opt<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Option<SecretString>>, D::Error> {
    Ok(Some(
        Option::<String>::deserialize(d)?.map(SecretString::from),
    ))
}

impl fmt::Debug for Authorization {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Authorization")
            .field("session_id", &self.session_id)
            .field(
                "output_keys",
                &format_args!("[{} redacted]", self.output_keys.len()),
            )
            .finish_non_exhaustive()
    }
}

/// An id rest-api returned: it goes back into JSON bodies later, so
/// only the characters of a UUID are taken.
pub(crate) fn plausible_id(s: &str) -> bool {
    (1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// One stats sample, in ingest-media's `stats` object (field names from
/// libsrt's `SRT_TRACEBSTATS`, as `ingest-media/libsrt.py:get_stats` maps
/// them, plus `kbps`). Every field is optional; a `None` is left out of the
/// JSON, never sent as `null` (ws-server keeps finite numbers only and
/// strips names it does not use). "This window" means since the previous
/// sample of the session. The mapping for our protocol is in
/// [`stats_bridge`](crate::stats_bridge).
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct StatsReport {
    /// Media bitrate received this window, kbit/s.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kbps: Option<f64>,
    /// Receive rate, Mbit/s.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mbps_recv_rate: Option<f64>,
    /// Link bandwidth estimate, Mbit/s.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mbps_bandwidth: Option<f64>,
    /// Configured maximum bandwidth, Mbit/s.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mbps_max_bw: Option<f64>,
    /// Smoothed round-trip time, ms.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rtt_ms: Option<f64>,
    /// Data packets received this window.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pkt_recv: Option<u64>,
    /// Packets detected missing this window (before repair).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pkt_recv_loss: Option<u64>,
    /// Packets the receiver gave up on this window (too late to play).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pkt_recv_drop: Option<u64>,
    /// Retransmitted packets received this window.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pkt_recv_retrans: Option<u64>,
    /// Packets that arrived after they were given up this window.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pkt_recv_belated: Option<u64>,
    /// Packets that failed decryption this window.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pkt_recv_undecrypt: Option<u64>,
    /// Largest reorder distance, packets.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pkt_reorder_distance: Option<u64>,
    /// Receive buffer, ms of media.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ms_rcv_buf: Option<f64>,
    /// Receive buffer, bytes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub byte_rcv_buf: Option<u64>,
    /// Packets in flight (sender side).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pkt_flight_size: Option<u64>,
    /// Session totals.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pkt_recv_loss_total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pkt_recv_drop_total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pkt_recv_undecrypt_total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub byte_recv_total: Option<u64>,
    /// A/V skew of the incoming TS this window (ingest-media's
    /// `av_sync.py`, SRT input only, SWIRL-90): corrected skew, ms,
    /// positive = audio behind video. Absent without both audio and video.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub av_skew_ms: Option<f64>,
    /// Median newest-video-PTS minus audio-PTS, uncorrected, ms.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub av_skew_raw_ms: Option<f64>,
    /// Median interval between audio PES, ms (the correction).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub av_audio_pes_interval_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub av_skew_raw_ms_min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub av_skew_raw_ms_max: Option<f64>,
    /// Audio PES the median was taken over.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub av_skew_samples: Option<u64>,
    /// Video and audio PES headers seen this window.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_pes_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio_pes_count: Option<u64>,
    /// New (SWIRL-139), not in ingest-media's set: the receiver's latency
    /// budget, ms (ours: the session's `latency_ms`; SRT: its receive
    /// latency). The auto switcher's presets were derived from a 4 s
    /// budget and need it to scale (architecture §5.4).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u64>,
    /// New (SWIRL-375): the start budget, only when the session's budget
    /// may grow (then `latency_ms` is the budget in use).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_start_ms: Option<u64>,
    /// New (SWIRL-40): the feed's outage state, `live`, `degraded`,
    /// `down` or `recovering` (architecture §6); absent before the first
    /// video. Sent next to the stats in the ws-server frame, not in them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feed_state: Option<&'static str>,
    /// New (SWIRL-485), phone sessions, left out before the first picture:
    /// feed 0's video frames shown per second this window, its video
    /// frames lost this window, and the longest time without a new picture
    /// (a running freeze keeps growing across windows) ([`crate::video_meter`]).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frames_lost: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub freeze_ms: Option<u64>,
    /// New (SWIRL-485), phone sessions with bitrate control: the target
    /// sent to the phone now and the controller's floor, kbit/s.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_kbps: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub floor_kbps: Option<u64>,
    /// New (SWIRL-485): links known and links alive (phone sessions; SRTLA
    /// behind the built-in front: its links and the active ones).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub links: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub links_alive: Option<u64>,
    /// New (SWIRL-469, design §5): the SRTLA group behind a session of the
    /// built-in front; absent for plain SRT and behind `srtla_rec`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub srtla: Option<crate::srtla_front::SrtlaReport>,
}

// ---------------------------------------------------------------------------
// Errors

/// Why a call failed. Carries no secret, stream key or body.
#[derive(Debug, thiserror::Error)]
pub enum ControlError {
    /// Connect, timeout or transport failure. reqwest errors carry the
    /// URL: the base URL and the path, nothing secret.
    #[error("request to the control plane failed")]
    Request(#[source] reqwest::Error),
    /// 401: rest-api does not accept `SWL_NODE_API_KEY`.
    #[error("the control plane rejected the node's secret (HTTP 401)")]
    Unauthorized,
    /// 403 on authorize: unknown or inactive stream key, or a session
    /// rest-api does not accept.
    #[error("the control plane refused the session (HTTP 403)")]
    Refused,
    /// 429 on the open: a wrong stream key while the node is over
    /// rest-api's limit of wrong keys. Not transient either (the sender is
    /// closed, not retried).
    #[error("rest-api is rate limiting stream key checks of this node (HTTP 429)")]
    RateLimited,
    /// 400: rest-api does not accept the body (for a `swl` session: a
    /// rest-api without phone-session support).
    #[error("the control plane does not accept the request body (HTTP 400)")]
    BadRequest,
    #[error("unexpected HTTP status {0} from the control plane")]
    UnexpectedStatus(StatusCode),
    #[error("control plane answer is larger than 64 KiB")]
    BodyTooLarge,
    /// The authorize answer is not the expected shape (serde's message is
    /// dropped: it can quote values).
    #[error("control plane answer is not valid for the contract")]
    InvalidBody,
}

impl ControlError {
    /// Worth trying again later: the control plane is down, slow or
    /// failing. A rejection (400, 401, 403) is not.
    pub fn is_transient(&self) -> bool {
        match self {
            ControlError::Request(_) => true,
            ControlError::UnexpectedStatus(s) => {
                s.is_server_error() || *s == StatusCode::TOO_MANY_REQUESTS
            }
            _ => false,
        }
    }

    /// rest-api did not judge the request: it can't be reached, it failed, or
    /// something in front of it answered (a proxy's 404 or 502).
    pub fn is_unanswered(&self) -> bool {
        matches!(
            self,
            ControlError::Request(_) | ControlError::UnexpectedStatus(_)
        )
    }

    /// rest-api said no to this node, this request or this stream key.
    pub fn is_refusal(&self) -> bool {
        matches!(
            self,
            ControlError::Unauthorized
                | ControlError::Refused
                | ControlError::RateLimited
                | ControlError::BadRequest
        )
    }

    /// The stream key was wrong: the sender's doing. rest-api answers 429
    /// instead of 403 once the node had too many wrong keys, and never to a
    /// key it knows.
    pub fn is_wrong_key(&self) -> bool {
        matches!(self, ControlError::Refused | ControlError::RateLimited)
    }
}

pub(crate) fn status_error(status: StatusCode) -> ControlError {
    match status {
        StatusCode::UNAUTHORIZED => ControlError::Unauthorized,
        StatusCode::FORBIDDEN => ControlError::Refused,
        StatusCode::BAD_REQUEST => ControlError::BadRequest,
        s => ControlError::UnexpectedStatus(s),
    }
}

#[cfg(test)]
mod tests;
