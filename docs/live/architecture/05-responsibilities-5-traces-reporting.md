#### 5.3 continued: traces and session reporting

- **Packet trace** (`SWL_TRACE_DIR`): JSON lines per session,
  `<session_id>-<start UTC>.jsonl`, one per datagram in and out: `ts_us`,
  `dir`, `link_id`, `addr`, `type`, `tx_counter`, `seq` (authentic `DATA`),
  `size`, `verdict` (`ok`, `replayed`, `too_old`, `auth_failed`,
  `malformed`, `decode_error`, `ignored`, `send_failed`), and a final
  `stats` line. Headers and stats only: never payload, secret or keys.
  Datagrams for unknown sessions have no session and are only counted.
  Capped at 512 MiB per file. Since SWIRL-194 authentic `DATA` lines also
  carry the media header (`frame_type`, `capture_ts`, `frame_seq`,
  `frag_index`, `frag_count`), and the trace has **frame lines** (an `ev`
  instead of a `dir`, so `summarize.py` counts them apart): `release` (a
  frame released to the outputs: `capture_ts`, `frame_seq`, `size`, the
  session-clock `now_us` and scheduled `release_us`), `plugin_stamp`
  (each audio frame as the phone session's plugin feed stamps it:
  `stamp_us`, the `pts` the plugin rebuilds through `CLOCK_MAP`, the real
  frame's `capture_ts`, `fill` for a silent frame put into a hole), `lost`
  and `late`. The SRT output's TS timestamps are not in it.
- **Frame timing trace** (SWIRL-194): to pin an audio/video shift to a
  frame and a stage. Three JSON-lines files, joined by
  `scripts/trace/join-frames.py` (stdlib, `python3 -I`; `--self-test`):
  - *Phone* (`crates/sender/src/frame_trace.rs`, so the app and the fake
    phone write the same file): `frames-<session>-<unix ms>.jsonl`, a
    header (`trace: swl-sender-frames`, wire session id, `wall_us` at the
    header's `t_us`), then per frame `queued` (queue depth and bytes),
    `start` (first fragment out: `frame_seq`, first `seq`, `frags`,
    `wait_us`, frames still waiting in the pacer), `sent` (last fragment
    out; `filtered`/`failed` first sends) or `drop` with a reason
    (`not_connected`, `queue_full`, `gated`, `stopped`, `stale`,
    `pacer_gated`, `invalid`), since header `version` 2 (SWIRL-279) an
    `rx` line per authentic datagram the phone received (`link`, `type`,
    `tx_counter`, `size`, `rtt_us` on a probe reply; return-path loss and
    RTT for `scripts/trace/loss-stats.py`), and a `stats` line (`records`,
    `lost_records`, `truncated`). `t_us` is the sender's clock (the
    clock of `capture_ts`, CLOCK_BOOTTIME on Android). Frame types,
    timestamps, sizes and sequence numbers only: no media bytes, secret or
    keys. The media threads and the sender thread only `try_send` a
    fixed-size record into a bounded queue (4096; a full queue counts
    `lost_records`); a writer thread formats, writes (64 KiB buffer,
    flushed every second) and stops at 256 MiB (`"truncated":true`). Off
    by default: `SenderConfig::frame_trace`.
  - *Switches:* fake phone `--trace-dir <dir>` (one file per session; the
    paths are printed at the end). App (debug builds): the Stream test
    screen's switch "Frame timing trace for the next stream (debug)" calls
    `NativeSender.nativeSetFrameTraceDir(filesDir/frame-traces)`; every
    sender created after that (session switches included) writes a file
    there until it is switched off; not saved, so a new process starts
    with it off. The native side logs each path once (logcat tag
    `swl-native`, "frame trace on: …"). Pull from the phone (debuggable
    build): `adb shell run-as com.streamwizard.irl ls files/frame-traces`,
    then `adb exec-out run-as com.streamwizard.irl cat
    files/frame-traces/<file> > <file>`.
  - *Location log* (SWIRL-198, field tests; debug builds only): the
    Stream test screen's switch "Location log for the next stream
    (debug)" (asks for the location permission; refused leaves it off).
    With it on, each stream writes `location-<session>-<unix ms>.jsonl`
    into the same `files/frame-traces` (`app/.../stream/LocationLog.kt`,
    format in `LocationLogFormat.kt`): a header (`log: swl-location`,
    `version`, session, `wall_ms` and `boot_us` at the header), then one
    line per fix from the platform `LocationManager` (GPS, plus `fused` on
    API 31+; about one a second): `wall_ms`, `boot_us` (the fix's
    `elapsedRealtimeNanos` / 1000: CLOCK_BOOTTIME, the clock of the frame
    trace's `t_us` and `capture_ts`, so fixes join frames directly),
    `lat`, `lon` (full precision), `acc_m`, `speed_mps` (when present),
    `provider`; capped at 16 MiB (`{"truncated":true}`). Written on its own
    thread, flushed per line, from the stream's start until it is no
    longer live. The streaming service adds the foreground type
    `location` only with the switch on and the permission granted;
    otherwise its types stay camera and microphone. The location
    permissions are only in the debug manifest. Privacy: coordinates go
    only into that file, never to logcat (file name, providers and counts
    at most), the network, crash reports or the frame trace.
  - *Phone recording* (SWIRL-199, field-test ground truth; debug builds
    only): the Stream test screen's switch "Record on the phone for the
    next stream (debug)", off by default and not saved. With it on, each
    stream is also recorded by `media/recording/LocalRecorder.kt` (the
    camera test screen's recorder) from the pipeline's fan-out into
    `files/stream-recordings/<yyyyMMdd-HHmmss>/`: `video.mp4` (video and
    audio through MediaMuxer), the raw `video.hevc`/`video.h264` and
    `audio.aac`, `frames.csv` with `capture_ts_us` per frame. It starts
    with the pipeline (the stream controller's hook on its control thread,
    `stream/PhoneRecording.kt`) and stops with it, error paths included;
    the streaming service also stops it when it leaves the foreground or is
    destroyed. A video restart continues in `part-N/`. It never holds back
    the stream: the encoder threads only queue (bounded: 16 MiB or 1024
    frames); a full queue, a failed write or free space under the reserve
    ends the recording with one log line (`SwirlRecorder`) and a note on
    the screen, the stream goes on; stopping closes the files on the
    recorder's own thread. Free-space rule (`StreamRecordingPolicy.kt`):
    every frame is written twice, so a minute takes `2 × (video + audio)
    bits / 8 × 60` bytes (about 92 MB at 6 Mbit/s); a recording starts
    only with 10 minutes at the streamer's maximum video bitrate plus
    the chosen audio bitrate (SWIRL-312) plus a 1 GB reserve free (about 1.9 GB at 6 Mbit/s,
    2.2 GB at 8 Mbit/s), else no recording and a note; it ends when free
    space falls under the 1 GB reserve (checked every 4 MiB). The MP4 is
    only playable once closed: if the app is killed mid-stream, the raw
    files and `frames.csv` remain.
  - *Streamer's recording and snapshots* (SWIRL-122, all builds):
    Settings > Video > "Record on the phone" (saved, off by default)
    uses the same recorder on the same fan-out frames (no second encoder),
    MP4 only, as `StreamWizard-<yyyyMMdd-HHmmss>-01.mp4`, `-02`, … in
    `Movies/StreamWizard/`. Android 10+: MediaStore videos
    (`stream/RecordingStore.kt`, no permission), inserted pending
    (`IS_PENDING`, not in the gallery), written through their file
    descriptor, published when the part closes complete, deleted when not. A
    complete part the gallery does not take is remembered (`PartPublisher`)
    and published at the next start instead.
    Android 8-9: the app's own Movies folder. A new part starts at the
    first keyframe after 10 minutes (`Mp4Parts.kt`; the audio captured
    after the cut is written again at the new part's start) and at a video
    restart; the recorders of one stream take their part numbers from one
    counter, so a cut and a restart never write the same part. MediaMuxer
    writes the index when a part closes, so a killed app loses the open
    part (10 minutes at most); it stays pending and is deleted the next
    time the app builds its stream controller (pending parts added before
    that). It runs on the pipeline's frames, so connection drops and
    session switches do not touch it; power protection's heat or memory
    stop (SWIRL-124, `PowerGuard`) ends it. Same rules as above with one
    copy: start only with 10 minutes at the maximum bitrate plus 1 GB
    free, end when free space falls under 1 GB; the debug switch wins when
    both are on. Notes also go to the event log. A recording that does not
    start, stops early or loses a part is a banner in the live view (after
    every stream problem) and a line under the setting, until the next
    stream starts (`stream/RecordingProblem.kt`). A video restart without an
    encoder only pauses it: the next restart that works goes on in the next
    part. The live view's camera
    button takes the encoder's next `CONFIG` + `KEY` (`KeyframeGrab`, no
    keyframe asked for, one comes every 2 s), decodes it once on a worker
    thread (`KeyframeJpeg`: MediaCodec to YUV, `YuvImage` to JPEG) and
    saves `Pictures/StreamWizard/StreamWizard-<time>.jpg`, only with 1 GB
    left free.
  - *App log file* (SWIRL-200, field tests; debug builds only): logcat's
    ring buffer wraps during a long field test, so the Stream test screen's
    switch "Write the app log of the next stream to a file (debug)" (off by
    default, not saved) writes the app process's own log lines (what
    `adb logcat --pid=<app pid>` shows) to
    `files/frame-traces/applog-<yyyyMMdd-HHmmss>.txt` (local start time
    only). `stream/AppLog.kt`: the streaming service starts it when it
    enters the foreground for a stream and stops it when it leaves the
    foreground (stream over, error paths included) or is destroyed; it runs
    `logcat -v threadtime --pid=<own pid> -T <start - 2 s>` as a child
    process (no READ_LOGS needed for the own process). A reader thread only
    queues lines (bounded, 8192 lines), a writer thread redacts and writes
    them (`stream/AppLogFormat.kt`), so logcat and the media threads never
    wait for the disk. Cap 32 MiB per file, final line included: the line
    that would cross it is not written, `# app log end: log cap reached …`
    is, and logcat is stopped. A full queue (disk too slow) or a failed
    write ends the file with a final `# app log end: …` line where it can
    and one log line (`SwirlAppLog`); the stream goes on. Redaction of
    every line before it is written (placeholder `<redacted>`, the rest of
    the line stays): `srt://`/`srtla://` URLs, IPv4 and IPv6 addresses,
    `streamid=` values (to the next space), values of names ending in
    `key`, `token`, `secret`, `passphrase`, `password` (`=`, `:` or JSON),
    `session=`/`session_id=`/`sessionId` values, UUIDs (session ids),
    `Bearer`/`Basic` credentials, JWT-like `eyJ…` tokens, hex runs of 24+
    characters, base64/base64url runs of 24+ characters with a digit and
    both letter cases, `lat`/`lon`/`lng`/`latitude`/`longitude` values and
    coordinate pairs (two decimals with 3+ fraction digits joined by `,`,
    `;` or `/`). Host names stay. Lines over 8192
    characters are cut.
  - *Retention of the field-test files* (SWIRL-511):
    kept 7 days. At every app start (`SwirlApplication`, own thread,
    `stream/FieldTestFiles.kt`) each entry in `files/frame-traces` (frame
    traces, location logs, app log files), `files/stream-recordings`
    (debug phone recordings) and `files/recordings` (Camera test
    recordings) whose newest file is older than 7 days is deleted; a
    recording folder counts by its newest file. Pull what you need within
    the week. Not touched: the streamer's own recordings in
    Movies/StreamWizard (SWIRL-122) and `files/diagnostics` (its own
    100 MiB cap, SWIRL-497). All of these are app-private (`filesDir`):
    since SWIRL-511 the Camera test records there too, not to external
    app storage, which is readable over USB.
  - *Crash reports* (SWIRL-125, all builds; `app/.../crash/`): Sentry
    (`sentry-android-core` + `sentry-android-ndk`, the service the other
    StreamWizard apps use; free plan), started in `SwirlApplication` only
    when the build has `swirl.sentryDsn` in `local.properties` (public DSN;
    one with a secret part fails the build, and so does a release without
    one or without Sentry's native libraries, SW-876). The streamer can turn it off
    under Settings > Account > Send crash reports (SW-1186, on by default, kept
    by Reset settings): Sentry then stops, native part included, and reports not
    sent yet are deleted. Kotlin crashes, ANRs, native
    crashes (Rust core included) and Rust panics: a panic hook in
    `crates/phone-ffi` (`jni_bridge/panic_report.rs`) hands every panic, on
    any thread, to `NativeSender.onRustPanic` as `Rust panic on thread '…'
    at <file>:<line>:<col>: <message>` before it unwinds (JNI calls still
    throw `IllegalStateException`); logcat gets the thread and location
    only, never the message. A native crash is read with the symbols of that
    build: `libphone_ffi.so` has a build ID, and
    `scripts/android/upload-symbols.sh` uploads it after a release build
    (SWIRL-519). Collected: stack trace and exception
    message, app version and build type, device model, Android version,
    device state, breadcrumbs (screens, foreground/background, network and
    battery changes). Not collected: screenshots, view hierarchy, taps,
    user name or IP (`sendDefaultPii` off). Every event and breadcrumb is
    scrubbed (`CrashScrub.kt`): the stream key and session ids this process
    handled (`LiveSecrets`, memory only) are masked wherever they appear,
    then the app log's redaction above. A native crash skips `beforeSend`
    but only carries its native stack and the already scrubbed
    breadcrumbs. `CrashScrubTest` runs the real Sentry client on a fake
    transport and checks a live-session report for every secret. A Rust
    backtrace is not attached: the packaged `.so` is stripped, the panic's
    source location is the readable part.
  - *Ingest:* the packet trace above (`SWL_TRACE_DIR`).
  - *Plugin* (SWIRL-194 part B, `plugins/obs/src/swirl-trace.c`):
    off unless `SWL_PLUGIN_TRACE_DIR` is in OBS's environment when the
    plugin loads (read once, like `SWL_PLUGIN_RESAMPLE`; the path of each
    file is logged once). One file per plugin connection,
    `frames-plugin-<pid>-c<n>-<unix ms>.jsonl` (the plugin session id stays
    inside the core, so the process id and a connection counter name it),
    with every source in it (`slot` on every line): a header (`trace:
    swl-plugin-frames`, `wall_us` at the connection's start), then
    `arrive` (every frame from the core before any check: `frame_type`,
    the received `capture_ts`, the `orig_capture_ts` rebuilt through
    `CLOCK_MAP`, `size`, the capture age), `present` (per picture when it
    is handed to OBS: `obs_ts_ns`, the `tick_ns` it was scheduled for,
    `late`, `early`), `audio` (per chunk handed to
    `obs_source_output_audio`: `obs_ts_ns`, `obs_ts_diff_ns`, `frames`,
    `rate`, `dur_ns`, `placed` when the plugin reset OBS's audio first,
    the resampler's `ratio_ppm`, `ts_err_us`, `held_us`; the chunk's
    frame is the first input frame in it), `drop` with the plugin's own
    reason (`waiting_keyframe`, `queue_overflow`, `reset`, `late`,
    `near`, `waiting_picture`, `decode`, ...), the one-off `anchor`,
    `reanchor`, `restart`, `audio_placed`, `audio_replaced`, and a
    `stats` line. `t_us` is the plugin's monotonic clock
    (`os_gettime_ns`). The core does not hand the plugin the connection's
    `frame_seq`, so there is none; frames the core gated never reach the
    plugin. Never media bytes, keys, output keys or URLs. The client
    thread, the decode threads and OBS's threads only copy a fixed-size
    record into a bounded ring (8192 records, a mutex held for the copy; a
    full ring counts `lost_records`); a writer thread formats and writes
    (64 KiB buffer, flushed every second, 256 MiB limit). Off, an event
    costs one relaxed atomic load and a branch. The exact field list is in
    the join script's docstring, which is the spec; `swirl-decode-test
    --trace` (ctest `swirl-decode-trace-test`) checks it against what
    reached the OBS stubs.
  - *Join:* phone ↔ ingest on (`frame_type`, `capture_ts`), `frame_seq`
    for the ingest's `lost`/`late` lines; ingest ↔ plugin on the plugin's
    `orig_capture_ts` against the ingest's `plugin_stamp` `pts` (audio,
    fills included) or release `capture_ts` (video), within 2 ms. Stages:
    phone (capture → send), network (send → complete at the ingest),
    ingest (→ release and plugin stamps), plugin (→ OBS). A shift is the
    audio's position against video if the stage's audio were played
    sample-continuously (as OBS does under 70 ms): a missing frame is
    −21.3 ms at 48 kHz, a filled hole +21.3 ms, a timestamp step of +x ms
    is −x ms; it is named at the stage where it starts (each stage
    against the one before), with frame, time and cause, when larger than
    5 ms (`--threshold-ms`); for the plugin stage the presented pictures
    moving against the ingest's stamps are listed too (`av_offset`, each
    with what the trace shows there: the phone's picture stamps stepping,
    or tick rounding), and its summary line gives pictures and audio
    against the stamps over the run (both carry the clock slew of
    SWIRL-102: not an A/V error) and pictures against the audio (the
    plugin stage's A/V error; half a frame of range is tick rounding). Per
    stage it also prints the net shift and the audio-minus-video delay at
    the start and end of the run. The plugin stage measures the audio
    where OBS plays it (sample-continuous on the chunks' own `dur_ns`, or
    at its own timestamp when `placed`) against the frame's own ingest
    stamp, the reference the pictures go by too: the plugin's resampler
    keeps OBS's timestamps sample-continuous, so a frame its timeline
    loses would not show as a timestamp jump, and a jump OBS smooths away
    moves nothing (those are listed apart). It also lists the pictures
    presented late, the plugin's drops by reason and its one-off events,
    and under every shift of any stage the plugin events within 0.5 s
    (`--near-ms`). `--plugin` takes files and directories; the slot is
    `--plugin-slot` or the one whose audio matches the ingest's stamps.
  - *One run with all three:* `SWL_SYNC_PLUGIN_TRACE=1
    scripts/obs-plugin/windows-av-sync-test.sh` (fake phone `--trace-dir`,
    the plugin test stack's opt-in packet trace bind mount
    `SWL_PLUGIN_TEST_TRACE_DIR`, the portable OBS started with
    `SWL_PLUGIN_TRACE_DIR`); the traces land in the run dir and are joined
    at the end.
- **Session reports** (SWIRL-139, SWIRL-421; `control.rs`,
  `stats_bridge.rs`, `ws_report.rs`; what is sent and why in §5.4). Always
  on, through the node's rest-api settings (`SWL_REST_API_URL`,
  `SWL_NODE_API_KEY`); no settings of its own. ingest-control and its
  `SWL_INGEST_CONTROL_*` settings are gone (SWIRL-421).

  - *Report:* the first authentic packet of a session starts one: a
    session open at rest-api with the wire session id (protocol `swl`,
    the phone's address), then one stats sample per second from the
    session task (its own timer, apart from the 10 s `session stats`
    line), each an `ingest_stats` frame to ws-server and a row of the
    node's 30 s batch, and a session end with the average media bitrate
    when the session ends (idle, expired, revoked, failed, shutdown).
    After **5 s without authentic packets** the report ends early
    (libsrt's default peer idle timeout, which is what ends an SRT session
    when a phone goes silent, so the auto switcher sees the stream go away
    as before); the next authentic packet starts a new report (a new open,
    a new `ingest_sessions` row; rest-api ends this node's older open row
    of the live session), as an SRT reconnect does. Until then the silent
    seconds are reported with zero rates.
  - *Never in the stream's way:* the session task only hands samples over
    (`try_send`). One worker task per report opens the session, then hands
    each sample on (batch row and ws-server frame, neither waits); samples
    wait in a queue of 2 until the open answers, a full queue drops the
    new one, and a sample older than 3 s when its turn comes is dropped
    (the switcher counts each as a poll). An open that fails transiently
    (down, timeout, 5xx) is retried (1, 2, 4 … 30 s) while the session
    lives and is never cancelled half way (an answer may have opened a row
    that needs its end); a rejection (400, 401, 403, 429) is logged once
    and that report is given up. The end is retried the same way for 10 min
    (`END_RETRY_FOR`): until it arrives the session looks live at rest-api
    and the switcher is not told. The ws-server
    socket is one per node with its own bounded queue; frames are dropped
    while it is down (it redials with a fresh token, §5.4). The node warns
    once when rest-api gets slow or unreachable and says at info when it
    answers again. On shutdown a waiting end is sent at once and gets 3 tries;
    the server waits up to 6 s for the ends and posts the last batch. Counters (`Server::control_stats`, `/health`):
    `reports_started`, `sessions_authorized`, `authorize_failed`,
    `authorize_refused`, `stats_sent` / `stats_failed` (batch rows),
    `stats_dropped`, `sessions_ended`, `end_failed`, `ws_connects`,
    `ws_failed`, `ws_sent`, `ws_dropped`. Measured (integration test,
    loopback, an open answering after 4 s and a ws-server that never
    finishes its handshake, or rest-api answering 503): every frame
    released, 0 lost, 0 late, the last frame within the budget of the
    phone's last send; stats dropped and counted.
  - The SRT input (SWIRL-87, below) opens its session itself with
    `Credential::StreamKey` (it waits for the answer and keeps or closes
    the sender on it), then `StatsBridge::authorized` for the stats and end
    of that session, with its own mapping from libsrt's statistics
    (`stats_bridge::srt_stats`, field for field ingest-media's, §5.4).
