### 11.4 Implementation

- Thin C/C++ shim against the OBS plugin API.
- Rust core behind the C ABI from `crates/ffi`.
- Must be built and tested against each OBS version used by the cloud
  image. The plugin runs only in our cloud OBS, never on a streamer's own
  PC, so there are no home-user versions to
  support. Which ones: the support matrix in `plugins/obs/README.md`,
  "Supported OBS versions and systems" (SWIRL-248):
  one supported row, Linux x64 in the cloud image (Ubuntu 24.04, OBS 32.2
  from the PPA). The Windows build is a developer test build for the
  portable test OBS, not a supported one. No macOS, no Windows on ARM. A
  build is tied to the libobs line it was built against (it loads on that
  line and newer ones) and to the FFmpeg major versions of that OBS; the
  reasons and sources are in
  research note `swirl-248-obs-support-matrix`.
- Layout (`plugins/obs`, SWIRL-25): `src/plugin-main.c` (C11 shim,
  module `streamwizard-live`, source id `streamwizard_source`, async video
  + audio), `data/locale/`, a plain out-of-tree `CMakeLists.txt`
  (`find_package(libobs)`) that links the `crates/ffi` staticlib. Linux
  first; Windows via a MinGW cross-build script (below); no macOS build
  (dropped from the support matrix on 2026-11-26).
- C ABI: `crates/ffi/include/swirl_core.h`, hand-written (no cbindgen):
  `swirl_protocol_version`, `swirl_core_version`, `swirl_set_log_callback`.
  The plugin routes Rust logs into `blog()`; log levels equal OBS's
  `LOG_*`. The staticlib is `libffi.a` (same name as the system libffi), so
  it is linked by full path; the module exports only `obs_module_*`.
- Licence gates of the Linux builds (SWIRL-223):
  `plugins/obs/tools/core-gates.sh` runs in the Docker `builder` stage
  and in the CMake build before the core compiles. It reads the core's
  dependency graph (`cargo tree -p ffi -e normal,no-proc-macro`) and
  fails on a workspace crate other than `ffi`, `feed-client`, `protocol`
  and `plugin-auth` (or one of these that is not MIT), on a crate
  licence that is not on its exact-string allow list (`ring`'s
  `Apache-2.0 AND ISC` is allowed for `ring` only), and on `aws-lc`,
  OpenSSL, `native-tls`, `tokio` or `jni` crates. With `ring` in it, the
  binary is distributed under GPL-3.0-or-later on Linux too (`NOTICE.md`). The HTTPS stack links
  with the plugin's existing library list (no new system library; the
  platform verifier reads the system's certificate files, so the image
  needs `ca-certificates`). Linux only: the Windows developer build was
  not adapted or re-checked for the new crates.
- Licence and core split (SWIRL-153): the plugin is GPL-2.0-or-later; the
  crates linked into it, `crates/ffi`, `crates/feed-client`,
  `crates/plugin-auth` (SWIRL-223) and `crates/protocol`, are MIT (`license` in their `Cargo.toml`, one SPDX line per
  source file, GPL text in `plugins/obs/LICENSE`, linked libraries and
  crates in `plugins/obs/NOTICE.md`). `crates/ffi` holds only the
  plugin's C API; the Android JNI bridge moved to `crates/phone-ffi`
  (`libphone_ffi.so`), so neither `crates/sender` nor `jni` is in the
  plugin. `windows-cross-build.sh` fails if the core's dependency graph
  or its staticlib's symbols contain `sender`, `phone-ffi`, `jni` (or
  `jni`'s dependencies) or `Java_*` exports, and puts
  `streamwizard-live-LICENSE.txt` and `-NOTICE.md` next to the DLL in
  both layouts; the Linux install puts both into
  `<datadir>/doc/streamwizard-live/`. The split took the Windows DLL from
  781 KB to 624 KB. OBS 32.1.1's Windows FFmpeg is a GPL-3.0-or-later
  build (`--enable-gpl --enable-version3`), Ubuntu 24.04's
  GPL-2.0-or-later.
