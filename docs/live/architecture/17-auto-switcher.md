## 17. Auto scene switcher

Status: switching for real on the full stack, the only switcher there
(phase 7, first half, SWIRL-490, 2026-12-16). It replaces
the old TypeScript switcher (SWIRL-483; its rules are in
§5.4 "Consumers"). Its columns and the status
fields `streaks` and `thresholds` stay for now: the settings form still pins a
camera by label, and overlays made from the old widget read the two fields.

The switcher moves a streamer's cloud OBS between a live scene, a
low-bitrate scene and an offline scene, from the stats the ingest reports.
It is the only automatic owner of the scene (§14): the plugin only brings
the feed into OBS.

Scope: cloud OBS only, sessions of the Rust ingest only (SWL, plus SRT and
SRTLA through its SRT input). RTMP is not tuned or tested.

### 17.1 Why a redesign and not a port

The problem is the model of the old one, not its code. The main points:

- **Missing samples count as a dead stream.** A restart of ws-server puts
  every live streamer on the offline scene.
- **It trusts its own memory of the scene.** After a manual change, an OBS
  restart or its own restart it can pull OBS away from any scene.
- **A total outage is announced twice** in the 3-scene model: first the low
  scene (samples with `kbps` 0), seconds later the offline scene.
- **It counts samples in a row.** A link that is bad two seconds out of
  three never triggers; one bad sample wipes all progress to recovery.
- **It does not see frames.** At 300 kbit/s the feed state stays live while
  the picture runs at 7 fps (SWIRL-307).
- **One live scene.** "Back" always means that scene.

Four ideas replace this:

1. **Proof, not silence.** The offline scene needs evidence: `feed_state`
   down, samples with a zero rate, or a session end. Without samples the
   switcher is *blind*: it keeps the scene and says so.
2. **OBS is the state.** It compares the scene it wants with the scene OBS
   shows, and acts only on a difference, and only while OBS is on a managed
   scene. Restarts, manual changes and failed switches become one case.
3. **Time, not samples.** Rules are in seconds. Bad time adds up and leaks
   away slowly. Enter and exit limits differ.
4. **Confirm on arrival, act at screen time.** OBS shows the stream one
   latency budget after it arrives. A problem is confirmed while it is
   still in the buffer, and the switch happens when it reaches the screen.

### 17.2 Where it runs

A standalone service in this repository, as two crates:

- `crates/switcher-core`: the decisions. No I/O, time is passed in (the
  pattern of `sender::Recovery`).
- `crates/switcher`: the service around it: feed, status, HTTP, `/health`.

**The ingest measures, the switcher decides.** It is not a module of the
ingest, because:

- a rule change must not restart the media path (a restart costs phones a
  new session and OBS its picture for seconds);
- a user can have cameras on two ingest nodes, and one switcher must see
  both;
- an ingest node must not be able to drive a user's OBS.

The extra hop costs nothing on screen: the picture is at least 800 ms
behind the arrival.

```
 ingest ── 1 Hz ingest_stats ──► ws-server ── consumer feed ──► switcher
   └──── open / end + reason ──► rest-api ──────┘ (session ended)   │
                                    ▲                               │
                                    └── internal routes ────────────┤
                                    │   (service token)             │
                  Supabase, Twitch, └─► obs-instance-manager ─► OBS │
                  event log                                         │
 dashboard, deck, app, widget ◄── ws-server ◄── auto_switcher_status┘
```

**No database, Twitch or node keys in the switcher.** It talks to
ws-server and to internal rest-api routes, with the service token of
`obs-auto-switcher`. The chat and event log code moves to rest-api with its
tests. This takes the Supabase service key, `TOKEN_ENCRYPTION_KEY` and the
node command key out of the switcher.

| Route (`/internal/auto-switcher/…`) | For |
|---|---|
| `GET configs`, `GET configs/:userId` | enabled configs with resolved settings |
| `POST users/:userId/obs-command` | an allowlisted command batch on that user's running OBS; checks ownership |
| `POST users/:userId/transitions` | one confirmed switch: event log, chat notice, metric; idempotent by a transition id |
| `POST users/:userId/hold/clear` | clears an expired hold |
| `POST users/:userId/decisions` | one failed, skipped or dry-run switch for the decision log (§17.12); best effort, 204 |

The phone left the rest-api path for its own commands (SWIRL-431), because
every new button needed code in four services. That does not apply here: the
switcher uses a small fixed set (read scene, set scene, show or hide the
warning source, stream status, stop stream).

**Fallback if the hop is too slow.** Not needed: the delay from the decision
to the scene change is 105 to 294 ms (2026-12-15), well under the smallest
budget (800 ms). If that changes, rest-api can hand out a short-lived token
per instance and the switcher calls the node directly. The decisions do not
change.

One replica. Its state is rebuilt from OBS, the feed and the stored outage
(§17.5) within seconds, so a restart is harmless, also during an outage.

#### The service (phase 4, SWIRL-487)

What building `crates/switcher` settled:

