// SPDX-License-Identifier: MIT

use super::*;

/// Reads and parses a dev connection file. The error text never holds any
/// part of the file.
///
/// # Safety
///
/// `path` is NULL or a NUL-terminated string.
pub(super) unsafe fn read_dev_connection(
    path: *const c_char,
) -> Result<crate::dev_connection::DevConnection, String> {
    if path.is_null() {
        return Err("path or config is NULL".into());
    }
    // SAFETY: a non-NULL path is a NUL-terminated string (contract above).
    let Ok(path) = unsafe { CStr::from_ptr(path) }.to_str() else {
        return Err("path is not UTF-8".into());
    };
    let text =
        read_owner_only(path).map_err(|e| format!("cannot read the dev connection file: {e}"))?;
    std::str::from_utf8(&text)
        .map_err(|_| crate::dev_connection::DevConnectionError::Json)
        .and_then(crate::dev_connection::parse)
        .map_err(|e| format!("dev connection file: {}", e.as_str()))
}

/// The file's bytes, if only its owner can read it (SWIRL-504: the
/// ingest and the plugin token file refuse the same). The mode is read from
/// the open file, so a swap after the check is not read.
fn read_owner_only(path: &str) -> std::io::Result<Zeroizing<Vec<u8>>> {
    use std::io::Read;
    let mut file = std::fs::File::open(path)?;
    let meta = file.metadata()?;
    // Windows has no mode bits; the plugin runs on Linux (cloud OBS).
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o077 != 0 {
            return Err(std::io::Error::other(
                "group or others have access (chmod 600)",
            ));
        }
    }
    let mut text = Zeroizing::new(Vec::with_capacity(meta.len() as usize));
    file.read_to_end(&mut text)?;
    Ok(text)
}

/// The downlink of a C API client: it announces only the caps the caller
/// opted into (SWIRL-174), unlike the Rust default.
pub(crate) fn downlink_config(reliability: ReliabilityConfig, caps: u8) -> DownlinkConfig {
    DownlinkConfig {
        reliability,
        caps: caps & SWIRL_CAP_PTS_OFFSET,
        ..DownlinkConfig::default()
    }
}

/// What a client starts with: where to send and the session's keys.
pub(crate) struct Credentials<'a> {
    pub(crate) host: &'a str,
    pub(crate) port: u16,
    pub(crate) session_id: u64,
    pub(crate) secret: Zeroizing<[u8; SESSION_SECRET_LEN]>,
    /// The connection's latency budget from its credentials (the dev
    /// connection file, SWIRL-133; an exchanged session). Wins over the
    /// config's `latency_ms`.
    pub(crate) latency_ms: Option<u32>,
    /// Fault injection: fail this long after start (tests only).
    pub(crate) fault_fail_after_ms: Option<u64>,
}

/// Every client of this C API starts here, through
/// `used_credentials::start_once`: no second client on a used session id
/// or secret in this process (§4.3). `reporter` (a client from an
/// exchanged session) hears this client's connection state and its stop.
pub(crate) fn start_client(
    what: &str,
    creds: Credentials<'_>,
    cfg: &swirl_client_config,
    reporter: Option<&Reporter>,
) -> *mut swirl_client {
    let Credentials {
        host,
        port,
        session_id,
        secret,
        latency_ms,
        fault_fail_after_ms,
    } = creds;
    if session_id == 0 {
        log::warn(&format!("{what}: session id 0"));
        return std::ptr::null_mut();
    }
    let reliability = match client_reliability(latency_ms, cfg.latency_ms) {
        Ok(r) => r,
        Err(e) => {
            log::warn(&format!("{what}: {e}"));
            return std::ptr::null_mut();
        }
    };
    let remote = match feed_client::resolve(host, port) {
        Ok(a) => a,
        Err(e) => {
            log::warn(&format!("{what}: cannot resolve the ingest address: {e}"));
            return std::ptr::null_mut();
        }
    };
    let fingerprint = Fingerprint::of(&secret);
    let mut config = ClientConfig::new(session_id, secret, remote);
    config.downlink = downlink_config(reliability, cfg.caps);
    let callbacks = CCallbacks {
        on_feed_state: cfg.on_feed_state,
        on_frame: cfg.on_frame,
        on_connection: cfg.on_connection,
        on_failure: cfg.on_failure,
        user: cfg.user,
        reporter: reporter.cloned(),
    };
    let started = used_credentials::start_once(session_id, &fingerprint, || {
        match Client::start(config, Box::new(callbacks)) {
            Ok(client) => Some(client),
            Err(e) => {
                log::warn(&format!("{what}: {e}"));
                None
            }
        }
    });
    let client = match started {
        Ok(Some(client)) => client,
        Ok(None) => return std::ptr::null_mut(),
        Err(AlreadyUsed) => {
            log::warn(&format!(
                "{what}: session {session_id:016x} or its secret was already used by a \
                 client in this process (one secret per process run); a new client \
                 needs a new session"
            ));
            return std::ptr::null_mut();
        }
    };
    log::info(&format!(
        "plugin client started: session {session_id:016x}, ingest {remote}, latency {} ms ({})",
        reliability.latency_us / 1000,
        if latency_ms.is_some() {
            "from the credentials"
        } else {
            "from the config"
        }
    ));
    if let Some(ms) = fault_fail_after_ms {
        inject_failure(&client, ms);
    }
    Box::into_raw(Box::new(swirl_client {
        client,
        reporter: reporter.cloned(),
    }))
}

#[cfg(any(test, feature = "fault-injection"))]
fn inject_failure(client: &Client, ms: u64) {
    log::warn(&format!(
        "fault injection: the plugin client fails in {ms} ms"
    ));
    client.inject_failure_after(std::time::Duration::from_millis(ms));
}

#[cfg(not(any(test, feature = "fault-injection")))]
fn inject_failure(_client: &Client, _ms: u64) {}
