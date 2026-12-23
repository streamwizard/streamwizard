### 4.7 Bitrate control

The server decides, because it sees what actually arrives. It sends a target
bitrate in `FEEDBACK`; the phone adjusts the encoder. The goal is to lower
bitrate **before** the stream freezes.

The phone's pacer has a rate hook, `Sender::set_pacing_rate(kbps)`, which
caps the `DATA` wire speed (§4.5 "Sender: pacing"). The controller does
not use it: the pacer stays automatic (drain what waits within 8 ms), so a
frame still leaves the phone well above the target rate and its burst
dispersion keeps showing capacity above the target (why: "Known limits →
Pacing" below). There is no JNI call for it.

**Algorithm (SWIRL-44 spike, decided; built in SWIRL-38).** Four candidates
were run in the deterministic simulation with a bottleneck link (rate
schedule, drop-tail queue, delay, jitter, loss; `crates/protocol/tests/harness`),
5 seeds each, 2 s budget, 200 ms encoder reaction: `cargo test --release -p
ingest --test bitrate_spike -- --ignored --nocapture --test-threads=1`.
Candidates A, B and C are test-only code in
`crates/ingest/tests/bitrate_spike/`; D runs there through the production
code (below), with the same results (nothing of it in the crates the
plugin links).

| Candidate | Steps 8→3→1→8 Mbit/s, 0.5 s queue: frozen | Same, 3 s queue: frozen | Random walk 2–7 Mbit/s: frozen | False cuts at 2 % random loss | Use of capacity |
|---|---|---|---|---|---|
| none (fixed 6 Mbit/s, today) | 51.7 s | 48.5 s | 49.5 s | 0 | sends 1.5× what fits |
| A: delay gradient + loss (GCC-style) | 3.2 s | 6.9 s | 2.9 s | 25 | 0.58–0.93 |
| B: loss only | 17.9 s | 30.0 s | 11.6 s | 0 | 0.80–0.97 |
| C: receive-rate model with probing (BBR-style) | 2.6 s | 0 | 0 | 17 | 0.86–0.93 |
| **D: queue delay + receive rate (chosen)** | 1.8 s | 0 | 0 | 0 | 0.89–0.90 |

D fits a capacity drop in about 0.5 s (0.46–0.48 s mean on the steps), returns
to 90 % of the ceiling 9–10 s after capacity returns, makes no cut on 2 % or
5 % random loss or on 150 ms delay spikes, and costs about 544 B/s of
`FEEDBACK`. No wire change: `capture_ts` per frame plus arrival times are
enough.

Signals:

- **Queue delay `q` (the main signal):** minimum over the last 100 ms of
  `arrival − capture_ts − base`, `base` being the 30 s minimum of the same.
  The minimum filters jitter and the burst a frame is sent as; it rose from
  about 1 ms to 56 ms within 300 ms of an 8→3 Mbit/s drop. With several
  links (SWIRL-202) the baseline and the queue are kept **per link**, so a
  link of another path delay is never read as a queue. The session's queue
  is the largest queue of the links that carried original video in the last
  200 ms (two queue windows), else the smallest of all. A duplicate (the
  same `seq` received on another link) counts once in the rates and the
  media bitrate. No constants changed. Loss, one link's stall and
  originals that arrive after their retransmit, with several links: "Two
  paths" below (SWIRL-36).
- **Receive rate** while a queue stands equals the link capacity within a
  few percent: the anchor for a cut.
- **Burst dispersion** (packet spacing inside one frame's burst): a lower
  bound on capacity, used only to grow faster. It reads low at low send
  rates.
- Not used to cut: the per-frame delay gradient (22–31 false cuts per run
  on loss and spikes), the probe RTT (4 samples/s, smoothed, lags 1–2 s),
  loss on its own (fills the whole queue first).

Rule (the spike's starting values, tuned in the simulation; the queue
rules and the keyframe floor tuned for cellular in SWIRL-159, see
"Cellular tuning" below):

| Part | Value |
|---|---|
| Congested | the area of `q`'s excursion above 60 ms reaches 5 ms × s (ms above 60 ms × seconds, since `q` was last at or below 60 ms: e.g. 50 ms above for 0.1 s); or, at once, `q` > 60 ms after a steady rise: at least 35 ms in each 100 ms half of the last 200 ms (350 ms/s; the queue a packet finds grows 1 − C/R s per s of arrival time, so this is sending about 1.5× the link rate or more); or loss > 15 % with `q` > 25 ms. SWIRL-38 was `q` > 60 ms at once |
| Cut | to `C × max(0.5, 0.85 − q / 2 s)`, `C` = min(receive rate over 200 ms, over 500 ms); while the rise rule holds, `q` here is projected 600 ms ahead at its rise over the 200 ms (`q` + 3 × the rise), since the stream keeps coming at the old rate until the cut takes effect. Only if that lowers the video target. `FEEDBACK` at once |
| Hold after a cut | 600 ms; cut again inside it only if `q` > max(2 × `q` at the cut, + 150 ms) |
| Grow (only when `q` < 25 ms) | 3 %/s within 10 % of the last cut's rate for 10 s; 40 %/s while below 0.7 × the dispersion estimate; 8 %/s otherwise |
| Floor / ceiling | 500 kbit/s video, and down to 200 kbit/s only by a cut made at 500 while the queue still stands (SWIRL-492, "Below the floor" in the stall and two paths file) / the ingest's ceiling (`SWL_BITRATE_MAX_KBPS`, 6000, or the session's `max_bitrate_kbps`); the streamer's maximum (SWIRL-118, default 6000) is applied on the phone (§3.4 "Maximum bitrate") |
| Start | 2500 kbit/s, then grow (90 % of 6 Mbit/s after about 5.4 s on a good link; no freeze when the link only carries 2 Mbit/s, where a 6 Mbit/s start freezes 1.6 s) |
| Keyframe | the backlog the keyframe's extra bytes explain is subtracted from `q`, so a 6× frame is not congestion; but never below the `q` the keyframe found (SWIRL-159: on an overloaded link the allowance otherwise hid a growing queue for up to 1.5 s) |
| Path stall (handover) | an arrival gap ≥ 80 ms: its step is subtracted from `q` for 400 ms |
| Video gap (SWIRL-345) | audio that arrives ≥ 100 ms after the session's newest original video counts in `q` at most as the session's `q` when that video arrived (the largest queue of the video links); before any video, and after an outage until the first video, audio is no `q` sample. Why: the phone's capture-order merger holds audio up to 200 ms waiting for video, so a camera flip's ~1 s video gap read as a 200 ms queue and cut to the floor (S21, 7 of 10 flips; replay of that trace: 0 cuts, `q` ≤ 44 ms). The cap keeps a queue that stood before the video stopped (the sender gates delta frames after a drop until a keyframe), so the area keeps growing through such a gap |
| Outage | no `DATA` for 300 ms: hold the target; for 500 ms after data returns only `q` > 300 ms cuts |
| Session switch (SWIRL-132) | controller state is per session; a new session sends no target for its first second, the phone keeps its bitrate until the first target (not simulated) |
| `FEEDBACK` | every 100 ms, plus at once on a cut ≥ 3 %: about 10/s × 52 B ≈ 4.4 kbit/s down. 50 ms gains nothing; 200 ms and more is too slow when the return path dies |
| Link limit cap (SWIRL-37) | with `KeepLimit` and the alive links' limits adding up to less than 100 %: the phone caps the encoder at that share of its maximum (floor still applies); targets stay clamped below it; lifted, the ingest's last target applies again (§4.6 "Per-link limit") |
| Phone fallback | no `FEEDBACK` and no `ACK` for 1 s while media is being sent (counted from the later of the last `FEEDBACK`/`ACK` and the start of the current run of sending; nothing sent for 1 s means nothing is owed): cut to 0.5×, then 0.7× every 2 s of continued silence, down to the floor. Any `FEEDBACK`/`ACK` ends the steps (the bitrate stays); the next non-zero target takes over at once, compared with what the encoder has, so the ingest's unchanged last value restores it (`crates/sender/src/bitrate.rs`). With the return path dead for 10 s during a drop to 3 Mbit/s: 0 freezes (14.5 s frozen without it) |
| Encoder undershoot (SWIRL-304) | CBR only: the phone sets the codec to the encoder target × a gain, `1 / e` with `e` = the encoder's output over what the codec was set to, over whole GOPs covering at least 3.5 s whose targets are within 10 % of each other (a grow ramp or a chain of cuts would read the encoder's lag as an undershoot). Gain 1.0 to 1.15; a raise is at least 3 % and is checked: the next window's output over target must rise by half of it, else gain 1.0 and no raise for 3 windows (no wind-up when the output does not follow the setting); 1.0 when `e` < 0.8 (a scene that does not need the bits) and on any decrease of the target (a gain must not blunt a cut). It works below the FEC share (SWIRL-281: the sender divides the wire target by repair bytes per video byte, a ratio that does not depend on the encoder's rate), so the two do not fight. Why: the S24 HEVC encoder in CBR gave 8–10 % below its target at higher rates (SWIRL-16); the ingest's cuts follow the receive rate, but at the ceiling nothing else makes up for it (`media/encoder/UndershootCorrection.kt`) |

