//! Links the system libsrt. Build hosts need the development package
//! (Debian/Ubuntu: `libsrt-openssl-dev`, which provides `libsrt.so`);
//! production images only need the runtime (`libsrt1.5-openssl`).
//!
//! `SRT_LIB_DIR` adds a library search path for a libsrt outside the
//! default linker paths.

fn main() {
    println!("cargo:rerun-if-env-changed=SRT_LIB_DIR");
    if let Ok(dir) = std::env::var("SRT_LIB_DIR")
        && !dir.is_empty()
    {
        println!("cargo:rustc-link-search=native={dir}");
    }
    println!("cargo:rustc-link-lib=dylib=srt");
}
