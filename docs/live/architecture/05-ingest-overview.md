## 5. Rust ingest server

### 5.1 Migration

1. **Drop-in replacement for ingest-media:** speak SRT and SRTLA exactly
   like today (streamid routing, OBS pulls by output key). Existing users
   (IRL Pro, Moblin, BELABOX) notice nothing.
2. **Add the custom protocol** in the same server.
3. **No ingest-control** (done, SWIRL-421): the Rust ingest opens, ends
   and batches sessions at rest-api and pushes its 1 s stats on its own
   ws-server socket (§5.4). ws-server writes the InfluxDB points
   (SWIRL-424, SW-883). Not done there yet: CPU, memory, disk and bandwidth
   of the host. The ingest reports its version to rest-api at start-up
   (SWIRL-425, "Update and rollback" below).

SRT/SRTLA ingest stays permanently as the compatibility path. SRTLA runs
through the receiver of our own inside the Rust ingest, on UDP 5000
(`SWL_SRTLA_LISTEN`), since SWIRL-473 (2026-12-21; decision in §14,
2026-12-11; settings in §5.3 "SRT input"). BELABOX `srtla_rec` is
gone from the full stack and the node; `SWL_SRTLA_INPUT` behind an external
`srtla_rec` stays in the code for one release as rollback: revert the
SWIRL-473 merge (it brings back the `srtla-receiver` services, its
Dockerfile and `SWL_SRTLA_INPUT` in both compose files), build the
`srtla-receiver` image, and run `docker compose up -d` again.

State (SWIRL-87): the Rust ingest has ingest-media's two SRT inputs
(`SWL_SRT_INPUT` for plain SRT, `SWL_SRTLA_INPUT` behind an external `srtla_rec`, rollback only since SWIRL-473, both
off by default), authorizes senders by stream key at rest-api and
puts their stream on the SRT output under the session's output keys, with
ingest-media's stats and session end (§5.3 "SRT input"). Until SWIRL-186 it
relayed their MPEG-TS unchanged; since then it remuxes it by default
(`SWL_SRT_RELAY=remux`, §5.3 "Remuxed SRT output"). What it
does like ingest-media, better and not yet, and what SWIRL-88..92 still
need, is in §5.4.

**Stack integration** (SWIRL-91, SWIRL-155). CI
(`.github/workflows/ingest-image.yml`) pushes
`ghcr.io/streamwizard/swl-ingest:sha-<commit>` from
`infra/docker/ingest/Dockerfile`, and `:edge` from staging. There is no
`:latest`. A node runs the Rust ingest from `infra/docker/ingest/node/`; see
"Update and rollback" below.

An older node, still on the old ingest server's compose, moves over with one of
two opt-in overlays. They are in that server's repo, not in this one. Its
`docker-compose.yml` is unchanged, so no node switches by pulling a new compose
file:

- `docker-compose.rust.yml`, the **drop-in**: the service `ingest-media`
  runs the Rust ingest with ingest-media's ports (8888 public, 9000 on
  a private address) and `.env` (`INGEST_*` mapped to `SWL_*` in the file).
  Keeping the service name keeps `srtla_rec 5000 ingest-media 8889` as
  it is (the Rust ingest itself talks to rest-api, not ingest-control); `srtla_rec` (still its own container, §14
  SWIRL-154, until the SWIRL-88 front replaces it) restarts whenever compose recreates the ingest, because it
  resolves the address only once. (The node folder described below no longer runs
  `srtla_rec`, SWIRL-473.) Phone (7000) and plugin (7001) ports
  are not published.
- `docker-compose.side-by-side.yml`, the **canary**: the Rust ingest as
  `ingest-rust` with its own `srtla_rec`, next to the old stack, on the
  port plan below. The old stack keeps its ingest-control; the Rust
  ingest reports to rest-api.

| Purpose | Old stack | Rust side by side | Rust after the switch |
|---|---|---|---|
| SRT in (public) | 8888 | 8898 | 8888 |
| SRTLA in (public) | 5000 | 5010 | 5000 |
| OBS output (private address only) | 9000 | 9010 | 9000 |

The panel builds every pull URL with `:9000` (`apps/web-streamwizard/src/lib/obs/obs-irl.ts`), so while both run its
URLs reach the old stack, and a Media Source for the Rust side is made by
hand (`srt://<private ip>:9010?streamid=<output key>&latency=300000`).
After the switch the Rust ingest is back on 9000 and the panel needs no
change. Switch: `COMPOSE_FILE=docker-compose.yml:docker-compose.rust.yml`
and a pinned `SWL_INGEST_IMAGE` (required, no `:latest` default) in the
node's `.env`, `docker compose up -d`; rollback: remove them, the same
command, `docker compose restart srtla-receiver` (the base compose now
restarts `srtla_rec` with ingest-media too). Re-running the old ingest server's
`install.sh` rewrites `.env` and so switches the node back silently.
The Rust ingest reads `RUST_LOG` (lowercase
Rust levels), not `INGEST_LOG_LEVEL`. Checked on the dev PC by
`scripts/dev/stream-server-test.sh <old ingest server checkout>
drop-in|side-by-side`: ephemeral ports, `control-standin.py` as the
rest-api (SWIRL-421; also as ingest-control for the old ingest-media), no
ingest-control container on the Rust path (SWIRL-427), ffmpeg pushes an SRT stream into every input and pulls
every output (2026-12-02: H.264 and AAC from both outputs side by side;
the drop-in also delivered `session-end` on `docker stop` mid-stream and
restarted `srtla_rec` with the recreated ingest). No bonded SRTLA sender
was tested (none on this PC).

