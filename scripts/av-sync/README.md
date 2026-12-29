# A/V sync and recording tools (SWIRL-17, 21, 27)

Stdlib Python + ffmpeg/ffprobe; run the Python tools with `python3 -I`.
Details are in each script's header (`--help`).

- `make-sync-video.sh <out.mp4> [s]`: the sync test video: black 1080p30,
  a 2-frame white flash and a 30 ms 1 kHz beep on every whole second.
- `make-sync-video.sh --code <out.mp4> [s]` (SWIRL-101): the same, with
  each flash 2 frames (0) or 6 frames (1) long from a 127 s m-sequence, so
  two views of it can be aligned beyond 1 s; analyze.py works unchanged.
- `glass-to-glass.py REC.mkv [--obs-log obs.log]` (SWIRL-101): latency
  between the flashes in the plugin source region and a Display Capture
  region of one OBS recording, compared with the plugin's logged latency;
  see `scripts/obs-plugin/latency-test.md`. `--self-test` checks it.
- `analyze.py`: A/V offset of a recording of that video (flash vs beep per
  second): start/middle/end, mean, stdev, min/max, drift. Input: an MP4 or
  MKV, a phone recording folder, or `--raw` streams + `frames.csv`.
  `--crop W:H:X:Y` measures the flash only in that region (one half of a
  side-by-side recording), `--audio-track N` picks the N-th audio stream
  (0-based), `--json` / `--pairs-csv` write the results. With a filmed
  screen it measures the flash only where the picture flashes once per
  second (`--region auto`, the default; printed as "flash region"), so the
  room, a wall lit by the flash or another screen in view do not count, and
  sounds in the beep band that are not 30 ms long are left out. When the
  flashes are not a whole number of seconds apart, or many have no beep, it
  prints no offsets and reports an error (offsets are only known modulo one
  second: a failed pairing gives numbers that look precise and are wrong;
  on 2026-11-25 a TV in the camera's view read as −370 ms). `--self-test`
  checks it, including crop and track selection on a side-by-side MKV.
- `freezes.py`: finds video freezes, timeline gaps and audio silence in an
  OBS recording (MKV or MP4) with ffmpeg freezedetect/silencedetect and an
  ffprobe pts scan. `freezes.py REC.mkv [--crop ...] [--json out.json]
  [--max-freeze-s S]`, `--self-test` to check it.
- `make-sync-fixture.sh [--size 1920x1080|1280x720] [--duration S]`: the
  sync video as a fake-phone fixture (H.264 Annex B without B-frames,
  keyframe every 1 s, priming-aligned AAC-LC ADTS), cached in
  `~/.cache/swl-av-sync/`, checked with ffprobe. Prints `video=` and
  `audio=` paths. With the fake phone's timestamps every pair measures
  0.00 ms; the duration is a multiple of 8 s so `--loop n` is seamless.
- `local-fake-phone-auth.py`: credentials for the fake phone from the LOCAL
  Supabase only (no password: admin magiclink + verify with the local
  service-role key from `supabase status`): `SWL_ACCESS_TOKEN`,
  `SWL_STREAM_KEY` (read-only from the local DB, the key whose output key
  the plugin test stack uses) and `SWL_REST_API_URL`. Secrets go only to an
  explicit file descriptor:
  `eval "$(python3 -I scripts/av-sync/local-fake-phone-auth.py --export-fd 3 3>&1 >/dev/null)"`.
  Without `--export-fd` it only checks that sign-in works.

## Plugin vs SRT Media Source (SWIRL-27)

`scripts/obs-plugin/windows-av-sync-test.sh` records the plugin source
(left half, audio track 1) and an SRT Media Source (right half, track 2)
from the same feed in one MKV in the portable test OBS, then runs
`analyze.py` on each half with its track:

```
scripts/obs-plugin/windows-av-sync-test.sh                 # fake phone, fixture, ~2 min
scripts/obs-plugin/windows-av-sync-test.sh --phone         # real phone filming the sync video
scripts/obs-plugin/windows-av-sync-test.sh --analyze REC.mkv   # analysis only
```

It needs the local rest-api (8080) and Supabase running, and nothing else
on the portable OBS (one-shot dev session per run). Audio monitoring stays
off on every input. Results go to `~/.cache/swl-av-sync/runs/<time>/`.

`tone-check.py` (SWIRL-162): finds crackling, distortion and dropouts in a
recording of a steady 440 Hz tone (ingest recording, SRT output, one track
of an OBS recording). Usage is in the file header.

## SRT sender into the plugin (SWIRL-165)

`windows-av-sync-test.sh --srt-sender` streams the coded sync video from
ffmpeg over SRT (MPEG-TS, ffmpeg's muxer defaults) into an SRT input on
127.0.0.1 and records the plugin source (left, track 1) next to an
SRT Media Source (right, track 2) of the same feed. Besides `analyze.py` it
runs `freezes.py` and `glass-to-glass.py` (plugin half - Media Source half)
on the halves and prints one summary (`av-sync-srt-report.py`).

The plugin's drift in these runs is mostly its presentation clock slew
(SWIRL-102): the plugin follows the ingest clock (WSL against Windows, 40-60
ppm), the audio moves with it, the picture stays on OBS's tick until it slips
a whole one. A 120 s recording shows that as about -30 ms per 10 min.
`scripts/obs-plugin/av-sync-slew.py` takes the slew the plugin logged out of
the drift: the table shows "of it clock slew" and "after clock slew", and
`plugin-analyze.txt` ends with "PASS/FAIL with the clock slew" (limit 3 ms per
10 min after the slew; that verdict is the `pass` in `plugin.json` and
`summary.json`, analyze.py's own is kept as `pass_without_slew`). A real
drift, or audio that does not follow the clock, still fails (SWIRL-213).

```
SWL_SYNC_RECORD_S=60 scripts/obs-plugin/windows-av-sync-test.sh --srt-sender
SWL_SYNC_SRT_VIDEO_HOLE=40+10 scripts/obs-plugin/windows-av-sync-test.sh --srt-sender
SWL_SRT_INPUT_PUBLISH_IP=<PC LAN IP> scripts/obs-plugin/windows-av-sync-test.sh --srt-app
```

Where the SRT input runs depends on `SWL_SYNC_SRT_INGEST`:

- `wsl` (default for `--srt-sender`): an ingest process of the script in WSL,
  on ports 7150-7190. No Docker and no Supabase.
- `docker` (by setting it, and always for `--srt-app`, because a phone cannot
  reach a UDP port in WSL): the plugin test stack. Its SRT input is off unless
  `SWL_PLUGIN_TEST_SRT_INPUT=1`; the harness sets it.

In both modes senders are authorized at the local rest-api stand-in
(`scripts/obs-plugin/control-standin.py`); its node key and the stream key are
generated per run into `infra/docker/plugin-test/.secrets/` (0600) and never
printed. Options are listed in the script header.

## A/V sync under disturbances (SWIRL-188)

`run-scenarios.sh` is the acceptance test for A/V sync tickets. It runs
scenarios one after another through
`scripts/obs-plugin/windows-av-sync-test.sh --fake-phone --no-build`, cuts
every recording into its clean windows, measures each window per half, and
prints one table: scenario x path (plugin, srt) x check, pass or FAIL with
the numbers. Exit 0 only if every check passed.

```
scripts/av-sync/run-scenarios.sh --list                 # the scenarios
scripts/av-sync/run-scenarios.sh --dry-run              # the plan; starts nothing
scripts/av-sync/run-scenarios.sh steady                 # one scenario (~8 min)
scripts/av-sync/run-scenarios.sh                        # the whole set (~2 h 10 min)
scripts/av-sync/run-scenarios.sh --reanalyze ~/.cache/swl-av-sync/scenarios/<time>
```

Before a real run: the locks `obs`, `stack` and `user-a`
(`scripts/dev/lock.sh`), the local rest-api and Supabase running, a built
plugin in `BUILD_DIR/dist` (`--no-build`). The fake phone signs in as
`SWL_PLUGIN_TEST_USER` (default here `swirl46-a@local.test`). Every other
variable of `windows-av-sync-test.sh` passes through (`BUILD_DIR`,
`SWL_INGEST_ENV_FILE`, `SWL_SUPABASE_DIR`, ...). Results:
`~/.cache/swl-av-sync/scenarios/<time>/<scenario>/` (recording, `test.log`,
`events.log`, `obs.log`, `windows.json`, `windows/<half>-pairs.csv` in
recording time, `result.json`, `check.txt`) and `summary.txt`.

With `--rig` (or `--rig-id <id>`) the same scenarios run in a test rig:
`run-scenarios.sh` then calls `rig-av-sync-test.sh`, the fake phone version of
the Windows test with a headless OBS inside the rig. It needs no locks.

The pieces:

- `scenarios/<name>.scn`: one file per scenario: recording length, extra
  fake-phone arguments, a restart, events (`at <s> <link-shape command>`),
  clean windows (`window <name> <start> <len>`, checked), `observe` windows
  (shown only), the checks and threshold overrides (`set max_step_ms.srt
  22.3`). The format is in `scenario.py --help`. Scenarios: `steady`,
  `clock-plus-80` (20 min), `clock-plus-500` (10 min), `clock-minus-300`
  (8 min), `drop-audio-250` (5 min), `squeeze-400k`, `loss-jitter`,
  `outage-8s` (link), `outage-20s` (link, 2.5 min),
  `outage-fake` (the fake phone's `--outage`, stream
  time), `reconnect` (`SWL_SYNC_RESTART_AT_S`).
- `windows-av-sync-test.sh` hooks: `SWL_SYNC_FAKE_ARGS` (extra fake-phone
  arguments, also after a restart) and `SWL_SYNC_EVENTS` (an executable
  started when the recording starts with `<ingest container> <phone port in
  it, 7100> <run dir>`, SIGTERM and waited for at the end, output in
  `events.log`). Every run writes `recording.env` (`rec_start_epoch`,
  `stream_offset_s` = seconds from the fake phone's start to the recording
  start). Without these variables the script behaves as before.
- `scenario-events.sh`: the events hook: runs the scenario's `at` lines on
  time, each through `link-shape.sh`, one log line per event.
- `link-shape.sh [--container C] [--port P] [--dry-run] squeeze <kbit> <s> |
  loss <pct> <delay_ms> <jitter_ms> <s> | outage <s> | clear`: shapes UDP to
  the phone port inside the ingest container (a `nicolaka/netshoot` sidecar
  in its network namespace: ingress -> ifb0 -> tbf / netem), removes it at
  the end and on SIGTERM / SIGHUP / Ctrl-C (EXIT trap). After a SIGKILL:
  `link-shape.sh --container <c> clear`.
- `window-analyze.py REC --window NAME:START:LEN ... [--observe ...]`:
  `ffmpeg -ss/-t -c copy -copyts` per window (times stay recording time),
  `analyze.py` per half (`--half NAME:W:H:X:Y:TRACK`, default the two halves
  of the test), JSON per half and window: pairs / expected, readable pairs
  (within 45 ms of the window median), mean / median / stdev of those,
  min / max of all, the largest step between consecutive pairs (3-point
  median series; raw step and single-pair spikes too).
  `--self-test` builds a side-by-side recording with a frozen-white stretch
  and a 20 ms audio step and checks the per-window numbers.
- `scenario.py`: parser, plan, window placement (stream time for
  `outage-fake`), the checks and the table; `--self-test` runs every check on
  canned data (each passes once and fails once).
- `test-scenario-tools.sh [--quick]`: all of the above without OBS, Docker or
  network (stub docker, stub test script with synthetic recordings).

Checks (thresholds at the top of `scenario.py`, per scenario `set`), on the
clean windows, per path:

| check | pass when |
|---|---|
| `offset_stable` | every window's mean within 15 ms of the first window's mean |
| `step` | no step between consecutive pairs above 10 ms, on the 3-point median of the series (a level change counts in full; a single odd pair, e.g. a lost audio frame on a beep onset, does not; the raw step and the spike count are shown); clock scenarios allow the SRT path one AAC frame + 1 ms (22.3 ms): the ingest's TS output corrects a clock difference by adding or dropping whole AAC frames, by design With `set picture_slip_ms 33.33` (the clock scenarios) steps within 2.5 ms of one OBS frame interval are picture slips and are not counted: a source whose frame rate is off OBS's shows a picture one tick earlier or later once per frame interval of drift. |
| `range` | every offset inside ±40 ms |
| `readable` | readable pairs ≥ 98 % of the expected pairs in every window |
| `latency` | plugin only: the last "live, latency N ms" line of the recording within 30 ms of the first |
| `obs_events` | no "exceeded TS_SMOOTHING_THRESHOLD", "Restarting source audio" or "re-anchor" line for the path's source between recording start and stop, outside the disturbances (2 s before to `guard_s`, 30 s, after; 45 s in the outage scenarios) |

The whole-file analysis of `windows-av-sync-test.sh` still runs and can
fail in a disturbance scenario (its exit 1); the runner goes on to the
windows, which decide.
