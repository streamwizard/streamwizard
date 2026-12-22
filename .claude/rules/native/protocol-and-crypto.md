---
paths:
  - "crates/**"
  - "mobile/**"
  - "plugins/**"
---

# Wire protocol, crypto and unsafe code

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md); the design is in [docs/live/architecture.md](../../../docs/live/architecture.md) (an index: read it, then only the page you need).

- **The wire format lives in `crates/protocol` and nowhere else.** Phone, ingest and OBS plugin use that crate. TypeScript never parses it.
- **Released apps stay in use.** A protocol change must keep working with the versions already out there: see [versioning](../../../docs/live/architecture/04-versioning.md). The ingest is updated first.
- **No custom crypto.** Only vetted crates (RustCrypto, rustls), and no home-made handshakes.
- **No keys or secrets in logs, traces, crash reports, URLs or the APK.** `local.properties` takes only the publishable Supabase key; the build refuses a secret one.
- **Everything from the network is untrusted.** Check lengths and authenticate before you allocate, store or answer.
- **Every `unsafe` block and FFI export says why it is safe** in a comment. `unsafe_op_in_unsafe_fn` is denied for the workspace.
- **Record a changed design** in the matching file under `docs/live/architecture/`, in the same PR.
