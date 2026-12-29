# Glass-to-glass latency of the plugin source (SWIRL-101)

`windows-latency-test.sh` measures how long a flash on a monitor takes to
show up in the StreamWizard plugin source in OBS (SWIRL-21 method), and
compares that with the latency the plugin itself logs. Everything runs
locally: the portable test OBS under `%USERPROFILE%\swl`, the plugin test
stack (`plugin-test-stack.sh`), the local rest-api and Supabase.

Files:

- `scripts/obs-plugin/windows-latency-test.sh`: the run (header: all
  options and env vars).
- `scripts/obs-plugin/windows/latency_test.ps1`: the obs-websocket part
  (scene, Display Capture, monitor list, recording).
- `scripts/av-sync/glass-to-glass.py`: the analysis and the comparison
  (`--help`, `--self-test`).
- `scripts/av-sync/make-sync-video.sh --code`: the sync video with a
  flash-length code (2 frames = 0, 6 frames = 1, 127 s m-sequence), so the
  analysis can tell whole seconds apart.

## How it measures

The S24 films the coded sync video playing full screen on one monitor. The
OBS scene has the plugin source (the phone feed) on the left half and a
Display Capture of that same monitor on the right half. In the recording a
flash appears first on the right and one glass-to-glass latency later on
the left:

    latency = flash onset in the left half - flash onset in the right half

The fraction of a second comes from all flash pairs; the whole seconds from
the flash code (the lag at which both halves show the same code: 100 %
agreement, ~50 % at any other lag). Without the code the analysis falls
back to the start of playback (start the video after the recording) or
`--lag-hint-ms`, which is flagged as not independent.

Output: per-flash latency (CSV), count, mean, median, stdev, min, max,
drift, unpaired flashes (display / phone / edge of the recording) and
rejected ones (code mismatch, > 100 ms from the median). Then the plugin's
number from the OBS log for the same span, the difference (measured -
reported) and PASS/FAIL against ±33 ms (one frame at 30 fps) on the medians.

## Plugin log format the comparison needs

The plugin logs one line per source every 10 s while frames arrive. The
comparison reads a field `latency <float> ms` from that line, after
`live, `:

    23:00:10.123: [streamwizard-live] source '<name>': live, ..., latency 2412.3 ms, ...

The plugin (SWIRL-101 stage 3) logs it right after `live, `:

    00:18:18.148: [streamwizard-live] source 'swl-latency-plugin': live, latency 2375.4 ms (min 2375.1 max 2375.7), 300 video / 469 audio frames, ...

i.e. the mean over the 10 s interval of (the OBS render tick a picture is
shown on - its phone capture time), min and max in parentheses, and
`latency -` (no match) when no picture had a capture age.

The regex is `PLUGIN_LATENCY_PATTERN` in `glass-to-glass.py`
(`(?<![\w-])latency[ =:]*(?P<ms>-?\d+(?:\.\d+)?) ?ms\b`, first match in
the line; `latency=2412.3ms` also matches; `link srtt` does not). Lines
count when their 10 s interval overlaps the measured span (the first to the
last flash pair, on the recording's timeline from `==== Recording Start`,
never past `==== Recording Stop`) by at least 5 s. Without
the field the result says `plugin latency not in log` and still reports the
measurement. The value should be the mean over the 10 s interval of
(OBS presentation time - original capture time) per picture, in ms; if the
plugin logs something else (e.g. the latest value), the comparison still
works, but say so in the line.

## S24 run

Needs: the local rest-api on 8080 and Supabase (as for the A/V sync test),
Docker Desktop, the phone on home Wi-Fi, nothing else using the portable
OBS or the plugin test stack.

1. Once: see which monitors the Display Capture offers.

       scripts/obs-plugin/windows-latency-test.sh --list-monitors

   The default is the first monitor whose name contains `LG HDR 4K` (the
   left monitor, 2560x1440 @ -2560,0 on the test PC). Another one:
   `SWL_G2G_MONITOR='LG Ultra HD'` or `SWL_G2G_MONITOR='#1'`.

2. The phone's ingest port. The stack's phone port is UDP 7100 on the
   Windows host. Either add a firewall rule for it, or reuse the regular
   ingest's port 7000 and its rule while the regular ingest is stopped
   (as in the SWIRL-27 S24 run):

       docker compose -f infra/docker/ingest/docker-compose.local.yml stop
       export SWL_PLUGIN_TEST_PHONE_PORT=7000

   Start it again afterwards (`... up -d`).

3. Start the run:

       SWL_SYNC_GO_FILE=/tmp/g2g-go scripts/obs-plugin/windows-latency-test.sh --phone

   It makes `%USERPROFILE%\swl\media\sync-coded-900s.mp4` the first time
   (a few minutes), builds and installs the plugin, starts the stack and
   the portable OBS, and prints `>>> play ... full screen`.