- **One runner task** owns every engine and takes all inputs over one
  bounded channel: feed frames, config loads, answers of effects. Effects
  run in spawned tasks and answer exactly once (the rest-api client times
  out after 10 s). An engine that panics is dropped alone and rebuilt at
  the next full config load. Bounded: the channels, one engine per user
  with a config (a disabled one is kept 15 min so late samples of its ended
  sessions stay ignored, counted from when it was disabled), the newest
  status per user while the status socket is down (a failed send puts the
  rest of its batch back), at most 64 transition ids per user. When the
  runner, the config loader or a socket task ends (a panic outside an
  engine), the process exits non-zero, so Docker restarts it.
- **Sockets:** `role=consumer` with the six types of 17.3, and `role=bot`
  for the status. A fresh 60 s token per dial and per rest-api call
  (`jsonwebtoken` on aws-lc-rs, `@repo/service-token`'s claims; a test runs
  the TypeScript verifier on Rust tokens). A WebSocket ping every 10 s; a
  socket silent until the next ping is half-open and redialed (1 s doubling
  to 30 s). Socket up and down are `FeedUp`/`FeedDown`. Every reconnect
  asks for a full config reload (pushes sent while it was down are lost),
  at most one per 10 s however often it flaps. A frame that does
  not parse is counted in `/health` and skipped; a frame's data only goes
  to its own `userId`, and only when that is a UUID.
- **Answers to the engine:** 409 is `ObsNotRunning`; code 600 `Missing`;
  501 on `StopStream` `NotStreaming`. An outcome that may still land (the
  node's per-command `timeout`, rest-api's `node_timeout` 504 and
  `node_error`, no answer within 10 s, a 200 that cannot be read) is the
  new `CmdError::Unknown`: the lost-answer path at once (unconfirmed, OBS
  read before the next switch), not a failure. Everything else (502, 503
  `node_busy`, refused) is `Unreachable`. The warning source's two calls
  (lookup, show or hide) share one 12 s deadline, under the engine's 15 s;
  the second goes out only with 8 s left, else `Unknown`, so an old "show"
  never lands late.
- **Guarded switch:** every `SetCurrentProgramScene` carries
  `only_if_scene_in` with the scene the engine believes is on air (only a
  lower-case 8-4-4-4-12 hex id, the node's own rule, also in rest-api's
  schema; otherwise none). A refusal
  (`scene_guard`, `current_scene`) goes in as `SceneChanged` of that scene,
  then `CmdError::SceneGuard`: the engine sees the real scene, as a manual
  change, and reads OBS once more. rest-api passes the field, the
  results' `current_scene`, and the node's `budget_ms` (what is left of its
  7 s deadline, less 250 ms, at most 5 s).
- **Scene events without comparing clocks.** The node retries scene
  events, so they can come late, twice, or after `stopped`. Node events
  (scene and lifecycle) are ordered only among themselves, by their `at`
  (the node's clock): an older one or a repeat is dropped; one more than
  30 s older than the newest is the node's clock stepping back and is
  taken as the new base. Our own reads and sets are never compared with
  `at`: a scene event that names another scene than our own read or set
  since the last node event may be late or new, so the service reads OBS
  (`Input::ReadObs`) instead of guessing. A skewed node clock costs a read,
  never a lost manual change.
- **Clock:** the engine runs on one monotonic ms clock. A hold's expiry
  (wall time) is converted at every config load; a change under 1 s is
  kept as jitter (a new value would reset the hold and set the hold scene
  again). A system clock jump never moves the engine's timers; it moves a
  hold's expiry at the next load (push or 5-minute reload) by the jump.
- **Configs:** all at start, retried 1 s doubling to 30 s; until then no
  engines and `/health` 503. One user on the push, all every 5 min. A
  failed load, of one user or of all, keeps the old configs and is made up
  for by a full load after the same 1 s doubling to 30 s; an entry that
  does not parse keeps
  that user's old one; a user missing from a good full load is disabled.
  An unchanged config is not handed to the engine again (that would forget
  which scenes OBS said are missing every 5 min).
- **Outage** (SW-830): `PUT users/:userId/outage` with `{outage: {since,
  camera}}`, or `null` when it is over. rest-api keeps it in
  `obs_auto_switcher_outages` and hands it back as `outage` in the config
  answers, which the service reads only for an engine it just made. It is
  no report: only the newest value counts and a failed write is retried
  after 1 s doubling to 10 s, so it never holds up a transition. A 4xx is
  final, as for a transition: an older rest-api answers 404, and the switcher
  then works as before, without the memory. When rest-api can't read the
  table the configs still go out, without the outage.
- **Ingest nodes** (SW-830): the runner notes when samples of each
  `node_id` arrived, of all users, also those without a switcher (at most
  1,024 nodes, each forgotten 10 minutes after its last sample), and tells
  it to an engine before every input.
- **Transitions** keep one UUID per engine id across retries and are given
  up 10 minutes after the first send (answered as done to the engine). A
  4xx other than 401, 408 and 429 is final (a warning, not retried). Scene
  names, `session_id` and `label` are cut to the schema's 200 (UTF-16
  units, as Zod counts), `detail` to 500. The engine says which session it
  watches (`Status::session`, `Transition::session_id` and `label`).
