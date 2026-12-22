//! Native API of the phone side of the protocol.
//!
//! - JNI ([`jni_bridge`]): `com.streamwizard.irl.net.NativeSender`, the
//!   Android app's bridge to the Rust sender (`crates/sender`). The
//!   Kotlin side is documented in `crates/phone-ffi/README.md`.
//! - iOS later: a C ABI over the same sender goes here too.
//!
//! The OBS plugin's C API is `crates/ffi`; nothing of this crate is linked
//! into the plugin (SWIRL-153). Nothing here logs, stores or returns the
//! session secret.

pub mod denoise;
mod handles;
pub mod jni_bridge;
pub mod links;
mod log;
