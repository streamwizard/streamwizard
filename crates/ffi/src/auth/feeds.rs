// SPDX-License-Identifier: MIT
//! The feed list in the C API (SWIRL-229): `swirl_feeds_*`, declared in
//! `include/swirl_core.h`. The exchange worker fetches it on its thread;
//! these calls never wait for the network. Feed ids and names are not
//! secrets; the token never crosses into C.

use std::ffi::{CString, c_char, c_int, c_void};
use std::time::Duration;

use plugin_auth::{FeedList, FeedsState};

use super::{Slot, slot};

/// `SWIRL_FEEDS_*`: 0 = no exchange, else `plugin_auth::FeedsState`.
pub const SWIRL_FEEDS_NOT_CONFIGURED: c_int = 0;
pub const SWIRL_FEEDS_NONE: c_int = FeedsState::None as c_int;
pub const SWIRL_FEEDS_FETCHING: c_int = FeedsState::Fetching as c_int;
pub const SWIRL_FEEDS_READY: c_int = FeedsState::Ready as c_int;
pub const SWIRL_FEEDS_ERROR: c_int = FeedsState::Error as c_int;
pub const SWIRL_FEEDS_NOT_LOGGED_IN: c_int = FeedsState::NotLoggedIn as c_int;
pub const SWIRL_FEEDS_FORBIDDEN: c_int = FeedsState::Forbidden as c_int;
const _: () = assert!(
    SWIRL_FEEDS_NONE == 1
        && SWIRL_FEEDS_FETCHING == 2
        && SWIRL_FEEDS_READY == 3
        && SWIRL_FEEDS_ERROR == 4
        && SWIRL_FEEDS_NOT_LOGGED_IN == 5
        && SWIRL_FEEDS_FORBIDDEN == 6,
    "the values in swirl_core.h"
);

/// `swirl_feeds_status` (see `swirl_core.h`): 16 bytes, no padding.
#[repr(C)]
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
#[allow(non_camel_case_types)]
pub struct swirl_feeds_status {
    pub state: c_int,
    pub http_status: u32,
    pub generation: u32,
    pub count: u32,
}

impl From<&FeedList> for swirl_feeds_status {
    fn from(f: &FeedList) -> Self {
        Self {
            state: f.state as c_int,
            http_status: u32::from(f.http_status),
            generation: f.generation,
            count: u32::try_from(f.feeds.len()).unwrap_or(u32::MAX),
        }
    }
}

/// `swirl_feed_fn`: one feed, as NUL-terminated UTF-8, valid during the
/// call only.
#[allow(non_camel_case_types)]
pub type swirl_feed_fn =
    Option<unsafe extern "C" fn(user: *mut c_void, id: *const c_char, name: *const c_char)>;

/// Asks the worker for the feed list; returns at once with the state.
/// A no-op while a fetch is on its way, while the last one finished less
/// than `max_age_ms` ago (0 = fetch now) or during a 429's `Retry-After`.
#[unsafe(no_mangle)]
pub extern "C" fn swirl_feeds_request(max_age_ms: u32) -> c_int {
    match &*slot() {
        Slot::Running(w) => w.request_feeds(Duration::from_millis(u64::from(max_age_ms))) as c_int,
        _ => SWIRL_FEEDS_NOT_CONFIGURED,
    }
}

/// Writes the feed list's status to `out` (two short locks, no list copy,
/// never the network). NULL `out` does nothing.
///
/// # Safety
///
/// `out` is NULL or writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swirl_feeds_get_status(out: *mut swirl_feeds_status) {
    let st = match &*slot() {
        Slot::Running(w) => w.with_feeds(|f| swirl_feeds_status::from(f)),
        _ => swirl_feeds_status::default(),
    };
    // SAFETY: NULL or writable (contract above).
    if let Some(out) = unsafe { out.as_mut() } {
        *out = st;
    }
}

/// Copies the latest list, writes its status to `out` (if not NULL) and
/// then calls `cb` once per feed, in the rest-api's order, with no lock
/// held. Returns the number of feeds.
///
/// # Safety
///
/// `out` is NULL or writable; `cb` is NULL or a function that may be
/// called with `user` (it may call any `swirl_*` function).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swirl_feeds_list(
    out: *mut swirl_feeds_status,
    cb: swirl_feed_fn,
    user: *mut c_void,
) -> u32 {
    let (st, feeds) = match &*slot() {
        Slot::Running(w) => w.with_feeds(|f| (swirl_feeds_status::from(f), f.feeds.clone())),
        _ => (swirl_feeds_status::default(), Vec::new()),
    };
    // SAFETY: NULL or writable (contract above).
    if let Some(out) = unsafe { out.as_mut() } {
        *out = st;
    }
    if let Some(cb) = cb {
        for f in &feeds {
            // The answer's checks leave no NUL in an id or a name.
            let (Ok(id), Ok(name)) = (CString::new(f.id.as_str()), CString::new(f.name.as_str()))
            else {
                continue;
            };
            // SAFETY: the caller's callback and user (contract above); the
            // strings live until it returns.
            unsafe { cb(user, id.as_ptr(), name.as_ptr()) };
        }
    }
    st.count
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constants_and_layout_match_the_header() {
        let header = include_str!("../../include/swirl_core.h");
        for (name, v) in [
            ("SWIRL_FEEDS_NOT_CONFIGURED", SWIRL_FEEDS_NOT_CONFIGURED),
            ("SWIRL_FEEDS_NONE", SWIRL_FEEDS_NONE),
            ("SWIRL_FEEDS_FETCHING", SWIRL_FEEDS_FETCHING),
            ("SWIRL_FEEDS_READY", SWIRL_FEEDS_READY),
            ("SWIRL_FEEDS_ERROR", SWIRL_FEEDS_ERROR),
            ("SWIRL_FEEDS_NOT_LOGGED_IN", SWIRL_FEEDS_NOT_LOGGED_IN),
            ("SWIRL_FEEDS_FORBIDDEN", SWIRL_FEEDS_FORBIDDEN),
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
        assert_eq!(size_of::<swirl_feeds_status>(), 16);
        assert_eq!(offset_of!(swirl_feeds_status, http_status), 4);
        assert_eq!(offset_of!(swirl_feeds_status, generation), 8);
        assert_eq!(offset_of!(swirl_feeds_status, count), 12);
    }
}