- **Status** is the engine's plus the old fields: `override` from the
  hold, `selected_session` and `latest` from the engine's watched session
  (while its samples are fresh, 5 s, and it has not ended), `streaks` from the progress (bad time toward a
  fallback or offline, good time toward recovery, in seconds), `thresholds`
  from the settings (seconds as polls, offline timeout = grace + 4),
  `last_switch`, `offline_since`, and every time as epoch ms.
- **Dry run** (`SWITCHER_DRY_RUN`, on by default in the service; the full
  stack sets it to 0 since SWIRL-490): the rest-api client
  refuses everything that is not a read (GETs, and batches of only `Get*`
  requests) in one place, `Rest::call`, with a test. The one exception is
  the decision log (§17.12): it changes nothing a user sees, and says what
  the dry run would have done. The engine runs
  against its own idea of the scene: its switches are answered as done
  without OBS, and real scene events reach it only when they go to or from
  a scene it does not manage (the user), or OBS starts or stops. Another
  switcher's switches between managed scenes do not reach it, so it is
  not paused by them and keeps deciding from the stream alone, which makes
  the two timelines comparable in the logs (`dry run: would switch`) and
  in `streamwizard.auto_switcher_status_dry_run` (ws-server routes any
  event type of a bot broadcast; the status card ignores it). Reads stay
  real: they seed its scene, and tell it when OBS is not running.
  `/health` then says `"status": "dry_run"` (still a 200: the container is
  fine), and `ok` only when it switches for real.
- **One switcher** (SW-814): two that both act would switch the same scenes.
  The feed socket says `dry_run=1` in test mode (an older ws-server ignores
  it), and ws-server reports to Sentry (`consumers.double`) when two of the
  same service without it stay connected for more than 3 minutes; the admin
  app's topology page shows how many are connected. Changing over from the old
  switcher: `docs/auto-switcher-changeover.md`.
- **Command delay:** from the decision (the read right before the set) to
  the set's answer, per switch, in the log (`scene switch answered`,
  `delay_ms`; a refused or lost set also logs `scene switch failed` with the
  raw answer; `scene_guard` right after a tap on a deck scene is normal: the
  deck switched OBS first, SWIRL-490) and in `/health` as `command_delay_ms.last` and `.max`. In
  dry run the set is not sent, so the value is the real read's round trip
  only, an estimate of the same path. Measured on the
  full stack on 2026-12-15, switching for real: 105 to 294 ms.