- Plugin client (SWIRL-26): `crates/feed-client`, built like
  `crates/sender`: a sans-IO `Downlink` (`Role::PluginClient` keys, the
  plugin reliability profile, 300 ms) and a std-only driver (`Client`: a
  client thread `swl-feed` that owns state and socket and runs every
  callback, plus a receive thread; no tokio). The `Downlink` sends a
  heartbeat `PROBE` every 5 s, resends `SUBSCRIBE_SET` (all parts) until a
  `FEED_STATE` echoes its version (after 500 ms, doubling up to 5 s;
  nothing once echoed; again at once when the ingest shows version 0 or
  an older one), turns `FEED_STATE` into per-slot state events and
  released frames into per-slot frame events, and drops a slot's delta
  frames after a lost video frame until the next keyframe. A slot wants a
  keyframe when that gating starts or when the plugin asks
  (`Client::request_keyframe`); while a live, subscribed slot wants one,
  `KEYFRAME_REQUEST` goes out with every due slot, and again at most once
  per second per slot until a keyframe for it is released. It stops when
  the slot leaves the set or is no longer live (counter
  `keyframe_requests`, SWIRL-27). Connection
  state: connecting, connected, lost (below). The ingest address is
  resolved once at start; the client keeps sending there (a new address
  needs a new client and session).
- Fast probing and the lost state (SWIRL-172, `downlink.rs`). Why: after
  an ingest restart the plugin kept sending on its old session and only
  went *disconnected* after 15 s, and the shim did nothing on a
  disconnect, so the source stayed dead.
  - A probe (`PROBE`) without an authentic answer within 1 s
    (`fast_probe_us`) is followed by the next one, every second until an
    authentic datagram arrives; the 5 s heartbeat then goes on from the
    last probe. While media flows, 1 s without any authentic datagram
    sends a probe at once: a phone that stopped sending is not a lost
    ingest (the ingest answers the probe). A healthy idle connection
    gets no extra traffic. Counter `fast_probes`.
  - *Lost* (`Connection::Lost`, C `SWIRL_CONN_LOST` = 3, appended so the
    other values keep their numbers): the plugin should give the session
    up. After `lost_timeout_us` (default 5 s) of silence, counted from
    the last authentic datagram if media was flowing at it (a `DATA`
    within 1 s before it), else from the first probe without an answer.
    So: 5 s while live; at most about 10 s after the last answer on an
    idle connection (the next heartbeat plus 5 s; a 5 s clock from the
    last answer would race the heartbeat); 5 s from the start for a
    session the ingest never answers (refused from the start). One event
    per silent period (`losses`); probing goes on, and an authentic
    datagram brings *connected* back with an event. `CLOCK_MAP` entries
    are dropped on *lost*.
  - *Disconnected* (15 s) is gone: *lost* comes first in every case and
    the plugin needs only one signal. Its C value 2
    (`SWIRL_DISCONNECTED`) stays defined and is not reported any more.
  - Why 5 s: well beyond a one-heartbeat hiccup (a lost reply costs 1 s
    of fast probing, not the session) and short enough that OBS is back
    a few seconds after a restart. A false *lost* costs nothing on its
    own (make before break, below); only a new session would.
- C API on top (`swirl_core.h`, `crates/ffi/src/c_api.rs`):
  `swirl_client_start(const swirl_client_config *)` (host, port, session
  id, 32-byte secret copied into zeroizing memory, `latency_ms` 0 =
  300 ms, callbacks + `user`; NULL on error, reason through the log
  callback), `swirl_client_set_subscriptions` (slot + key; protocol rules
  checked, `SWIRL_ERR_*`), `swirl_client_request_keyframe(client, slot)`
  (non-blocking, any thread; slots not subscribed or not live are
  ignored), `swirl_client_get_stats` (`swirl_client_stats` ends with
  `keyframe_requests`, `clock_synced`, `clock_uncertainty_us` and
  `clock_maps`), `swirl_client_stop`
  (joins and frees; no callback after it returns; NULL-safe),
  `swirl_dev_connection_check(path)` (`SWIRL_OK` / `SWIRL_ERR_USED` /
  `SWIRL_ERR_INVALID`, SWIRL-130). `swirl_client_start_from_file` takes
  the budget from the file's `latency_ms` when present (SWIRL-133); the
  start log line names the budget and its source. Callbacks
  `on_feed_state(user, slot, state)`, `on_frame(user, slot, frame_type,
  capture_ts_us, data, len, const swirl_frame_timing *timing)` (data and
  timing valid during the call), `on_connection(user, state)`,
  `on_failure(user)` (SWIRL-130), all on the client thread. `on_connection`
  reports `SWIRL_CONNECTED` and `SWIRL_CONN_LOST` (SWIRL-172).
  `swirl_frame_timing { uint64_t original_capture_ts_us;
  int64_t capture_age_us; uint64_t sync_uncertainty_us; uint8_t
  has_original_capture_ts; uint8_t has_capture_age; uint8_t reserved[2];
  uint32_t pts_offset_us; }` (32 B, never NULL): the age is the time since
  capture at the moment of the callback, signed and not clamped;
  `capture_ts_us` stays the re-stamped ts (SWIRL-101). `pts_offset_us`
  (SWIRL-174, in former reserved bytes): video of an SRT sender with
  B-frames comes in decode order, `capture_ts_us` its decode time, the
  presentation time `capture_ts_us` + `pts_offset_us`; the original
  timestamp and age are of the presentation time. A new client after a failure starts with no
  clock sync and no `CLOCK_MAP`. Both start functions refuse credentials
  an earlier client of the process used. Tested from C
  (`crates/ffi/tests/c/client_test.c`) and end to end against the ingest
  (`crates/ingest/tests/plugin_client.rs`). Windows: the client code
  imports only `ws2_32`, `kernel32`, `ntdll`, `bcryptprimitives`,
  `msvcrt` and an `api-ms-win-core-synch` set, all already in the cross
  build's allowlist. `cargo run -p feed-client --example watch` prints
  states and per-slot frame counts for manual checks.
