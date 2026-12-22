# Code structure: file size and layout rules

Scope: Rust in `crates/*`, Kotlin in `mobile/android/app/src/**`.
Short versions: `.claude/rules/native/rust.md`, `.claude/rules/native/kotlin.md`.
Check: `scripts/dev/file-sizes.sh` (exit 1 over the hard max, `--warn` to only print).

Main goal: short files are easier to read and review.

## 1. Size limits

| | Target | Hard max |
|---|---|---|
| Rust `.rs` (src and tests) | 500 lines | 800 lines |
| Kotlin `.kt` (main and test) | 400 lines | 600 lines |

- **Why 500 for Rust:** a file of that size can be read and reviewed in one go.
- **Why 800 hard max:** tokio's 90th percentile file is 540 lines, and its larger modules
  are already split. 800 lines leaves room for one big type plus its docs.
  Our limit is stricter than any big project: rustc's tidy check only stops at 3000 lines.
  — https://github.com/rust-lang/rust/pull/60167
- **Why 400/600 for Kotlin:** Kotlin's conventions say a file should not exceed "a few
  hundred lines". detekt's `LargeClass` rule fires at 600.
  — https://kotlinlang.org/docs/coding-conventions.html , https://detekt.dev/docs/rules/complexity/
- **Tests count too:** whoever fixes a test reads the whole test file.
- **Functions:** no hard rule. clippy's `too_many_lines` (100 lines) is a pedantic lint that
  is off by default. We leave it off: splitting a function is a design change, not a move.
  — https://doc.rust-lang.org/clippy/lint_configuration.html

## 2. Rust layout

- **`foo.rs` + `foo/child.rs`, no new `mod.rs`.** The Book calls this the idiomatic style
  and `mod.rs` the older one. Many open files all named `mod.rs` are hard to tell apart.
  Existing `mod.rs` files stay (renaming them is churn).
  — https://doc.rust-lang.org/book/ch07-05-separating-modules-into-different-files.html
- **The parent holds the main type, its module docs, and the `mod`/`use` lines.**
  Children hold one topic each (`srt_out/caller_stats.rs`, `bitrate/probe.rs`).
  A reader opens the parent to get the map, then one child.
- **Methods may be split across child modules as `impl Type { ... }` blocks.** Private
  items are visible in their module and all its descendants, so a child can use the
  parent's private fields. Methods in a child that the parent calls must be `pub(super)`.
  — https://doc.rust-lang.org/reference/visibility-and-privacy.html
- **Types used by several children go in `foo/types.rs`; errors in `error.rs`** (per crate,
  or per big module). Then every child imports from one place.
- **Re-exports:** when code moves, `pub use child::Item;` in the parent keeps every outside
  path the same. That lets a move touch only the files being split. rust-analyzer avoids
  re-exports in non-library code because they make two names for one item. We accept that
  for the cleanup; new code imports from the real path.
  — https://github.com/rust-lang/rust-analyzer/blob/master/docs/book/src/contributing/style.md
- **Naming:** files and modules `snake_case`, types `UpperCamelCase`, constants
  `SCREAMING_SNAKE_CASE` (API guidelines C-CASE). No `utils.rs` or `misc.rs`: name the file
  after what it holds. — https://rust-lang.github.io/api-guidelines/naming.html
- **Visibility:** the narrowest that compiles: private, `pub(super)`, `pub(crate)`, `pub`.
  Wide visibility makes a reader search the whole crate for callers.
- **Order inside a file:** public items first; types before fns and impls (rust-analyzer
  style). The top of the file then reads as the API.

## 3. Rust tests

- **Unit tests in a sibling file:** `foo.rs` has `#[cfg(test)] mod tests;` and the tests
  live in `foo/tests.rs`, starting with `use super::*;`. This works exactly like the inline
  module (the tests can still reach private items), and `foo.rs` is no
  longer half tests. rust-analyzer has 24 such `tests.rs` files.
  — https://doc.rust-lang.org/book/ch11-03-test-organization.html
- **A tests file over 800 lines:** `foo/tests.rs` keeps `use super::*;`, the shared
  helpers, and `mod <topic>;`. Each `foo/tests/<topic>.rs` starts with `use super::*;` and
  holds whole `#[test]` fns. Test paths gain one segment, which is fine.
- **Integration tests:** one file in `tests/` is one test binary. Shared helpers go in
  `tests/common/mod.rs`; `tests/common.rs` would become an empty test binary of its own.
  — https://doc.rust-lang.org/book/ch11-03-test-organization.html
- **Split an integration test with submodules, not new top-level files.** Every top-level
  file is one more binary to link, which costs build time. New code uses Cargo's multi-file
  layout `tests/<name>/main.rs` + `tests/<name>/<topic>.rs`.
  — https://doc.rust-lang.org/cargo/guide/project-layout.html
- **Trap:** in a crate root `tests/<name>.rs`, `mod x;` loads `tests/x.rs`, and Cargo also
  builds that file as its own test binary. Without renaming the root, use
  `#[path = "<name>/x.rs"] mod x;` (the pattern `crates/ingest/tests/bitrate_spike.rs` uses).
  The cleanup keeps the layouts its area plans chose: `#[path]` children in ingest,
  `tests/<name>/main.rs` in sender, `tests/<name>_<topic>/mod.rs` in plugin-auth.
