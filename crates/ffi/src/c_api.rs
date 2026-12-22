// SPDX-License-Identifier: MIT
//! C ABI for the OBS plugin (and iOS later), declared by hand in
//! `crates/ffi/include/swirl_core.h`. Keep the two in sync: every function
//! here has a prototype there, with the same types.
//!
//! The functions never unwind (a panic in an `extern "C"` function
//! aborts) and never hand out anything the caller must free, except a
//! `swirl_client`, which only `swirl_client_stop` frees.
//!
//! The plugin client (`swirl_client_*`) is the OBS plugin's end of a plugin
//! connection (`crates/feed-client`, architecture §11.4).

use std::ffi::{CStr, c_char, c_int, c_void};

use feed_client::{
    Callbacks, Client, ClientConfig, ClientStats, Connection, DownlinkConfig, Frame, FrameTiming,
    OutputKey, ReliabilityConfig, SESSION_SECRET_LEN, SlotState, Stopped, SubscribeError,
    Subscription,
};
use zeroize::Zeroizing;

use plugin_auth::Reporter;

use crate::log::{self, LogCallback};
use crate::used_credentials::{self, AlreadyUsed, Fingerprint};

mod c_callbacks;
mod client_start;

use c_callbacks::CCallbacks;
use client_start::read_dev_connection;
pub(crate) use client_start::{Credentials, start_client};

/// The crate version, NUL-terminated for C.
const CORE_VERSION: &CStr =
    match CStr::from_bytes_with_nul(concat!(env!("CARGO_PKG_VERSION"), "\0").as_bytes()) {
        Ok(version) => version,
        Err(_) => panic!("CARGO_PKG_VERSION contains a NUL"),
    };

/// Wire protocol version (`protocol::PROTOCOL_VERSION`).
#[unsafe(no_mangle)]
pub extern "C" fn swirl_protocol_version() -> u8 {
    protocol::PROTOCOL_VERSION
}

/// Version of this crate (`CARGO_PKG_VERSION`), e.g. `"0.1.0"`. Static
/// storage: valid forever, never freed by the caller.
#[unsafe(no_mangle)]
pub extern "C" fn swirl_core_version() -> *const c_char {
    CORE_VERSION.as_ptr()
}

/// Routes the core's log lines to `cb` (NULL restores the default: logcat
/// on Android, stderr elsewhere). `cb` gets a level (`SWIRL_LOG_*`, equal
/// to OBS `LOG_*`) and a NUL-terminated message that is valid only during
/// the call. It can be called from any thread, also concurrently, and must
/// not call back into the core. Safe to call at any time from any thread;
/// a line already being logged may still reach the previous callback, so
/// a host that unloads the callback's code must first stop every core
/// thread.
#[unsafe(no_mangle)]
pub extern "C" fn swirl_set_log_callback(cb: Option<LogCallback>) {
    log::set_callback(cb);
}

// ---------------------------------------------------------------------------
// Plugin client

/// `swirl_client_set_subscriptions` and friends: success.
pub const SWIRL_OK: c_int = 0;
/// A NULL pointer, a NULL key or more than 64 entries.
pub const SWIRL_ERR_ARGUMENT: c_int = -1;
/// The set breaks the protocol rules: a slot twice, or a key that is not
/// 1..=128 printable ASCII characters without spaces.
pub const SWIRL_ERR_INVALID: c_int = -2;
/// The client has stopped (or failed).
pub const SWIRL_ERR_STOPPED: c_int = -3;
/// `swirl_dev_connection_check`: the session id or the secret was already
/// used by a client in this process (one secret per process run, §4.3).
pub const SWIRL_ERR_USED: c_int = -4;

/// Connection states (`on_connection`, `swirl_client_stats.connection`):
/// the [`Connection`] codes. 2 (`SWIRL_DISCONNECTED`) is not reported any
/// more since SWIRL-172 and keeps its number; `SWIRL_CONN_LOST` was
/// appended.
pub const SWIRL_CONNECTING: c_int = Connection::Connecting as c_int;
pub const SWIRL_CONNECTED: c_int = Connection::Connected as c_int;
pub const SWIRL_DISCONNECTED: c_int = 2;
pub const SWIRL_CONN_LOST: c_int = Connection::Lost as c_int;
const _: () = assert!(
    SWIRL_CONNECTING == 0 && SWIRL_CONNECTED == 1 && SWIRL_CONN_LOST == 3,
    "the values in swirl_core.h"
);