- Session exchange in the C API (SWIRL-223 part 2, `crates/ffi/src/auth.rs`
  on `plugin_auth::Worker`, §11.2): `swirl_auth_start()` reads
  `SWL_API_URL`, `SWL_PLUGIN_ALLOW_HTTP` and `SWL_PLUGIN_TOKEN_FILE` once
  and starts one worker thread `swl-auth` (idempotent; without a usable
  setting no thread, `SWIRL_AUTH_NOT_CONFIGURED` and one log line saying
  why). Every HTTP call runs on that thread. `swirl_auth_get_status(out)`
  reads atomics only (state `SWIRL_AUTH_*`: not configured, idle,
  fetching, ready, error, unauthorized, forbidden; the last failure's
  `http_status`; `retry_in_ms`, rounded up), so the graphics thread can
  call it every frame. `swirl_auth_request()` returns at once and is a
  no-op while a session is fetched or ready or `retry_in_ms` has not
  passed. `swirl_client_start_from_session(base)` takes the ready session
  once and starts the client through the same `start_client` as the other
  two (one secret per process run): the first ingest endpoint, the
  session's `latency_ms`, the callbacks and `user` from `base`; a session
  for another `protocol_version` is dropped. Its callbacks first tell the
  worker connected, lost or failed, and `swirl_client_stop` tells it the
  client stopped. `swirl_auth_stop()` at unload ends the newest session
  (its own client, 1 s to connect and 1 s in all) and returns within
  about 1.5 s; a worker left in a hanging call never writes the status
  again. The numbers (constants in `crates/plugin-auth/src/worker.rs`,
  all in `Timing` so tests run in milliseconds): error waits 2 s doubling
  to 30 s, 429 without `Retry-After` 10 s, 403 60 s, token re-read after
  a 401 10 s, churn guard 5 s doubling to 60 s until a client is
  connected for 30 s, renewal retries 5 s doubling to 60 s. Logs, fixed
  texts only: `plugin session requested`, `plugin session received:
  session <16 hex>, ingest <host>:<port>, latency <ms> ms, expires in
  <s> s`, `plugin token refused (401)`, failures with their status,
  renewed, renewal stopped, ended. The part 1 build proof (the feature
  `auth-link-probe` and `swirl_auth_link_probe`) is gone; `tests/c/
  header_test.c` links the real functions with the plugin's library list.
- Feed picker (SWIRL-229): `GET /api/obs-plugin/feeds` (plugin token,
  200 `{"feeds":[{"id","name"}]}`) runs on the same `swl-auth` thread, on
  request only (`Worker::request_feeds(max_age)`; result read under a
  short lock, never held across HTTP). C API: `swirl_feeds_request
  (max_age_ms)`, `swirl_feeds_get_status` (state `SWIRL_FEEDS_*`, status,
  generation, count) and `swirl_feeds_list` (one callback per feed, no
  lock held). The source stores `feed_id` (not a secret) and subscribes
  with it in place of an output key (SUBSCRIBE_SET, same field, SWIRL-228);
  `output_key` stays for dev sessions and rigs and is used only while no
  feed is picked. The picker (`src/swirl-feeds.c`) keeps a saved id as a
  list item when the list is not loaded or lacks it; a deleted or foreign
  feed id gets the ingest's unknown-key state.