4. When it says so:
   - play `sync-coded-900s.mp4` full screen on the captured monitor (any
     player; no controls or other windows on top; move the mouse off that
     monitor). Its beeps come from the PC speakers, not from OBS; mute the
     player if you like, the test needs no audio.
   - keep the portable OBS window on another monitor.
   - start the S24 stream and aim it so the monitor fills most of the
     frame.
   - once the plugin source shows the phone feed (the script logs `ok:
     plugin source shows video`), hold the phone steady and
     `touch /tmp/g2g-go`. The script records 180 s
     (`SWL_G2G_RECORD_S`), stops OBS and prints the result.

5. Results go to `~/.cache/swl-g2g/runs/<time>/`: the recording, `obs.log`
   (keys redacted), `ingest.log`, `g2g.txt`, `g2g.json`, `g2g-pairs.csv`.
   Again on an existing run:

       scripts/obs-plugin/windows-latency-test.sh --analyze ~/.cache/swl-g2g/runs/<time>/swl-latency-*.mkv

Exit status: 0 when the measurement worked and the comparison passed or
the plugin's number is missing; 3 when it FAILs; 1 when the measurement
did not work.

## Without a phone

    scripts/obs-plugin/windows-latency-test.sh            # --fake-phone, 60 s

The fake phone streams the sync fixture, so there is no glass path: the
result says `mode: fake-phone`, shows the plugin region's flashes (count
and cadence: a missing flash shows as a gap) and the plugin's logged
latency. The Display Capture is still in the scene, to check the monitor
selection (`--no-display` leaves it out).

Fake-phone runs (2026-11-22, portable OBS 32.1.1, 1080p fixture, 30 fps,
plugin test stack: phone budget `SWL_LATENCY_MS` 2000, plugin budget
`SWL_PLUGIN_LATENCY_MS` 300): the plugin logs 2374.7 .. 2379.1 ms
(median of the 10 s lines 2377.6 and 2376.4 ms in two runs), i.e.
2000 + 300 + the 80 ms presentation margin + the audio tick phase
(-6.5 / -7.1 ms) + 1.8 / 2.5 ms in the first interval (the first frame's
age when it anchored the presentation clock beyond the budgets: callback
wake-up and transport), then the drift below. Within a run the value rises 0.5 ms per 10 s:
the WSL2 clock (fake phone, ingest) runs 49 ppm faster than the Windows
QPC (OBS, core; measured +2.94 ms in 60 s) and the presentation clock was
(then) one fixed offset, so pictures were really shown that much later over
time.

## Error sources

The plugin number is capture timestamp (phone sensor) -> OBS presentation.
The glass-to-glass number also includes, so a constant gap is expected:

- `+` the monitor's output lag: Display Capture takes the desktop frame when
  it is composed, before the panel shows it.
- `+` the camera's exposure and readout relative to its sensor timestamp
  (Android: start of exposure; rolling shutter adds up to ~1 frame from top
  to bottom).
- `-` the Display Capture's wait for the next OBS tick: half a recorded
  frame on average (16.7 ms at 30 fps, 8.3 ms at 60 fps), which shortens
  the measurement and adds a uniform spread of one frame (stdev 9.6 ms at
  30 fps).
- `±` one recorded frame per onset. The mean over many flashes is finer:
  the phone's frame phase walks against the 1 s flash period, and a partly
  lit frame gives a sub-frame onset (the flash start inside the exposure,
  assuming exposure = frame interval: `SWL_G2G_PHONE_FPS`, default 30).

Not built: a measurement of the monitor + camera constant. Cheap ways: film
the monitor and the S24's own camera preview together with a second phone
in slow motion, or measure the monitor with a lag tester / photodiode.

## 30 or 60 fps

`--fps 60` records at 60 fps. The plugin reads OBS's frame rate and puts
each 30 fps picture on the nearest 60 fps tick. On the test PC (fake phone,
2026-11-21): 0 skipped frames, 0 late pictures, flashes regular on
average, but each picture's onset jittered by ±1 tick (stdev 7.9 ms,
flash lengths 50–84 ms instead of 67 ms) because the plugin's tick phase was
+8.2 ms, right at half a 60 fps tick; at 30 fps the same feed showed 0 ms
jitter. 60 fps halves the display side's quantisation, costs more capture
and encode load, and makes the plugin's tick rounding visible. Default: 30.

## Validation

`python3 -I scripts/av-sync/glass-to-glass.py --self-test` (about 2 min)
builds synthetic 1920x1080 recordings with ffmpeg and checks:

- coded video, phone side 2.467 s late (74 frames), 30 fps and 60 fps:
  2467.0 ms, stdev 0.0, whole seconds by the flash code;
- a free-running camera (exposure = 1/30 s, 0.1 % clock difference to the
  display) at 30 and 60 fps: phone onsets within +0.3 / +0.4 ms of the
  truth, stdev ≤ 1.0 ms (whole frames only: 9.6 ms); the mean latency
  within 0.2 ms of the true mean (which includes the display tick wait);
- uncoded video: start of playback (1800.0 ms), no start (unresolved), a
  lag hint (2467.0 ms, flagged);
- the log parser: lines inside the recording only, past midnight,
  `latency=x ms`, no field, two sources.