**Measured on the S24 (2026-11-22, home Wi-Fi, HEVC hardware encoder, ingest
in Docker Desktop, 2 s budget).** One phone, one run each; not cellular.

| Test | Result |
|---|---|
| Start | 2500 → 6000 kbit/s in 3.1 s (the dispersion ramp runs on Wi-Fi); 0 lost, 0 late |
| Encoder | `setParameters` returns 1–3 ms after it is asked; output is within 20 % of a new, lower target after 37–65 ms (9 cuts). About 10 small changes per second while growing caused no lost or late frame |
| Phone path shaped to 3 Mbit/s for 20 s (`tc` tbf, 500 ms queue, on the container's ingress) | 0 lost, 0 late, 0 keyframe requests; target between about 1.8 and 2.8 Mbit/s, a cut every 2–4 s; about 2.3–2.5 Mbit/s received of the 3 available; 6000 kbit/s again 2.5 s after the lift |
| Return path dead for 10 s (all ingest → phone packets dropped) | fallback 6000 → 3000 after 1 s, → 2100 after 3 s. Then session recovery left the session: no media flowed until the return path was back, so on the real system the fallback only covered the first 3 s (the simulation has no recovery and showed 10 s without a freeze). Recovery took 3 s without an answer then; since SWIRL-496 it takes about 10 s (§6), not measured again here. The new session started from the encoder's 2100 kbit/s and was at 6000 after 2.3 s |

**First cellular run (2026-11-22, S24 indoors on 5G, Wi-Fi off, to a
test server through a VPN, direct path, ping 46–123 ms).** One location, a few
minutes; a first look, not a tuning run.

| Run | Result |
|---|---|
| Bitrate control on, 90 s | 0 lost, 0 late. But the target stayed between 500 and about 3200 kbit/s (mostly 0.6–1.7 Mbit/s received) with 2–5 cuts per 10 s, several of them straight to the 500 kbit/s floor |
| Control off, fixed 2500 kbit/s, 60 s | the link carried 2.4–2.6 Mbit/s without loss for all but one stall of a few seconds (394 frames lost, 3 keyframe requests) |

The same two runs without the VPN, same evening:

| Run | Result |
|---|---|
| Bitrate control on, 95 s | 0 lost, 0 late; 26 cuts; 1.0–2.5 Mbit/s received per 10 s, about 1.55 Mbit/s on average |
| Control off, fixed 2500 kbit/s, 90 s | 2.6 Mbit/s received, 0 lost, 1 NACK; probe RTT 72–146 ms against 56–81 ms in the controlled run, so a small queue stood |

The tunnel is not the cause: the picture is the same without it.

So on this link the SWIRL-38 controller was safe but far too cautious: it
held the stream at roughly half of what the link carried, and it cut on the
short delay steps and delivery gaps of a cellular uplink (the simulation's
jitter model had none of that). The fixed-rate run also shows why control
is needed at all: one real stall cost a freeze there. The bitrate trace
(below) now records the input (arrival, `capture_ts`, size per packet) for
offline replay; the cellular tuning that came out of it is below.

So the encoder's reaction time (the main risk from the spike) is well under
the 200 ms the simulation assumed. Still open: the phone confirmation of
the cellular tuning (below), dispersion with the pacer on a real cellular
uplink (SWIRL-135, see the limits below),
the cautious use of a shaped link (about 80 %), and what should happen
after about 10 s of a dead return path while the uplink still works (today: session
recovery, so the stream stops until the return path is back).

**Built (SWIRL-38).** `crates/ingest/src/bitrate.rs` (closed), sans-IO,
time in µs on the session clock: `Estimator` (the signals above, from
every authentic `DATA` packet), `Controller` (the rule table), `Emitter`
(the `FEEDBACK` timing) and `BitrateControl`, one per session, which the
session task drives (§5.3). The spike's D rows are unchanged with it; only
the "drain floor" ablation is gone (the option changed nothing beyond
noise and was not built).

- Settings (`config.rs`, `ingest serve` usage): `SWL_BITRATE_CONTROL`
  (default `1`; `0` sends no target and no periodic `FEEDBACK`, only
  keyframe requests with target 0, as before), `SWL_BITRATE_MAX_KBPS`
  (6000, 100–50000), `SWL_BITRATE_MIN_KBPS` (500, 100–ceiling;
  at 500 or lower the target may go below it, to 200, SWIRL-492),
  `SWL_BITRATE_START_KBPS` (2500, floor–ceiling), and
  `SWL_BITRATE_DISPERSION_RAMP` (default `1`): the switch for the
  dispersion growth hint, for when the phone paces its sends
  (SWIRL-135, see the limits below). Out of range: the ingest does not
  start.
- Per-session ceiling (hook for SWIRL-118): an optional
  `max_bitrate_kbps` in the session lookup answer. Absent or null: the
  env ceiling. A value that is not a whole number, or outside
  floor–50000: the env ceiling with a warning; the session is not
  refused. rest-api does not send it yet. The start rate is capped by
  the ceiling.
- Choices the spike left open: the first second of a session sends
  `FEEDBACK` with target 0; after it the controller starts from the start
  rate or the measured receive rate, whichever is higher, so a session that
  takes over a running stream does not drop it to 2500 kbit/s (the 500 ms
  receive rate reads low between keyframes, so it is not used alone). The
  controller runs at most every 10 ms, on each wake of the session task
  (datagrams, the 100 ms `FEEDBACK` timer). During an outage the held
  target keeps going out every 100 ms, as simulated. Every `FEEDBACK`
  carries the current target and the link's stats (`link_id`, smoothed
  RTT, loss over 1 s in 0.01 %, receive rate over 500 ms); a keyframe
  request goes out at once, with the current target, not on the 100 ms
  timer.