- Credentials at rest (SWIRL-504). `dev-connection.json` is
  refused when group or others have any access to it (mode & 077, checked on
  the open file; the ingest's session file has the same rule). Use
  the feed picker: it stores a `feed_id`, which is not a secret. The output
  key field is for dev sessions and rigs only.
- Feed auto-pick (SWIRL-408): picks the only feed when the list is
  `SWIRL_FEEDS_READY` with count 1, `feed_id` has no user value
  (`obs_data_has_user_value`; an explicit "None" stays) and `output_key`
  is empty (`swirl_feeds_should_auto_pick`, `swirl_feeds_pick_id`).
  Source create asks for a fresh list (`swirl_feeds_start_auto_pick`,
  max age 0, flag `pick_pending`; obs-websocket sources never open
  properties); opening properties sets the flag too. `swirl_feeds_tick`
  (graphics thread) writes `feed_id` with `obs_source_update` once the
  list is in, which resubscribes. An error keeps the flag and asks again
  at most once per 30 s; not logged in, no access or another list clears
  it. Limits: a pick that lands while the properties dialog is open is
  undone by Cancel (OBS restores its copy); a rig must put `output_key`
  in CreateInput, not in a later SetInputSettings.
- The OBS shim (`plugins/obs/src/plugin-main.c`, SWIRL-26): one
  `swirl_client` per OBS process, started when the first StreamWizard
  source exists, stopped (joined) at module unload after a `client stats`
  log line, then `swirl_auth_stop`. Credentials: `<module
  config>/dev-connection.json` when it exists
  (`swirl_client_start_from_file`, local development, looked at first and
  started from source create as before), else the session exchange
  (SWIRL-223): `video_tick` queues `restart_task` for the first client
  too (`SWIRL_RESTART_START`), which asks for a session, looks again
  every 250 ms while it is fetched (or after the core's `retry_in_ms`),
  and starts the client when it is ready (`plugin connection started with
  new credentials`). Statuses for a refused token (401) and an account
  without access (403) replace every other status while no client works. Each source has an "Output key"
  property (password field) and a slot (0..63, freed on destroy); create,
  update and destroy push the whole set under a mutex. Keys that break the
  protocol rules stay out of the set ("Feed: invalid output key"). The
  properties show one status line, read when they open: no plugin
  connection configured, connecting, waiting, live, offline, unknown key,
  (SWIRL-172) connection lost, waiting for new credentials, and
  (SWIRL-223) plugin token refused, account has no access. The
  core's callbacks only touch atomics; state changes and, every 10 s while
  frames arrive, `source '<name>': live, N video / M audio frames,
  K kbit/s` are logged from `video_tick`. Keys are never logged.
- Failure detection and restart (SWIRL-130). The client thread fails
  (`RunState::Failed`) on a caught panic or when sealing fails
  (`CounterExhausted`); a socket error only counts `send_errors`. Before
  SWIRL-130 that was silent: no callback, the stats kept the last
  connection state (`connected`), and the shim, which never read the run
  state, showed the last status (even "live") until OBS restarted. Now:
  - Core: on failure the client thread publishes `Failed`, sets the
    receive thread's stop flag (both threads end on their own, so the
    teardown's `swirl_client_stop` is quick) and calls
    `Callbacks::on_failed` once, as its last callback (C:
    `swirl_client_config.on_failure`, appended last so the other fields
    keep their offsets). Not called on a stop.
  - Shim: `on_failure` sets an atomic, clears the slot states and
    flushes every pipeline (the last picture stays; SWIRL-407). Every
    source's status is then "plugin connection failed, waiting for new
    credentials" (a failure outranks every other status; the link line
    needs `run == SWIRL_RUNNING`), logged from `video_tick` at once.
  - Restart: `video_tick` (graphics thread, atomics only) queues
    `restart_task` with `obs_queue_task(OBS_TASK_DESTROY)`, libobs's own
    task thread where the sources' destroy callbacks already block, so no
    new thread. The task takes the failed client out under the lock,
    stops it and logs its stats (`failed client stats: ...`), then asks
    the credential source for new credentials: for the dev file,
    `swirl_dev_connection_check` (no logging, so it can be polled) must
    say that neither its session id nor its secret was used. If so it
    starts a client and pushes the whole subscription set again; the new
    client's downlink gates each slot until a keyframe, so the decoders
    restart there. Otherwise the next look comes with backoff: at once,
    then after 1, 2, 4, 8 s and every 10 s (`swirl-conn.c`). Until a new
    client runs, source create/update start nothing.
    `obs_module_unload` sets an unloading flag and waits for a running
    task; a task that runs after unload (libobs runs leftover destroy
    tasks after freeing modules, which it never `dlclose`s) only sees
    the flag and returns.
  - Lost connection (SWIRL-172), make before break. `on_connection`
    with `SWIRL_CONN_LOST` (atomics only) counts a loss epoch, sets the
    next look to "now" and flushes every pipeline (the picture stays, as
    on a failure). Every source shows "connection lost, waiting for new
    credentials" (a failure outranks it, it outranks every other
    status). `video_tick` queues the same `restart_task`, which asks
    `new_credentials()` while the lost client keeps running. No new
    credentials: the next look with the same backoff (at once, 1, 2, 4,
    8 s, then every 10 s; a new loss starts it again at once). New
    credentials and the client still lost (or failed meanwhile): stop it,
    log `lost client stats: ...`, flush the pipelines, start a new
    client and push the whole set again; its keyframe gate restarts the
    decoders. The client came back first: nothing is stopped, started or
    spent (`plugin connection back before new credentials were used`).
    The decisions are pure helpers in `swirl-conn.c`
    (`swirl_restart_reason`, `swirl_replace_lost_client`,
    `swirl_backoff_for_loss`, and since SWIRL-223 `swirl_exchange_next`
    and the reasons `SWIRL_RESTART_START` and `SWIRL_RESTART_SESSION`),
    tested in `swirl-conn-test`. With the exchange the "came back,
    nothing spent" path holds only before a session is asked for (§11.2,
    "Restart after a lost connection").
  - Tests (SWIRL-172): `feed-client` unit tests on fake time (probe
    cadence while silent, no extra probe on a healthy idle link, lost at
    5 s live and 10 s idle after the last answer, back to connected),
    `ffi` (the C values; `client_test.c`: lost about 5 s after start
    with nothing answering, once, probing on), `swirl-conn-test` (status
    order, `FeedLost`, the restart decisions and the loss backoff), and
    end to end `crates/ingest/tests/plugin_recovery.rs` (above, §6).
  - Tests: `feed-client` (a panicking callback: `Failed`, `on_failed`
    once and last, the receive thread gone, a quick stop), `ffi` unit
    tests and `tests/c/client_test.c` (`on_failure` within 2 s, the used
    file refused by check and start, either half of the credentials alone
    refused, a new session starts), `swirl-conn-test` (status order,
    locale keys, backoff). Fault injection for tests: the cargo feature
    `fault-injection` (off in every normal build) makes a dev file's
    `"fault_fail_after_ms"` fail the client after that time;
    `SWL_CORE_FEATURES=fault-injection windows-cross-build.sh` builds a
    plugin with it for the manual test.
