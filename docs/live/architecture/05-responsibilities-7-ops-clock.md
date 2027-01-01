#### 5.3 continued: logs, image, clocks, stream start

- **Logs:** rejections at debug level, at most a few lines per second, and
  an info summary of rejection counts every 10 s.
- **Crash reports** (SWIRL-518): with `SENTRY_DSN` and `NODE_ENV` set, every
  panic and every error-level log line goes to Sentry, without keys, tokens
  and IP addresses (`crates/crash-reports`; at most 20 a day of one error and
  200 in all). A start that fails is only logged: the container starts again
  at once, and every try would be one more report. A crash inside libsrt is
  not a panic and is not reported.
- **Container image** (SWIRL-18): `infra/docker/ingest/Dockerfile`, multi-stage
  (Debian trixie, `libsrt-openssl-dev` to build, `libsrt1.5-openssl` at
  runtime, non-root; `ingest serve` ends every session and flushes on
  SIGTERM, the `docker stop` default, as on Ctrl-C),
  `ingest serve`; it exposes UDP 7000, 9000 and 7001. The image sets
  `SWL_LISTEN=0.0.0.0:7000`, `SWL_OUTPUT_DIR` and `RUST_LOG`;
  `SWL_SRT_OUTPUT` and `SWL_PLUGIN_LISTEN` keep their loopback defaults, so a deployment sets them to
  `0.0.0.0:<port>` and publishes those ports on a private host address
  (§5.2). Local use in §16. CI pushes it to
  `ghcr.io/streamwizard/swl-ingest`. A node runs it with its own compose
  file, `infra/docker/ingest/node/docker-compose.yml`, and updates and
  rolls back with `swl-ingest.sh` next to it.
  `--build-arg CARGO_JOBS=<n>` caps cargo's jobs: the local commands
  and compose files pass 4 (`CARGO_BUILD_JOBS` overrides), CI leaves it
  empty (all cores).
