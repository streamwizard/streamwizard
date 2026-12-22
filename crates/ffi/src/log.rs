// SPDX-License-Identifier: MIT
//! Minimal logging. When a host installed a callback with
//! [`crate::c_api::swirl_set_log_callback`] (the OBS plugin routes it into
//! `blog`), every line goes there; otherwise to logcat on Android
//! (`__android_log_write` from the NDK's liblog) and stderr elsewhere.
//! Callers never pass secrets.

use std::ffi::{CString, c_char, c_int};
use std::ptr;
use std::sync::atomic::{AtomicPtr, Ordering};

/// `swirl_log_callback` from `include/swirl_core.h`.
pub type LogCallback = extern "C" fn(level: c_int, msg: *const c_char);

/// `SWIRL_LOG_WARNING` (= OBS `LOG_WARNING`).
pub const LEVEL_WARNING: c_int = 200;
/// `SWIRL_LOG_INFO` (= OBS `LOG_INFO`).
pub const LEVEL_INFO: c_int = 300;

/// The installed callback, type-erased; null when none is set.
static CALLBACK: AtomicPtr<()> = AtomicPtr::new(ptr::null_mut());

pub fn set_callback(cb: Option<LogCallback>) {
    let raw = cb.map_or(ptr::null_mut(), |f| f as *mut ());
    CALLBACK.store(raw, Ordering::Release);
}

fn callback() -> Option<LogCallback> {
    let raw = CALLBACK.load(Ordering::Acquire);
    if raw.is_null() {
        return None;
    }
    // SAFETY: every non-null value was stored by `set_callback` from a
    // `LogCallback`, and function and data pointers have the same size and
    // representation on every target this crate builds for.
    Some(unsafe { std::mem::transmute::<*mut (), LogCallback>(raw) })
}

/// `msg` as a C string; interior NULs become spaces so nothing is cut off.
fn c_text(msg: &str) -> CString {
    CString::new(msg.replace('\0', " ")).unwrap_or_default()
}

pub fn warn(msg: &str) {
    if let Some(cb) = callback() {
        let text = c_text(msg);
        cb(LEVEL_WARNING, text.as_ptr());
        return;
    }
    platform_warn(msg);
}

/// An info line: to the host's callback only (no platform default, so the
/// app's logcat and the tests' stderr stay quiet).
pub fn info(msg: &str) {
    if let Some(cb) = callback() {
        let text = c_text(msg);
        cb(LEVEL_INFO, text.as_ptr());
    }
}

#[cfg(target_os = "android")]
fn platform_warn(msg: &str) {
    #[link(name = "log")]
    unsafe extern "C" {
        fn __android_log_write(prio: c_int, tag: *const c_char, text: *const c_char) -> c_int;
    }
    const ANDROID_LOG_WARN: c_int = 5;

    let text = c_text(msg);
    // SAFETY: both pointers are valid NUL-terminated strings that outlive
    // the call; liblog copies them.
    unsafe {
        __android_log_write(ANDROID_LOG_WARN, c"swl-native".as_ptr(), text.as_ptr());
    }
}

#[cfg(not(target_os = "android"))]
fn platform_warn(msg: &str) {
    eprintln!("swl-native: {msg}");
}
