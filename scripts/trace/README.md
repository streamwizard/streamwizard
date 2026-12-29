# scripts/trace

`summarize.py`: summarizes an ingest packet trace (JSONL, format in
`crates/ingest/src/trace.rs`). Stdlib only, run with `python3 -I`.

```
python3 -I scripts/trace/summarize.py TRACE.jsonl [--json out.json] [--timeline out.csv]
python3 -I scripts/trace/summarize.py --self-test
```

Reports duration, datagrams per type and direction, verdicts, DATA size
histogram, retransmits/duplicates, sequence gaps, inter-arrival jitter,
the most DATA packets in any 1 ms (bursts; the phone paces at most 8 per ms,
SWIRL-135), throughput per 10 s, per-link address changes and the final
`stats` line. The trace stamps a packet when the ingest's session task
handles it, not when it arrived, so a paced phone can show a few more than 8
in 1 ms there; the burst test allows 4 more (`crates/ingest/tests/pacing.rs`).
`--timeline` writes per-second rows (packets, bytes, retransmits). Definitions
and limits are in the script's docstring.

Copy a trace out of the Docker volume with
`docker cp <container>:/data/traces .` (architecture section 16).

`join-frames.py` (SWIRL-194): joins the phone's frame trace (the sender's,
`crates/sender/src/frame_trace.rs`: the fake phone's `--trace-dir`, or the
app's debug switch on the Stream test screen), the ingest's packet trace
and optionally the OBS plugin's frame trace, and names the stage, frame and
time of every audio shift larger than 5 ms.

With two or more links (SWIRL-201) the phone trace's `sent` lines carry
`"links":[[link_id, datagrams], ...]`: the datagrams of the frame's first
sends per link (copies of a duplicated frame on further links included).
A fragment counts in `filtered`/`failed` only when every copy of it was
dropped. `join-frames.py` ignores `links`; with one link the line is as
before.

```
python3 -I scripts/trace/join-frames.py --phone frames-<session>-<ms>.jsonl --ingest traces/ \
    [--plugin plugin-trace/ ...] [--plugin-slot N] [--threshold-ms 5] [--near-ms 500] [--json out.json]
python3 -I scripts/trace/join-frames.py --self-test
```

The plugin trace (SWIRL-194 part B, `plugins/obs/src/swirl-trace.c`) is
off unless OBS starts with `SWL_PLUGIN_TRACE_DIR=<dir>` in its environment;
it writes one `frames-plugin-<pid>-c<n>-<unix ms>.jsonl` per plugin
connection, every source in it (`slot`), and logs each path once in the OBS
log ("frame trace on: ..."). `--plugin` takes those files or their
directory. Its line format is specified in the script's docstring; the
definitions of the stages and of a shift are there too (and in architecture
section 5.3, "Frame timing trace").

All three traces of one run, with the test OBS (fake phone, Docker plugin
test stack, portable OBS; the `obs` and `stack` locks):

```
SWL_SYNC_PLUGIN_TRACE=1 scripts/obs-plugin/windows-av-sync-test.sh [--fake-phone]
```

puts them into `<run dir>/phone-trace/`, `ingest-trace/` and `plugin-trace/`
and writes `<run dir>/join-<phone trace>.txt` and `.json` at the end
(`--dry-run` shows the plan).

From the phone (debug build, after a stream with the switch on):

```
adb shell run-as com.streamwizard.irl ls files/frame-traces
adb exec-out run-as com.streamwizard.irl cat files/frame-traces/<file> > <file>
```

The location log of a field test (SWIRL-198, switch "Location log for the
next stream (debug)") lands in the same directory, one
`location-<session>-<unix ms>.jsonl` per stream; its `boot_us` is the clock of
the frame trace's `t_us` and `capture_ts` (format in architecture section 5.3,
"Location log"). It holds coordinates: keep it off shared drives and out of
tickets.

```
adb shell run-as com.streamwizard.irl ls files/frame-traces
adb exec-out run-as com.streamwizard.irl cat files/frame-traces/location-<session>-<ms>.jsonl > location-<session>-<ms>.jsonl
```

