---
paths:
  - "plugins/obs/**"
  - "crates/ffi/**"
  - "crates/feed-client/**"
  - "crates/plugin-auth/**"
---

# OBS plugin

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md).

- **`plugins/obs/` is GPL-2.0-or-later, because it links OBS.** Everything else in the repo is MIT. Don't copy code from the plugin into another folder; the other way round is fine.
- **The plugin links four crates:** `ffi`, `feed-client`, `plugin-auth` and `protocol`. Phone and server crates never get in. `plugins/obs/tools/core-gates.sh` checks that, plus the licence of every dependency, on each build.
- **A new third-party file or crate** in the plugin goes in `plugins/obs/NOTICE.md` with its licence.
- **One OBS version is supported at a time:** `plugins/obs/SUPPORTED_OBS`. How to move it is in `plugins/obs/README.md`.
- **Never block OBS's threads.** Network and decoding run on the plugin's own threads.