- Decoding (SWIRL-27, `src/swirl-decode.c`, `src/swirl-media.c`,
  `src/swirl-thread.h`): the client thread's `on_frame` only copies the
  frame into the slot's bounded queue (2 s of capture time, 1024 frames or
  32 MiB) under a slot → pipeline mutex that is never held while calling
  into the core. Each source has a decode thread (`swl-decode`) that owns
  the FFmpeg objects and is the only caller of
  `obs_source_output_video/_audio`; destroy unpublishes the slot, then
  joins the thread outside every lock. Video: the latest `VIDEO_CONFIG` in
  front of every keyframe, codec from its first NAL (reopen on change),
  `AV_CODEC_FLAG_LOW_DELAY`, slice threads only; packets carry DTS =
  `capture_ts` and PTS = `capture_ts` + `pts_offset_us` (SWIRL-174: B-frames
  of SRT senders; the decoder reorders). With the SPS's VUI
  `bitstream_restriction` (`max_num_reorder_frames`, x264 always writes it)
  FFmpeg's H.264 decoder knows the reorder depth; `LOW_DELAY` changes
  nothing. Without it (some hardware encoders) the decoder guesses: the
  first picture comes out at once, the first one out of order is dropped
  and the output delay grows mid-stream, with or without `LOW_DELAY`
  (measured on the no-VUI fixture: a picture lost, 10 late, a +75 ms
  re-anchor). Two fixes: before the first delta after a keyframe, a
  decoder without a depth gets the keyframe's `pts_offset` over that
  delta's DTS step (the DTS shift in frames, 16 at most; `reorder_depth`);
  and a picture maps with its own frame's arrival + `pts_offset` when
  that is later than the item being decoded (`picture_due`), so a first
  picture put out early does not anchor the clock too tight (without an
  offset that is the frame's own arrival, as before). Decode test
  (`test_b_frames`, both fixtures, with audio): every picture once, in
  PTS order, none late or dropped, A/V within 4 ms of the tick phase);
  yuv420p/yuvj420p/nv12/
  yuv420p10/p010 → I420/NV12/I010/P010, colorspace and range from the
  frame (untagged: BT.709 limited); hardware frames are copied back to
  NV12/P010. Audio: `AUDIO_CONFIG` as AAC extradata, any sample format
  mapped to OBS's. Queue overflow keeps the latest configs, flushes, drops
  video until a keyframe and calls `swirl_client_request_keyframe`; a
  video decode error does the same. Feed offline, unknown key or
  disconnect flushes the pipeline; the last picture stays (SWIRL-407; the away picture of SWIRL-231 was
  removed). A new output key clears it. Async video is unbuffered since
  SWIRL-27 (`obs_source_set_async_unbuffered(source, true)` in
  `plugins/obs/src/swirl-decode.c`): OBS shows the newest frame at
  each render tick. The plugin never changes audio monitoring. The 10 s log line and
  the properties show codec, size, fps, decoder in use, pictures, decode
  errors, keyframe requests, decoded audio peak and kbit/s per source,
  plus the connection's RTT, lost, gated and NACKs (connection-wide) and,
  since SWIRL-101, the latency (§11.3).
