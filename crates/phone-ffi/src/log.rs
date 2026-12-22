//! Minimal logging: warnings to logcat on Android (`__android_log_write`
//! from the NDK's liblog, tag `swl-native`) and to stderr elsewhere.
//! Callers never pass secrets.

#[cfg(target_os = "android")]
pub fn warn(msg: &str) {
    use std::ffi::{CString, c_char, c_int};

    #[link(name = "log")]
    unsafe extern "C" {
        fn __android_log_write(prio: c_int, tag: *const c_char, text: *const c_char) -> c_int;
    }
    const ANDROID_LOG_WARN: c_int = 5;

    // Interior NULs become spaces so nothing is cut off.
    let text = CString::new(msg.replace('\0', " ")).unwrap_or_default();
    // SAFETY: both pointers are valid NUL-terminated strings that outlive
    // the call; liblog copies them.
    unsafe {
        __android_log_write(ANDROID_LOG_WARN, c"swl-native".as_ptr(), text.as_ptr());
    }
}

#[cfg(not(target_os = "android"))]
pub fn warn(msg: &str) {
    eprintln!("swl-native: {msg}");
}
