use super::*;

#[derive(Deserialize)]
struct WireSession<'a> {
    #[serde(borrow)]
    session_id: std::borrow::Cow<'a, str>,
    session_secret: SecretField,
    protocol_version: u8,
    user_id: String,
    stream_key_id: String,
    output_keys: Vec<String>,
    /// Missing in rest-api before SWIRL-132.
    #[serde(borrow, default)]
    created_at: Option<std::borrow::Cow<'a, str>>,
    #[serde(borrow)]
    expires_at: std::borrow::Cow<'a, str>,
    /// Missing in rest-api before SWIRL-133.
    #[serde(default)]
    latency_ms: Option<u32>,
    /// SWIRL-375 auto-grow cap; absent = fixed delay.
    #[serde(default)]
    latency_max_ms: Option<u32>,
    /// Not sent by rest-api yet (SWIRL-118). Any JSON value: a bad one
    /// falls back to the env default instead of failing the lookup.
    #[serde(default)]
    max_bitrate_kbps: Option<serde_json::Value>,
    /// SWIRL-40, not sent by rest-api yet. Any JSON value, as
    /// `max_bitrate_kbps`.
    #[serde(default)]
    outage_degraded_ms: Option<serde_json::Value>,
    #[serde(default)]
    outage_down_ms: Option<serde_json::Value>,
    #[serde(default)]
    outage_back_ms: Option<serde_json::Value>,
}

/// The lookup's outage thresholds (see [`Session::outage`]).
fn outage_thresholds(
    id: SessionId,
    [deg, down, back]: [&Option<serde_json::Value>; 3],
) -> OutageThresholds {
    let ms = |v: &Option<serde_json::Value>| match v {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(v) => v
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .map(Some)
            .ok_or(()),
    };
    let checked = match (ms(deg), ms(down), ms(back)) {
        (Ok(d), Ok(o), Ok(b)) => OutageThresholds::from_lookup(d, o, b),
        _ => Err("outage thresholds are not whole numbers of ms".to_owned()),
    };
    checked.unwrap_or_else(|e| {
        warn!(session = %id, error = %e, "session lookup: bad outage thresholds; defaults used");
        OutageThresholds::default()
    })
}

pub(super) fn parse_session(
    body: &[u8],
    requested: SessionId,
    now: OffsetDateTime,
) -> Result<Session, LookupError> {
    let wire: WireSession<'_> =
        serde_json::from_slice(body).map_err(|e| LookupError::InvalidBody(e.into()))?;
    let secret = wire.session_secret.0.map_err(LookupError::InvalidSecret)?;
    let id = checked_id(&wire.session_id, requested)?;
    let (expires_at, expires_at_clamped) = checked_expiry(&wire.expires_at, id, now)?;
    let outage = outage_thresholds(
        id,
        [
            &wire.outage_degraded_ms,
            &wire.outage_down_ms,
            &wire.outage_back_ms,
        ],
    );
    let created_at = wire
        .created_at
        .map(|c| OffsetDateTime::parse(&c, &Rfc3339).map_err(|_| LookupError::InvalidCreatedAt))
        .transpose()?;

    Ok(Session {
        id,
        secret,
        protocol_version: wire.protocol_version,
        user_id: wire.user_id,
        stream_key_id: wire.stream_key_id,
        output_keys: Zeroizing::new(wire.output_keys),
        created_at,
        expires_at,
        expires_at_clamped,
        latency_ms: wire.latency_ms,
        latency_max_ms: wire.latency_max_ms,
        max_bitrate_kbps: MaxBitrate::from_json(wire.max_bitrate_kbps),
        outage,
    })
}

/// The response's `session_id`, which must be the requested one.
fn checked_id(wire: &str, requested: SessionId) -> Result<SessionId, LookupError> {
    let id: SessionId = wire.parse().map_err(|_| LookupError::InvalidSessionId)?;
    if id != requested {
        return Err(LookupError::SessionIdMismatch);
    }
    Ok(id)
}

/// `expires_at`: in the future, clamped to `now` + 24 h (SWIRL-140).
/// Returns it and whether it was clamped.
fn checked_expiry(
    wire: &str,
    id: SessionId,
    now: OffsetDateTime,
) -> Result<(OffsetDateTime, bool), LookupError> {
    let expires_at =
        OffsetDateTime::parse(wire, &Rfc3339).map_err(|_| LookupError::InvalidExpiry)?;
    if expires_at <= now {
        return Err(LookupError::Expired);
    }
    let latest = now + MAX_SESSION_LIFETIME;
    if expires_at > latest {
        debug!(
            session = %id,
            expires_at = %expires_at,
            clamped_to = %latest,
            "session expires_at is more than 24 h ahead; clamped"
        );
        return Ok((latest, true));
    }
    Ok((expires_at, false))
}

#[derive(Deserialize)]
struct WirePluginSession<'a> {
    #[serde(borrow)]
    session_id: std::borrow::Cow<'a, str>,
    session_secret: SecretField,
    protocol_version: u8,
    user_id: String,
    instance_id: String,
    output_keys: Vec<String>,
    /// Missing in rest-api before SWIRL-227.
    #[serde(default)]
    feeds: Vec<FeedRef>,
    #[serde(borrow)]
    created_at: std::borrow::Cow<'a, str>,
    #[serde(borrow)]
    expires_at: std::borrow::Cow<'a, str>,
    latency_ms: u32,
    /// `"x.y.z"` or null; missing in rest-api before SWIRL-327. Any JSON
    /// value, so an unreadable one never fails the lookup.
    #[serde(default)]
    client_build: serde_json::Value,
}

pub(super) fn parse_plugin_session(
    body: &[u8],
    requested: SessionId,
    now: OffsetDateTime,
) -> Result<PluginSession, LookupError> {
    let wire: WirePluginSession<'_> =
        serde_json::from_slice(body).map_err(|e| LookupError::InvalidBody(e.into()))?;
    let secret = wire.session_secret.0.map_err(LookupError::InvalidSecret)?;
    let id = checked_id(&wire.session_id, requested)?;
    let (expires_at, expires_at_clamped) = checked_expiry(&wire.expires_at, id, now)?;
    let created_at = OffsetDateTime::parse(&wire.created_at, &Rfc3339)
        .map_err(|_| LookupError::InvalidCreatedAt)?;
    let latency_us = u64::from(wire.latency_ms) * 1000;
    if !(PLUGIN_MIN_LATENCY_US..=PLUGIN_MAX_LATENCY_US).contains(&latency_us) {
        return Err(LookupError::BadLatency(wire.latency_ms));
    }
    let client_build = wire
        .client_build
        .as_str()
        .and_then(crate::features::parse_build);
    if client_build.is_none() && !wire.client_build.is_null() {
        debug!(plugin = %id, "plugin session client_build is not x.y.z; counted as unknown");
    }
    Ok(PluginSession {
        id,
        secret,
        protocol_version: wire.protocol_version,
        user_id: wire.user_id,
        instance_id: wire.instance_id,
        output_keys: Zeroizing::new(wire.output_keys),
        feeds: wire.feeds,
        created_at,
        expires_at,
        expires_at_clamped,
        latency_ms: wire.latency_ms,
        client_build: client_build.unwrap_or(crate::features::UNKNOWN_BUILD),
    })
}