- Retransmits are told from originals by `tx_counter`: a packet behind the
  newest `seq` with a higher counter than it is a retransmit, one with a
  lower counter a reordered original (not counted as lost). On one path in
  order this is the spike's rule.
- Logs: `session started` has `bitrate_control`, `max_bitrate_kbps` and
  `max_bitrate_source` (`session` or `env_fallback`). Every `session stats`
  line has `target_kbps` (0: none yet), `queue_ms` (the corrected queue
  estimate), `recv_kbps`, `loss_permyriad`, `cuts`, `d_cuts`,
  `feedback_sent` and `d_feedback_sent`. `session ended` and the trace's
  `stats` line add the lowest target sent (`min_target_kbps`); the trace
  has them under `bitrate`, with the ceiling and its source. `FEEDBACK`
  datagrams are in the packet trace as before.
- Tests (`crates/ingest/tests/bitrate_control.rs`): in the simulation, an
  8 → 3 → 8 Mbit/s uplink (500 ms queue, 2 s budget, production settings)
  loses no video frame, the encoder fits 3 Mbit/s 0.77 s after the drop
  (0.60 s with the area rule alone, 0.53 s with the SWIRL-159 tuning as
  it is now) and is back at 90 % of the ceiling 7.2 s (6.9 s, 6.4 s)
  after the link returns; the fixed 6 Mbit/s stream freezes from the
  throttle on. With real sockets:
  the ingest, the fake phone's adaptive mode (video sized to the target
  after a 200 ms lag, `fake_phone::AdaptiveVideo`) and a UDP throttle
  proxy on loopback (`tests/common/throttle.rs`: rate, drop-tail queue,
  delay, loss). The acceptance run (ignored by default, about 70 s:
  `cargo test --release -p ingest --test bitrate_control -- --ignored
  --nocapture`) throttles a 20 Mbit/s link to 3 Mbit/s for 20 s (500 ms
  queue, 15 ms each way, 2 s budget, 30 fps with a keyframe every second)
  and lifts it again. Four runs: the phone had a target that fits
  3 Mbit/s 0.23 s after the throttle, no video frame was lost (about 110
  datagrams dropped at the queue, all repaired by retransmits), the
  longest gap between shown frames was 35 ms (one frame), and the target
  was back at 90 % of 6 Mbit/s 2.7–3.3 s after the lift (dispersion on
  loopback shows far more room than a radio link would). With the
  SWIRL-159 area rule alone (A5, below), paced sender or not: a fitting
  target 0.40–0.41 s after the throttle and, in most runs, one freeze of
  0.80–0.87 s (1.87 s once, which fails the 1 s limit) with 297–381
  queue drops and 406–525 retransmits; 2 of 3 passed on 2026-11-22. (An
  earlier note here said "0 frames lost, longest gap 35 ms" for two runs
  of that tuning; that does not reproduce: the outcome depends on where
  the throttle falls in the GOP, see "Cellular tuning" below, and pacing
  is not the cause.) With the rise rule (as it is now, twenty runs,
  2026-11-23, paced sender): all twenty pass, a fitting target
  0.275–0.314 s after the throttle, 0 video gaps, longest gap 35 ms,
  109–130 queue drops (all repaired) and 157–224 retransmits, back after
  2.76–2.91 s, lowest target 1263–1332 kbit/s.