- **Env:** `WS_SERVER_URL`, `REST_API_URL`, `WS_SERVICE_SIGNING_JWK`
  (secret, obs-auto-switcher's key), `SWITCHER_DRY_RUN`,
  `SWITCHER_HEALTH_LISTEN` (default `127.0.0.1:8097`), `RUST_LOG`,
  `SENTRY_DSN` (crash reports, off when empty; `NODE_ENV` names the
  environment). Image
  `infra/docker/switcher/Dockerfile`; in the full stack as service `switcher`
  (profile `switcher`, which `up.sh` turns on only when it found the key).
- **Shutdown** while a set is in flight does not wait for it: the set may
  still land, and the next start reads OBS (its startup check).

### 17.3 Inputs

Everything comes over one ws-server `role=consumer` socket.

| Message | Use |
|---|---|
| `streamwizard.ingest_stats` | health, 1 per second per session |
| `streamwizard.ingest_stats_now` | the same, sent at once on a `feed_state` change |
| `streamwizard.ingest_session_ended` | end; new: `reason` |
| `streamwizard.auto_switcher_config` | reload that user |
| `streamwizard.obs_scene_changed` | the scene OBS shows |
| `streamwizard.obs_instance_lifecycle` | OBS started or stopped |

Already in the samples (§5.4): `kbps`, `rtt_ms`, `drop_pct`, `latency_ms`,
`ms_rcv_buf`, `feed_state`, and the `node_id` ws-server adds.

New and optional, from phase 2:

| Field | Meaning |
|---|---|
| `fps` | delivered frames per second |
| `frames_lost` | frames lost in the window |
| `freeze_ms` | longest time without a new picture in the window |
| `target_kbps`, `floor_kbps` | the bitrate controller's target and floor |
| `links`, `links_alive` | links known and links alive |

The frame fields count feed 0's video only, and `fps` only the frames the
outputs show (§5.4). `fps`, `frames_lost` and `freeze_ms` are measured at
release (one budget after arrival), `feed_state` at arrival.

**Sample at once (SWIRL-485).** A change of `feed_state` sends one more
sample at once: the ingest sends it as its own frame kind
`ingest_stats_now`, and ws-server broadcasts it as its own event
`streamwizard.ingest_stats_now` (same payload as
`streamwizard.ingest_stats`). Why its own event:

- A consumer may count every `ingest_stats` as one 1 s sample. Extra
  samples on a dropout (one at `degraded`, one at `live`) would fill its
  bad streak faster, so a sub-second blip could switch to BRB. On its own
  event, a consumer that subscribes to `ingest_stats` by type never sees
  them. A frame kind and not
  a flag for the same reason one hop earlier: a ws-server that does not
  know it drops the frame instead of passing it on as a 1 s sample.
- The 1 s grid stays whole: the sample at once does not close the window.
  It covers the time since the last 1 s sample (since the one before when
  that is under 250 ms old), and the next 1 s sample covers that time
  again. So it stays out of the 30 s batch and Influx too, and sums over
  `ingest_stats` stay exact.

The switcher subscribes to both `streamwizard.ingest_stats` and
`streamwizard.ingest_stats_now`. It takes a `_now` sample as "the state
changed, with fresh numbers": it updates the state and its latest values
at once, but adds no second of good or bad time for it, and never sums
its window counters (`frames_lost`, `pkt_*`) with the 1 s ones. Missing
it costs at most one second: the next 1 s sample carries the new state
too. The end `reason` is `stopped`, `idle`, `expired` or
`replaced`; it is absent for a revocation, a shutdown and every SRT end,
so a missing reason means "unknown", not "idle".

The switcher tracks the **stream key**, not the session: after 5 s of
silence the ingest ends the report, and the same stream comes back under a
new session id.

### 17.4 Stream health

Answers: what should be on air?

| State | Entered when |
|---|---|
| `NO STREAM` | nothing seen yet |
| `CHECKING` | first sample, or video is back after `GONE` |
| `GOOD` | good for `startup_after_s` (from the first `CHECKING`), or `recover_after_s` × flap factor (from `POOR`, and from `CHECKING` after `GONE`) |
| `POOR` | poor for `fallback_after_s` |
| `GONE` | no video, buffer run dry, and `offline_grace_s` passed; the grace is skipped only when the session ended with reason `stopped` |
| `BLIND` | no samples for 3 s, or the feed is down (also after earlier proof), or it came back less than 3 s ago with no sample since. Timers stop. Samples back: the state it left. 15 s after the last sample with a healthy feed: `GONE`, without proof; with no sample since the feed came back, 45 s after it did (the ingest redials ws-server on its own, up to 40 s later). The same 45 s when no stream of the ingest node has samples: the node lost its way to ws-server, not the stream |

- **Present:** `feed_state` is `live`, `degraded` or `recovering`; without
  that field, `kbps` above 0. State `down`, or a zero rate in any state, is
  not present: a zero rate means no video, never poor video. The dry time
  follows the buffer (`ms_rcv_buf`).
- **Absent:** missing video adds no bad time, so a total outage gives one
  switch. While video is missing only `GONE` has an opinion: no switch to
  the low or a live scene.
- **Proof:** `GONE` from samples without video or from a session end is
  proof; `GONE` from silence alone is not.
- **Poor:** frame rate under `min_fps`, or bitrate under
  `low_bitrate_kbps` **only when the frame rate is not known** (SRT and
  SRTLA senders, or `min_fps` off): a smooth picture stays on live, also a
  blocky one; or drops over `max_drop_pct`, or RTT over `rtt_limit_ms` when
  set. Each 1 s sample is judged alone and the timers smooth: an average
  over the window turned the one second of drops after a 2 s dropout into a
  fallback (measured on the full stack, 2026-12-15). A missing field is
  skipped. To clear, a signal must pass its exit limit: bitrate × 1.2,
  frame rate + 3, drops × 0.5.
- **Timers:** bad time adds up while poor and drains at half speed while
  good. Good time adds up while good and drains at double speed while poor.
- **Screen time.** Bitrate and feed state are measured on arrival, so their
  switch waits until that moment is on screen: arrival + `latency_ms`,
  less the measured command delay. Drops and frame rate are measured at
  release and act at once.
  - Offline: last video at *t* gives the offline scene at
    *t + budget + `offline_grace_s`*, if no video came back.
  - Back: first good video at *t* gives the live scene at
    *t + max(`recover_after_s`, budget + 0.5 s)*.

### 17.5 Scene control

A proxy may not pass on that a caller hung up (measured
2026-12-16, SWIRL-488): only `budget_ms` stops a late switch then, so every
caller of the node's `/obs` route must send it.

Answers: may I switch, and to what?

| Mode | When | What it does |
|---|---|---|
| `auto` | OBS is on a managed scene, no hold | switches when the wanted scene is not the actual one |
| `paused` | OBS is on an unmanaged scene; or the user changed between managed scenes and health has not changed since | nothing; the status says why |
| `hold` | the user set a hold | sets the hold scene once; on release or expiry takes over from whatever is on air, also an unmanaged scene (mode `auto`) |
| `unconfigured` | live or offline scene not set | nothing |
| `obs_unavailable` | OBS is not running or not reachable | nothing until it is back |

**Wanted scene:** `GOOD` is the live scene that was last on air, or the
first in the list. `POOR` is the low scene, or the offline scene in the
2-scene model. `GONE` is the offline scene. `CHECKING` and `BLIND` have no
opinion.

**`min_scene_time_s` delays only a switch to a better scene** (offline to
low, low to live). A switch to a worse scene is never delayed by it:
otherwise a stream that dies just after it went live would show a frozen
picture for up to 15 s on the Remote preset.

**Flap protection:** when the stream falls back within 20 s of going back
to live, `recover_after_s` doubles, up to `flap_backoff_max` times; it
shrinks back after 2 calm minutes. A later drop is a new one and costs
nothing extra (it was 60 s; drops a minute apart then took 24 s to come
back from). After a stop the next stream
starts afresh, with `startup_after_s`.

**Actual scene:** from `obs_scene_changed`, plus a `GetCurrentProgramScene`
before every automatic switch, since events can get lost. A change is ours
if it matches the command in flight, one of the last 3 s, or one that got
no answer; anything else is manual. A scene seen after our command, other
than its target, wins over the command's success; when the order is not
known the switcher reads the scene. A command or report without an answer
for 15 s failed. Phase 5 makes check and switch one step in the node
manager.

**Warning source:** shown on the live scene after 2 s of bad time, hidden
after 5 s without any, and at once when OBS leaves the live scene. A due
switch goes first. Where it is not known to be hidden (a live scene new to
this engine, a show that got no answer) it is hidden once in `auto` with that
scene on air; a live scene without the source is no error then.

**Auto stop:** only when `GONE` rests on proof (no video in samples, or a
session end), never while blind (feed down or just back). After the feed came
back it waits for a sample, or 45 s without one: the video may be back while
the ingest still redials ws-server.

**A restart during an outage** (SW-830): from `GONE` on proof until the
stream is back or stopped, the start of the outage and its camera are
stored outside the service. The next run starts in `GONE` with them, so auto
stop comes at the time it would have come. When that time has passed, it
comes at the first sample without video, or 45 s after the feed is up. It
does no scene switch again: OBS on another managed scene then is the user's
choice and stays until health changes. Not taken over: an outage of another
camera than the pinned one, or one that began more than 12 hours ago.

### 17.6 Settings

A preset describes a place. The numbers are estimates until phase 1 has run
them on recorded traces.

| Setting | Fixed spot | City | On the move (default) | Remote | Range |
|---|---|---|---|---|---|
| `low_bitrate_kbps` | 550 | 500 | 450 | 350 | 0–20000, 0 = off |
| `min_fps` | 20 | 15 | 12 | 10 | 0–60, 0 = off |
| `max_drop_pct` | 1 | 2 | 3 | 6 | 0–50, 0 = off |
| `rtt_limit_ms` | off | off | off | off | 0 = off, 50–10000 |
| `fallback_after_s` | 3 | 3 | 4 | 6 | 1–60 |
| `offline_grace_s` | 1 | 1 | 3 | 6 | 0–60 |
| `recover_after_s` | 5 | 4 | 6 | 10 | 2–300 |
| `startup_after_s` | 3 | 3 | 4 | 6 | 1–120 |
| `min_scene_time_s` | 5 | 5 | 8 | 15 | 0–120 |
| `flap_backoff_max` | 2 | 2 | 4 | 8 | 1–8, 1 = off |

`fixed` waited 2 s until 2026-12-16: an S24 recording with three drops to
700 kbit/s, each a freeze of 1.8 to 2.5 s (SWIRL-492), made it switch on
all three. With 3 s it stays on live, but with little room: each freeze
gives three bad samples, and a fourth one would switch. Recording:
`crates/switcher-core/tests/fixtures/s24-2026-12-15-squeeze-700-fixed-app.jsonl`
(rebuilt from printed whole-second samples with ±15 ms jitter, no
`drop_pct`).

The app holds a working stream at about 630 kbit/s (500 video + 128 audio),
so no bitrate limit sits near that. The latency budget is not a setting:
the engine takes `latency_ms` from the samples.

**Custom** lets the user set every value. It starts from the preset they
were on and is kept when they go back to a preset.

**On the page** (phase 6, 2026-12-16) one control, "Switch scene when the
picture is frozen for", sets `fallback_after_s` and `offline_grace_s` to the
same value (1–60 s) and saves as `custom`. Which place the values came from is
not stored: custom values that equal a place in every other field show as that
place, "changed by you". Words, icons and the scene strip for a status live in
`packages/obs-web/src/auto-switcher-{status-text,view}.ts`. Without samples the
switcher sends no status, so the page takes a pause from OBS's own scene and a
hold from the saved row.

**Storage:** `obs_auto_switcher_configs` gets `preset` (`fixed`, `city`,
`move`, `remote`, `custom`), `custom_settings` (jsonb), `live_scenes`
(jsonb, at most 20, the first is the primary) and `pinned_stream_key_id`.
The hold, chat, warning source and auto stop columns stay.

**One source of preset numbers:**
`packages/schemas/src/auto-switcher/constants.ts`. rest-api resolves preset or custom into final numbers, so Rust
holds no second copy. A save reloads that user within about a second and
keeps the timers' progress.

**Conversion of old configs:**

- `fast` → `city`, `balanced` → `move`, `relaxed` → `remote`.
- `advanced_thresholds` → `custom`: polls become seconds 1:1,
  `bitrate_min_kbps` → `low_bitrate_kbps`, `loss_max_pct` → `max_drop_pct`,
  `rtt_max_ms` → `rtt_limit_ms`, `offline_timeout_seconds` − 4 (at least 0)
  → `offline_grace_s`, the rest from `move`.
- `scene_live_*` → first entry of `live_scenes`. The label pin becomes a
  key id where the label is unique.

### 17.7 What must work

Kept from the old switcher: enable per user, 2 and 3 scenes, scenes by
UUID, startup check, hold with optional expiry, warning source before a
switch, auto stop after N minutes offline (now retried on failure, skipped
when OBS is not streaming), Twitch chat notices, event log, several cameras
with a pin, live status.

**Edge cases.** Phase 1 has a test for each:

| Case | What happens |
|---|---|
| Stream drops, back before the buffer ran dry | nothing |
| Stream drops, back later | offline scene after buffer + grace; back after `recover_after_s` (not `startup_after_s`) |
| Total outage on the real ingest (`degraded` with a zero rate, then `down`) | absent from the zero rate on: one switch, to the offline scene |
| Back under a new session id | same stream key, so the same stream resuming |
| Streamer presses stop | offline scene when the buffer is empty; no "signal lost" in chat |
| Stream dies just after going live | offline scene on time; `min_scene_time_s` does not delay it |
| Total outage, 3 scenes | one switch and one chat message |
| Ingest restarts | blind for the gap, then normal |
| ws-server or the feed is down | blind for everyone, scenes stay; when it is back, however long that took, the same session goes on |
| The ingest is back later than the switcher's feed | blind until its samples are back; `GONE` only 45 s after the feed came back without any |
| ws-server restarts during a short dip (the last sample had no video) | as above: that sample is from before, so the ingest gets its 45 s to say how it is now |
| All streams of one ingest node go quiet, feed healthy | blind; `GONE` only 45 s after the last sample, or after the node's first sample since |
| One session's samples stop, other streams of its node go on | `GONE` 15 s after the last sample; no auto stop on this alone |
| Feed down after the switch to offline | no auto stop until the feed is back and a sample without video came, or 45 s passed |
| An answer of OBS or rest-api is lost | failed after 15 s, retried; a late answer is ignored; OBS is read before the next switch |
| rest-api unreachable | retry after 1, 2, 4, 8, then every 10 s; status shows it |
| OBS not running (409) | `obs_unavailable`, no retries; back on the `started` event or a 30 s probe |
| OBS unreachable (502) | retry as above |
| Scene deleted (OBS code 600) | reported once. Low scene missing: offline scene. Live scene missing: another live scene. No retry until the config or the scenes change |
| User goes to an unmanaged scene | paused until a managed scene is back on air |
| User changes between managed scenes | left alone until health changes |
| Switcher restarts | reads the scene, runs the startup check, goes on |
| Switcher restarts during an outage | no switch; auto stop at the time it would have come (§17.5) |
| Settings changed mid-stream | applied at once, progress kept |
| The scene on air is added to or taken out of the config | managed now: the pause ends; unmanaged now: paused |
| A config load fails | the old config stays; a full load is retried after 1 s, doubling to 30 s |
| Disabled during an outage | OBS stays as it is |
| Enabled again | health starts over (`NO STREAM`), and the scene on air is judged as at a start; late samples of ended or replaced sessions stay ignored |
| Auto stop | only on proof of no video, never while blind; retried; skipped when OBS is not streaming |

**Never:** a switch while blind, paused or held; a switch to a better scene inside `min_scene_time_s`. The
same inputs always give the same output. These are property tests.

**Status** (`streamwizard.auto_switcher_status`) keeps its fields and gets
optional new ones: `mode`, `verdict`, `actual_scene`, `wanted_scene`,
`progress`, `signals`, `pause_reason`, `settings`. `state` gets `paused`,
`blind` and `privacy`. The old `streaks` and `thresholds` are still filled, for
overlays made from the old widget; they go later (§17.10, phase 7).

### 17.8 Privacy layer 3 (phase 9, SWIRL-441)

**Decided 2026-12-16: a small backup, not a mode of the
switcher.** Layers 1 and 2 are on the phone (§7.2) and work in nearly every
case. Layer 3 only covers the phone's OBS websocket being down at the tap
while another link still works. The switcher has no part in it.

```
phone ══ CMD_PRIVACY (on, scene uuid) on every SWL link ══► ingest
                                                              │ POST /api/ingest-nodes/sessions/:id/privacy-scene
                                                              ▼
                                   node ◄── SetCurrentProgramScene ── rest-api
```

- The phone sends `CMD_PRIVACY` (§4.4) at the tap, next to the websocket
  command, not after it failed: it may be offline a moment later. It
  repeats for 30 s, and for 30 s more after every outage (3 s or longer
  without an answer) while privacy is on, so a tap in a tunnel still
  arrives. There is no confirmation. Every new sender (go live,
  session switch) sends it once more while privacy is on.
- The ingest posts an "on" to rest-api on a task of its own, at most one
  per second per session. A 5xx, a timeout or no connection is retried for
  30 s, also after the phone went offline and its session ended. A 4xx is
  final. "Off" posts nothing, it only stops the retries; the phone puts the
  old scene back itself (§7.2). A replaced session stops its retries too.
- rest-api sets the scene on the cloud OBS of the session's owner, with no
  scene guard, also when the auto switcher is off. It reads the scene first
  and sets nothing when OBS is on it already (the phone's own switch usually
  came first): the same scene set twice within the transition makes OBS skip
  its scene event, and the deck and website would show the old scene. The session must be the
  calling node's, open or ended at most 60 s ago.
- **An exception to "an ingest node must not be able to drive a user's
  OBS"** (§17.2), kept narrow: one command (set one scene), only for the
  owner of a session that node opened.

After that nobody holds the scene once the phone is gone. The auto switcher
pauses on a scene it does not manage (§17.5), so it stays; the streamer
picks another scene by hand (deck, dashboard) to end it. When the privacy
scene is also one of the switcher's own scenes, the switcher can move on
when the health changes (for example to the offline scene).

Nothing filmed after the tap gets out in any of these cases: the cover
(layer 1) works on the phone at once. What layer 3 saves is the last seconds
from before the tap, which are still in the stream delay.

Not built on purpose: a saved privacy state in the database, `privacy` in
the samples, a `privacy` mode of the switcher, an "off" button on the
website. The status schema's `privacy` state and mode are unused.

Known limits: if every link dies at the moment of the tap, the server
cannot know. An "on" already on its way to OBS when privacy goes off can
still land (at most about 8 s later).

Measured on the full stack (2026-12-16, fake phone on two links, every link
cut 0.1 s after the tap): OBS showed the privacy scene 0.40 to 0.46 s after
the tap and stayed on it, with the auto switcher off and on (the same outage
without privacy went to the offline scene). With rest-api frozen for 14 s
around the tap the switch came 13 s after it, with the phone already gone.
On the S24 (2026-12-16), with only the OBS websocket cut: OBS on the privacy
scene 0.4 s after the ingest got the message, and back on the old scene as
soon as the socket returned. After the app was killed with privacy on, the
first picture of the next stream was the cover card.

A source that is not on air keeps the last picture OBS drew of it, so the
camera scene shows a frame from before the tap until new video comes. Viewers
have seen that frame already.

### 17.9 Testing

- **Core:** table tests for 17.7 and the property tests.
- **Replay tool:** a recorded sample stream in, the switch timeline and a
  scorecard out: seconds of bad picture shown on the live scene, seconds of
  good picture hidden behind another scene, number of switches. The old
  rules run as the baseline on the same trace.
- **Bad networks:** the real ingest with the fake phone's shaped links:
  outages of 2, 8, 20 and 90 s, a squeeze to 700 and 300 kbit/s, flapping,
  restarts of the feed, rest-api errors, manual changes.
- **Contract:** JSON fixtures checked by Zod in `bun test` and by serde in
  `cargo test`.
- **Full stack with the S24:** first a dry run next to the old switcher
  (decides and logs, does not switch), then for real.

### 17.10 Phases

| Phase | What | Ticket | Needs |
|---|---|---|---|
| 0 | this design and the tickets | SWIRL-483 | |
| 1 | `switcher-core`, replay tool, scorecard | SWIRL-484 | |
| 2 | new ingest stats and the end reason | SWIRL-485 | |
| 3 | rest-api routes, schemas, migration | SWIRL-486 | |
| 4 | the service, dry run, command delay; proves SWIRL-307 | SWIRL-487 | 1, 2, 3 |
| 5 | guarded switch in the node manager | SWIRL-488 | |
| 6 | settings and status UI in the web apps (built 2026-12-16) | SWIRL-489 | 3, 4 |
| 7 | switch over and remove the old app (2026-12-16); its columns and status fields later | SWIRL-490 | 4, 5, 6 |
| 8 | preset picker and status in the app (built 2026-12-16, §17.11) | SWIRL-491 | 3, 4 |
| 9 | privacy layer 3: a backup outside the switcher (built 2026-12-16) | SWIRL-441 | |

### 17.11 In the app (phase 8, SWIRL-491)

The app draws what rest-api works out; it holds no copy of the place numbers
or the rules. Routes for the signed-in user (Bearer token, own row only, the id
from the token), in `apps/rest-api/src/modules/auto-switcher/user-routes.ts`:

| Route | What |
|---|---|
| `GET /api/auto-switcher` | `setup` (`none`, `off`, `on`), `place` (a place or `own`), `own_values`, `own_frozen_s`, `frozen_s`, `place_frozen_s` (the place's own number when it differs), the stepper's range, `short_dip_switches_below_s`, the four places (id, title, blurb, frozen time), the saved scenes (live, low, offline) and a hold that has not expired. No row: `setup: none`, not a 404 |
| `PUT /place` `{place}` | a place keeps the stored custom values; `own` needs own values (409 `no_own_values`) |
| `PUT /frozen-time` `{frozen_s}` | 1 to 60, through `applyFrozenTime` |
| `PUT /hold` `{scene_uuid, scene_name, duration_minutes?}` | hold until released (or for the minutes) |
| `DELETE /hold` | release; also while the switcher is off |

Writes touch only `preset` and `custom_settings`, or the hold columns, answer
the new read model and push the saved row as `streamwizard.auto_switcher_config`
like the website; a failed push never fails the save. A place or frozen-time
save writes only over the row it read (`updated_at`), reads again and tries once
more, then answers 409 `changed` ("Not saved. Try again." in the app). No row:
404 `no_setup`; off: 409 `switcher_off`. No active Cloud OBS plan: 403 `no_plan`
on a change or a new hold (the app says so); reading and releasing need no plan.
30 reads and 30 writes a minute per user, counted before the body is read;
every answer is `no-store`.

- **Settings, Switcher tab:** the place cards (the own card only when the
  server says so) and "Switch scene when the picture is frozen for" with minus
  and plus. A tap saves at once, the stepper after 0.7 s of rest; a failed save
  puts the saved values back and says why. Off or no setup: one sentence that
  it is turned on on the website. Offline: the last known values, not editable.
- **Live view:** one calm plate in a layer of its own, so nothing in the live
  view moves for it, also locked or in clean mode (then without its button).
  Above the chat when the whole line fits between the chat and the top-left
  plates; else right of the bottom-left column on the links plate's bottom (or
  above whatever is in the way there), clear of the rail, its hint, the mic
  meter or unlock control and a right-hand chat. It keeps its place while the
  same kind of line shows, unless the chat or the orientation changes (sized with
  the longest countdown). Parts as far as they fit: title, button, detail; no
  room for the title anywhere: nothing. Tested at 915 x 412 and 780 x 360 with
  every chat size and side at font scale 1.0 to 2.0: only 780 x 360 at 2.0 with
  the chat on the right has no room for the button. Nothing while all is well;
  a countdown while a switch builds up, a line while OBS shows another scene,
  paused (with "Go back to" the first live scene, a plain switch) or held (with
  Release). Same words as `auto-switcher-status-text.ts`. Not while privacy
  holds the scene.
- **Status** comes over the app's ws-server socket: the channel
  `streamwizard.auto_switcher_status` is asked for while the live view shows and
  the switcher is on, also with the chat off (then no chat channel is asked
  for). No frame for 15 s: the pause from the app's own Cloud OBS socket (OBS on
  a scene outside the saved ones) and the hold from the read model.