- feed-client (SWIRL-101): decodes `CLOCK_MAP` and keeps up to 8 entries
  per slot (control messages arrive ~300 ms before the frames they apply
  to leave the jitter buffer); clears them on unsubscribe, not live and
  disconnect. `Event::Frame` carries the frame clock. Stats: `clock_maps`,
  `clock_map_entries_ignored`, `heartbeat_clock_samples`, `clock_synced`,
  `clock_uncertainty_us`, `decode_errors`.
- Plugin shim (SWIRL-101): `swirl_pipeline_push_timed`, a 32-entry timing
  ring keyed by the presentation time (`capture_ts` + `pts_offset_us`,
  SWIRL-174) on the decode thread, and `struct
  swirl_latency` helpers in `swirl-media`, reset in
  `restart_presentation()`.
- Presentation clock (`struct swirl_clock`, `swirl-decode.c`, SWIRL-27).
  Why: OBS anchors non-direct audio timestamps once, on the first audio
  frame's arrival, and smooths later changes under 70 ms, while buffered
  async video (the mode before SWIRL-27) ran on a relative clock from
  its first render tick. With
  the ingest's release clock as timestamps that left a startup-dependent
  constant offset (−52 ms measured) that came back after every gap over
  2 s. Now: one offset per plugin client, re-anchored (logged) on a jump
  of more than 1 s or after 10 late pictures in a row (one source per
  epoch; since SWIRL-190 with other sources on the clock only the late
  source's own offset moves). A feed reset or re-anchor clears the source's audio buffer in
  OBS (`obs_source_set_async_decoupled(true)` then `(false)`: the only
  public API that resets `timing_set`, the audio buffer and its position;
  the source stays coupled). That alone does not place the next frame at
  its own timestamp: OBS still smooths it onto the old chain under 70 ms
  (SWIRL-184, §11.3 "Audio placed at its own timestamp"), so audio is
  re-placed by the placement rule there.
  The audio tick phase comes from the first on-time picture; audio without
  a picture starts with phase 0 and is placed again when the first picture
  comes. Since SWIRL-102 the offset slews after the drift between the
  ingest clock and the OBS host clock (`struct swirl_slew` inside `struct
  swirl_clock`, fed from `swirl_pipeline_push_timed` on the client thread
  under the clock's lock; §11.3 "Presentation clock follows the drift").
  Presentation adds
  ~70–80 ms of slack (`PRESENT_MARGIN_NS`). The 10 s log line shows slack,
  late, early and held pictures (SWIRL-177: back-pressure above 8 frames
  of slack, §11.3 "No early pictures"), the tick phase and the clock
  anchors. Tests:
  `swirl-decode-test` against a stubbed 30 fps tick grid (all 150 pictures
  on the tick of their audio); `windows-av-sync-test.sh`
  (`SWL_SYNC_RESTART_AT_S` for an offline → live run). SWIRL-101 added
  latency cases and uneven-rate cases to `swirl-decode-test`
  (`--rate <fps> <jitter us> <seconds> [anchor ms]`), the model
  `plugins/obs/tools/presentation-model.py`, `--video-ts-jitter-us` on
  the fake phone, `make-sync-fixture.sh --fps` and
  `SWL_SYNC_FAKE_FPS` / `SWL_SYNC_FAKE_JITTER_US` on
  `windows-av-sync-test.sh`. SWIRL-177 added the slack cases
  (`--slack <start ms> <end ms> <seconds>`) and the before/after model
  `plugins/obs/tools/plugin-presentation-model.py`.
- FFmpeg linkage (SWIRL-27): Linux via pkg-config (Ubuntu's
  libavcodec60/libavutil58, the ones the PPA's OBS links; the Docker test
  stage checks it with `ldd`). Windows cross build: import libs generated
  from the OBS install's `avcodec-61.dll`/`avutil-59.dll` export tables;
  headers from the obs-deps release named in the tag's `CMakePresets.json`
  (32.1.1: `windows-deps-2025-08-23-x64.zip`, FFmpeg n7.1.1), sha256 from
  the same file, cached in `%USERPROFILE%\swl\downloads`; the DLL majors
  must match the headers. Import allowlist: system DLLs, `obs.dll` and
  exactly those two. Module 797 KB.
- Decode tests (SWIRL-27): ctest in the Docker build (`swirl-media-test`
  for the pure helpers; `swirl-decode-test` runs the real pipeline on the
  A/V fixture against real libobs + FFmpeg with the two output functions
  stubbed: every picture and audio frame with exact `ts × 1000`, mid-GOP
  join, overflow → keyframe request, garbage input, a reset clears; a held picture stays after a
  flush; the SWIRL-231 away-picture cases were removed with it in SWIRL-407).
  Live check 2026-11-21 (portable OBS 32.1.1, emulator H.264 720p and fake
  phone): D3D11VA and software both ~30 fps with 0 errors, switching the
  decoder reopens at the next keyframe, meters −20.5 dBFS on the 440 Hz
  fixture with monitoring off, offline clears the picture. Not yet run
  live: HEVC, 10-bit, the Auto fallback after a hardware failure.
- Windows plugin test (`scripts/obs-plugin/windows-plugin-test.sh`, §16):
  three sources (the account's key twice, one unknown key) in the portable
  test OBS against the plugin test stack. Passed 2026-11-21 (idle part):
  OBS logs offline, offline, unknown key; every steady 10 s interval at
  the ingest is 2 datagrams in and 4 out (a heartbeat every 5 s: `PROBE`
  in, reply + `FEED_STATE` out), 0 `DATA`, 0 retransmits; the client's
  totals (out 14 = 8 heartbeats + 6 subscribe parts, in 22) equal the
  ingest's.
- Built in Docker against the cloud image's OBS: Ubuntu 24.04 +
  the `obs-studio` package of `ppa:obsproject/obs-studio`, which carries
  the libobs headers (the PPA version floats, as in the cloud image).
  Until SWIRL-260 the builder installed `libobs-dev`, which the PPA does
  not have: that gave Ubuntu's own libobs 30.0.2 headers, so the module
  was built against 30.0.2 and run in 32.2. Installed like the PPA's
  plugins:
  `/usr/lib/x86_64-linux-gnu/obs-plugins/` and
  `/usr/share/obs/obs-plugins/streamwizard-live/`.
- Load test (`scripts/obs-plugin/load-test.sh`): one throwaway container
  without a network runs Xvfb + OBS (software GL) and checks over
  obs-websocket that the source kind is registered and an input of it can
  be created and removed, and that the OBS log shows no load failure.
  Passed 2026-11-21 against the PPA's OBS 32.2.0 (obs-websocket 5.7.4,
  Ubuntu 24.04.5): Mesa llvmpipe under Xvfb is enough for OBS to start;
  the module is 14 KB stripped.
- Windows dev build (SWIRL-100): MinGW-w64 cross build from WSL
  (`scripts/obs-plugin/windows-cross-build.sh`) against the libobs
  headers of the host OBS's version and an import lib generated from its
  `obs.dll`. Static MinGW runtime; imports only system DLLs + `obs.dll`.
  A Windows download for streamers is on hold (§14, SWIRL-243): if it
  comes, it ships this MinGW build in a zip, and the MSVC release build
  comes with CI.
- Windows load test (`scripts/obs-plugin/windows-load-test.sh`): a
  portable OBS 32.1.1 (official zip, sha256-checked) under
  `%USERPROFILE%\swl`, obs-websocket on 4466, the same websocket and log
  checks as on Linux. Passed 2026-11-21 (obs-websocket 5.7.3, Windows 11).
- Test OBS 33.0.3 since 2026-11-26 (SWIRL-211): the Windows scripts
  default to a portable OBS 33.0.3 (`OBS_VERSION`; FFmpeg n8.1.2,
  `avcodec-62`), next to the 32.1.1 one that all measurements before that
  day were made on (`OBS_VERSION=32.1.1` selects it). The cross build takes
  `obs.dll` and the FFmpeg DLLs from the portable test OBS, not from the
  installed OBS. Load test and idle plugin test pass on 33.0.3. A/V sync
  with the SRT sender (120 s, same code on both, 2026-11-26): 33.0.3 plugin
  -2.0 ms mean / 1.7 ms stdev, Media Source -32.2 / 0.08; 32.1.1 plugin
  -3.4 / 2.0, Media Source -33.2 / 0.08; 121 of 121 flashes and no freeze
  on both. On both the plugin's A/V slid about -30 ms per 10 min (start
  about 0, end -4 to -6 ms), which the 2026-11-24 runs did not show: not
  from the OBS version. Cause (SWIRL-213): the presentation clock slew
  of SWIRL-102 (merged 2026-11-25, after those runs), the accepted tick
  rounding sweep of "What it costs" above. The plugin logged `clock slew
  -42 ppm (-5.70 ms)` at the end of the 33.0.3 run (the WSL ingest clock
  against Windows QPC; chrony in WSL corrects 57 ppm), and the measured
  slide is -5.8 ms: the audio follows the slewed stamps sample by sample,
  the picture stays on its tick until it slips a whole one (33.3 ms, once
  per ~13 min at 42 ppm). So a 120 s run sees only the ramp of the
  sawtooth, and `analyze.py`'s drift limit (2 ms per 10 min) fails on it
  although nothing is wrong; the first 20 s run steeper (rate up to -67
  ppm while the controller closes the start error). Since SWIRL-213 the
  test takes the logged slew out of the plugin's drift
  (`scripts/obs-plugin/av-sync-slew.py`: "after clock slew", limit 3 ms
  per 10 min); on these recordings +0.9 (33.0.3) and +1.8 (32.1.1) ms per
  10 min are left, and the 32.1.1 run with the 3 s freeze still fails
  (+12.7). Phone stream and latency test on 33.0.3 not done yet.
- Source icon (SWIRL-211, SWIRL-260): built against libobs 32.2 or newer,
  the source shows the StreamWizard logo (`OBS_ICON_TYPE_CUSTOM`,
  `get_dark_icon` / `get_light_icon`, PNGs in the module's data dir). That
  covers the Linux build (the PPA's 32.2) and the Windows build (33.0.3);
  libobs 32.1 and earlier has no custom source icons, so a build against
  it keeps the media icon.
- Stats (SWIRL-236, part of SWIRL-30): the old
  `streamwizard-obs-stats-plugin` is merged in as `src/swirl-stats.c`,
  ported from C++ to C11 (no C++ in the build). Same wire format: vendor
  `streamwizard-stats`, `SourceStats` then `OutputStats` once per 1000 ms,
  the old `plugin.cpp`'s field names, JSON types and presence rules (its
  `WEBSOCKET.md` is wrong in places; the code is the contract). Same
  threading: a ticker thread that only queues one UI-thread job, skipping
  a tick while the last job has not run. libobs's source profiler
  (`source_profiler_*`, OBS 31+) is looked up at run time with
  `os_dlopen`/`os_dlsym`, not linked, so the plugin still loads on an OBS
  without it (then only `OutputStats`). New link dependency:
  obs-frontend-api (outputs, record path, studio mode, scene names). The
  filter cost code (a filter's render times minus its next enabled
  target's) is our own code with the old plugin's result. Settings
  (SWIRL-237): the old keys and defaults in
  `plugin_config/streamwizard-live/stats.json`, else read-only from the old
  `plugin_config/streamwizard-obs-stats/config.json`; `GetStatus` /
  `SetEnabled` as in the old plugin (registered while stats are off,
  `SetEnabled` saves). With the old plugin loaded too, the new one steps
  aside (one warning, no vendor), whatever the load order. Docs
  (SWIRL-238): the old plugin's `WEBSOCKET.md` and `SETTINGS.md` moved to
  `plugins/obs/STATS-WEBSOCKET.md` and `STATS-SETTINGS.md`, corrected
  against the code. Side-by-side check: `scripts/obs-plugin/stats-compare.sh`
  records the old and the new plugin's events in one headless OBS on one
  scene collection and action script and compares them field by field
  (2026-11-27, OBS 32.2, 60 s per run: PASS, no missing, extra or retyped
  field, same presence per phase, exact fields equal, measured fields
  within their rules, both 60 + 60 events at 1.000 s).

### 11.5 Interim fix in the current stack

Until the plugin exists: obs-instance-manager activates a Media Source (sets
or enables its URL) only when the ingest server reports via ws-server that
the stream is live, and deactivates it when the stream ends. Event-driven
without a plugin; removes the reconnect spam.

