# scripts/obs

`obs.ts`: obs-websocket v5 client for the SWIRL-21 end-to-end test, run with
`bun scripts/obs/obs.ts <cmd>`. No dependencies (Bun's built-in WebSocket).

- Host: `OBS_HOST` (default: the WSL default gateway), port `OBS_PORT` (4455).
  OBS must run with obs-websocket authentication off.
- Commands: `call`, `inputs`, `monitoring-off`, `set-srt`, `record
  start|stop|status`, `stats-log <out.csv> [interval_s]`, `meters <input>
  [seconds]`. Usage is in the file header.
- `set-srt` reads the SRT URL (it contains the stream key) from
  `OBS_SRT_URL` only and prints just the first 4 characters of the streamid.
  Never pass it in argv.
- `monitoring-off` can only set `OBS_MONITORING_TYPE_NONE`.
- Errors exit non-zero with a message.

`video-gap-delay.sh` (SWIRL-161): OBS's delay on the SRT output before and
after a video outage, without the phone. It starts its own ingest in WSL
(UDP 7200 / 9200), streams the fixture with the fake phone (`--video-gap`,
`--mute` markers), points the test OBS's media source `swl-161-gap` at it and
reads the delay from the volume meter. Usage is in the file header.

`srt-clock-drift.sh` (SWIRL-145): whether a phone clock that runs fast or
slow makes the SRT Media Source fall behind, and what it does to A/V. It
starts its own ingest in WSL (UDP 7210 / 9210, `SWL_SRT_TIMESTAMPS=release`
or `capture`), streams the sync fixture with the fake phone at
`--clock-ppm` (default +100), plays it in the test OBS (scene `swl-145`)
and records 3-min segments at the given times. For each flash it measures
the delay (OBS time minus send time) and A/V (`analyze.py`), and prints
the delay change between the segments. Use a test user of your own
(`SWL_PLUGIN_TEST_USER=swirl46-a@local.test`, `user-a` lock). Usage is in
the file header.