- Tooling for cellular tuning (SWIRL-159), no behaviour change: every
  constant of the estimator and controller is a field of `Tuning`
  (`bitrate.rs`): the rule table's thresholds, queue window, stall gap
  and hold, the cut anchor's two windows (`anchor_short_us`,
  `anchor_long_us`), cut factor / drain / min cut, hold and re-cut rule,
  loss guard, ramps, near window, outage and resume values. `Default` is
  the table above and production always uses it (only the dispersion ramp
  is a setting); the replay tool and tests change the rest. With
  `Tuning::swirl38()` the spike table is the SWIRL-44 one; the default is
  the cellular tuning below.
  - **Bitrate trace** (`SWL_BITRATE_TRACE_DIR`, off by default;
    `bitrate_trace.rs`): one jsonl file per session
    (`<session_id>-<start>.jsonl`, as the packet trace) with the session's
    bitrate settings and tuning, every `DATA` packet handed to the control
    (arrival, `tx_counter`, `seq`, `capture_ts`, `frame_seq`, frame type,
    fragment, size), every session-task step at which the control changed
    or sent a target, each cut (corrected and raw queue, the two anchor
    rates, factor, from → to, applied or not), keyframe `FEEDBACK`s, and
    lost/late/NACK events for context; with several links each packet's
    link and duplicate flag (SWIRL-36, "Two paths" below). The layout is
    in the module docs.
    About 104 B per `DATA` packet, so about 12–13 MB for 3 minutes at
    6 Mbit/s; capped at 256 MiB per file. Written by a writer thread
    through a bounded queue (a full queue drops and counts, never waits);
    the last line has the drop count, and a replay is exact only with 0.
    No keys or addresses, only the session id.
  - **Fixed-target mode** (`SWL_BITRATE_FIXED_KBPS=<kbit/s>`, floor–
    ceiling, needs `SWL_BITRATE_CONTROL` on; unset: off): every `FEEDBACK`
    from the first on carries that target (clamped to the session's
    limits); the estimator and controller still run. `session stats`
    shows `ctl_target_kbps` (the controller's own target) and `cuts`; each
    cut it would have made is logged at info as `bitrate cut NOT applied
    (fixed-target mode)` and recorded with `applied: false`. For
    ground-truth runs: what does the link carry at a fixed rate, and where
    would the controller have cut on that input.
  - **Named tunings** (`SWL_BITRATE_TUNING=<preset>`, SWIRL-209; unset or
    `default`: production): test candidates against the saw-tooth on weak
    cellular (field test 2026-11-26), all off in the default tuning and
    read as off from traces without them: an anchor floor (a cut anchors
    on at least 0.7 × the 500 ms rate, except right after a stall), the
    cut depth (`min_cut` 0.7), a capacity memory (the 500 ms rate at a cut,
    30 s: fast growth only up to 0.8 of it, 5 %/s above, optionally never
    above 1.2 × the highest standing-queue rate of the last 10 s) and
    hysteresis (two cuts within 15 % hold growth at 0.85 × the lower for
    15 s). Presets `s209-anchor`, `-depth`, `-cap`, `-hyst`, `-ac`, `-all`,
    `-all-ceil`, and without the depth bound `-acap`, `-acap15` (15 s
    memory, 8 %/s) and `-acaph` (`bitrate::preset`); the session start log line and the
    trace's `start` line name the preset. The replay tool takes
    `--preset` and the single overrides; the spike's
    `swirl209_candidates` compares them in closed loop, with the swing of
    the applied target (max ÷ min per 10 s window). Candidates only: the
    default tuning is unchanged until the comparison and a field test decide.
    Simulation and replay results so far, and the phone-run sheet:
    research note `swirl-209-target-swing`.
  - **Replay** (`examples/bitrate-replay.rs` on `bitrate_replay.rs`, not
    in the server): runs traces through the production `BitrateControl`
    with the default tuning and with each `--set` of overrides, and prints
    the input (arrival-gap percentiles, gaps ≥ 40/80/150 ms, receive rate
    over 200/500 ms), a table per file (cuts, cuts per minute, target
    min/mean/max, time below `--below-kbps`, queue-estimate percentiles,
    whether the default row matches the recording exactly), the cuts of
    each row, a comparison over all files, and with `--csv-dir` a CSV per
    file and set every 100 ms (queue, receive rates, recorded and replayed
    target). **Open loop:** the phone followed the recorded targets, so a
    replayed target shows whether a cut would have fired on that input,
    not what the stream would then have done. A recording made with
    `SWL_BITRATE_CONTROL=0` has no decisions in it; its replay steps the
    control every 10 ms (not exact; use fixed-target mode for ground
    truth instead). `tests/bitrate_trace.rs`
    records a throttled fake-phone session through a real ingest and gets
    exactly its targets and cuts back from the replay.
  - Commands (local Docker setup, §16: the bitrate trace is on there, under
    the traces volume; `SWL_BITRATE_TRACE_DIR=` turns it off):

    ```sh
    # Record: every session writes /data/traces/bitrate/<session>-<start>.jsonl
    docker compose -f infra/docker/ingest/docker-compose.local.yml up --build
    # Ground truth at a fixed 2500 kbit/s (the container is recreated)
    SWL_BITRATE_FIXED_KBPS=2500 docker compose -f infra/docker/ingest/docker-compose.local.yml up
    # Copy the traces out of the container
    docker cp swl-ingest-local-ingest-1:/data/traces/bitrate ./bitrate-traces
    # Replay with other tuning (--help lists every override)
    cargo run --release -p ingest --example bitrate-replay -- bitrate-traces/*.jsonl \
      --set q120 --q-hi-ms 120 --set stall60 --stall-gap-ms 60 \
      --set anchor1s --anchor-window-ms 1000 --csv-dir bitrate-csv
    ```