- **Scene taps** in the scene list or the notification also hold that scene
  while the switcher is on, once the switch worked (also a tap on the current
  scene). Privacy's own switch and "Go back" make no hold. Holds and releases go
  out one at a time, the newest of several waiting; a read that started before a
  write never overwrites it; sign-out cancels everything on its way.
- Without status frames the saved row is read again at most once a minute.

### 17.12 Decision log (SWIRL-498)

Staff see every switch decision next to a user's diagnostics bundle, not
only the confirmed switches. One Influx measurement, `auto_switcher_decision`
in bucket `auto-switcher` (tags `user_id`, `outcome`, `reason`; fields
`from_scene`, `to_scene`, `detail`, `error`, `session_id`, `count`):

- **`switched`:** rest-api writes it for every confirmed switch it takes on
  `POST transitions`, whatever `log_events_enabled` says.
- **`failed`, `skipped`, `dry_run`:** the switcher posts them to
  `POST users/:userId/decisions` (body: `at`, `outcome`, `from_scene`,
  `to_scene`, `reason`, `detail`, `session_id`, `error`; a strict schema: an
  absent field is left out, never null or empty, strings 1 to 200
  characters). `reason` is the switch's reason as in a transition
  (`auto_fallback`, `auto_offline`, `auto_recover`, `auto_stop`,
  `override`).
  - `failed`: a scene set that OBS refused or did not answer; `error` is the
    switcher's own word (`obs_not_running`, `unreachable`, `scene_missing`,
    `no_answer`), never the node's raw answer.
  - `skipped`: health asks for a switch the engine does not make
    (`Engine::skipped`); `detail` starts with why: `hold`, `manual` (the user
    moved between managed scenes), `unmanaged_scene`, `obs_unavailable`,
    `min_scene_time`, or `scene_guard` (the node's guard refused the set: the
    user was first). Logged once when it starts or its target or cause
    changes, not at every sample it lasts; one the rate limit or a full
    queue held back is tried again at the next input.
  - `dry_run`: a switch a dry-run service would have made. A dry-run
    service posts nothing else: its skips and failures are about its own
    idea of the scene.
- **Best effort:** one worker task sends them in order from a bounded queue
  (64); a full queue drops, the runner never waits, nothing is retried. At
  most one per user, outcome and reason per 10 s.
- **No secrets:** scene names, the reason, the session id, the stream's
  numbers and the switcher's own error words. No OBS password, token or
  stream key reaches a body.
