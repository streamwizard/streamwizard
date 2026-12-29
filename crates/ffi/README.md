# ffi

The OBS plugin's Rust core: a C ABI (for the OBS plugin, and iOS later;
versions, logging, the plugin client, the plugin session exchange and the
feed list) on top of `crates/feed-client`, `crates/plugin-auth` and
`crates/protocol`.

This crate is linked into the plugin, so it contains only what the plugin
needs (SWIRL-153): no `crates/sender`, no `jni`. The phone side (the JNI
bridge the Android app uses to send encoded frames through the Rust
sender) is `crates/phone-ffi`. Never add a phone-side dependency here;
the Windows cross build checks the plugin for it.

Licence: MIT (root `LICENSE`). The plugin that links it is GPL-2.0-or-later
(`plugins/obs/LICENSE`, `plugins/obs/NOTICE.md`).

## C API

`src/c_api.rs`, declared by hand in `include/swirl_core.h` (no cbindgen;
keep both in sync, `tests/c_header.rs` checks that every exported function
is declared):

- `uint8_t swirl_protocol_version(void)`
- `const char *swirl_core_version(void)`: the crate version, static storage
- `void swirl_set_log_callback(swirl_log_callback cb)`: routes the core's
  log lines to `cb(level, msg)` instead of logcat/stderr; NULL restores the
  default. Levels `SWIRL_LOG_*` equal OBS's `LOG_*`.

### Plugin client

The OBS plugin's end of a plugin connection (`crates/feed-client`,
architecture §11.4). Everything is declared and documented in
`swirl_core.h`:

```c
swirl_client_config cfg = {0};
cfg.host = "127.0.0.1";          /* resolved once, blocking DNS */
cfg.port = 7001;                 /* the ingest's SWL_PLUGIN_LISTEN */
cfg.session_id = id;             /* plugin session, not 0 */
memcpy(cfg.secret, secret, 32);  /* copied; wipe your copy */
cfg.latency_ms = 0;              /* 0 = 300 ms; else 100..2000 like the ingest */
cfg.on_feed_state = on_state;    /* (user, slot, SWIRL_FEED_*) */
cfg.on_frame = on_frame;         /* (user, slot, SWIRL_FRAME_*, capture_ts_us, data, len, timing) */
cfg.on_connection = on_conn;     /* (user, SWIRL_CONNECTED / SWIRL_CONN_LOST) */
cfg.user = ctx;
cfg.on_failure = on_failed;      /* (user): the client thread failed, SWIRL-130 */
swirl_client *c = swirl_client_start(&cfg);   /* NULL on error (see the log) */

swirl_subscription subs[] = {{0, key_a}, {1, key_b}};
int rc = swirl_client_set_subscriptions(c, subs, 2);  /* SWIRL_OK or SWIRL_ERR_* */

swirl_client_request_keyframe(c, 0);                  /* e.g. after a decoder error */

swirl_client_stats st;
swirl_client_get_stats(c, &st);
swirl_client_stop(c);            /* joins, frees; no callback after it */
```

- **Threads:** all callbacks run on the client thread (`swl-feed`), one
  at a time; they must not block for long, must not call
  `swirl_client_stop`, and must not throw C++ exceptions. The other
  functions are callable from any thread while the client is live.
- **Data:** `on_frame`'s `data` and `timing` are valid only during the
  call. Frames come in order per slot; a slot starts with its configs and
  a keyframe. `capture_ts_us` is the ingest's release clock (one clock for
  all slots); `timing` (`swirl_frame_timing`, never NULL, SWIRL-101) has
  the phone's original capture time from the slot's `CLOCK_MAP` and the
  time since capture, once the clocks are in sync.
