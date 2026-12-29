## 16. Local development

Everything is tested locally until we explicitly move to a public test
server (SWIRL-93).

**The whole stack with one command:** `bun run stack:dev` runs the apps
from the source, `bun run stack:build` builds them first, and
`bun run stack:down` stops everything (data stays). The two Rust services
don't reload: after a change run `infra/dev-stack/up.sh rebuild <service>`.
`INGEST_HOST=<PC LAN IP>` lets a phone reach the ingest. What you need and
the options are in [`infra/dev-stack/README.md`](../../../infra/dev-stack/README.md).
The rest of this page is about running and testing the parts by hand.

```
S24 Ultra ── home Wi-Fi ──► PC (Windows + WSL2 on NAT)
                             ├─ Rust ingest (Docker Desktop for phone tests,
                             │  WSL terminal for tests without the phone)
                             ├─ session endpoint (local rest-api or stand-in)
                             └─ OBS
```

- **Networking:** WSL2 stays on its default NAT networking (decision: no
  mirrored networking, no port forwards into WSL). On NAT the phone cannot
  reach a UDP server inside WSL.
- **WSL2 clock** (SWIRL-21, see §5.3): on the test PC
  the WSL2 VM clock on `tsc` ran 0.56 % slow, which made the ingest's
  latency grow and OBS stall. Setup, once per Ubuntu install:

  ```
  sudo apt-get install -y chrony        # replaces systemd-timesyncd
  echo 'refclock PHC /dev/ptp0 poll 2 dpoll -2 stratum 2 prefer' | sudo tee /etc/chrony/conf.d/hyperv-ptp.conf
  echo 'makestep 1 -1' | sudo tee -a /etc/chrony/conf.d/hyperv-ptp.conf
  sudo sed -i 's/^pool /#pool /' /etc/chrony/chrony.conf   # Windows time only: OBS runs there
  sudo systemctl restart chrony
  ```

  After every WSL start (lost on `wsl --shutdown`; permanent only with
  `kernelCommandLine = clocksource=hyperv_clocksource_tsc_page` in
  `.wslconfig`):

  ```
  echo hyperv_clocksource_tsc_page | sudo tee /sys/devices/system/clocksource/clocksource0/current_clocksource
  ```

  Check before a phone test: the clocksource above, `chronyc -n sources`
  shows `#* PHC0`, and `chronyc tracking` a frequency of tens of ppm.
  Internet NTP and the Windows clock differed by ~200 ms here; with both
  as sources chrony switched between them and slewed 200 ms each time,
  so the pools stay off.
- **Several links without a phone (SWIRL-201):** the fake phone takes
  `--link kind[,delay=ms][,jitter=ms][,loss=%][,rate=kbit/s][,outage=s+len]`
  once per extra link (link ids 0, 1, ... in order; kind `wifi`, `cell`,
  `eth`, `relay` or `other`). Delay, jitter, loss and rate shape the way to
  the ingest; an outage (from the stream start) drops both ways; seeded by
  `--seed`. Example: `--link wifi,delay=20,jitter=5,loss=1,rate=8000
  --link cell,delay=80,loss=2,outage=30+15`. Without it: one unshaped link.
  Manual link shares (SWIRL-212) are a library setting only
  (`FakePhoneConfig::link_shares`, a schedule of share lists), used by
  `crates/ingest/tests/links.rs`.