**Update and rollback** (SWIRL-150). A Rust node runs exactly `SWL_INGEST_IMAGE` (a `sha-<commit>`
tag) and moves only by one command in its install dir,
`infra/docker/ingest/node/swl-ingest.sh`. That folder is the whole node:
`docker-compose.yml` (the Rust ingest as service `ingest` with its built-in
SRTLA receiver on UDP 5000, no `srtla_rec`, the ports of "Rust after the
switch" above, the `SWL_ROLLOUT_CHECKLIST` guard), `.env.example` and the script; it replaces
the old ingest server's base compose plus overlay
(a node on the overlay moves to this folder before its first update,
because the script knows only the service `ingest`: `docker compose
down` in the old dir, a new `.env` from `.env.example` without
`COMPOSE_FILE` or `INGEST_IMAGE_TAG`, `docker compose up -d` here, the
first update with `--wait 0`). Every image is pinned: the script
refuses `:latest` or no tag for any image compose would run. It runs
`docker compose up -d --remove-orphans`, so an old `srtla-receiver`
container of a pre-SWIRL-473 compose is dropped when the update or
rollback recreates the ingest; when the image does not change ("already
running") nothing runs, so after copying in a new compose file run
`docker compose up -d --remove-orphans` once by hand. It also refuses an
image without the built-in SRTLA front (no `SWL_SRTLA_LISTEN` in
`ingest --help`, before SWIRL-469): with this compose file it would start
healthy with SRTLA off. `update <tag>` pulls first (a
failed pull changes nothing), waits up to `--wait` s (600) for the
node's running streams to end (`sessions_running` of the Rust ingest's
`/health`, read with `ingest health --json` in its container, SWIRL-427:
phone sessions until their task ends, so a phone silent in a tunnel past
the 5 s report gap still counts, and SRT/SRTLA senders from their
accept, before rest-api opened them; `control.sessions_open` counts
session reports only. The ingest not answering stops the update unless
`--wait 0`; an image older than SWIRL-427 does not answer, so the first
update away from it needs `--wait 0`), then
drains the rest by recreating the ingest (SIGTERM: every session ends
at rest-api, senders reconnect to the new version, OBS sees a restart), keeps the old tag as `SWL_INGEST_PREVIOUS_IMAGE` and puts it
back by itself when the new container does not stay up 10 s without a
restart (restart policy `unless-stopped`) or then does not answer
`ingest health` (so a rollback to an image older than SWIRL-427 is
reverted too). Both tags are written in one atomic `.env` write; the
script ignores SIGHUP, so a dropped SSH session does not stop it between
that write and the check (still better run in tmux). The node compose
also has a Docker healthcheck (`ingest health`, 10 s) and log rotation
(50 MB × 5). `rollback` swaps the two tags the same way;
`status` shows them. Version reporting: the image build bakes its tag
into the binary (`SWL_INGEST_VERSION` build arg, `ingest::VERSION`; other
builds `<crate version>-dev`) and logs it at start. It reports it to
`ingest_nodes.ingest_version` at start-up via rest-api
`PATCH /api/ingest-nodes/me` (SWIRL-425). Checked by
`scripts/dev/node-update-test.sh` (stand-in
node, ffmpeg sender that reconnects like an encoder).

**Start guard** (SWIRL-155). Both overlays and the node compose
(`infra/docker/ingest/node/`) refuse to start until the node's `.env` sets
`SWL_ROLLOUT_CHECKLIST` (when, who), so a node is not switched by accident.
A node needs `net.core.rmem_max` ≥ 8 MiB (SWIRL-271; the start line
`UDP receive buffer` then shows no warning), chrony and a stable clocksource
(§5.3 "Server clock requirement").

### 5.2 Output to cloud OBS

- **Main path:** the StreamWizard OBS plugin (see 11). One persistent,
  subscription-based connection per OBS instance; no polling.
- **Fallback:** SRT output as ingest-media does now, for OBS setups without
  the plugin. Also used in phase 1 before the plugin exists. It also
  carries the streams of SRT senders (SWIRL-87, §5.3 "SRT input"): same
  listener, same output keys, same pull URL.

Problem the plugin solves: every OBS Media Source with an SRT URL keeps
retrying its connection whether or not a stream is live, so every source in
every cloud OBS instance spams the ingest server with handshakes.

**SRT output** (SWIRL-20, `crates/ingest` `srt_out`, on `crates/srt`): the
same model and settings as ingest-media's output router.

- One SRT listener for all OBS callers: `SWL_SRT_OUTPUT` (default
  `127.0.0.1:9000`, `off` disables it), live mode, payload size 1316 (7 TS
  packets), latency `SWL_SRT_EGRESS_LATENCY_MS` (default 300, like
  `INGEST_SRT_EGRESS_LATENCY_MS`; sets receive and peer latency, and SRT
  uses the larger of both sides). OBS sets the same in its URL:
  `srt://<host>:9000?streamid=<output key>&latency=300000` (µs). The
  panel's Media Sources say `latency=300` (300 µs, so OBS asks for 0 ms);
  the output's latency decides either way, as with ingest-media. Parity
  with ingest-media for these Media Sources: SWIRL-89,
  research note `swirl-89-obs-pull-parity`.
- **Reconnect delay of the Media Source: set it to 2 s.** OBS's default is
  10 s (`reconnect_delay_sec`, checked in OBS 32.1.1). Since SWIRL-185 the
  ingest keeps a phone session's SRT callers through video outages and
  hands them over when the phone comes back with a new session (§5.3), and
  since SWIRL-186 the same for remuxed SRT input, but
  it still closes them in `SWL_SRT_VIDEO_OUTAGE=close` mode, for relayed
  SRT input in passthrough on a video outage (SWIRL-164), when the session ends, and when
  a newer session takes only some of the keys, and OBS only comes back
  after this delay.
  Measured with the fake phone and a 3 s video outage (2026-11-23): with
  2 s OBS was connected again 2.0 s after the close, the moment the video
  was back; with 10 s it was connected again 10.0 s after the close, 8.0 s
  after the video was back, so the source showed nothing for about 10 s
  for a 3 s outage. Anything shorter than the outage costs nothing: a
  caller that reconnects during the outage waits at the keyframe gate.
  The StreamWizard dashboard already does this: it creates the Media
  Source itself over obs-websocket with `reconnect_delay_sec: 2`
  (`packages/obs-web/src/use-obs-websocket.ts` in the `streamwizard`
  repo, the only place that creates it), and the user docs
  (`apps/docs/irl`) never ask users to make the source by hand. Only a
  hand-made Media Source has OBS's 10 s.
- OBS connects as a caller with an **output key** as `streamid`, either the
  plain key or the access-control form `#!::r=<key>,...` (same parsing as
  ingest-media). The key is matched against the `output_keys` of the live
  sessions (from the session lookup, §4.2).
- An unknown key, or no `streamid`, is rejected in the SRT handshake with
  reject code 1404 (not found) or 1400 (bad request), so no
  socket is created for it; OBS retries. Logs show no
  part of a key, only the peer and the reason. A source address pays for
  a refused key once, when the key is new to it (60, then 5/s;
  SWIRL-503, SW-806); over that budget a key it never used is rejected
  (1402) before the route lookup. A key it used in the last 10 minutes,
  right or wrong, costs nothing and is always looked up: every OBS of a
  node calls from one address, so one that keeps retrying a key without a
  phone (every ~2 s) must not hold up the others. The ingest keeps only a
  hash of these keys, 16,384 at most (`srt_out/key_budget.rs`).
- Several live sessions can carry the same output key: an app stop and
  start gives a new session while the old one stays live until its idle
  timeout (60 s). The **newest** session still registered gets new callers;
  if it ends before its first frame, the one before it gets them again;
  once it has sent a frame the older ones are superseded for that key
  (SWIRL-137), and a key is rejected when no session holds it. When a newer session takes a key, OBS
  callers on the older session that connected with that key are closed at
  once, so OBS reconnects (after its 2 s delay) to the new session instead
  of showing a frozen picture until the old one idles out (SWIRL-129).
  Details in §5.3.
- **Not public by default** (SWIRL-134). The output is plain SRT with the
  output key in the `streamid` (the optional per-key passphrase of SWIRL-502
  is on the SRT input only, §5.3 "SRT input"). Publish this port only on a
  private address: the
  listener defaults to loopback (OBS on the same host), like the plugin
  listener (`SWL_PLUGIN_LISTEN`, default `127.0.0.1:7001`). Anything else
  is set explicitly, preferably a private address (LAN or VPN). At start
  the ingest logs every listener's effective address (`ingest listeners`)
  and warns when the SRT output or the plugin listener is bound to
  `0.0.0.0` or `::`. In a container that is the normal case: the container
  binds `0.0.0.0` and the host's port publishing decides who reaches it,
  so publish those ports on a private host address only (the local compose
  files use `127.0.0.1`). The phone listener `SWL_LISTEN` stays on
  `0.0.0.0:7000`: it is public by design, every packet is authenticated and
  encrypted.