/// `swirl_feed_state_callback`.
pub type FeedStateCallback = extern "C" fn(user: *mut c_void, slot: u8, state: c_int);
/// `swirl_frame_callback`.
pub type FrameCallback = extern "C" fn(
    user: *mut c_void,
    slot: u8,
    frame_type: c_int,
    capture_ts_us: u64,
    data: *const u8,
    len: usize,
    timing: *const swirl_frame_timing,
);

/// `swirl_frame_timing` (SWIRL-101): 8-byte fields first, then the flags,
/// explicit padding and `pts_offset_us` (SWIRL-174, in what were reserved
/// bytes), 32 bytes without implicit padding.
#[repr(C)]
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
#[allow(non_camel_case_types)]
pub struct swirl_frame_timing {
    pub original_capture_ts_us: u64,
    pub capture_age_us: i64,
    pub sync_uncertainty_us: u64,
    pub has_original_capture_ts: u8,
    pub has_capture_age: u8,
    pub reserved: [u8; 2],
    /// The frame's presentation time − its `capture_ts_us` (SWIRL-174).
    pub pts_offset_us: u32,
}

impl From<&FrameTiming> for swirl_frame_timing {
    fn from(t: &FrameTiming) -> Self {
        Self {
            original_capture_ts_us: t.original_capture_ts.unwrap_or(0),
            capture_age_us: t.capture_age_us.unwrap_or(0),
            sync_uncertainty_us: t.capture_age_us.and(t.sync_uncertainty_us).unwrap_or(0),
            has_original_capture_ts: t.original_capture_ts.is_some().into(),
            has_capture_age: t.capture_age_us.is_some().into(),
            reserved: [0; 2],
            pts_offset_us: 0,
        }
    }
}
/// `swirl_connection_callback`.
pub type ConnectionCallback = extern "C" fn(user: *mut c_void, connection: c_int);
/// `swirl_failure_callback`.
pub type FailureCallback = extern "C" fn(user: *mut c_void);

/// `swirl_client_config` (see `swirl_core.h`).
#[repr(C)]
#[allow(non_camel_case_types)]
pub struct swirl_client_config {
    pub host: *const c_char,
    pub port: u16,
    pub session_id: u64,
    pub secret: [u8; SESSION_SECRET_LEN],
    pub latency_ms: u32,
    pub on_feed_state: Option<FeedStateCallback>,
    pub on_frame: Option<FrameCallback>,
    pub on_connection: Option<ConnectionCallback>,
    pub user: *mut c_void,
    /// Appended, so the earlier fields keep their offsets (SWIRL-130).
    pub on_failure: Option<FailureCallback>,
    /// `SWIRL_CAP_*` (SWIRL-174); 0 announces none. Last.
    pub caps: u8,
}

/// `SWIRL_CAP_PTS_OFFSET`: the caller's `on_frame` handles
/// `pts_offset_us` (the protocol's `CAP_PTS_OFFSET`).
pub const SWIRL_CAP_PTS_OFFSET: u8 = feed_client::CAP_PTS_OFFSET;

/// `swirl_subscription`.
#[repr(C)]
#[allow(non_camel_case_types)]
pub struct swirl_subscription {
    pub slot: u8,
    pub key: *const c_char,
}

/// `swirl_client_stats`.
#[repr(C)]
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
#[allow(non_camel_case_types)]
pub struct swirl_client_stats {
    pub run: u32,
    pub connection: u32,
    pub datagrams_in: u64,
    pub bytes_in: u64,
    pub datagrams_out: u64,
    pub bytes_out: u64,
    pub open_errors: u64,
    pub heartbeats: u64,
    pub feed_states: u64,
    pub subscribe_parts_sent: u64,
    pub frames: u64,
    pub frame_bytes: u64,
    pub frames_lost: u64,
    pub frames_gated: u64,
    pub nacks_sent: u64,
    pub send_errors: u64,
    pub srtt_us: u64,
    pub keyframe_requests: u64,
    pub clock_synced: u64,
    pub clock_uncertainty_us: u64,
    pub clock_maps: u64,
}

