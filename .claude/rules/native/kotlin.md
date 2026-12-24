---
paths:
  - "mobile/android/**"
---

# Kotlin file structure

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md); the reasons behind this page are in [code-structure.md](../../../docs/live/dev/code-structure.md).

- Keep a `.kt` file at 400 lines or less. 600 is the hard max: split before you add to a file
  over it. Check with `scripts/dev/file-sizes.sh`.
- One main class per file, file named after it (`StreamController.kt`). Small closely related
  declarations (a sealed state hierarchy, its data classes) may share the file.
- A file of only top-level functions/extensions is named after what they do
  (`AudioMath.kt`), never `Utils.kt`.
- Packages by feature under `com.streamwizard.irl` (`stream`, `media.audio`, `net`, `ui`),
  not by layer. Directory matches package.
- A class that grows past 400 lines: pull out a collaborator class with its own state
  (a helper the owner calls) for new or redesigned code. A move-only split (K3, SWIRL-288)
  moves whole private methods to `internal fun Class.x()` in `<Class><Topic>.kt`, members
  they use `private` to `internal`; import companion members and nested classes there.
- A field that belongs to one thread says so: `private var x by mainThread.field(null)`
  (`stream/OwnerThread.kt`). A debug build then stops on a change from another thread. Only the
  class that has the field sets it.
- Order inside a class: properties, init, public API, private helpers, companion object last.
- Visibility: `private` by default, `internal` for module-wide, `public` only for real API.
  Moving a `private` top-level declaration to another file makes it `internal`.
- Constants go in the companion object of the class that owns them, or a top-level
  `const val` in the same file.
- JVM unit tests in `app/src/test`, device tests in `app/src/androidTest`, same package as
  the class under test, named `<Class>Test`.
- A test class over 600 lines: split by behaviour into `<Class><Topic>Test` with shared
  setup in a small `<Class>TestFixture`; that is a design change, not a pure move.
- Never move or rename `external fun`, classes named in JNI (`Java_com_streamwizard_...`),
  the manifest, ProGuard rules or reflection without changing the other side in the same commit.
- Top-level functions compile to `<File>Kt`: moving them renames that JVM class; check
  nothing (JNI, ProGuard, Java callers) uses it.
- A move-only refactor changes no logic and no test bodies; compare test names from
  `app/build/test-results/testDebugUnitTest/*.xml` before and after.
