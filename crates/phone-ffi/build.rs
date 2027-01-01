//! Gives the Android library a build ID. Sentry finds the function names of a
//! crash by it (scripts/android/upload-symbols.sh), and the NDK adds none.

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        println!("cargo:rustc-cdylib-link-arg=-Wl,--build-id=sha1");
    }
}