impl From<ClientStats> for swirl_client_stats {
    fn from(s: ClientStats) -> Self {
        let d = s.downlink;
        Self {
            run: s.run as u32,
            connection: s.connection as u32,
            datagrams_in: d.datagrams_in,
            bytes_in: d.bytes_in,
            datagrams_out: d.datagrams_out,
            bytes_out: d.bytes_out,
            open_errors: d.open_errors,
            heartbeats: d.heartbeats,
            feed_states: d.feed_states,
            subscribe_parts_sent: d.subscribe_parts_sent,
            frames: d.frames,
            frame_bytes: d.frame_bytes,
            frames_lost: d.frames_lost,
            frames_gated: d.frames_gated,
            nacks_sent: d.nacks_sent,
            send_errors: s.send_errors,
            srtt_us: s.srtt_us,
            keyframe_requests: d.keyframe_requests,
            clock_synced: d.clock_synced.into(),
            clock_uncertainty_us: d.clock_uncertainty_us,
            clock_maps: d.clock_maps,
        }
    }
}

/// The opaque `swirl_client`.
#[allow(non_camel_case_types)]
pub struct swirl_client {
    client: Client,
    /// A client started from an exchanged session
    /// (`swirl_client_start_from_session`): tells the worker when it stops.
    reporter: Option<Reporter>,
}

/// Starts a plugin client: resolves `host:port` once (blocking DNS), binds
/// a UDP socket and starts the client and receive threads. Returns NULL on
/// any error (logged through the log callback; never with the secret),
/// also when a client in this process already used this session id or
/// secret (one secret per process run, §4.3). The secret is copied; the
/// caller's copy stays theirs (wipe it).
///
/// # Safety
///
/// `cfg` is NULL or points to a valid `swirl_client_config` whose `host`
/// is NULL or a NUL-terminated string; both only need to live for the
/// call. The callbacks and `user` must stay valid until
/// `swirl_client_stop` returns.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swirl_client_start(cfg: *const swirl_client_config) -> *mut swirl_client {
    // SAFETY: the caller passes NULL or a valid config.
    let Some(cfg) = (unsafe { cfg.as_ref() }) else {
        log::warn("swirl_client_start: config is NULL");
        return std::ptr::null_mut();
    };
    let secret = Zeroizing::new(cfg.secret);
    if cfg.host.is_null() {
        log::warn("swirl_client_start: host is NULL");
        return std::ptr::null_mut();
    }
    // SAFETY: non-NULL `host` is a NUL-terminated string (contract above).
    let Ok(host) = unsafe { CStr::from_ptr(cfg.host) }.to_str() else {
        log::warn("swirl_client_start: host is not UTF-8");
        return std::ptr::null_mut();
    };
    start_client(
        "swirl_client_start",
        Credentials {
            host,
            port: cfg.port,
            session_id: cfg.session_id,
            secret,
            latency_ms: None,
            fault_fail_after_ms: None,
        },
        cfg,
        None,
    )
}

/// Starts a client from a dev connection file (`dev-connection.json`, see
/// `swirl_core.h`): `ingest` (HOST:PORT), `session_id`, `secret` and the
/// optional `latency_ms` come from the file, the callbacks and `user` from
/// `base` (whose `host`, `port`, `session_id` and `secret` are ignored;
/// its `latency_ms` applies only when the file has none, and must be 0 or
/// the file's value otherwise). NULL on any error, logged without any part
/// of the file; also when a client in this process already used the file's
/// session id or secret.
///
/// # Safety
///
/// `path` is NULL or a NUL-terminated UTF-8 path; `base` is NULL or a
/// valid config, as for `swirl_client_start`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swirl_client_start_from_file(
    path: *const c_char,
    base: *const swirl_client_config,
) -> *mut swirl_client {
    const WHAT: &str = "swirl_client_start_from_file";
    // SAFETY: NULL or valid pointers (contract above).
    let Some(base) = (unsafe { base.as_ref() }) else {
        log::warn(&format!("{WHAT}: path or config is NULL"));
        return std::ptr::null_mut();
    };
    // SAFETY: as above.
    let conn = match unsafe { read_dev_connection(path) } {
        Ok(c) => c,
        Err(e) => {
            log::warn(&format!("{WHAT}: {e}"));
            return std::ptr::null_mut();
        }
    };
    start_client(
        WHAT,
        Credentials {
            host: &conn.host,
            port: conn.port,
            session_id: conn.session_id,
            secret: conn.secret,
            latency_ms: conn.latency_ms,
            #[cfg(any(test, feature = "fault-injection"))]
            fault_fail_after_ms: conn.fault_fail_after_ms,
            #[cfg(not(any(test, feature = "fault-injection")))]
            fault_fail_after_ms: None,
        },
        base,
        None,
    )
}