- **Secret:** one-shot. Never start a second client with the same secret
  (the transmit counter would restart and reuse nonces); get a new session
  per plugin start. Enforced (SWIRL-130): the start functions return NULL
  for a session id or secret that an earlier client of this process used,
  stopped or failed (`src/used_credentials.rs` keeps the id and a SHA-256
  fingerprint, never the secret). `swirl_dev_connection_check(path)` tells
  without starting or logging: `SWIRL_OK`, `SWIRL_ERR_USED` or
  `SWIRL_ERR_INVALID`.
- **Failure:** `cfg.on_failure(user)` (the last field) is called once when
  the client thread fails (`run == SWIRL_FAILED`: transmit counter
  exhausted or an internal error), after every other callback. The client
  still needs `swirl_client_stop` (quick then); a new one needs new
  credentials. The stats keep their last `connection`; `run` decides.
- **Latency budget (SWIRL-133):** the connection's credentials own it. A
  dev connection file's `"latency_ms": <100..2000>` (the value the
  harness gave the ingest too) is used by `swirl_client_start_from_file`;
  `cfg.latency_ms` applies only without one and must be 0 or the same
  value otherwise (else NULL). The start log line names the budget.
- **Fault injection (tests only):** the cargo feature `fault-injection`
  makes a dev file's `"fault_fail_after_ms": "<n>"` fail the client n ms
  after start. Off in every normal build; `tests/c/run.sh` and the unit
  tests turn it on.
- **Errors:** `swirl_client_set_subscriptions` returns `SWIRL_ERR_ARGUMENT`
  (NULL pointer or key, more than 64 entries), `SWIRL_ERR_INVALID` (a slot
  twice, a key that is not 1..128 printable ASCII without spaces) or
  `SWIRL_ERR_STOPPED`.
- `swirl_client_start_from_file(path, base)`: the same, with `ingest`,
  `session_id` and `secret` from a dev connection file
  (`{"ingest": "HOST:PORT", "session_id": "<16 hex>", "secret": "<base64url>"}`,
  written by `scripts/obs-plugin/plugin-test-stack.sh session`; local
  development only). The OBS shim uses this only when its dev connection file
  exists, else `swirl_client_start_from_session`.
- `tests/c/client_test.c` (run by `tests/c/run.sh`) starts a client
  against a closed local port, checks the validation and stats, and stops
  it; then makes a client from a dev file fail and checks `on_failure`
  and that its credentials are refused afterwards; then (SWIRL-172) that
  a client nobody answers reports `SWIRL_CONN_LOST` once, about 5 s after
  its start, and keeps probing.

### Plugin session and feed list

For the cloud plugin, the core gets the credentials itself
(`crates/plugin-auth`): it trades the plugin token for a plugin session at
the rest-api and starts the client from it. The session secret and the token
never cross into C. The rules (worker thread, retry times, states) are in
`swirl_core.h`.

- `swirl_auth_start`: reads the settings and starts the worker thread.
- `swirl_auth_get_status`: lock-free, safe to call every frame.
- `swirl_auth_request`: asks for a new session, returns at once.
- `swirl_client_start_from_session(base)`: starts a client from the ready
  session, with the callbacks of `base`.
- `swirl_auth_stop`: at module unload, ends the session and the worker.
- `swirl_feeds_request`, `swirl_feeds_get_status`, `swirl_feeds_list`: the
  account's feeds, for the feed picker of the source.

The staticlib is `libffi.a`, the same name as the system libffi: link it by
full path, never `-lffi` (see `plugins/obs/README.md`). On Linux it
also needs `-lgcc_s -lutil -lrt -lpthread -lm -ldl -lc`
(`cargo rustc -p ffi --crate-type staticlib -- --print native-static-libs`).
`tests/c/run.sh` links and runs the C programs against the host build.


Crate types: `staticlib` (the plugin, iOS later) and `rlib` (tests and
`crates/ingest`'s end-to-end test); no `cdylib` since the Android library
moved to `crates/phone-ffi` (SWIRL-153). The only cargo feature is the
test-only `fault-injection`.
