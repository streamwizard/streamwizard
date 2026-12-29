# Local development and testing

How to run the phone app, the ingest and OBS together on one PC (written for Windows with WSL2). Setup and builds are in [the README](../README.md).

- WSL2 stays on NAT networking. Do not change `.wslconfig` (no mirrored
  networking, no port forwards into WSL).
- Local tests without the phone and without OBS: use a test rig
  (`scripts/dev/rig.sh`, see "Test rig" in
  [§16](../architecture/16-local-development.md)). It has its own ingest in
  Docker, a fake phone and its own test user.
- A single ingest by hand, without the phone: run it in WSL
  (`cargo run -p ingest`).
- Phone tests: run the Rust ingest in Docker Desktop with a published UDP
  port on the Windows host, plus a Windows Firewall rule for that port. The
  phone cannot reach a UDP server inside WSL on NAT.
- The phone connects over Wi-Fi to the PC's LAN IP.
- Wireless adb works on NAT: WSL connects out to the phone.
- OBS runs locally on the same PC. It pulls from localhost when the ingest
  runs in Docker Desktop; when the ingest runs in WSL, it uses the WSL IP
  (`hostname -I`), because WSL localhost forwarding covers TCP only.
- The session endpoint (SWIRL-46) runs locally too (local rest-api or a local
  stand-in with the same API). Nothing touches production.

## Web overlays in the app (SWIRL-62)

- The app loads StreamWizard overlay pages from `swirl.overlayUrl` in
  `mobile/android/local.properties`. The key is optional.
- Without the key, a debug build uses `http://localhost:3001` and a release
  build uses `https://overlay.streamwizard.org`. A debug build never falls
  back to production.
- The phone reaches the local web-overlay app (`apps/web-overlay`)
  over `adb reverse tcp:3001 tcp:3001`.
- Start its dev server without `--experimental-https`, for example
  `next dev -H 0.0.0.0 --port 3001`. Its `dev` script adds that flag, and the app does
  not accept a self-signed certificate. It has no TLS bypass on purpose.
- Keep `-H 0.0.0.0`: without it Windows forwards port 3001 only on IPv6, and
  adb reverse (IPv4) gets no answer (the overlay fails with error -1).
- Debug builds accept `http://localhost` only. Every other overlay URL must
  be `https`.
- Overlay sound (SWIRL-359) has a test page, `scripts/dev/overlay-sound/index.html`:
  it beeps with no user gesture and prints what the WebView allowed.
  - Serve it: `python3 -m http.server 38359 -d scripts/dev/overlay-sound`,
    then `adb reverse tcp:38359 tcp:38359`.
  - Add a custom overlay in the app: `http://localhost:38359/?hz=440&mode=both`.
    `mode` is `audio`, `webaudio`, `both` or `routed`; give a second overlay
    another `hz` to tell them apart.
  - A cross-origin iframe: serve the folder on a second port too and add
    `&frame=` with that page's URL (URL-encoded).
  - The script's own tests: `node --test scripts/dev/overlay-sound/*.test.mjs`.

## Built-in chat (SWIRL-64)

- The app's chat connects to ws-server at `swirl.wsUrl` in
  `mobile/android/local.properties` (an origin, e.g. `ws://localhost:8000`).
  The key is optional.
- Without the key, a debug build uses `ws://localhost:8000` (ws-server's
  default port) and a release build `wss://ws.streamwizard.org`. A debug
  build never falls back to production.
- The phone reaches a local ws-server over `adb reverse tcp:8000 tcp:8000`.
- Debug builds accept `ws://localhost` only. Every other address must be
  `wss`; the app refuses anything else and shows no chat.
- The Supabase access token rides in the `Authorization: Bearer` header,
  never in the URL. ws-server must accept the header for subscribers.
- Switch it on in Settings > Overlays > Chat. The socket is open only while
  the camera view shows.

## Full stack in Docker

`infra/docker/full-stack/up.sh` builds and starts the whole stack from the local
checkouts (web app, web overlay, web-admin, rest-api, ws-server, bot,
alert-worker, Rust ingest, auto switcher, OBS instance manager, cadvisor,
InfluxDB, Loki and Alloy) with the dev settings from Infisical, on the dev ports.
The switcher starts only when `up.sh` finds its signing key.
Supabase stays `supabase start`. `up.sh down` stops it. Header of `up.sh`
and `infra/docker/full-stack/docker-compose.yml` have the details.