/// Checks a dev connection file without starting anything (SWIRL-130):
/// `SWIRL_OK` when it is readable and valid and no client in this process
/// used its session id or secret yet, `SWIRL_ERR_USED` when one did,
/// `SWIRL_ERR_INVALID` when it is missing, unreadable or invalid,
/// `SWIRL_ERR_ARGUMENT` for NULL. Never logs, so it can be polled.
///
/// # Safety
///
/// `path` is NULL or a NUL-terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swirl_dev_connection_check(path: *const c_char) -> c_int {
    if path.is_null() {
        return SWIRL_ERR_ARGUMENT;
    }
    // SAFETY: a non-NULL path is a NUL-terminated string (contract above).
    match unsafe { read_dev_connection(path) } {
        Ok(c) if used_credentials::is_used(c.session_id, &Fingerprint::of(&c.secret)) => {
            SWIRL_ERR_USED
        }
        Ok(_) => SWIRL_OK,
        Err(_) => SWIRL_ERR_INVALID,
    }
}

/// The plugin reliability profile with the connection's budget: the
/// credentials' `latency_ms` (the ingest has the same value), else the
/// config's (0 = 300 ms). A config value that contradicts the credentials
/// is an error, not silently ignored.
fn client_reliability(
    credentials_ms: Option<u32>,
    config_ms: u32,
) -> Result<ReliabilityConfig, &'static str> {
    let ms = match (credentials_ms, config_ms) {
        (Some(c), m) if m != 0 && m != c => {
            return Err("latency_ms in the config differs from the credentials' latency_ms");
        }
        (Some(c), _) => c,
        (None, 0) => return Ok(ReliabilityConfig::plugin()),
        (None, m) => m,
    };
    let reliability = ReliabilityConfig::plugin_with_latency(u64::from(ms) * 1000);
    reliability
        .validate()
        .map(|()| reliability)
        .map_err(|_| "latency_ms must be 0 (default 300) or 100..=2000")
}

/// Replaces the subscriptions with `entries[0..n]` (any slot order). The
/// keys are copied. Returns `SWIRL_OK` or a negative `SWIRL_ERR_*`.
///
/// # Safety
///
/// `client` is NULL or a live client from `swirl_client_start`; `entries`
/// is NULL (only with `n` 0) or points to `n` entries whose keys are NULL
/// or NUL-terminated strings, valid for the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swirl_client_set_subscriptions(
    client: *mut swirl_client,
    entries: *const swirl_subscription,
    n: usize,
) -> c_int {
    // SAFETY: NULL or a live client (contract above).
    let Some(client) = (unsafe { client.as_ref() }) else {
        return SWIRL_ERR_ARGUMENT;
    };
    if n > protocol::MAX_SUBSCRIPTIONS || (n > 0 && entries.is_null()) {
        return SWIRL_ERR_ARGUMENT;
    }
    let raw: &[swirl_subscription] = if n == 0 {
        &[]
    } else {
        // SAFETY: `entries` points to `n` valid entries (contract above).
        unsafe { std::slice::from_raw_parts(entries, n) }
    };
    let mut subs = Vec::with_capacity(n);
    for e in raw {
        if e.key.is_null() {
            return SWIRL_ERR_ARGUMENT;
        }
        // SAFETY: a non-NULL key is a NUL-terminated string.
        let bytes = unsafe { CStr::from_ptr(e.key) }.to_bytes();
        let Ok(key) = std::str::from_utf8(bytes)
            .map_err(|_| ())
            .and_then(|k| OutputKey::new(k).map_err(|_| ()))
        else {
            return SWIRL_ERR_INVALID;
        };
        subs.push(Subscription { slot: e.slot, key });
    }
    match client.client.set_subscriptions(subs) {
        Ok(()) => SWIRL_OK,
        Err(SubscribeError::Invalid(_)) => SWIRL_ERR_INVALID,
        Err(SubscribeError::Stopped) => SWIRL_ERR_STOPPED,
    }
}

