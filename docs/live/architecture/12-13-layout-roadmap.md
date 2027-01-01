## 12. Repository layout

```
streamwizard-live/
├─ crates/protocol      ← packet format, AEAD, scheduler, NACK/FEC (phone, server, plugin)
├─ crates/sender        ← phone side: sans-IO uplink + blocking UDP driver (no tokio)
├─ crates/feed-client   ← OBS plugin side of plugin connections: sans-IO downlink + driver
├─ crates/ingest        ← server binary (SRT/SRTLA + custom protocol + plugin connections)
├─ crates/ffi           ← OBS plugin's C ABI (swirl_client_*, iOS later) around feed-client; nothing of the phone side
├─ crates/plugin-auth   ← OBS plugin's exchange client: plugin token → plugin session over HTTPS (ureq, rustls + ring)
├─ crates/phone-ffi     ← phone side: JNI (Android, libphone_ffi.so) around sender; C ABI for iOS later
├─ crates/switcher-core ← auto scene switcher: decisions, no I/O (§17)
├─ crates/switcher      ← auto scene switcher: the service around it (§17)
├─ crates/crash-reports ← panics and logged errors of ingest and switcher to Sentry, without keys (never in the plugin or the app)
├─ crates/srt           ← minimal safe bindings to the system libsrt (ingest only)
├─ mobile/android         ← Kotlin + Compose
├─ apps/ios             ← Swift + SwiftUI
├─ plugins/obs      ← C/C++ OBS shim + build
├─ infra/docker/ingest        ← ingest image + local compose (phone tests, §16)
└─ docs/
```

The `protocol` crate is the single source of truth: a packet format change
updates the phone, the server and the plugin in the same commit. They are
not deployed at the same moment, though: older app and plugin builds stay
in use, so a format change follows §4.10 (ingest first, a new wire version
for anything an older peer cannot cope with, a minimum build per client).

Licences (root `LICENSE`): `plugins/obs` is GPL-2.0-or-later, because
it links OBS Studio; everything else is MIT, the crates the plugin links
included. Every crate has `publish = false`. Phone-side code goes into `crates/sender` / `crates/phone-ffi`,
never into `crates/ffi`.

Licence notes (SWIRL-440):
- **Source offer:** before a plugin binary is given out (Windows download,
  SWIRL-147 / SWIRL-243), a source offer goes into `plugins/obs/NOTICE.md`.
- **Contributors** sign off their commits (DCO). There is no contributor
  agreement.

## 13. Roadmap

1. **Pipeline:** Android app shell and StreamWizard account login first
   (SWIRL-12, SWIRL-47), then Android capture + hardware encode, protocol
   with one link, Rust receiver, SRT to OBS, and the stream session endpoint
   (SWIRL-46: stream key → session over HTTPS, so the pipeline runs on real
   authorization instead of hardcoded secrets). Tested locally first (§16).
2. **OBS plugin:** StreamWizard source with subscription connection, merged
   stats plugin and outage behavior (BRB switching: auto switcher, §14).
   Replaces SRT as the main path to cloud OBS.
3. **Bonding:** multiple links, scheduler, health UI, relay via second-phone
   hotspot, outage handling (fast resume, stable OBS input, last-link
   survival).
4. **Ecosystem:** feed selection,
   scene buttons, privacy button, camera and control modes (QR pairing dropped, SWIRL-53),
   new auto scene switcher (§17).
5. **Control everywhere:** iOS control app (web/PWA control dropped, SWIRL-60).
6. **Overlays:** overlays and chat (WebView). Alerts
   come from the user's own overlay; no separate alert box (SWIRL-63).
7. **Advanced:** return feed, timed metadata,
   app relay, USB-C tether.
8. **Later:** iOS camera mode, the rest of what
   ingest-control did (host sampling and version report SWIRL-425; the
   reporting itself moved in SWIRL-421, InfluxDB in SWIRL-424),
   monetization.

Parallel tracks:

- Rust ingest server as drop-in SRT/SRTLA replacement for ingest-media.