- **Test helpers used by many crates** (like `crates/protocol/tests/harness/`) stay where
  they are. They are pulled in with `#[path]`, and their child modules resolve relative to
  the included file, so moving or splitting them needs a plan of its own.

## 4. Kotlin layout

- **One main class per file, named after it.** Small closely related declarations (a sealed
  state hierarchy with its data classes) may share the file. A file of only functions gets a
  descriptive name, never `Utils.kt`. — https://kotlinlang.org/docs/coding-conventions.html
- **Packages by feature** (`stream`, `media.audio`, `net`, `ui`), with the directory
  matching the package. The architecture guide splits code by concern into classes, files
  and packages, and warns against putting everything in one Activity.
  — https://developer.android.com/topic/architecture
- **Order inside a class:** properties and init, secondary constructors, methods, companion
  object last (Kotlin conventions). — https://kotlinlang.org/docs/coding-conventions.html
- **Shrink a big class by pulling out a collaborator class with its own state** when the
  code is new or being redesigned. Kotlin has nothing like `pub(super)`: extension functions
  in another file cannot reach `private` members.
  — https://kotlinlang.org/docs/visibility-modifiers.html
- **A move-only split of a class body (K3):** whole private methods move by topic to
  `<Class><Topic>.kt` in the same package as `internal fun <Class>.x()` extensions, and the
  members they use go from `private` to `internal`. The cost is module-wide visibility of
  those members; the gain is a split with no logic change. Companion members are not in
  scope in an extension: import them (`<Class>.Companion.X`), and nested classes too.
  First used for `StreamController.kt` (SWIRL-288).
- **Visibility:** `private` by default, `internal` for module-wide use. A top-level `private`
  is visible only in its file, so moving it to another file makes it `internal`.
  — https://kotlinlang.org/docs/visibility-modifiers.html
- **JVM names:** top-level functions in `Foo.kt` compile to class `FooKt`. Moving them
  renames that class, which matters for JNI, ProGuard rules and Java callers.
- **Tests:** JVM tests in `app/src/test`, device tests in `app/src/androidTest`, same
  package as the class under test, class named `<Class>Test`. Underscores are allowed in
  test names. — https://developer.android.com/studio/test/test-in-android-studio ,
  https://developer.android.com/kotlin/style-guide
- **A big test class** is split by behaviour into `<Class><Topic>Test` with shared setup in a
  `<Class>TestFixture`. That changes test code, so it is a design task.

## 5. Which splits are mechanical

The cleanup moves code only: no logic changes, test bodies byte-identical, public paths
the same. These kinds count as a pure move (each with a code):

| Code | Move | Visibility change |
|---|---|---|
| R1 | inline `mod tests { }` to `foo/tests.rs` | none |
| R2 | big `foo/tests.rs` into `foo/tests/<topic>.rs` | none (helpers stay in `tests.rs`) |
| R3 | whole methods / `impl` blocks to `foo/<topic>.rs` | moved private methods to `pub(super)` |
| R4 | whole free fns, types, consts, trait impls to `foo/<topic>.rs` | moved private items and fields the parent touches to `pub(super)`; `pub use` keeps outside paths |
| R5 | whole integration test fns to `tests/<name>/<topic>.rs` | none |
| K1 | whole top-level Kotlin declarations to a new file, same package | `private` to `internal` |
| K2 | a non-`inner` nested class nobody names as `Outer.Nested` to top level | none |
| K3 | whole private methods of a class to `internal fun Class.x()` extensions in `<Class><Topic>.kt`, same package (§4) | moved methods and the members and nested classes they use, `private` to `internal` |

Never mechanical (marked "needs design" and skipped):

- Splitting one function, one method body, or one struct.
- Splitting a Kotlin class body other than by K3, or a test class with shared `@Before`
  state or fields.
- Moving code across crates, or changing a public path without a re-export.
- `macro_rules!` used by textual order across the cut.
- Code with `include_str!`, `include_bytes!`, `#[path]`, `file!()` or `line!()` whose
  relative path would change.
- JNI/FFI: `extern "C"`, `#[no_mangle]`, `Java_*` fns, `#[repr(C)]` wire structs, cbindgen
  inputs, Kotlin `external fun`, `@Keep`, anything named in the manifest, ProGuard or
  reflection.
- **Logging:** `tracing`'s default target is the module path. Moving code into a child
  keeps the prefix, so `RUST_LOG=ingest::srt_out=debug` still matches. Moving it anywhere
  else, or code using `module_path!()` or explicit targets, can silence filters we use
  (`ingest::plugin`, `ingest::srt_out::caller_stats`).
- A test fn that would have to be edited to move.

## 6. Verifying a move

- Same tests before and after:
  `cargo test -p <crate> --all-targets -- --list --format terse 2>/dev/null | grep ': test$' | sort`.
  Compare the full names for R1/R3/R4, leaf names and counts for R2/R5.
- `cargo build --workspace --all-targets`, `cargo test -p <crate>`,
  `cargo clippy -p <crate> --all-targets`, `cargo fmt --check`.
- Kotlin: `./gradlew :app:testDebugUnitTest`, then compare the test names in
  `app/build/test-results/testDebugUnitTest/*.xml`.
- `git diff --stat` for a move should show roughly equal lines added and removed.
