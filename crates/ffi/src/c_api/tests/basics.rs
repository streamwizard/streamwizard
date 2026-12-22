// SPDX-License-Identifier: MIT

use super::*;

#[test]
fn exposes_protocol_version() {
    assert_eq!(swirl_protocol_version(), protocol::PROTOCOL_VERSION);
}

#[test]
fn core_version_is_a_static_c_string() {
    let first = swirl_core_version();
    assert_eq!(
        first,
        swirl_core_version(),
        "same static storage on every call"
    );
    // SAFETY: the pointer comes from a `&'static CStr`.
    let text = unsafe { CStr::from_ptr(first) };
    assert_eq!(text.to_str().unwrap(), env!("CARGO_PKG_VERSION"));
}

static SEEN: Mutex<Vec<(c_int, String)>> = Mutex::new(Vec::new());

extern "C" fn record(level: c_int, msg: *const c_char) {
    // SAFETY: the core passes a valid NUL-terminated string that lives
    // for the duration of the call.
    let text = unsafe { CStr::from_ptr(msg) }
        .to_string_lossy()
        .into_owned();
    SEEN.lock().unwrap().push((level, text));
}

fn seen(text: &str) -> Vec<c_int> {
    SEEN.lock()
        .unwrap()
        .iter()
        .filter(|(_, t)| t == text)
        .map(|(level, _)| *level)
        .collect()
}

// The only test that installs a callback: the callback is process-wide.
// Other tests may log concurrently, so this matches on unique messages
// instead of counting every line.
#[test]
fn log_callback_receives_warnings_until_cleared() {
    swirl_set_log_callback(Some(record));
    log::warn("c_api test: routed\0with nul");
    assert_eq!(
        seen("c_api test: routed with nul"),
        vec![log::LEVEL_WARNING]
    );

    swirl_set_log_callback(None);
    log::warn("c_api test: after clear");
    assert!(seen("c_api test: after clear").is_empty());
}
