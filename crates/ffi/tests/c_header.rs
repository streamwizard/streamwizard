// SPDX-License-Identifier: MIT
//! `include/swirl_core.h` compiles warning-free as C11 and as C++17 (the
//! `extern "C"` guards), and declares every function `src/c_api.rs`
//! exports. Linking and calling it from C is `tests/c/run.sh`.
#![cfg(unix)]

use std::path::Path;
use std::process::Command;

const HEADER: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/include/swirl_core.h");

fn compile(compiler: &str, lang_args: &[&str]) {
    let out = Command::new(compiler)
        .args(lang_args)
        .args(["-Wall", "-Wextra", "-Werror", "-pedantic", "-fsyntax-only"])
        .arg(HEADER)
        .output()
        .unwrap_or_else(|e| panic!("cannot run {compiler}: {e}"));
    assert!(
        out.status.success(),
        "{compiler} rejected swirl_core.h:\n{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

#[test]
fn header_compiles_as_c11() {
    compile("cc", &["-x", "c", "-std=c11"]);
}

#[test]
fn header_compiles_as_cpp17() {
    compile("c++", &["-x", "c++", "-std=c++17"]);
}

/// Every `extern "C"` function of the C API sources.
fn exported_functions() -> Vec<String> {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut names = Vec::new();
    for file in ["c_api.rs", "auth.rs", "auth/feeds.rs"] {
        let source = std::fs::read_to_string(src.join(file)).unwrap();
        names.extend(
            source
                .lines()
                .filter_map(|line| {
                    let line = line.trim();
                    line.strip_prefix("pub extern \"C\" fn ")
                        .or_else(|| line.strip_prefix("pub unsafe extern \"C\" fn "))
                })
                .filter_map(|rest| rest.split('(').next())
                .map(str::to_owned),
        );
    }
    names
}

/// The exchange's C surface (SWIRL-223 part 2) keeps its names: the shim,
/// the rig test and the review rely on them.
#[test]
fn the_exchange_functions_keep_their_names() {
    let header = std::fs::read_to_string(HEADER).unwrap();
    let exported = exported_functions();
    for decl in [
        "int swirl_auth_start(void);",
        "void swirl_auth_get_status(swirl_auth_status *out);",
        "int swirl_auth_request(void);",
        "swirl_client *swirl_client_start_from_session(const swirl_client_config *base);",
        "void swirl_auth_stop(void);",
        "int swirl_feeds_request(uint32_t max_age_ms);",
        "void swirl_feeds_get_status(swirl_feeds_status *out);",
        "uint32_t swirl_feeds_list(swirl_feeds_status *out, swirl_feed_fn cb, void *user);",
    ] {
        assert!(header.contains(decl), "{decl} in swirl_core.h");
        let name = decl.split('(').next().unwrap();
        let name = name.rsplit([' ', '*']).next().unwrap();
        assert!(exported.iter().any(|e| e == name), "{name} is exported");
    }
    assert!(header.contains("typedef struct swirl_auth_status {"));
}

#[test]
fn header_declares_every_exported_function() {
    let header = std::fs::read_to_string(HEADER).unwrap();
    let exported = exported_functions();
    assert!(exported.len() > 10, "{exported:?}");
    for name in &exported {
        // `uint8_t name(`, `const char *name(` or `swirl_client *name(`.
        let declared = [' ', '*']
            .iter()
            .any(|before| header.contains(&format!("{before}{name}(")));
        assert!(
            declared,
            "{name} is exported but not declared in swirl_core.h"
        );
    }
}
