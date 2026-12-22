//! Rust panics to the app's crash reporter (SWIRL-125).
//!
//! `nativeInstallPanicReporter` (once, from `NativeSender`'s static init)
//! adds a panic hook: every panic, on any thread (a JNI call's or the
//! sender's own), has its thread and source location logged (`swl-native`,
//! never the message) and is handed to the static Kotlin method
//! `NativeSender.onRustPanic(String)` before it unwinds, as one line with
//! its thread, source location and message. Nothing else changes: a
//! JNI call still turns it into an `IllegalStateException` ([`guard`]), a
//! panic on the sender thread still ends that thread. The Kotlin side
//! scrubs the text before it leaves the phone; the secret only lives in
//! `Zeroizing` buffers that are never formatted.

use std::any::Any;
use std::panic::Location;
use std::sync::OnceLock;

use super::*;

struct Reporter {
    vm: JavaVM,
    /// `NativeSender`; a global ref, because a Rust thread's `FindClass`
    /// only sees the system class loader.
    class: GlobalRef,
}

static REPORTER: OnceLock<Reporter> = OnceLock::new();

/// `nativeInstallPanicReporter()`: installs the hook once per process;
/// later calls do nothing.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeInstallPanicReporter<'l>(
    mut env: JNIEnv<'l>,
    class: JClass<'l>,
) {
    guard(&mut env, (), |env| {
        if REPORTER.get().is_some() {
            return Ok(());
        }
        let reporter = Reporter {
            vm: env.get_java_vm()?,
            class: env.new_global_ref(&class)?,
        };
        if REPORTER.set(reporter).is_ok() {
            let previous = std::panic::take_hook();
            std::panic::set_hook(Box::new(move |info| {
                let thread = std::thread::current();
                let place = panic_place(thread.name(), info.location());
                // The message can hold anything: logcat gets the place only.
                log::warn(&format!("Rust panic on {place}"));
                report(&panic_text(&place, info.payload()));
                // The default hook writes to stderr, which Android discards.
                previous(info);
            }));
        }
        Ok(())
    });
}

/// `nativeDebugPanic()`: panics inside a JNI call (the debug screen's crash
/// reporting test). Throws `IllegalStateException` like any caught panic.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeDebugPanic<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
) {
    guard(&mut env, (), |_| -> Result<(), Fail> {
        panic!("test panic from nativeDebugPanic (SWIRL-125)")
    });
}

/// Where a panic happened: `thread '<name>' at <file>:<line>:<col>`. Code
/// positions only, so it may go to logcat.
pub fn panic_place(thread: Option<&str>, location: Option<&Location<'_>>) -> String {
    let at = location.map_or_else(
        || "an unknown place".to_owned(),
        |l| format!("{}:{}:{}", l.file(), l.line(), l.column()),
    );
    format!("thread '{}' at {at}", thread.unwrap_or("unnamed"))
}

/// The report: `Rust panic on <place>: <message>`. Only for the crash
/// reporter, which scrubs it; never logged.
pub fn panic_text(place: &str, payload: &(dyn Any + Send)) -> String {
    let message = payload
        .downcast_ref::<&str>()
        .copied()
        .or_else(|| payload.downcast_ref::<String>().map(String::as_str))
        .unwrap_or("(no message)");
    format!("Rust panic on {place}: {message}")
}

/// Hands `text` to Kotlin on the panicking thread; a failure only loses the
/// report (the place is in logcat either way).
fn report(text: &str) {
    let Some(r) = REPORTER.get() else { return };
    let Ok(mut env) = r.vm.attach_current_thread_as_daemon() else {
        return;
    };
    // A JNI call that failed just before the panic may have left a Java
    // exception pending: set it aside for the call, then put it back.
    let pending = env.exception_occurred().ok().filter(|e| !e.is_null());
    if pending.is_some() {
        let _ = env.exception_clear();
    }
    let called = env.with_local_frame(4, |env| -> jni::errors::Result<()> {
        let s = env.new_string(text)?;
        let class: &JClass<'_> = r.class.as_obj().into();
        env.call_static_method(
            class,
            "onRustPanic",
            "(Ljava/lang/String;)V",
            &[(&s).into()],
        )?;
        Ok(())
    });
    if called.is_err() || env.exception_check().unwrap_or(false) {
        let _ = env.exception_clear();
    }
    if let Some(e) = pending {
        let _ = env.throw(e);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn panic_text_names_thread_place_and_message() {
        let here = Location::caller();
        let place = panic_place(Some("swl-sender"), Some(here));
        let want = format!(
            "thread 'swl-sender' at {}:{}:{}",
            here.file(),
            here.line(),
            here.column()
        );
        assert_eq!(place, want, "the logged part: no message");
        let text = panic_text(&place, &"index out of bounds");
        assert_eq!(text, format!("Rust panic on {want}: index out of bounds"));
        let owned: Box<dyn Any + Send> = Box::new(String::from("formatted 42"));
        let nowhere = panic_place(None, None);
        assert_eq!(nowhere, "thread 'unnamed' at an unknown place");
        assert!(panic_text(&nowhere, owned.as_ref()).ends_with(": formatted 42"));
        assert!(panic_text(&nowhere, &7_u32).ends_with(": (no message)"));
    }
}