- **Start-up line, health and alerts** (SWIRL-151, `health.rs`). At start
  `ingest serve` logs one `starting` line: version, protocol and every
  effective setting (the configs' `Debug`; the node API key is redacted,
  URLs cannot carry credentials).
  `GET /health` on `SWL_HEALTH_LISTEN` (default `127.0.0.1:8091`, plain
  HTTP, private only) answers JSON with every counter: 200 while the
  dispatcher ran its 100 ms heartbeat within 5 s, 503 (`hung`) otherwise;
  a frozen process does not answer. Reads are atomics only; 16
  connections at once, a further one waits up to 1 s for a slot, 500 ms
  of I/O each, so idle connections cannot starve the probes. `ingest
  health` probes it (Docker's healthcheck in the node compose,
  `infra/docker/ingest/node/docker-compose.yml`). Alerts: ingest-control used to probe
  `/health` every 10 s and write a `host_system` point while it answered
  ok; SWIRL-421 removed it. Now (SWIRL-424) the ingest sends a
  `node_health` frame on its ws-server socket every 10 s, only while the
  same check holds (heartbeat within 5 s, read at each send), and
  ws-server writes the `host_system` point (tag `node_id`). A stopped or
  hung ingest sends none, so the alerter's `ingest.node_silent` (45 s)
  fires. The point carries
  `clock_drift_ppm_max` and `clock_error_ms_max` (worst phone playout
  clock over the current and the previous 10 s window, not reset by a
  read) and the increases of `sessions_refused_full` (session ids
  refused because the session table or the key ring was full, once per
  id; not a slow rest-api, a full negative cache or the SRT input) and
  `lookup_failures` (`lookup_errors`: rest-api lookups and re-checks of
  phone sessions and plugin connections without a usable answer; not
  rest-api's own 404s, expired sessions or 429s). The fields are named
  `ingest_clock_drift_ppm_max`, `ingest_clock_error_ms_max`,
  `ingest_sessions_refused_full` and `ingest_lookup_failures` (ws-server
  turns the frame's totals into increases). Each has an alert rule, with
  numbers an admin can change:
  - `ingest.clock_drift`: above 200 ppm for 2 minutes, critical above 450.
    The fit starts with four 1 s minima (§4.5), so the first estimates of a
    stream can be hundreds of ppm off for up to a minute.
  - `ingest.clock_error`: above 100 ms for 2 minutes, critical above 500 ms,
    and only while the drift is above 450 ppm. Without such a drift the error
    is the extra latency of a queued start or of a path that got faster, which
    is slewed out by itself (§4.5: 1 s in about 33 min).
  - `ingest.sessions_refused_full`: more than 20 in 5 min.
  - `ingest.lookup_failures`: more than 3 in 5 min, critical above 30. The
    count is of the whole node: one phone whose re-checks (every 60 s) all fail
    is a warning, and with 200 phones a gap of 10 s is critical.

  While no phone is connected there is no clock, so an open clock alert closes.
  A node that sent no frame for 45 s has no numbers: its open alerts stay open
  and no new one starts. These four rules leave a node in maintenance alone.
  `ingest.node_silent` only looks at the age of the point.
  ws-server also writes the `ingest_stream` points of a Rust node, one per
  `ingest_stats` frame (§5.4). The rule `ingest.stream_stall` looks for
  them: it fires for a session over 2 minutes old without one with `kbps`
  above 0 in the last 2 minutes, unless its node is silent, which is an
  alert of its own. CPU,
  memory, bandwidth and disk aren't sent for Rust nodes: those rules stay
  quiet. `probe.node_unreachable` asks port 8090 only on nodes that send no
  `node_health`. ws-server is the only path for these points: with
  ws-server down, every Rust node looks silent. `ingest.node_silent` and
  `ingest.stream_stall` run in production and on staging, not with
  `ALERT_ENV=dev`. A clock at or beyond 1000 ppm is out of
  the clock sync's range and not fitted (SWIRL-334, §4.8): its session logs
  `clock_drift_ppm=out_of_range` and counts in `clock_drift_ppm_max` with
  1000 ppm (after ~20 s; 2 % fast on loopback: 19 s). 1000 ppm itself reads
  ~980 from the playout clock.
- **libsrt version** (SWIRL-203): the image build fails when the libsrt
  package is older than `LIBSRT_MIN_VERSION` in the Dockerfile
  (`1.5.4-1+deb13u1`, Debian's fix of CVE-2026-55869, a buffer overflow in
  every SRT listener before authentication). The check runs in the `RUN`
  that installs libsrt, in both stages, so a stale cached layer cannot ship
  an old library. It is a minimum, not an exact pin; raise it with every
  later libsrt advisory. At start `ingest serve` logs libsrt's version and
  refuses one that is not 1.5.x (`srt::check_version`; the bindings' struct
  layouts are for 1.5). That version does not show a distribution's fixes
  (Debian's fixed package still reports 1.5.4), so only the build check
  proves the fix. A dev host links its own system libsrt, so keep
  SRT listeners of a host-run ingest on loopback.
- **Server clock requirement** (SWIRL-21). The playout clock follows a
  rate difference between phone and server of at most 500 ppm (§4.5);
  real crystals stay under 100 ppm, but a badly calibrated VM clock does
  not (the WSL2 test PC ran 5600 ppm slow). On every host that runs the
  ingest, VMs and containers included (containers use the host or VM
  kernel clock):
  - Use a stable clocksource
    (`/sys/devices/system/clocksource/clocksource0/current_clocksource`):
    on Hyper-V/WSL2 `hyperv_clocksource_tsc_page`, on KVM `kvm-clock`, on
    bare metal or AWS Nitro `tsc` is normally fine.
  - Run chrony (not only systemd-timesyncd: that one corrects at most
    500 ppm and falls back to stepping the clock). On a VM, give chrony
    the hypervisor's PTP clock if there is one (`refclock PHC /dev/ptp0`,
    Hyper-V `/dev/ptp_hyperv`, KVM `ptp_kvm`), otherwise NTP. `chronyc
    tracking` should show a frequency correction of tens of ppm, not
    thousands.
  - Check after deploying: the `session stats` line's `clock_drift_ppm`
    stays within about ±100 and `clock_error_ms` near 0, and the warning
    "clock drift exceeds playout slew limit" never appears. Both stay
    flat through a congested uplink since SWIRL-189 (§4.5); `queue_ms`
    shows the congestion, `clock_queue_ms` the queue the playout clock
    leaves alone and `clock_held_s` how long it held in total
    (SWIRL-195).
- **Phone clock and latency** (SWIRL-101, `live.rs`, §4.8). The session's
  `Receiver` estimates the phone's clock from the probe replies. Per
  released frame the true capture → release latency is the scheduled
  release minus the capture time converted to the session clock
  (`Live::frame_timing`); it equals the budget + the fastest one-way delay
  ± the sync error. New `session stats` fields: `capture_latency_ms`
  (median of the interval, `-` when not synced; not the line's
  `latency_ms`, which is the session's budget, SWIRL-133),
  `capture_latency_max_ms`,
  `clock_sync=yes|no`, `clock_sync_uncertainty_ms`,
  `clock_sync_drift_ppm`, `clock_sync_resets`. Info line `phone clock
  synced`, warning `phone clock stepped; clock sync restarted`, and a
  `clock_sync` object in the trace's final stats. The offset itself is not
  logged. Integration test (fake phone with its clock skewed by 2^60 µs,
  loopback, 800 ms budget): 800.5–800.8 ms. Through a standing queue
  (SWIRL-189 real-socket test): before SWIRL-195 a 1 s uplink queue read
  1700 ms instead of 2016 ms after ~10 s and `clock_sync_drift_ppm` went
  to −400 (the probe replies queue too, and once the queue had lasted the
  10 s minimum-RTT window half of it was taken for clock offset). Since
  SWIRL-195 the clock sync holds its line through it (§4.8 "Standing
  queues"): 2015.9 ms before, 2015.9–2016.1 ms during, 2016.1 ms after,
  drift +5 ppm throughout, so the plugin's latency display (`CLOCK_MAP`)
  stays right through congestion too. While held,
  `clock_sync_uncertainty_ms` grows by 0.25 ms per s (18.6 → 23.9 ms in
  that test). The playout clock does not depend on it.
- **Stream start.** `LINK_HELLO` carries the phone's `first_seq`, and the
  session task passes it to the receiver, so `DATA` lost before the first
  packet that arrives is NACKed and recovered like any other loss (§4.5,
  SWIRL-95). The phone sends `DATA` only after an answer to `LINK_HELLO`,
  so the receiver knows `first_seq` before the first `DATA`. Only if
  `first_seq` is unknown (no `LINK_HELLO` reached the session) are packets
  lost before the first one that arrives gone for good; resending the
  config frames before every keyframe (§4.4) then limits the damage to the
  first GOP.