The OBS part is not built from this repo yet. `up.sh` looks for two checkouts
next to it: `obs-instance-manager` (with its `.env.local`) and
`obs-cloud-container` (with a `local/` folder that this repo's
`infra/obs-cloud-container` doesn't have). `SW_OIM_DIR` and `SW_CLOUD_OBS_DIR`
change where it builds from, `SW_ROOT` where it looks for all of them. With a
build it also needs `S3_ACCESS_KEY` and `S3_SECRET_KEY` in that `.env.local` to
upload the OBS plugin; add them by hand, `register-node.sh` in this repo
doesn't write them.

It also runs InfluxDB and the alert-worker (SWIRL-424). InfluxDB has org
`streamwizard-dev`, the buckets of `packages/metrics` and a fixed local dev
token (in the compose file); its UI is on `http://127.0.0.1:8086` only.
rest-api and ws-server write their points there; ws-server also writes the
ingest's `host_system` and `ingest_stream` points. The alert-worker runs
with `ALERT_ENV=dev`: alerts land in the `alert_events` table of the local
Supabase, never in Discord or Telegram. Rules that wait for something to go
quiet (`ingest.node_silent`, `ingest.stream_stall`, `obs.node_silent`) run in
production and on staging only.

The admin app (`web-admin`, SWIRL-505) runs on `http://localhost:3003`
(`ADMIN_PORT`). It gets the dev settings, but its
InfluxDB and Loki are the stack's own (`http://influxdb:8086`,
`http://loki:3100`), never the hosted ones.

Container logs go to Grafana Loki (SWIRL-498): Alloy reads the Docker
socket and ships the logs of `ingest`, `ingest-b`, `switcher`,
`obs-instance-manager`, `rest-api` and `ws-server`, labelled `service`
(the compose service name). Loki keeps them 30 days in the `loki` volume
and listens on `http://127.0.0.1:3102` only (`LOKI_PORT`); inside the stack
it is `http://loki:3100` (web-admin's `LOKI_URL`). The Rust ingest and
switcher put `user=<uuid>` on the lines of a user's session, so
`{service=~"ingest|switcher"} |= "<user uuid>"` finds them. They run with
`NO_COLOR=1`: plain text, no ANSI codes in the stored lines. Alloy masks
Bearer tokens, JWTs, passwords, passphrases, `streamid=`/`#!::r=` and
`key=` values before Loki stores a line (web-admin redacts again).

Local Supabase Auth signs with its own random JWT secret, not the CLI's
public default (SWIRL-406): `tunnel.sh` refuses to start otherwise. On a
fresh checkout of this repo:

- `SUPABASE_AUTH_JWT_SECRET=<openssl rand -hex 32>` in the git-ignored
  `supabase/.env`.
- `jwt_secret = "env(SUPABASE_AUTH_JWT_SECRET)"` under `[auth]` in
  `supabase/config.toml`, kept local with
  `git update-index --skip-worktree supabase/config.toml`. A pull that
  changes `config.toml` then fails, and a reset drops the line: re-add it.
- Keep `"com.streamwizard.irl://login-callback"` in
  `additional_redirect_urls` in the same file (the repo's copy lists it).
  Without it Twitch login in the app ends on `localhost:3000` ("site can't be
  reached").
- `supabase stop && supabase start` (data stays). The `sb_` keys do not
  change, so Infisical, the stack and the Android build need nothing.
- `tunnel.sh` checks the secret only when it starts: run it again after any
  `supabase start`.

It also builds the OBS plugin from the same worktree (no ctest) and uploads
it to `plugins/streamwizard-live/` in the manager's S3 bucket, so every cloud
OBS instance the manager creates or starts after that loads it (SWIRL-31).
It stops if the plugin's OBS major.minor is not the cloud image's.
The bucket has to be on this computer: with an `S3_ENDPOINT` elsewhere the script
stops before it builds, because it replaces the plugin in that bucket.

SRT and SRTLA senders (IRL Pro, Moblin, Larix, OBS, BELABOX) work too
(SWIRL-413), with a stream key from the local DB (`ingest_stream_keys`):

- SRT: `srt://<pc>:8888?streamid=<stream key>` (public, like 7000).
- SRTLA: `srtla://<pc>:5000` with the stream key as stream id, straight to the
  ingest's built-in SRTLA receiver (`SWL_SRTLA_LISTEN`); there is no
  `srtla-receiver` container.

There is no ingest-control in this stack: the ingest authorizes senders and
writes `ingest_sessions` and `ingest_session_stats` at rest-api itself (rows
in batches of 30 s).
Architecture §5.3 (SRT input, "Control plane") has the details.

## Bad connection on the phone (SWIRL-493)

Debug builds only: Link details (tap the links plate while streaming) ends with "Test connection": 2000–300 kbit/s or No signal for the phone's own packets, below the sender's pacing (one 100 kB drop-tail queue for all links). The links plate then shows "Test: 300 kbit/s".
A stop returns to Normal, a recovery session keeps the choice. Without the phone, the fake phone's `--link` shaper does the same.
No signal cuts only the stream: Android still calls the network usable, so session recovery asks for new sessions (after about 10 s without an answer, then with backoff).
It tests the switcher and the recovery path; for a real "network gone" use airplane mode.
