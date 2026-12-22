// SPDX-License-Identifier: MIT
//! The plugin session exchange in the C API (SWIRL-223 part 2,
//! architecture §11.2 and §11.4): `swirl_auth_*` and
//! `swirl_client_start_from_session`, declared in `include/swirl_core.h`.
//!
//! One [`plugin_auth::Worker`] per process run (thread `swl-auth`) makes
//! every HTTP call. The session secret never crosses into C: the shim asks
//! for a session, polls the lock-free status, and has the core start the
//! client from the ready session. The client's connection state goes back
//! to the worker (renewal only while connected, the churn guard), and so
//! does its stop.

use std::ffi::c_int;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use plugin_auth::{Config, LogLevel, LogSink, State, Status, StatusCell, Timing, Worker};
use zeroize::Zeroizing;

use crate::c_api::{Credentials, start_client, swirl_client, swirl_client_config};
use crate::log;

mod feeds;
pub use feeds::*;

/// `SWIRL_AUTH_*`: the worker's states (`plugin_auth::State`).
pub const SWIRL_AUTH_NOT_CONFIGURED: c_int = State::NotConfigured as c_int;
pub const SWIRL_AUTH_IDLE: c_int = State::Idle as c_int;
pub const SWIRL_AUTH_FETCHING: c_int = State::Fetching as c_int;
pub const SWIRL_AUTH_READY: c_int = State::Ready as c_int;
pub const SWIRL_AUTH_ERROR: c_int = State::Error as c_int;
pub const SWIRL_AUTH_UNAUTHORIZED: c_int = State::Unauthorized as c_int;
pub const SWIRL_AUTH_FORBIDDEN: c_int = State::Forbidden as c_int;
const _: () = assert!(
    SWIRL_AUTH_NOT_CONFIGURED == 0
        && SWIRL_AUTH_IDLE == 1
        && SWIRL_AUTH_FETCHING == 2
        && SWIRL_AUTH_READY == 3
        && SWIRL_AUTH_ERROR == 4
        && SWIRL_AUTH_UNAUTHORIZED == 5
        && SWIRL_AUTH_FORBIDDEN == 6,
    "the values in swirl_core.h"
);

/// `swirl_auth_status` (see `swirl_core.h`): 12 bytes, no padding.
#[repr(C)]
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
#[allow(non_camel_case_types)]
pub struct swirl_auth_status {
    pub state: c_int,
    pub http_status: u32,
    pub retry_in_ms: u32,
}

impl From<Status> for swirl_auth_status {
    fn from(st: Status) -> Self {
        // Rounded up: 0 only once the time has really passed.
        let ms = st.retry_in.as_nanos().div_ceil(1_000_000);
        Self {
            state: st.state as c_int,
            http_status: u32::from(st.http_status),
            retry_in_ms: u32::try_from(ms).unwrap_or(u32::MAX),
        }
    }
}

/// The worker's status, read lock-free by `swirl_auth_get_status`.
static STATUS: StatusCell = StatusCell::new();

enum Slot {
    /// Never started, or stopped.
    Unstarted,
    /// Started without a usable configuration (logged once).
    NotConfigured,
    Running(Worker),
}

/// The worker. Held only for short, non-blocking calls: never across an
/// HTTP call, a DNS lookup or `Worker::stop`.
static SLOT: Mutex<Slot> = Mutex::new(Slot::Unstarted);

fn slot() -> MutexGuard<'static, Slot> {
    SLOT.lock().unwrap_or_else(PoisonError::into_inner)
}

fn log_sink() -> LogSink {
    Arc::new(|level, msg: &str| match level {
        LogLevel::Info => log::info(msg),
        LogLevel::Warning => log::warn(msg),
    })
}

/// Reads `SWL_API_URL`, `SWL_PLUGIN_ALLOW_HTTP` and `SWL_PLUGIN_TOKEN_FILE`
/// once and starts the worker thread (`swl-auth`). Idempotent: a second
/// call returns the first one's state without reading anything again.
/// Returns `SWIRL_AUTH_IDLE` or `SWIRL_AUTH_NOT_CONFIGURED` (logged once,
/// with the reason). Sends nothing yet.
#[unsafe(no_mangle)]
pub extern "C" fn swirl_auth_start() -> c_int {
    start_with(Config::from_env, Timing::default())
}

fn start_with(config: impl FnOnce() -> Config, timing: Timing) -> c_int {
    let mut slot = slot();
    match &*slot {
        Slot::Running(_) => return SWIRL_AUTH_IDLE,
        Slot::NotConfigured => return SWIRL_AUTH_NOT_CONFIGURED,
        Slot::Unstarted => {}
    }
    match Worker::start(config(), timing, log_sink(), &STATUS) {
        Ok(w) => {
            *slot = Slot::Running(w);
            log::info(
                "plugin session exchange on: sessions come from the rest-api in SWL_API_URL, \
                 with the token in SWL_PLUGIN_TOKEN_FILE",
            );
            SWIRL_AUTH_IDLE
        }
        Err(e) => {
            STATUS.set_not_configured();
            *slot = Slot::NotConfigured;
            log::info(&format!("plugin session exchange off: {e}"));
            SWIRL_AUTH_NOT_CONFIGURED
        }
    }
}