- **Rust ingest, phone tests:** runs in Docker Desktop with published UDP
  ports on the Windows host (`infra/docker/ingest`, SWIRL-18):

  ```
  cp infra/docker/ingest/.env.example infra/docker/ingest/.env.local   # SWL_NODE_API_KEY=<node key>
  docker compose -f infra/docker/ingest/docker-compose.local.yml up --build -d
  docker compose -f infra/docker/ingest/docker-compose.local.yml logs -f ingest
  docker compose -f infra/docker/ingest/docker-compose.local.yml down
  ```

  The receive buffer (SWIRL-268, §5.3): the container cannot raise
  `net.core.rmem_max`, so with WSL's 212,992 the ingest gets 425,984
  bytes and warns at start. Giving it the 8 MiB is a host setting; Docker
  Desktop runs on the WSL2 kernel, so `sudo sysctl -w
  net.core.rmem_max=8388608` in WSL should do it until `wsl --shutdown`
  (not tried; nothing here sets it).

  The image (`infra/docker/ingest/Dockerfile`, about 93 MB) builds `ingest` on
  `rust:1.100.1-trixie` with `libsrt-openssl-dev` and runs it on
  `debian:trixie-slim` (both pinned by digest, `docs/live/dev/build-pinning.md`) with `libsrt1.5-openssl` as a non-root user.
  Compose publishes **UDP 7000** (protocol) on every host address and
  **UDP 9000** (SRT output) on the host's **127.0.0.1 only** (SWIRL-134:
  plain SRT stays off the LAN; inside the container it listens on
  `0.0.0.0`, so the ingest logs the "not on a private address" warning,
  which is expected here). `SWL_OBS_PUBLISH_IP=<addr>` publishes 9000 on
  another host address. Compose points `SWL_REST_API_URL` at
  `http://host.docker.internal:8080` (the rest-api in WSL, through
  Windows' localhost forwarding), keeps the recording on
  (`SWL_RECORD=1` in the compose file, with the default caps; the
  ingest's own default is off) and keeps recordings and traces in the
  volumes `recordings` and `traces` (copy out with
  `docker cp <container>:/data/recordings .`). `.env.local` holds only
  the node key and is git-ignored; `SWL_INGEST_ENV_FILE=<absolute path>`
  reads it from elsewhere. `SWL_RECORD` (`0` turns the recording off),
  `SWL_RECORD_MAX_SESSION_MIB`, `SWL_RECORD_MAX_TOTAL_MIB`,
  `SWL_RECORD_CLEANUP` (default `0`: at the total cap a recording stops,
  nothing is deleted; `1` deletes the oldest finished recordings),
  `SWL_LATENCY_MS`, `SWL_TRACE_DIR`,
  `SWL_STATS_INTERVAL_MS` (period of the `session stats` log line, default
  10000, `0` = off; the line includes the playout clock's `clock_error_ms`
  and `clock_drift_ppm`, §4.5) and `RUST_LOG` pass through from the shell. Stopping sends SIGTERM, which ends the
  sessions and flushes recordings like Ctrl-C.

  Build context and cache (SWIRL-216). The context is the repository
  root, and the root `.dockerignore` is a whitelist: only `Cargo.toml`,
  `Cargo.lock` and `crates/` go to the builder, never `infra/docker/*/.secrets/`,
  `.env*`, `.claude/` or (from the main checkout) the other worktrees. The
  cargo target cache (`/src/target`) is one BuildKit cache shared by every
  worktree. Cargo judges workspace crates fresh by file mtimes and COPY
  keeps them, so before SWIRL-216 a worktree whose sources were older than
  another worktree's last build got that build's `ingest` (reproduced). The
  build now touches `crates/` first, so the workspace crates always rebuild
  (about 10 s; dependencies stay cached), and mounts the cache with
  `sharing=locked`, so two builds never share it at once.

  The phone sends to the PC's LAN IP, port 7000. Windows Firewall must let
  that in; run once in an **admin** PowerShell. The rule allows only
  senders on the local subnet, on both profiles, because a wired PC often
  has its network on the Public profile (`Get-NetConnectionProfile`):

  ```
  New-NetFirewallRule -DisplayName "StreamWizard Live ingest (UDP 7000)" -Direction Inbound -Protocol UDP -LocalPort 7000 -Action Allow -Profile Private,Public -RemoteAddress LocalSubnet
  ```

  OBS on the same PC pulls `srt://127.0.0.1:9000?streamid=<output key>&latency=300000`
  (no rule needed). From WSL, the published ports are on the Windows host
  at the default gateway (`ip route show default`), e.g. the fake phone
  with `--to <gateway>:7000`. Port 9000 is published on Windows'
  127.0.0.1 only, so ffprobe from WSL on `srt://<gateway>:9000?...` needs
  `SWL_OBS_PUBLISH_IP=0.0.0.0` on `up` (which also publishes it on the
  LAN address; the Windows Firewall rule above covers only 7000).
  Inside the container every peer shows up as Docker's NAT address.
- **Rust ingest, tests without the phone:** `ingest serve` in WSL:

  ```
  SWL_REST_API_URL=http://localhost:8080 SWL_NODE_API_KEY=<node key> \
  SWL_LISTEN=0.0.0.0:7000 SWL_RECORD=1 SWL_OUTPUT_DIR=./recordings SWL_TRACE_DIR=./traces \
  SWL_SRT_OUTPUT=0.0.0.0:9000 RUST_LOG=info cargo run -p ingest -- serve
  ```

  `SWL_SRT_OUTPUT` is set explicitly because OBS on Windows reaches the
  ingest in WSL only at the WSL IP (`hostname -I`; WSL's localhost
  forwarding covers TCP only), not on the loopback default. On WSL's NAT
  network that address is reachable only from this PC, so the startup
  warning about `0.0.0.0` is expected here. Recording is off by default;
  `SWL_RECORD=1` keeps the recordings this setup has always written
  (capped, see §5.3).
  The latency budget comes from the session (rest-api `LIVE_LATENCY_MS`,
  §4.5); `SWL_LATENCY_MS` (default 2000) is only the fallback for a lookup
  without `latency_ms`. Ctrl-C ends every session and flushes recordings
  and traces.
  Building needs the libsrt development package (`libsrt-openssl-dev`).
- **Fake phone** (no app needed): creates a session like the app and streams
  the A/V fixture (`crates/ingest/tests/fixtures`, regenerate with
  `scripts/fixtures/make-av-fixture.sh`) in real time:

  ```
  SWL_REST_API_URL=http://localhost:8080 SWL_ACCESS_TOKEN=<Supabase token> \
  SWL_STREAM_KEY=<stream key> \
  cargo run -p ingest --example fake-phone -- --to 127.0.0.1:7000 [--loss 5] \
    [--drop-first-data 8] [--drop-audio-every 20] [--fast] \
    [--no-recover] [--outage 30+10]
  ```

  `--drop-audio-every <n>` never delivers every n-th audio frame (all its
  packets, retransmits included, are dropped), so the ingest loses it at
  its deadline and fills the hole with silence (SWIRL-97).

  Each session's latency budget is its `latency_ms` from the create answer
  (2000 when absent), the first one and every session recovery takes
  (SWIRL-133). `--latency-ms <ms>` asks for a budget in the create request
  (SWIRL-374).

  Session recovery (SWIRL-132, §6) is on by default: when the ingest stops
  answering, the fake phone requests a new session with the same token
  and key (kept in memory, zeroized on drop) and switches to it, skipping
  frames until the next keyframe group. `--no-recover` turns it off.
  `--outage <s>+<len>` (repeatable) simulates a network outage: from `s`
  seconds after the stream start every datagram is dropped both ways for
  `len` seconds, and recovery sees no network meanwhile.
  `--drop-first-data` and `--loss` apply to every session.
  `--video-gap <s>+<len>` (repeatable, SWIRL-161) takes the camera away:
  no video frame with a timestamp from `s` to `s + len` seconds of media
  time (the clip's timeline; real time at speed 1) is sent while audio
  keeps flowing, and after it the video restarts like the app's new
  encoder (§3.3, SWIRL-107/123): `AUDIO_CONFIG` + `VIDEO_CONFIG` +
  keyframe, here at the clip's next keyframe, with the original capture
  timestamps (a true hole, no time compression). `--mute <s>+<len>`
  (repeatable) replaces the audio frames in that window by silent AAC
  frames (`silence.rs`) at the same timestamps, a marker for measuring the
  OBS delay.

  Token and key come from the environment only and are never printed. The
  fake phone streams through the app's own sender (`crates/sender`, the
  same code the JNI bridge runs). The
  recording plays with `ffplay` or remuxes with
  `ffmpeg -i feed0.h264 -i feed0.aac -c copy out.mp4`.
- **Phone → PC:** the phone connects to the PC's LAN IP over home Wi-Fi.
- **OBS:** runs on the same PC. It pulls from localhost when the ingest runs
  in Docker Desktop, and from the WSL IP (`hostname -I`) when the ingest runs
  in WSL, because WSL localhost forwarding covers TCP only.
- **OBS pulling the Rust ingest (SRT output, SWIRL-20):** `ingest serve`
  listens for OBS on `SWL_SRT_OUTPUT` (default `127.0.0.1:9000`; the WSL
  example above sets `0.0.0.0:9000`). With the ingest in WSL, the OBS
  Media Source (Local File off) uses the WSL IP from `hostname -I`:

  ```
  srt://<WSL IP>:9000?streamid=<output key>&latency=300000
  ```

  `latency` is in microseconds and should match
  `SWL_SRT_EGRESS_LATENCY_MS` (300). The output key is one of the session's
  `output_keys` (rest-api, per stream key). The fake phone plays the
  fixture in a loop for longer tests (`--loop <n>`, 5 s each), e.g.
  `--loop 60` for 5 minutes. Without OBS, check with ffprobe/ffmpeg (WSL
  ffmpeg has SRT): `ffprobe -show_streams "srt://127.0.0.1:9000?streamid=<key>&latency=300000"`.
  Without `SWL_RECORD=1` nothing is recorded.
- **A/V sync check through OBS (SWIRL-20):** stream a flash+beep clip with
  the fake phone, record the OBS program and compare flash and beep onsets
  (`scripts/av-sync/analyze.py`). For a looping clip, make its length a
  multiple of both the video frame and the AAC frame (at 30 fps and 48 kHz:
  0.5333 s, e.g. 9.6 s); otherwise every loop seam leaves a fraction of an
  AAC frame of audio gap or overlap (the ingest fills a hole of half a frame
  or more with one silent frame), which shifts audio in players that close
  gaps. Result (2026-11-20): the
  ingest's own output has a constant offset equal to the clip's AAC priming
  and no drift; OBS plays it with a constant offset within one frame and no
  drift over 150 s. While the PC was under heavy load (Gradle and the
  emulator), OBS's media source dropped frames and resynced in ±60 ms steps,
  also with a plain ffmpeg SRT stream, so judge OBS sync on an idle PC.
- **End-to-end test S24 → ingest (Docker) → OBS (SWIRL-21).** Tools:
  `scripts/obs/obs.ts` (obs-websocket: set the SRT source from env
  `OBS_SRT_URL` without printing the key, monitoring off, record, stats
  log, meters), `scripts/av-sync/freezes.py` (freezes, timeline gaps,
  digital silence in a recording) and `scripts/trace/summarize.py`
  (packet trace: sizes, reordering, retransmits, jitter, throughput).
  Setup: the phone films the sync video full screen on a monitor; the OBS
  scene has the SRT source plus a quarter-size Display Capture of that
  monitor in a corner that does not overlap it. Flash onsets in both
  regions give the glass-to-glass latency (pair the flashes from the start
  of playback, since one flash per second is ambiguous mod 1 s); flash
  intervals in the phone region show stalls that a frame-based freeze scan
  misses (OBS repeats frames, so the recording stays at 30.000 fps).
  `freezedetect` at -60 dB gives false freezes on a static scene (OBS's
  x264 removes the camera noise); use -80 dB with a crop on the content.
  Result (2026-11-21, home Wi-Fi, HEVC 1080p30 6 Mbit/s + AAC, latency
  budget 2 s, after the WSL2 clock fix):
  - 40-min session: 184 988/184 988 frames, 0 lost, 0 late; 710 reorder
    gaps, all recovered (74 NACKs, 689 retransmits); RTT median 7.7 ms
    (5–46 ms); DATA inter-arrival p99 30 ms, max 401 ms; DATA size median
    and p95 1200 B; playout clock error within ±6 ms.
  - 30 min in OBS: no freezes, no audio holes, 0 skipped frames, 30 fps.
    Glass-to-glass (screen → phone → ingest → OBS) 3.20–3.27 s, constant:
    2 s budget + 0.3 s SRT egress + OBS media source buffering + camera,
    encoder and display.
  - A/V offset through the whole chain (flash + beep from the PC's
    speakers, 6 min): mean +52 ms (audio late), in steps of one video
    frame between about +35 and +88 ms. The steps come from OBS rendering
    at exactly 30 fps while the S24 delivers 30.014 fps (one frame slip
    every ~80 s); the PC's own speaker vs display latency and ~3 ms per
    metre of sound travel are included.
  - Phone 32–37 °C, thermal status 0, on battery and on charge.
  - Before the clock fix the same setup showed the WSL2 clock fault
    (§5.3): OBS stalled 70–170 ms every ~20 s and the latency grew from
    3.4 to 5.7 s in 400 s, while every counter read 0 lost / 0 late.
- **Session recovery on the S24 (SWIRL-132, §6).** Ingest in Docker,
  rest-api in WSL, phone on USB adb and home Wi-Fi, screen off. Times come
  from the ingest log, `adb logcat -s SwirlStream` and the notification
  text (polled about every 0.5 s). Aeroplane mode alone does not cut Wi-Fi
  on this phone (Wi-Fi stays on in aeroplane mode, `wifi_on=2`), so the
  outage test also runs `svc wifi disable`.
  Result (2026-11-22, HEVC 1080p30 6 Mbit/s + AAC, one stream of 9 min):
  - `docker restart` of the ingest: the old session is refused once
    ("created before this ingest process started") and the new session
    starts 3.4 s after the restart command (ingest down for 0.9 s; the app
    asks for a new session 3.1 s after the ingest stopped). Notification:
    "connected" → "reconnecting: new session" (0.4 s) → "connected". The
    sender's own "disconnected" was not seen: recovery starts at the same
    3 s mark.
  - Ingest stopped for 20 s: requests 3.5, 6.5 and 12.6 s apart, nothing
    faster; the new session starts 5.2 s after the ingest is back (it waits
    for the running backoff), 26 s after the stop.
  - Network off for 10 s (aeroplane mode + Wi-Fi off): "waiting for
    network" after 4.0 s, no session request, "connected" on the same
    session 4.7 s after the network was switched back on.
  - Wi-Fi off for 40 s (cellular cannot reach the local ingest): the 3 s
    network timer restarts on cellular, then requests 3.5, 6.5 and 12.6 s
    apart; back on Wi-Fi the last session answers after 4.8 s without
    another request.
  - rest-api stopped, ingest restarted: five failed requests ("Network or
    server error", each fails after 2.1 s), the next one 3.5, 6.5, 12.0,
    24.1 and 30.2 s after each failure, never two at once; frames keep
    being produced. With the rest-api back the next attempt succeeds and
    the session starts 4.2 s after the rest-api start.
  - Stream test screen afterwards: "session switch 10 (failed requests
    5)", which matches the log; frames flow, 0 lost on the new session.
    Stop ends only the current session (`ended_at`); every earlier one was
    revoked when its successor was created. The ingest closes the stopped
    session as "idle" 30 s later.
  - The app's whole logcat (8 447 lines) and the ingest log hold no stream
    key, token or session secret.
- **Session endpoint:** the real rest-api (`apps/rest-api`), run in WSL
  without Infisical: `bun --env-file=.env.swirl-local src/index.ts` in
  `apps/rest-api` (git-ignored env file with the local Supabase keys, a local
  `TOKEN_ENCRYPTION_KEY`, dummy Twitch/S3/Tailscale values and
  `LIVE_INGEST_ENDPOINTS`). Listens on 8080; devices reach it through
  `adb reverse tcp:8080 tcp:8080`. The Rust ingest uses `SWL_REST_API_URL`
  and `SWL_NODE_API_KEY` (a locally claimed node). Nothing touches production.
- **SRT senders to the Rust ingest** (SWIRL-87, §5.3 "SRT input"): the
  SRT input authorizes at rest-api (the local one with a real stream key,
  or `scripts/obs-plugin/control-standin.py`, which answers the ingest-node
  routes for a test key; SWIRL-421: no ingest-control). The full stack and the
  plugin test stack use UDP 5000, 7000, 7001, 7100, 8888, 9000, 9100 and
  TCP 8080, so pick other ports, for example:

  ```
  SWL_REST_API_URL=http://127.0.0.1:8080 SWL_NODE_API_KEY=<node key> \
  SWL_LISTEN=127.0.0.1:17087 SWL_PLUGIN_LISTEN=off SWL_SRT_OUTPUT=127.0.0.1:19087 \
  SWL_SRT_INPUT=127.0.0.1:18890 SWL_SRTLA_INPUT=127.0.0.1:18891 \
  RUST_LOG=info cargo run -p ingest -- serve
  ```

  Sessions and their stats go to that rest-api; the 1 s stats go to the
  ws-server its ws-token names (none: dropped, counted). A sender: `ffmpeg -re -i in.ts -c copy -f mpegts
  "srt://127.0.0.1:18890?streamid=<stream key>&latency=4000000&pkt_size=1316"`
  (a TS of the fixture: `ffmpeg -r 30 -i crates/ingest/tests/fixtures/av.h264
  -i crates/ingest/tests/fixtures/av.aac -c copy in.ts`); OBS or ffprobe
  pulls `srt://127.0.0.1:19087?streamid=<output key>&latency=300000`. The
  stream key is in the sender's URL, so keep it out of shared shell
  history. A phone app on the LAN needs the input in Docker Desktop with a
  published UDP port and a firewall rule, as for 7000; the compose file
  does not publish the SRT input yet (SWIRL-91). In the full
  stack the ingest's built-in SRTLA receiver listens on UDP 5000
  (`SWL_SRTLA_LISTEN`, SWIRL-473); there is no `srtla_rec` container.
- **Login:** the app signs in against the local Supabase
  (Twitch OAuth, as on production). Devices reach it at
  `http://localhost:54321` through `adb reverse`.
- **Emulator:** runs natively on Windows with the host GPU, driven from WSL
  via Windows `adb.exe` (`scripts/android/emu.sh`). Inside WSL the emulator
  only gets SwiftShader, which Twitch's login blocks as a bot browser.
- **Debugging the phone:** wireless adb (`adb pair` / `adb connect`) for
  installs, `adb logcat` and screenshots. Works on NAT, because WSL connects
  out to the phone.
- **Cellular tests** need a reachable server and come later (SWIRL-93).
- **Plugin test stack** (SWIRL-26, `scripts/obs-plugin/plugin-test-stack.sh`,
  `infra/docker/plugin-test/docker-compose.yml`): its own Compose project
  `swl-plugin-test` with one ingest (`swl-ingest:plugin-test`) next to the
  regular `swl-ingest-local`, which it never touches. Ports: UDP 7001
  (plugin connections; the test OBS uses `127.0.0.1:7001`) and UDP 7100
  (phone/emulator; not 7000), and UDP 9100 (SRT output, so an OBS Media
  Source can pull the same feed:
  `srt://127.0.0.1:9100?streamid=<output key>&latency=300000`; not 9000).
  7001 and 9100 face OBS and are published on the host's 127.0.0.1 only
  (SWIRL-134, `SWL_OBS_PUBLISH_IP` changes it); inside the container they
  listen on `0.0.0.0` (the startup warning is expected), the phone port on
  every host address. Recording is off (`SWL_RECORD=0`).
  The node key comes read-only
  from the regular `infra/docker/ingest/.env.local` (`SWL_INGEST_ENV_FILE`); the
  container runs as the WSL user so it can read the 0600 sessions file.
  `session` makes a fresh one-shot plugin session (random id, 32-byte
  secret, `output_keys` = the active output keys of the local user from a
  read-only select on the local Supabase DB, `latency_ms` =
  `SWL_PLUGIN_SESSION_LATENCY_MS`, default 300, into both files), writes
  `infra/docker/plugin-test/.secrets/plugin-sessions.json` (git-ignored, 0600,
  mounted read-only as `SWL_PLUGIN_DEV_SESSIONS`, with `created_at`) and
  the portable OBS's `plugin_config/streamwizard-live/dev-connection.json`.
  It no longer restarts the ingest (SWIRL-172): the running ingest picks
  the new entry up when the plugin first sends. Run it after `up`: an
  ingest refuses entries created before it started, so every OBS run and
  every ingest restart needs a new session (§4.3). `created_at` comes from
  the WSL clock and the start time from the container's, so both clocks
  must agree (a refused entry is logged with both times). The
  stack logs `plugin stats` of heartbeat-only intervals at debug
  (`RUST_LOG=info,ingest::plugin=debug`). Trying it by hand:
  `plugins/obs/README.md`. The Windows emulator's microphone delivers
  digital silence; check audio with the fake phone. If a portable test OBS
  from `%USERPROFILE%\swl` is already open, use a second copy
  (`SWL_WIN_DIR=…\swl-<x>`, `SWL_WS_PORT=44xx`); `session` honours
  `SWL_WIN_DIR`.
- **Plugin latency test** (SWIRL-101,
  `scripts/obs-plugin/windows-latency-test.sh`; `--fake-phone` (default),
  `--phone`, `--fps 30|60`, `--list-monitors`, `--analyze`): a scene with
  the plugin source on the left half and a Display Capture of the filmed
  monitor on the right (`SWL_G2G_MONITOR`).
  `scripts/av-sync/glass-to-glass.py` pairs the flash onsets in both
  halves (sub-frame onsets from brightness ramps) and compares them with
  the plugin's logged latency (PASS within ±33 ms). `make-sync-video.sh
  --code` gives each flash a length code (2 or 6 frames, 127 s
  m-sequence) so whole seconds are unambiguous. Details in
  `scripts/obs-plugin/latency-test.md`. Error terms that are not in the
  plugin's number: monitor output lag, camera exposure/readout against its
  sensor timestamp, minus about half a frame of Display Capture tick wait.
  At 60 fps OBS output the plugin's 30 fps pictures jittered ±1 tick when
  the tick phase sat at half a 60 fps tick (onset stdev 7.9 ms); the
  default stays 30. An S24 run is still to do.
- **Plugin vs SRT A/V sync** (SWIRL-27,
  `scripts/obs-plugin/windows-av-sync-test.sh`): one MKV from the portable
  test OBS with the StreamWizard source on the left half (audio track 1)
  and an SRT Media Source on the stack's 9100 on the right half (track 2),
  both fed by the same stream; `analyze.py --crop 960:1080:0:0
  --audio-track 0` and `--crop 960:1080:960:0 --audio-track 1` give one
  offset per path. `--fake-phone` (default) streams `make-sync-fixture.sh`
  output (H.264 without B-frames, priming-aligned AAC, 0.00 ms by
  construction; SWIRL-101: `SWL_SYNC_FAKE_FPS` sets the camera rate, e.g.
  30.014, and `SWL_SYNC_FAKE_JITTER_US` adds timestamp jitter) with credentials
  from `local-fake-phone-auth.py` (local Supabase only, admin magic link for the
  local account, secrets to an fd only); `--phone` waits for a phone filming the
  sync video. Audio monitoring is asserted off on every input. OBS's media
  source logs its URL (with the output key) on failed opens, so the SRT source
  is created only once the feed is live, `log_changes` is off, and keys are
  redacted from the portable OBS logs afterwards.
- **A/V sync under disturbances (SWIRL-188): the acceptance test for A/V
  sync changes.** `scripts/av-sync/run-scenarios.sh` runs the scenarios in
  `scripts/av-sync/scenarios/` (steady, phone clock +80/+500/-300 ppm, lost
  audio frames, 400 kbit/s squeezes, 3 % loss + jitter, an 8 s outage on the
  link and in the fake phone, a reconnect) through
  `windows-av-sync-test.sh --fake-phone`; link disturbances are `tc` shaping
  inside the plugin test stack's ingest container (`link-shape.sh`, a
  sidecar in its network namespace, removed on exit). Each recording is
  analysed per clean window (`window-analyze.py`), because a half frozen on
  a flash breaks a whole-file analysis. Pass: clean-window means within
  15 ms of the first, no step over 10 ms (SRT path in clock scenarios: one
  AAC frame + 1 ms), every offset inside ±40 ms, ≥ 98 % readable pairs, the
  plugin latency at the end within 30 ms of the start, and no OBS audio
  event (TS_SMOOTHING, "Restarting source audio", re-anchor) outside the
  disturbances. An A/V sync change passes when its scenarios pass (by
  default the whole set, about 2 h 10 min); details in
  `scripts/av-sync/README.md`.
- **Test rig (SWIRL-214, step 1;
  `scripts/dev/rig.sh`, `infra/docker/rig/`).** The plugin test stack has
  one project name, fixed host ports and two test users, so only one can
  run at a time. Rigs run side by side. A rig is its own Compose project
  `swl-rig-<id>`, built from the calling worktree (image `swl-rig:<id>`,
  dev only: `ingest` plus the `fake-phone` and `srt-dump` examples; the
  production `infra/docker/ingest/Dockerfile` is unchanged). The id is `--id`,
  `SWL_RIG_ID` or the branch (`swirl-214-test-rig` -> `swirl-214`).
  Inside the rig network the ingest keeps the plugin test stack's ports
  (UDP 7100 phone, 9100 SRT output, 7001 plugin), so the tools' defaults
  fit; on the host each is an ephemeral port on 127.0.0.1 (`rig.sh ports`),
  never a fixed one. Each rig has its own local test user
  `rig-<id>@local.test` (`rig.sh user`, `scripts/dev/rig-user.py`: Auth
  admin API for the user, PostgREST with the service-role key for a
  `cloud_obs` plan grant, a stream key and an output key, as the dashboard
  and web-admin do; local Supabase only), so one rig's session never
  revokes another's. Secrets stay in `infra/docker/rig/.secrets/<id>/`
  (git-ignored, 0700/0600) and reach containers only as environment
  (`docker compose run -e NAME`). Commands: `up [--no-build]`,
  `down [--purge]` (containers and network of this rig; `--purge` also its
  secrets dir and image; the test user stays), `status`, `logs`, `id` (for
  `link-shape.sh --container <id> --port 7100`), `ports`, `user`,
  `phone [fake-phone args]` (in the rig network, `--to ingest:7100`),
  `smoke [--down]`, `list` (every running rig), `name` (the rig id) and
  `emu` (an own Android emulator for the rig, `scripts/dev/rig-emu.sh`).
  `smoke` streams a 24 s
  sync fixture with the fake phone and pulls the SRT output for 10 s
  inside the rig network; PASS when the ingest logged `session started`
  and `SRT output: caller connected` for the phone's session, the fake
  phone ended cleanly and the pull got at least 100 kB of clean MPEG-TS
  with a PAT and at least 150 video and 150 audio PES. A rig needs
  the local rest-api on
  8080 (rig.sh never starts it) and the local Supabase. Each rig has its
  own cargo target cache (BuildKit cache id `swl-rig-target-<id>`, because
  cargo judges freshness of workspace crates by file mtimes, so one cache
  for several worktrees can ship another worktree's build, reproduced in
  SWIRL-216); `--purge`
  leaves it to `docker builder prune` or BuildKit's GC. Still on the
  plugin test stack: the Windows test OBS, phone
  and emulator tests (a phone cannot reach a 127.0.0.1 port)
  and the SRT input (port 8888).
  `scripts/dev/test-rig.sh` tests rig.sh with a stub docker.
- **OBS in the rig (SWIRL-215, step 2; research note `rig-obs`).** Each
  rig can run a headless OBS with the plugin: service `obs` (profile
  `obs`, so `rig.sh up` does not start it), image `swl-obs-rig:<id>` from
  the calling worktree (`plugins/obs/docker/Dockerfile --target rig`,
  Xvfb + Mesa llvmpipe, x264). Commands: `rig.sh obs build`,
  `obs up [--no-build]` (a fresh container every time with a new one-shot
  dev plugin session for the rig user's output key, `dev-connection.json`
  -> `ingest:7001`, and a random obs-websocket password), `obs down`,
  `obs logs` (redacted by the driver) and `obs exec <driver args>` (the
  driver `rig`: `scene`, `wait-live`, `record`, `stats`, ... over
  `docker compose exec`; the websocket has no published port).
  `obs up --exchange` gets the plugin's session from the local rest-api
  instead of a dev session, `obs up --relay` sends the dev session through
  the same UDP relay, `obs token create|revoke|list` manages the rig's
  plugin token and `obs dev-session` writes a new dev session for the
  running OBS.
  **6 CPUs per rig OBS:** `rig.sh` gives each OBS
  container a `cpuset` block of 6 after the first 8 CPUs (kept for the
  host), so on a 32-thread machine 8-13, 14-19, 20-25, 26-31: **at most
  4 OBS rigs at once**. A block is free when no running OBS of another
  `swl-rig-*` project overlaps it (`docker inspect`); the pick and the
  start run under a flock in the git common dir; no free block: `obs up`
  fails and names the holders (`SWL_RIG_OBS_CPUS`,
  `SWL_RIG_OBS_RESERVED_CPUS` change the sizes). Secrets (websocket
  password, output key, SRT URL) only in the rig's 0600 `obs/obs.env`
  (`env_file`), never in argv or the compose file; recordings in the
  rig's `obs/rec`; the container runs as the WSL user. The rig build of
  the plugin skips the real-time ctest (`SWIRL_CTEST=no-realtime`:
  `swirl-decode-test` and its trace run fail under machine load) and has
  its own cargo cache (`SWIRL_TARGET_CACHE=swl-obs-rig-target-<id>`, same
  reason as above); the default build (`load-test.sh`, the `builder` and
  `test` stages) is unchanged and still runs every test.
  `scripts/av-sync/rig-av-sync-test.sh` is the Windows A/V sync test with
  the fake phone inside a rig (same scene, recording, analysis and run-dir
  layout; it records 11 s more and the whole-recording analysis skips the
  first 10 s, where the rig's x264 can skip frames; the rig OBS runs with
  real-time scheduling on its own CPUs, so other load does
  not take frames from it), and
  `scripts/av-sync/run-scenarios.sh --rig` runs the scenarios with it,
  link shaping on the rig's own ingest. The rig OBS is the same base as the cloud
  OBS the plugin runs in (Ubuntu 24.04, OBS from the PPA), so fake-phone
  A/V sync scenarios run there. The Windows test OBS and its scripts stay
  for runs that need them; phone tests stay on the plugin test
  stack. Measured (2026-11-26, two rigs at once, `steady`
  330 s): 11 of 11 checks in both, plugin +21.0 / +21.9 ms, 5-6 lagged
  and 0-2 skipped of 10 081 frames.
