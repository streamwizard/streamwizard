# StreamWizard Live: Architecture

Status: living design doc, started 2026-11-19. Phase 1 is being built
(see §13).

## 1. Vision

A native mobile IRL streaming app that is part of the StreamWizard ecosystem
(overlays, cloud OBS, ingest server). Because we own every hop from the phone
to the viewer, the system can do things standalone apps cannot:
bonding tuned to our own receiver, overlays and alerts timed to the video,
instant scene switching on connection loss, and full control of the
production from the phone.

Goals, in order:

1. **Make it work.** Reliable bonded streaming from a phone to cloud OBS.
2. **Make it visible.** Every packet, link and decision can be inspected.
3. **Make it integrated.** The phone is both camera and production console.

Monetization is deliberately out of scope until the pipeline works.

## 2. Ecosystem overview

```
                         ┌──────────────── control (HTTPS / WS) ────────────────┐
                         ▼                                                      │
┌─────────────┐   custom UDP    ┌──────────────────────┐ protocol   ┌───────────────┐   RTMP   ┌────────┐
│ Phone app   │ ═══ bonded ═══► │ Rust ingest server   │ ══════════►│ Cloud OBS     │ ───────► │ Twitch │
│ (camera     │   video+meta    │ - receive/reassemble │ (plugin)   │ + StreamWizard│          └────────┘
│  mode)      │ ◄── feedback ── │ - health engine      │ ─SRT/TS──► │   plugin      │
└─────────────┘                 │ - recording / fanout │ (fallback) └───────────────┘
                                └──────────┬───────────┘                   ▲
┌─────────────┐                            │ health, sessions, metadata    │
│ Phone app   │                            ▼                               │
│ (control    │                 ┌──────────────────────┐  overlay data     │
│  mode)      │ ◄─────────────► │ rest-api + ws-server │ ──────────────────┘
└─────────────┘  chat, remote   │ + Influx             │ ──► dashboard / moderators
                 control        └──────────────────────┘
```

| Component | Role | Status |
|---|---|---|
| Android app | Camera mode + control mode | new (this repo) |
| iOS app | Control mode first, camera mode later | new (this repo) |
| Web/PWA control | Control mode for moderators and tablets | dropped (SWIRL-60) |
| `protocol` crate | Wire protocol shared by phone and server | new (this repo) |
| Rust ingest server | Replaces `ingest-media` (Python/libsrt) | new (this repo) |
| OBS plugin | StreamWizard source + stats, talks the protocol to ingest | new (this repo); has absorbed `streamwizard-obs-stats-plugin` (SWIRL-30: same events, settings and requests; docs in `plugins/obs/STATS-*.md`) |
| Auto scene switcher | Moves cloud OBS between live, low-bitrate and offline scenes from the ingest's stats | `crates/switcher` (this repo, §17); it replaces the old TypeScript switcher (SWIRL-490) |
| ingest-control | Authorizes keys, records sessions/metrics for ingest-media | existing; the Rust ingest does not use it (SWIRL-421: rest-api and a ws-server socket directly) |
| rest-api, ws-server | Auth, stream keys, events, remote control | existing |
| Cloud OBS + obs-instance-manager | Production, overlays, output to platform | existing; image gets the plugin preinstalled |

## How to read this doc

This file is the index. The design lives in `docs/live/architecture/`, one file
per topic. Read this index, then open the file your task needs.

- Section numbers are stable. "§4.3" means the section called 4.3 in the
  map below, wherever the text sits.
- Sections 1 and 2 are in this file. Decisions are in §14, open questions
  in §15, local development in §16.
- When a decision or spike outcome changes the design, edit the file that
  holds the section. If you add or move a section, update the map here.
- Search across all sections: `grep -rn "<word>" docs/live/architecture/`.

## Map: section to file