The phone-side recording of a field test (SWIRL-199, switch "Record on the
phone for the next stream (debug)") is the ground truth to compare the ingest
and OBS against: one directory per stream,
`files/stream-recordings/<yyyyMMdd-HHmmss>/` (local start time; no session id,
key or address), with `video.mp4` (video and audio), the raw
`video.hevc`/`video.h264` and `audio.aac`, and `frames.csv`
(`index,type,capture_ts_us,size_bytes`; `capture_ts_us` is the clock of the
frame trace's `capture_ts`). After a video restart in the stream (switch to
another camera id, watchdog) the recording goes on in `part-2/`, `part-3/`, …
inside it. About 90 MB per minute at 6 Mbit/s. Pull a whole stream as tar:

```
adb shell run-as com.streamwizard.irl ls files/stream-recordings
adb exec-out run-as com.streamwizard.irl tar -cf - -C files/stream-recordings <yyyyMMdd-HHmmss> > rec-<yyyyMMdd-HHmmss>.tar
tar -xf rec-<yyyyMMdd-HHmmss>.tar
# free the phone again afterwards
adb shell run-as com.streamwizard.irl rm -r files/stream-recordings/<yyyyMMdd-HHmmss>
```

The app's own log lines of a stream (SWIRL-200, switch "Write the app log of
the next stream to a file (debug)"), because logcat wraps during a field test:
one `applog-<yyyyMMdd-HHmmss>.txt` per stream (local start time) in the same
`files/frame-traces`, logcat's `threadtime` format, from 2 s before the Start
until the streaming service leaves the foreground. Addresses, `srt://` URLs,
keys, tokens, session ids, long hex/base64 runs and coordinates are replaced by
`<redacted>` (rules in architecture section 5.3, "App log file"). At most
32 MiB per stream; the last line says why it ended
(`# app log end: stream ended`, `log cap reached`, `disk too slow`,
`write failed`).

```
adb shell run-as com.streamwizard.irl ls files/frame-traces
adb exec-out run-as com.streamwizard.irl cat files/frame-traces/applog-<yyyyMMdd-HHmmss>.txt > applog-<yyyyMMdd-HHmmss>.txt
```

`packet-to-bitrate-trace.py`: turns an ingest packet trace into a bitrate
trace (`crates/ingest/src/bitrate_trace.rs`) for
`examples/bitrate-replay.rs`, for runs recorded without
`SWL_BITRATE_TRACE_DIR`. The replay then steps the production controller
every 10 ms (not exact: about 0.1 ms off in arrival times; checked against a
session with both traces). Limits are in the docstring.

```
python3 -I scripts/trace/packet-to-bitrate-trace.py TRACE.jsonl bitrate.jsonl
cargo run --release -p ingest --example bitrate-replay -- bitrate.jsonl --csv-dir csv
```

With two or more links (SWIRL-36) the bitrate trace's `d` lines carry the
link (`li`) and the duplicate flag (`dup`), and the replay runs the session
per link; `packet-to-bitrate-trace.py` writes them too. `add-link-ids.py`
adds them to a bitrate trace recorded before that, from the same session's
packet trace (matched by `tx_counter`; only `tx_counter` and `link_id` are
read, nothing of the packet trace is written or printed):

```
python3 -I scripts/trace/add-link-ids.py bitrate.jsonl TRACE.jsonl[.gz] bitrate-links.jsonl
python3 -I scripts/trace/add-link-ids.py --self-test
cargo run --release -p ingest --example bitrate-replay -- bitrate-links.jsonl
```

`bitrate-swing-report.py` (SWIRL-209): reads one session's bitrate trace
(and optionally the phone's frame trace) and prints the mean video target,
the bitrate cuts and how much the target and the frame size swing. Options
are in the docstring.

```
python3 -I scripts/trace/bitrate-swing-report.py BITRATE_TRACE.jsonl [--frames phone/frames-*.jsonl] [--from-s 0] [--to-s 1e9]
```

## loss-stats.py

`loss-stats.py` (SWIRL-279): loss and burst statistics of a stream, in the
terms of the FEC sim (`tools/fec-sim`). Input: an ingest packet trace or a
directory of them (one file per session), and optionally the phone's frame
trace (version 2, its `rx` lines) for the return path and the phone's RTT.

```
python3 -I scripts/trace/loss-stats.py TRACE.jsonl|DIR [--phone FRAMES.jsonl|DIR] [--json out.json] [--models out.csv]
python3 -I scripts/trace/loss-stats.py --self-test
cd tools/fec-sim && nice -n 19 ./target/release/fec-sim sim --quick --models out.csv
```

Per session (and per 10 min window when longer): uplink IP loss before
repair (the phone's `tx_counter`s never seen at the ingest: one counter per
direction, a resend gets a new one), link drops (nothing for over 1 s; their
losses apart), bursts (losses with fewer than `--gap` 4 received packets
between them; packets and ms, histogram, p50/p95/max), a time-based
Gilbert-Elliott fit (mean_good_ms, mean_bad_ms, p_good, p_bad, drop_ms,
drop_every_ms), return-path loss and bursts (the ingest's `out` counters
the phone never got), RTT from the phone's probe replies, and DATA gaps
over 50/100/200 ms without a lost packet. `--models` writes one CSV row per
session and window, plus `<name> return` rows that fec-sim's E3 uses as the
return path. The estimator and its limits are in the docstring.

On a rig: `SWL_RIG_TRACE=1 scripts/dev/rig.sh up` turns the ingest's packet
trace on (`infra/docker/rig/.secrets/<id>/trace`, gone after `down --purge`), and
`rig.sh phone --trace-dir /trace` writes the phone's trace next to it.
Uplink loss: `scripts/av-sync/link-shape.sh --container <ingest> loss <pct>
0 0 <s>` (netem, uniform, uplink only; no GE and no return-path shaping
there yet). Checked 2026-11-28: 2 % configured, 1.99 % and 1.89 % measured
in the two shaped windows (about 9000 packets each, 1 sigma = 0.15 points);
a 2 s `outage` showed as one 2.27 s drop.