/// Writes the worker's status to `out`. Lock-free (atomics only), never
/// logs, never blocks: callable from a graphics thread every frame. NULL
/// `out` does nothing.
///
/// # Safety
///
/// `out` is NULL or writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swirl_auth_get_status(out: *mut swirl_auth_status) {
    // SAFETY: NULL or writable (contract above).
    if let Some(out) = unsafe { out.as_mut() } {
        *out = STATUS.load().into();
    }
}

/// Asks the worker for a new session and returns at once with the state.
/// A no-op while one is being fetched, one is ready or `retry_in_ms` has
/// not passed. Never blocks on the network.
#[unsafe(no_mangle)]
pub extern "C" fn swirl_auth_request() -> c_int {
    match &*slot() {
        Slot::Running(w) => w.request() as c_int,
        _ => SWIRL_AUTH_NOT_CONFIGURED,
    }
}

/// Takes the ready session and starts a client from it, through the same
/// `start_client` as every other client (one secret per process run):
/// the first ingest endpoint, the session's `latency_ms` (`base`'s must be
/// 0 or the same), the callbacks and `user` from `base`. Blocking DNS.
/// NULL when no session is ready or on any error (logged); the session is
/// spent either way. A session for another protocol version is dropped.
///
/// # Safety
///
/// `base` is NULL or a valid config, as for `swirl_client_start`; its
/// callbacks and `user` must stay valid until `swirl_client_stop` returns.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swirl_client_start_from_session(
    base: *const swirl_client_config,
) -> *mut swirl_client {
    const WHAT: &str = "swirl_client_start_from_session";
    // SAFETY: NULL or a valid config (contract above).
    let Some(base) = (unsafe { base.as_ref() }) else {
        log::warn(&format!("{WHAT}: config is NULL"));
        return std::ptr::null_mut();
    };
    let taken = match &*slot() {
        Slot::Running(w) => w.take(),
        _ => None,
    };
    let Some((session, reporter)) = taken else {
        log::warn(&format!("{WHAT}: no session is ready"));
        return std::ptr::null_mut();
    };
    let id = session.session_id;
    let ours = u32::from(protocol::PROTOCOL_VERSION);
    if session.protocol_version != ours {
        log::warn(&format!(
            "{WHAT}: session {id:016x} is for protocol version {}, this core speaks {ours}; \
             the session is dropped",
            session.protocol_version
        ));
        reporter.stopped();
        return std::ptr::null_mut();
    }
    let Some(first) = session.ingest.first() else {
        log::warn(&format!("{WHAT}: session {id:016x} has no ingest endpoint"));
        reporter.stopped();
        return std::ptr::null_mut();
    };
    let client = start_client(
        WHAT,
        Credentials {
            host: &first.host,
            port: first.port,
            session_id: id,
            secret: Zeroizing::new(*session.secret()),
            latency_ms: Some(session.latency_ms),
            fault_fail_after_ms: None,
        },
        base,
        Some(&reporter),
    );
    if client.is_null() {
        // No client runs on it: no renewal, and the churn guard counts it
        // as a session that died young.
        reporter.stopped();
    }
    client
}

/// At module unload, after the client was stopped: ends the newest session
/// (best effort, at most 1 s) and stops the worker. Returns within about
/// 1.5 s whatever the network does. The status is "not configured"
/// afterwards; `swirl_auth_start` may be called again.
#[unsafe(no_mangle)]
pub extern "C" fn swirl_auth_stop() {
    let old = std::mem::replace(&mut *slot(), Slot::Unstarted);
    if let Slot::Running(w) = old {
        w.stop();
    }
    STATUS.set_not_configured();
}

#[cfg(test)]
mod tests {
    use std::ffi::{CStr, c_char, c_void};
    use std::io::{Read, Write};
    use std::net::{TcpListener, UdpSocket};
    use std::os::unix::fs::OpenOptionsExt;
    use std::time::{Duration, Instant};

    use super::*;
    use crate::c_api::{swirl_client_get_stats, swirl_client_stats, swirl_client_stop};
    mod exchange;

    #[test]
    fn constants_and_layout_match_the_header() {
        let header = include_str!("../include/swirl_core.h");
        for (name, v) in [
            ("SWIRL_AUTH_NOT_CONFIGURED", SWIRL_AUTH_NOT_CONFIGURED),
            ("SWIRL_AUTH_IDLE", SWIRL_AUTH_IDLE),
            ("SWIRL_AUTH_FETCHING", SWIRL_AUTH_FETCHING),
            ("SWIRL_AUTH_READY", SWIRL_AUTH_READY),
            ("SWIRL_AUTH_ERROR", SWIRL_AUTH_ERROR),
            ("SWIRL_AUTH_UNAUTHORIZED", SWIRL_AUTH_UNAUTHORIZED),
            ("SWIRL_AUTH_FORBIDDEN", SWIRL_AUTH_FORBIDDEN),
        ] {
            let v = v.to_string();
            assert!(
                header
                    .lines()
                    .any(|l| l.split_whitespace().take(3).eq(["#define", name, &v])),
                "{name} = {v} in swirl_core.h"
            );
        }
        use std::mem::{offset_of, size_of};
        assert_eq!(size_of::<swirl_auth_status>(), 12);
        assert_eq!(offset_of!(swirl_auth_status, http_status), 4);
        assert_eq!(offset_of!(swirl_auth_status, retry_in_ms), 8);
    }
}
