---
paths:
  - "crates/**"
  - "tools/**"
  - "Cargo.toml"
---

# Rust file structure

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md); the reasons behind this page are in [code-structure.md](../../../docs/live/dev/code-structure.md).

- Keep a `.rs` file at 500 lines or less. 800 is the hard max: split before you add to a file
  over it. Check with `scripts/dev/file-sizes.sh`.
- Layout: `foo.rs` + `foo/` for children (no new `mod.rs` files). The parent holds the main
  type, its docs and `mod`/`use` lines; children hold one topic each (`foo/parse.rs`,
  `foo/stats.rs`).
- Unit tests go in `foo/tests.rs` behind `#[cfg(test)] mod tests;` and start with
  `use super::*;`. Never add a new inline `mod tests { ... }` block to a file over 300 lines.
- A tests file over 800 lines: `foo/tests.rs` keeps shared helpers and `mod <topic>;`,
  topics go to `foo/tests/<topic>.rs`.
- Integration tests: one binary per `tests/<name>.rs` or `tests/<name>/main.rs`; shared
  helpers in `tests/common/mod.rs`. Split a big one into `tests/<name>/main.rs` +
  `tests/<name>/<topic>.rs`, not new top-level files (each is one more binary to link).
  In `tests/<name>.rs`, a plain `mod x;` loads `tests/x.rs`, which Cargo also builds as a
  binary: use `#[path = "<name>/x.rs"] mod x;` there (ingest's existing pattern).
- Several methods of one type may live in child modules as `impl Type { ... }` blocks.
  Methods there that the parent calls are `pub(super)`.
- Use the narrowest visibility: private, then `pub(super)`, then `pub(crate)`, then `pub`.
- Keep public paths stable with `pub use child::Item;` in the parent when you move items.
- Errors: one `error.rs` per crate or per big module; types used by many children go in
  `foo/types.rs`.
- Names: modules and files `snake_case`, types `UpperCamelCase`, no `utils.rs`/`misc.rs`
  grab bags; name the file after what it holds.
- Do not move `#[no_mangle]`, `extern "C"`, `Java_*` JNI fns or `#[repr(C)]` structs without
  checking the cbindgen/JNI side.
- `tracing` targets follow the module path. Moving code into a child keeps the prefix; moving
  it elsewhere breaks `RUST_LOG` filters such as `ingest::plugin=debug`.
- `include_str!`/`include_bytes!`/`#[path]` are relative to the file: fix the path when
  the file moves.
- A refactor that only moves code changes no logic and no test bodies; compare
  `cargo test -p <crate> --all-targets -- --list --format terse` before and after.
- CI runs the tests with `cargo-nextest` (`.config/nextest.toml`): each test in its own
  process, four at once, spread over four runners. A test must not count on another test in
  the same binary, and one that measures time must hold with three others running.
- `tracing::error!` in `ingest` and `switcher` is sent to Sentry (`crates/crash-reports`): use it
  for what a person must look at, `warn!` for the rest. An error that ends the start gets the
  target `crash_reports::LOG_ONLY`, because the container restarts in a loop. The crate takes out
  keys, tokens and IP addresses, but don't log them in the first place.