- `docs/live/architecture/03-mobile-overview.md`: §3 Mobile app; §3.1 Platforms; §3.2 Modes, destinations (SWIRL-388); §3.3 Sources (camera, lenses, picture-in-picture SWIRL-347, zoom)
- `docs/live/architecture/03-mobile-encoding.md`: §3.4 Encoding
- `docs/live/architecture/03-mobile-diagnostics.md`: §3.5 Diagnostics and support: event log, opt-in recording, send on tap, upload endpoint, retention (SWIRL-497)
- `docs/live/architecture/04-protocol-core.md`: §4 Protocol; §4.1 Concepts; §4.2 Session setup; §4.3 Crypto; §4.4 Packet format (v1)
- `docs/live/architecture/04-reliability.md`: §4.5 Reliability
- `docs/live/architecture/04-bonding.md`: §4.6 Bonding scheduler
- `docs/live/architecture/04-bitrate-control-1-algorithm-controller.md`: §4.7 Bitrate control: algorithm and built controller
- `docs/live/architecture/04-bitrate-control-2-cellular-tuning.md`: §4.7 (cont.): cellular tuning (SWIRL-159)
- `docs/live/architecture/04-bitrate-control-3-rise-rule-limits.md`: §4.7 (cont.): rise rule, known limits, sources
- `docs/live/architecture/04-bitrate-control-4-stall-two-paths.md`: §4.7 (cont.): uplink stall (SWIRL-208), two paths (SWIRL-36), below the floor (SWIRL-492)
- `docs/live/architecture/04-clock-return-feed.md`: §4.8 Clock and timing; §4.9 Return feed
- `docs/live/architecture/04-versioning.md`: §4.10 Versioning and compatibility: wire, build and minimum versions, support windows, rollout, additive changes (SWIRL-149)
- `docs/live/architecture/05-ingest-overview.md`: §5 Rust ingest server; §5.1 Migration, stack integration and port plan, node update and rollback, start guard (SWIRL-91, SWIRL-150, SWIRL-155); §5.2 Output to cloud OBS
- `docs/live/architecture/05-responsibilities-1-intake-sessions-keyring.md`: §5.3 Responsibilities: receiver intake, sessions, key ring, links, keyframe requests
- `docs/live/architecture/05-responsibilities-2-bitrate-recording-ts.md`: §5.3 (cont.): bitrate control, recording, MPEG-TS, audio holes
- `docs/live/architecture/05-responsibilities-3-srt-routing.md`: §5.3 (cont.): SRT routing and fan-out, video outage filler, slow callers
- `docs/live/architecture/05-responsibilities-4-plugin-connections.md`: §5.3 (cont.): plugin connections, audio stamps, clock map
- `docs/live/architecture/05-responsibilities-5-traces-reporting.md`: §5.3 (cont.): packet and timing traces, phone recording and snapshots, phone crash reports, session reports to rest-api and ws-server (SWIRL-421)
- `docs/live/architecture/05-responsibilities-6-srt-input.md`: §5.3 (cont.): SRT input from senders, remuxed SRT output
- `docs/live/architecture/05-responsibilities-7-ops-clock.md`: §5.3 (cont.): logs, health endpoint and alerts (SWIRL-151, SWIRL-424), container image, server clock, stream start
- `docs/live/architecture/05-media-reports.md`: §5.4 What ingest-media reports, and the Rust ingest's control plane (SWIRL-86, SWIRL-139, SWIRL-87, SWIRL-90, SWIRL-421, SWIRL-424)
- `docs/live/architecture/06-outage-handling.md`: §6 Outage handling (ingest state machine SWIRL-40)
- `docs/live/architecture/07-10-console-overlays-extras.md`: §7 Phone as production console; §7.1 Commands; §7.2 Privacy button; §7.3 OBS output preview; §8 Local overlays and alerts; §8.1 Latency-compensated alerts; §8.2 Audio rule; §9 Second phone as extra link; §10 Multi-cam (dropped)
- `docs/live/architecture/11-obs-plugin-transport.md`: §11 OBS plugin; §11.1 Connection model; §11.2 Transport
- `docs/live/architecture/11-obs-plugin-sources.md`: §11.3 Source features
- `docs/live/architecture/11-obs-plugin-implementation.md`: §11.4 Implementation; §11.5 Interim fix in the current stack
- `docs/live/architecture/12-13-layout-roadmap.md`: §12 Repository layout; §13 Roadmap
- `docs/live/architecture/14-decisions.md`: §14 Decisions
- `docs/live/architecture/15-open-questions.md`: §15 Open questions
- `docs/live/architecture/16-local-development.md`: §16 Local development
- `docs/live/architecture/17-auto-switcher.md`: §17 Auto scene switcher (phases 0 to 6 and 8 built, 7 half done): health, scene control, presets, privacy layer 3, phases, the app (§17.11), decision log (§17.12) (SWIRL-483, SWIRL-498)