/// Asks the ingest for a keyframe on `slot` (SWIRL-27). Non-blocking, from
/// any thread: the client thread sends it, and again at most once per
/// second while the slot waits, until a keyframe for it arrives. Slots that
/// are not subscribed or not live are ignored there (still `SWIRL_OK`).
/// Returns `SWIRL_OK`, `SWIRL_ERR_ARGUMENT` (NULL) or `SWIRL_ERR_STOPPED`.
///
/// # Safety
///
/// `client` is NULL or a live client.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swirl_client_request_keyframe(
    client: *mut swirl_client,
    slot: u8,
) -> c_int {
    // SAFETY: NULL or a live client (contract above).
    let Some(client) = (unsafe { client.as_ref() }) else {
        return SWIRL_ERR_ARGUMENT;
    };
    match client.client.request_keyframe(slot) {
        Ok(()) => SWIRL_OK,
        Err(Stopped) => SWIRL_ERR_STOPPED,
    }
}

/// Writes the current stats to `out`. Either pointer NULL: does nothing.
///
/// # Safety
///
/// `client` is NULL or a live client; `out` is NULL or writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swirl_client_get_stats(
    client: *const swirl_client,
    out: *mut swirl_client_stats,
) {
    // SAFETY: NULL or valid pointers (contract above).
    let (Some(client), Some(out)) = (unsafe { client.as_ref() }, unsafe { out.as_mut() }) else {
        return;
    };
    *out = client.client.stats().into();
}

/// Stops the client, joins its threads and frees it. After it returns no
/// callback runs. NULL is a no-op. Must not be called from a callback. A
/// client from an exchanged session tells the worker it stopped (no more
/// renewals for its session).
///
/// # Safety
///
/// `client` is NULL or a live client from `swirl_client_start`, not used
/// again afterwards.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swirl_client_stop(client: *mut swirl_client) {
    if client.is_null() {
        return;
    }
    // SAFETY: a live client from `swirl_client_start` (Box::into_raw),
    // freed exactly once here.
    let client = unsafe { Box::from_raw(client) };
    client.client.stop();
    if let Some(r) = &client.reporter {
        r.stopped();
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::c_int;
    use std::sync::Mutex;

    use super::*;
    mod basics;
    mod client;
    mod failure;

    // ----- plugin client -----

    use std::net::UdpSocket;

    fn config(host: &CStr, port: u16) -> swirl_client_config {
        swirl_client_config {
            host: host.as_ptr(),
            port,
            session_id: 0x5726_0000_0000_0f01,
            secret: [9; 32],
            latency_ms: 0,
            on_feed_state: None,
            on_frame: None,
            on_connection: None,
            user: std::ptr::null_mut(),
            on_failure: None,
            caps: 0,
        }
    }

    thread_local! {
        static CONNECTIONS: std::cell::RefCell<Vec<c_int>> =
            const { std::cell::RefCell::new(Vec::new()) };
    }

    extern "C" fn record_connection(_user: *mut c_void, connection: c_int) {
        CONNECTIONS.with(|c| c.borrow_mut().push(connection));
    }

    #[test]
    fn connection_callback_gets_the_header_values() {
        let mut cb = CCallbacks {
            on_feed_state: None,
            on_frame: None,
            on_connection: Some(record_connection),
            on_failure: None,
            user: std::ptr::null_mut(),
            reporter: None,
        };
        cb.on_connection(Connection::Connected);
        cb.on_connection(Connection::Lost);
        cb.on_connection(Connection::Connected);
        assert_eq!(
            CONNECTIONS.with(|c| c.borrow().clone()),
            [SWIRL_CONNECTED, SWIRL_CONN_LOST, SWIRL_CONNECTED]
        );
        // The header defines the same numbers.
        let header = include_str!("../include/swirl_core.h");
        for (name, v) in [
            ("SWIRL_CONNECTING", SWIRL_CONNECTING),
            ("SWIRL_CONNECTED", SWIRL_CONNECTED),
            ("SWIRL_DISCONNECTED", SWIRL_DISCONNECTED),
            ("SWIRL_CONN_LOST", SWIRL_CONN_LOST),
        ] {
            let v = v.to_string();
            assert!(
                header
                    .lines()
                    .any(|l| l.split_whitespace().take(3).eq(["#define", name, &v])),
                "{name} = {v} in swirl_core.h"
            );
        }
        let stats = swirl_client_stats::from(ClientStats {
            connection: Connection::Lost,
            ..ClientStats::default()
        });
        assert_eq!(stats.connection, SWIRL_CONN_LOST as u32);
    }
}
