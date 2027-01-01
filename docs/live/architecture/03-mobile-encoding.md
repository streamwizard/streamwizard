### 3.4 Encoding

- Hardware video encoders only (MediaCodec / VideoToolbox).
- HEVC by default where supported, H.264 as fallback. No AV1: most phones
  have no hardware AV1 encoder (SWIRL-84 dropped, 2026-12-09).
- Audio: AAC-LC at 128 kbps by default, user choice 96/128/160 kbps from the
  next stream start (SWIRL-312; the ingest budget assumes 160). Available
  everywhere, handled reliably by OBS/FFmpeg. Software AAC encoders are fine: audio costs little CPU
  (SWIRL-17). Opus can be evaluated later; its main advantage, loss
  resilience, is already covered by retransmits.
- Bitrate is set at runtime from server feedback (see 4.7).
- Keyframes on demand (server request, link recovery, camera switch).

Android video encoder (SWIRL-16, `MediaCodecVideoEncoder`):

- **Selection:** from `MediaCodecList` (regular codecs), aliases skipped,
  in the platform's order: hardware HEVC that supports the capture size at
  30 fps, else hardware H.264. Hardware means `isHardwareAccelerated` and
  not `isSoftwareOnly` (API 29+); before API 29 the name decides. Known
  software names (`OMX.google.*`, `c2.android.*`, `c2.google.*`, `*.sw.*`)
  never count as hardware. Without a hardware encoder the app shows an error
  instead of falling back to software. Debug builds have an explicit
  "allow software encoder" switch on the Camera test screen (off by
  default, not saved) to exercise the pipeline on the emulator, which has
  only software encoders.
- **Settings:** HEVC Main / H.264 High (else Main) when listed, else the
  encoder default; 30 fps; the requested bitrate (live path 2.5 Mbit/s,
  §4.7; the Camera test screen keeps its presets, default 6 Mbit/s);
  `BITRATE_MODE_CBR` when supported,
  else VBR; `KEY_I_FRAME_INTERVAL` 2 s; `max-bframes` 0; `KEY_PRIORITY` 0
  (realtime); `KEY_LOW_LATENCY` only on API 30+ when the encoder lists
  `FEATURE_LowLatency`; surface input. If `configure` rejects the settings,
  it retries without the profile, then with VBR.
- **Runtime:** async callback mode on its own `HandlerThread`.
  `setBitrate` (`PARAMETER_KEY_VIDEO_BITRATE`) and `requestKeyframe`
  (`PARAMETER_KEY_REQUEST_SYNC_FRAME`) are thread-safe and posted to the
  codec thread; both work while encoding. Bitrate at runtime (SWIRL-38):
  only `setParameters`, never a reconfigure or restart, in CBR and in the
  VBR fallback alike; a value equal to the latest one asked for is a no-op,
  and at most one task waits on the codec thread, applying the newest value
  (targets every 100 ms coalesce instead of queueing). Each applied change
  is logged (`SwirlVideoEncoder`) with its capture-clock time: at info for
  a change of 10 % or more, else at most one info line a second and the
  rest at debug. For changes of 10 % or more the encoder also logs a
  "bitrate reaction" line: the time from `setParameters` to the first
  output window (4 delta frames, about 100 ms) within 20 % of the target,
  in capture time, or that it was not reached within 3 s.
- **Output (§4.4 payload rules):** MediaCodec emits Annex B. The
  `BUFFER_FLAG_CODEC_CONFIG` buffer (HEVC VPS+SPS+PPS, H.264 SPS+PPS) is
  cached and sent as a `CONFIG` frame right before **every** keyframe with
  the keyframe's `capture_ts`, and before the next frame whenever it
  changes. Parameter sets in-band in a keyframe update the cache. A buffer
  without start codes is converted from 4-byte length prefixes if the
  lengths tile it exactly; anything else is dropped and counted. Partial
  buffers are joined. A keyframe is `BUFFER_FLAG_KEY_FRAME` or an H.264 IDR
  / HEVC IRAP NAL unit. Non-increasing timestamps (which B-frames would
  cause) are counted and shown.

**Capture clock.** All capture timestamps on the phone are CLOCK_BOOTTIME
in µs (`SystemClock.elapsedRealtimeNanos() / 1000`, `CaptureClock`); audio
(SWIRL-17) and metadata use the same clock. With surface input, the encoder
output `presentationTimeUs` is the camera sensor timestamp of that frame.
When `SENSOR_INFO_TIMESTAMP_SOURCE` is REALTIME that is already BOOTTIME.
When it is UNKNOWN, the sensor clock is roughly CLOCK_MONOTONIC: the
MONOTONIC→BOOTTIME offset is measured when the pipeline starts (tightest of
7 bracketed reads) and added. That offset is valid until the device next
suspends, which does not happen while the camera runs. The Camera test
screen shows how many encoded frames carry exactly a camera sensor
timestamp (from `onCaptureStarted`), which checks this on each device. On
the emulator about 99 % match. Its virtual camera stamps frames about 30 ms
ahead of BOOTTIME, so "capture→encoded" can be negative there.

The encoder surface's timestamps are CLOCK_MONOTONIC on many devices even
when the sensor source is REALTIME (measured on a Galaxy S24: the camera
service subtracts the BOOTTIME−MONOTONIC offset for video-encoder streams,
which is hours of past deep sleep). We therefore set
`TIMESTAMP_BASE_REALTIME` on the encoder `OutputConfiguration` on API 33+
and also detect the domain at runtime from the first frames (pts slightly in
the past on exactly one clock, else an exact sensor-timestamp match, else
BOOTTIME when the base was set and MONOTONIC otherwise). MONOTONIC pts get
the measured offset, re-measured every 2 s without ever stepping backwards.

**Protocol bridge (SWIRL-18).** The app hands encoded frames to Rust through
JNI (`crates/phone-ffi`, Kotlin class `com.streamwizard.irl.net.NativeSender`;
exact signatures and the stats layout in `crates/phone-ffi/README.md`). Rust owns
the UDP socket and all protocol state (`crates/sender`):

- `nativeCreate(sessionIdHex, secret, host, port, latencyMs,
  startBitrateKbps, minBitrateKbps, maxBitrateKbps, callbacks)`
  copies the secret into zeroizing memory, zero-fills the Java array and
  starts the sender. `latencyMs` is the session's `latency_ms` (SWIRL-133,
  §4.5; `ProtocolUplink.start` takes it from the `LiveSession`, 2000 when
  the answer has none), for the first session and every recovery switch;
  the Stream test screen and the log show it. The bitrates (SWIRL-38,
  §4.7) are the encoder's bitrate now (2500 at stream start, the encoder's
  current one after a recovery switch), the floor (200, SWIRL-492) and the highest
  maximum the streamer can choose (8000; the chosen one is applied on the
  phone, "Maximum bitrate" below, SWIRL-118); the sender clamps every
  target to them and runs the phone fallback. The handle is an id into a
  table, not a pointer, so a stale handle is harmless.
- `nativeSendFrame(handle, frameType, captureTsUs, data, offset, length)`
  reads a **direct** `ByteBuffer` through `GetDirectBufferAddress` (no JNI
  array copy) and copies the frame once into the sender's queue; it never
  blocks. Frame types are the wire values (KEY 1 … AUDIO_CONFIG 5).
- Threads: one sender thread owns the `Uplink` (fragment, seal,
  retransmit, ACK/NACK/PROBE/FEEDBACK) and all sends, and sleeps until the
  next timer or event; a small receive thread per socket blocks in
  `recv_from` and forwards datagrams to it. std has no `poll(2)` over a
  socket and a queue, so this pair is what wakes the sender at once for
  both frames and datagrams. Callbacks (`onState`, `onKeyframeRequest`,
  `onBitrateTarget`, `onStats` about once per second) run on the sender
  thread, which attaches to the JVM as a daemon once and is detached when
  `nativeDestroy` joins it. Every export runs in `catch_unwind`; errors
  are Java exceptions without secrets.
- Clock: the sender reads `CLOCK_BOOTTIME` itself (a one-function
  `clock_gettime` binding), the clock of every capture timestamp (§3.4),
  because the reliability layer compares `now` with `capture_ts` (§4.5).
  `Instant` is MONOTONIC, hours off on a phone that has slept.
- `LINK_HELLO` every 100 ms until the ingest answers; frames before that
  are dropped. The queue is bounded (512 frames, 8 MiB); a full queue drops
  the frame. A dropped video frame breaks decoding and the ingest cannot
  see it (it never got a `frame_seq`), so after one, delta frames are
  dropped until the next keyframe and the encoder is asked for a keyframe
  (at most once per second). No answer for 3 s is `disconnected`: media
  keeps flowing and a hello goes out every second.
- App side (`net/`): `ProtocolUplink` wraps one sender for one session.
  It runs `nativeCreate` on `Dispatchers.IO` (blocking DNS and socket
  setup) and takes the secret once through `LiveSession.takeSecret()`, so a
  session can never start a second sender, which would reuse nonces (§4.3).
  It forwards `onKeyframeRequest` and `onBitrateTarget` to the video encoder
  and publishes state and stats as `StateFlow`s. `ProtocolSink` is the
  pipeline's frame sink: it puts video and audio in capture order with
  `CaptureOrderMerger` (§4.5) and polls it every 50 ms, so a stalled lane
  never holds frames longer than 200 ms. It never blocks an encoder thread.
- Debug "Stream test" screen: stream key → session → camera, microphone and
  encoders → `ProtocolSink` → Rust sender → ingest, with live sender stats.
  Debug builds can override the ingest (`10.0.2.2:7000` from the emulator)
  and allow the software encoder. The screen stays on while it is open
  (`FLAG_KEEP_SCREEN_ON` on the window). The screen only forwards to the
  process-wide `StreamController`, so the stream keeps running when the
  screen is left, the app goes to the background or the screen turns off
  (below). The session is ended on the server only after the sender is
  destroyed.
- Measured (2026-11-21): S24 over home Wi-Fi to the ingest in Docker,
  HEVC 1080p30 6 Mbit/s + AAC, 4 min: 19031 frames sent, 19031 received,
  0 lost, 0 late, 16 NACKs, 211 retransmits, SRTT 7 ms. Emulator (software
  H.264 720p): 8731/8731, 0 lost.

**Background streaming (SWIRL-98).** A stream keeps running with the screen
off, in a pocket, or with the app in the background:

- **Owner:** one process-wide `StreamController` (in `AppContainer`, package
  `stream/`) owns session, sender, pipeline, control thread and session end.
  Screens only forward to it and show its `StateFlow`; reopening the Stream
  test screen shows the running stream.
- **Foreground service:** Start first calls `startForegroundService` while
  the app is in front. `StreamingService` (`foregroundServiceType=
  "camera|microphone|location"`, `stopWithTask="false"`) immediately calls
  `startForeground` with type CAMERA, plus MICROPHONE when RECORD_AUDIO is
  granted (Android 14+ while-in-use rules), plus LOCATION only while the
  stream overlay shares location or the debug location log is on, and
  fine/coarse location is granted (SWIRL-390; no background location). A
  refused LOCATION type is retried without it; if the system still refuses,
  the stream stops with a message. When the stream overlay's location switch
  changes mid-stream while the app is in front, the service calls
  `startForeground` again with the new types (same retry); a failed update
  never stops the stream. From the background it waits: Android 14+
  re-checks camera and microphone on every `startForeground`. While it is in the foreground it holds a
  partial wake lock and a Wi-Fi lock (`WIFI_MODE_FULL_LOW_LATENCY` on API
  29+, which only acts with the screen on), and shows an ongoing
  low-importance notification with sender state, elapsed time and Stop.
  POST_NOTIFICATIONS is requested on 13+; without it the stream still runs,
  but Stop is only in the app. Swiping the app away keeps the stream.
- **Stop:** only Stop ends the stream (screen or notification). The service
  stays in the foreground until the session end call has succeeded or 30 s
  have passed, so the call has network with the screen off; later retries
  run in the controller's scope (`endSessionWithRetry`, every 10 s up to
  15 min). Only network errors, 5xx and 429 (after its Retry-After) are
  retried; an auth failure (no access token, in which case nothing is sent,
  or 401 after the client's one refresh-and-retry) is logged once and not
  repeated, because the API limits failed logins per IP, and behind a
  carrier NAT that IP is shared by other phones. Session create sends nothing without a token
  either; an unended session is revoked by the next create and expires after
  24 h.
- **Auth in the background:** supabase-kt's Android lifecycle callbacks stop
  auto-refresh and reset the session status to `Initializing` on every app
  `ON_STOP`, which left background requests without a token (the end call
  got 401). They are off (`enableLifecycleCallbacks = false`): the session is
  loaded once at startup and auto-refresh keeps running; an expired token is
  still refreshed by the client's refresh-on-401 retry.
- **Token freshness (SWIRL-94):** `AuthRepository.tokenHealth` is one of
  Initializing, Ok (valid until), Retrying (a refresh attempt failed, the
  token is still valid), Expired (past expiry, refresh still failing) or
  SignedOut. It is derived from `auth.sessionStatus`, supabase-kt's
  `AuthEvent.RefreshFailure` (each failed auto-refresh attempt; supabase-kt
  retries network errors and 5xx every 10 s and drops the session on any
  other 4xx) and our own refresh calls. A session with a later expiry clears
  Retrying/Expired. The pure fold is `reduceTokenHealth`.
  Logging: one info line per successful refresh ("Session refreshed
  (auto|on-401|watchdog), valid for 3600 s, next refresh ~hh:mm:ss"), one
  warning per failed attempt with the exception class and HTTP status only,
  and one line on each first change into Retrying, Expired or SignedOut and
  on recovery. Nothing from a session object is logged except its expiry,
  and no `toString` of supabase-kt's session, status, source or cause
  objects (they contain tokens or exception messages).
  Watchdog: supabase-kt schedules auto-refresh with `delay()` (monotonic, it
  stalls while the CPU sleeps), but the JWT expiry is wall-clock. While
  `StreamingService` is in the foreground, `TokenWatchdog` checks every 60 s
  whether the session expires within the margin by the wall clock (5
  minutes, but at most 10 % of the token lifetime `expires_in`, so with the
  local 300 s tokens only the last 30 s and supabase-kt's own refresh at
  80 % stays first) and, if so,
  refreshes through the same path as the on-401 retry (`SessionRefresher`:
  one mutex, and it re-checks under the mutex so a refresh someone else just
  made is not repeated). Failures are logged and shown, never thrown, and
  never touch the stream. A rejected refresh (4xx other than 408/429) does
  not clear the session in our code: supabase-kt's `refreshCurrentSession`
  leaves it, and its auto-refresh drops it on its next attempt; the watchdog
  stops trying for that session. After a network or server failure of our
  own refresh (on-401 or watchdog), the watchdog retries every round, also
  outside the margin, until a refresh succeeds or a newer session
  appears.
  UI: the Stream test screen shows the token health ("OK, valid until
  hh:mm", "refresh failing since hh:mm:ss (network), retrying", "expired,
  ...", "signed out"). The streaming notification adds an account line only
  when the health is not OK ("Account: token refresh failing, retrying",
  "Account: signed out, session end will fail").
  Sign-out during a stream: while the stream is starting, streaming or
  stopping, a sign-out does not redirect to Login (that would take the screen
  with Stop away while the stream runs). The Stream test screen shows
  "Signed out: the session end will fail. Sign in again after Stop."; once
  the stream has stopped, the app goes to Login.
  Measured (2026-11-21, local stack): on the emulator with 300 s tokens,
  auto-refresh fired in the background at 80 %; with the gateway paused the
  health went Retrying, then Expired, then "OK again" after unpause, with no
  frames lost; revoked refresh tokens gave SignedOut, the banner, no
  redirect, and Login after Stop. On the S24 Ultra with 3600 s tokens, a
  2 h 14 min stream with the screen off and the device in Doze (deep idle,
  battery unplug simulated over USB) auto-refreshed at 18:54 and 19:42 with
  no failures, and Stop from the notification ended the session with one
  authenticated end call. No token appeared in logcat.
- **Preview without stopping the encoder (SWIRL-403):** the camera never
  shares an output between the encoder and the preview (no
  `enableSurfaceSharing`: a SurfaceView on a shared output starved
  `Camera3StreamSplitter` on the S24, 13 fps and a freeze after settings).
  When the stream needs the GL stage (PiP, overlay, cover, turned stream),
  the stage draws the preview. Otherwise (GL bypass) the session has two
  outputs for the whole run: the encoder input and a small second output
  (the stream's aspect, at most 1280x720) into a preview-only GL stage that
  draws into the SurfaceView. Showing or hiding the preview, Go Live and
  the background cause no session rebuild. Before live the encoder is left
  out of the repeating request; Go Live adds it. If the device rejects the
  two-output session, the run retries with the encoder alone (no preview).
  S24 live, back camera: about the CPU of the shared output, about 0.16
  core less than the stage drawing every preview.
- **Battery optimisation:** not requested (`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`
  needs a permission Google Play limits). The battery help screen
  (SWIRL-303, `ui/screens/BatteryHelpScreen`) shows once before the first
  stream (Go live) and from Settings, Account: optimisation off (opens
  `ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS`, Done once
  `isIgnoringBatteryOptimizations`), then per brand: Samsung Never sleeping
  apps (Samsung's documented `ACTION_OPEN_CHECKABLE_LISTACTIVITY` deeplink,
  `activity_type` 2, then `ACTION_POWER_USAGE_SUMMARY`), Xiaomi Autostart (MIUI security
  centre) and Battery saver, OnePlus/Oppo/Realme background activity (app
  info). Each page falls back to app info, then the settings home.
- **Measured (2026-11-21):**
  - S24 (API 37): sharing works. 3 detach/attach cycles: 6 in-place
    updates, 0 rebuilds, longest video gap 67 ms (one frame), none ≥ 100 ms.
  - Emulator (API 36): detach in place works, attach fails (`updateOutputConfiguration`
    -22 in its camera HAL), so it falls back to a rebuild: one 138 ms gap.
  - **Long run:** S24 over Wi-Fi to the ingest in Docker, HEVC
    1080p30 + AAC, 31 min. Phone unplugged, screen off, app in the
    background, `Dozing` the whole time.
    - Frames: 146 212 sent and 146 212 received; 0 lost, 0 late, 0 given
      up; 17 NACKs, 206 retransmits. Every 10 s window had 775–780 frames.
    - Ingest clock error within −8.2…+3.5 ms; no slew warnings.
    - Battery 76 → 68 %, temperature 28.7 → 36.2 °C.
    - Stop from the notification, with the launcher in front, ended the
      session in the DB 0.6 s later. The service then left the foreground
      and released its locks.
- Build: Gradle's `buildRustJni` task builds `libphone_ffi.so`
  (`crates/phone-ffi`; `libffi.so` from `crates/ffi` before SWIRL-153)
  with cargo-ndk for arm64-v8a and x86_64 before every APK build
  (`crates/phone-ffi/README.md`).

**Session recovery (SWIRL-132).** The ingest refuses a session whose keys it
lost (SWIRL-128) or that was created before it started, and a refused
session gets no answer at all. A running stream therefore gets a new session
by itself; only Stop ends a stream. The ingest's fake phone uses the same
policy (`stream/SessionRecovery`, a pure class with the numbers as named
constants):

- **When:** no authentic answer **and** a stable network. No answer: the
  sender failed; or it is disconnected and 7 s have passed since its last
  connected report, about 10 s of silence in total (§6 says why; at once if
  it never connected); or it is still connecting 3 s after it started (a
  session created while the ingest was down is never answered either).
  Stable: a network has been usable for 3 s without a change. Usable means
  a non-VPN network with
  `NET_CAPABILITY_INTERNET` + `NET_CAPABILITY_VALIDATED`
  (`net/NetworkMonitor`, a callback for all such networks that runs while
  streaming; ACCESS_NETWORK_STATE). Not the default network: with a VPN on
  the app's default network is the VPN, which stays validated with Wi-Fi and
  cellular gone (SWIRL-273). The 3 s restart whenever the set of validated
  networks changes. A plain outage never causes a switch:
  when the network returns, the old session normally answers within about
  1 s.
- **Commit:** once requested, the stream commits to the new session
  (creating it revokes the old one on the server, so the old one is not ended
  separately), whatever the old sender does meanwhile. At most one request is
  in flight. After an attempt that did not lead to an answering sender (the
  request failed, its sender did not start, or the new session stays silent
  too) the next waits 3, 6, 12, 24, then 30 s (or a longer Retry-After); the
  count restarts when a sender connects. A not-signed-in failure pauses
  recovery until the token health (SWIRL-94) is Ok with a new value, i.e.
  after a refresh or a new sign-in, so no repeated 401s reach the rest-api.
- **Switch:** the same session call as stream start, with the stream key the
  controller holds in memory for the stream (with an unused session, then the
  stream; never stored, logged or shown). Old sink off the pipeline, old
  sender destroyed, then a new `ProtocolUplink` on the new session (its own
  `takeSecret`, so a secret still starts at most one sender) and a keyframe
  request. Camera, microphone and encoders keep running; frames in between go
  to no sender (dropped, not queued), and frames before the new ingest
  answers are dropped by the sender, which asks for a keyframe once it is
  connected.
- **UI:** while recovery is at work, the Stream test screen and the
  notification show its state instead of the sender's: "reconnecting: new
  session" (request in flight, or the new sender not yet connected),
  "waiting for network" (silent ingest, network not usable or not yet for
  3 s), "reconnect paused: login expired" or "live on another phone"
  (SW-882, §6; the live view has the button to stream here); never "connected" during a
  switch. The screen's stats count session switches and failed requests and
  show the last failure.

**Microphone mute (SWIRL-114).** Mute keeps the audio stream going: the
microphone keeps capturing and every chunk keeps its capture timestamp, but
the PCM goes into the same AAC encoder as zeros (`media/audio/MicMute`), so
the ingest and OBS get encoded digital silence with no gap and no A/V shift.
Mute applies to every chunk not yet encoded (also ones captured just before
the press); unmute only lets through chunks whose first sample was captured
after it, so nothing said while muted is sent (the chunk read right after an
unmute, ≤ 21 ms, stays silent). The switch takes effect at the next chunk
encoded (about 21 ms plus the encoder's 43 ms delay). The local recording
gets the same silence.

- Where: a button on the Stream test screen (and a "MIC MUTED" banner while
  muted), Mute/Unmute next to Stop in the notification (the action carries
  the target state, so a stale notification cannot toggle the wrong way),
  and the headset's media key: while live, `StreamingService` holds a
  `MediaSession` (playing while unmuted, paused while muted); hook and
  play/pause toggle, play unmutes, pause mutes. Best effort: Android gives
  media keys to the app that last played audio, and during a call the hook
  key belongs to the call.
- State: `StreamState.micMuted`, owned by `StreamController`, not by the
  session: it survives session switches (SWIRL-132) and later streams in the
  same process (a stream started while muted starts muted); not saved to
  disk. The notification text adds "mic muted" ("connected · mic muted ·
  12:34") and is reposted at once on a change.

**Maximum bitrate (SWIRL-118).** The streamer chooses a maximum video
bitrate: 2, 3, 4, 6 or 8 Mbit/s (default 6), saved in app-private
SharedPreferences (`stream_settings`, not a secret) and changeable while
live. The Stream test screen shows the choice with the data use an hour at
that maximum: (video + the chosen audio bitrate, SWIRL-312) × 1.08 wire overhead (1141 B of
media per 1200 B datagram plus IPv4/UDP headers), so 6 Mbit/s is "up to
about 3.0 GB per hour"; bitrate control often sends less.

- The encoder gets min(ingest target, maximum) (`net/EncoderBitrate`). A
  stream starts at min(2500, maximum). The native sender's limits are fixed
  at `nativeCreate`, so it is created with the highest maximum (8000) and
  passes every target through; the chosen maximum is applied on the phone
  in `ProtocolUplink.setStreamerMax`. A change while live is one
  `setParameters` on the encoder (no reconnect, no encoder restart): a
  lower maximum cuts at once, a higher one lets the encoder rise to the
  ingest's last target. A session switch carries the maximum to the new
  sender.
- Fallback steps (§4.7, "Phone fallback") are relative to what the sender
  thinks the encoder has, which is the ingest's target, above the maximum
  when the maximum holds the encoder down. A step that the cap would
  swallow (at or above the encoder's bitrate) is applied as the same ratio
  of the encoder's bitrate instead, so the fallback still cuts 0.5× and
  0.7×. A step below the cap is applied as it is (a smaller cut than 0.5×
  of the encoder's bitrate when the target was far above the maximum).
- The ingest does not know the maximum: its target can grow up to its own
  ceiling (`SWL_BITRATE_MAX_KBPS`, 6000) while the phone sends less, and a
  maximum above that ceiling (8 Mbit/s) is only reached if the ingest's
  ceiling is raised. Fixing that needs the per-session ceiling the ingest
  already reads (`max_bitrate_kbps` in the session lookup, §4.7 "Built")
  filled by the rest-api from the phone's setting at session create, and
  for a change while live a way to tell the ingest (no wire field today;
  not changed here).

**Battery, memory and heat (SWIRL-124).** While live, `stream/PowerGuard`
feeds `PowerProtection` (pure, fake-clock tests): the thermal status
listener plus the status again every 10 s, the battery broadcast,
`onTrimMemory`, and every 10 s `MemoryInfo.lowMemory` and the 10 s
headroom forecast (API 35+, mapped on `getThermalHeadroomThresholds`; a
level counts once 2 polls in a row reach it, at most CRITICAL; it never
stops the stream). Heat is the worse of the status and the forecast. Heat
policy (SWIRL-350): act only at CRITICAL, never
cap the bitrate for heat. Steps, the stream last:

| Reading | Step |
|---|---|
| heat NONE, LIGHT, MODERATE or SEVERE (status or forecast, however long) | none: the phone chip stays plain (number only, live and off-stream), no banner, the recording keeps running, PiP unchanged |
| heat CRITICAL (thermal status, or the forecast at the device's CRITICAL threshold on 2 polls in a row) | chip red "too hot"; urgent "Phone is too hot" banner ("Recording stopped. Unplug the charger and put it in the shade. The stream stops if it gets hotter."); phone recording stops (and may not start again this stream); PiP off; no bitrate cap |
| thermal status EMERGENCY or SHUTDOWN, 2 readings in a row | stream stops: "Phone too hot. Stream stopped." |
| memory RUNNING_LOW, `lowMemory`, `onLowMemory` | phone recording stops |
| memory COMPLETE | stream stops: "Phone out of memory. Stream stopped." |
| battery ≤ 2 %, not charging, 2 broadcasts in a row | stream stops: "Battery empty. Stream stopped." |

"Not charging": battery status not CHARGING or FULL (a weak power bank
that loses ground counts); no battery (`EXTRA_PRESENT` false): no battery
steps. `TRIM_MEMORY_BACKGROUND` and `UI_HIDDEN` are no pressure. Memory
levels and battery at 15 % and 5 % not charging show a banner on the live
screen too. An urgent one (battery ≤ 5 %, heat CRITICAL, memory
critical) comes right after session recovery, the others after a lost link
and before the VPN note; each step is an event log line, and every 10 s
poll logs `heat: status N, forecast H (10 s), battery X °C` (no extra
headroom calls). CRITICAL starts at once and ends only after the reading
(forecast included) stayed below it for 60 s, so the chip and banner do
not flicker. Memory pressure holds 60 s after its last report.
`StreamState.powerCapKbps` (a power cap on `videoMaxKbps`) stays in the
controller but nothing sets it since heat caps went. Never audio-only or a
frozen frame. `RUNNING_*` trim levels are not sent on API 34+, so there
`lowMemory` is the real signal; `am send-trim-memory` still delivers them.

**Media failures (SWIRL-123).** While streaming, `stream/MediaWatchdog` (pure,
fake-clock tests) runs on the controller's 500 ms tick over
`StreamingPipeline.health()`: when each encoder last delivered a frame (a
`MediaActivity` sink on the fan-out, arrival time on the capture clock), the
camera or encoder error of the current run (`VideoFault`), the microphone
encoder's error, the system's "silenced" flag and whether a call is in
progress (`AudioManager` mode in call / in communication / call screening).

- **Video fails** when no frame came out for 1 s (3 s after a start or
  restart before the first one), or 250 ms after a camera error (disconnected
  or evicted by another app, device or session error) or an encoder error
  that no frame followed; an error that does not stop the frames is ignored.
  So a frozen picture shows within 1.5 s. No usable encoder on the phone is
  shown and never restarted.
- **Audio fails** when the microphone encoder ended with an error (read
  error, busy, encoder failure) or no audio frame came out for 1 s (5 s after
  a start, which includes the encoder delay measurement). A call in progress
  or a microphone the system silenced for another app is shown as "mic in use
  by a call" / "mic taken by another app" and not restarted (Android gives the
  microphone back; on Android 10+ the encoder sends silence meanwhile); after
  the call a failed microphone is restarted at once. The app does not request
  audio focus: focus is about playback, and taking it would pause or duck the
  streamer's other audio; the cases where another app or a call takes the
  microphone are covered above.
- **Restart:** only the failed half (`restartVideo`: camera and video
  encoder, at the current bitrate, preview kept, recording stopped; the new
  encoder opens with CONFIG + keyframe and a keyframe is requested too;
  `restartAudio`: microphone and AAC encoder, the mute switch kept). The
  fan-out, its sinks, the sender and the session stay. The first restart
  0.5 s after the failure; each next one after the previous restart's start
  grace (or as soon as it failed with an error) plus 1, 2, 4, 8, then 10 s.
  It keeps trying while the stream runs; once a restart did not help, the
  status says "restart failed (n×), retrying". A half is back when it
  delivers a frame again; the backoff resets after 10 s of health.
- **Camera free again (SWIRL-168).** While a stream runs the app listens to
  `CameraManager.AvailabilityCallback` (`media/camera/CameraAvailability`).
  When the camera the video uses is reported available while video is
  failed with a camera problem, the watchdog restarts video at once
  instead of at the next backoff step ("camera available again, restarting
  video now"). A report during a running restart is kept: if that restart
  fails, the next one follows at once. An early restart counts for the
  backoff like any other, and after one, further reports are ignored until
  a restart on the normal backoff has started or video was healthy for
  10 s. One exception (SWIRL-340): if that early restart's run lost the
  camera and the report came after the loss, one more early restart
  follows (at most 2 in a row). So a camera that reports available but does not open still backs
  off (our own close of a camera also makes Android report it available).
  Encoder errors and audio ignore the reports. Measured on the S24
  (2026-11-23, Samsung camera app held open): without video for 5.8, 8.9
  and 12.8 s for holds of 5, 8 and 12 s (before: 10.1, 10.4 and 18.8 s);
  video was back 0.5 to 0.7 s after the report.
- **Audio is not held for failed video (SWIRL-169).** `CaptureOrderMerger`
  holds a frame up to 200 ms for the other lane. While the video half is
  known failed (`MediaWatchdog.videoDown`: from "video failed" until a
  restart begins, and again from a failed restart until the next one) the
  controller marks the video lane inactive (`ProtocolSink.setVideoActive`),
  so audio goes out as it comes; the lane is active again before a restart
  can deliver, so the restarted video is ordered against audio as usual
  (audio released meanwhile was captured before the restart began, the new
  camera's frames after it). Before this every audio frame waited the full
  200 ms for the whole outage, and after 8 to 10 s the ingest's playout
  clock (smallest `arrival − capture_ts` of 10 s) took that for drift and
  warned "clock drift exceeds playout slew limit" (offset error 174 to
  188 ms). (Since SWIRL-189 the playout clock holds through such a lift
  instead, §4.5.) A camera switch is no failure and still holds. Late frames
  remain possible when video comes back without a restart (a stalled
  camera resuming, a switch made during a failure): they go out at once
  and are counted (`late` in the "stopped session" line). Measured on the
  S24 (2026-11-23): camera outages of 12.8 s and 61.1 s, no warning,
  `late 0` on the phone, `lost=0 late=0` at the ingest.
- **Camera switch vs watchdog (SWIRL-107/108 with SWIRL-123).** A switch
  to another camera (or a front-camera mirror change) pauses the frames on
  purpose: the pipeline reports its request time
  (`MediaHealthSample.videoSwitchStartedUs`), and for the start grace (3 s)
  after it a missing frame is no failure and no restart is started (a
  restart from an earlier failure waits too); a switch that hangs fails by
  the normal rules after the grace and is restarted. A switch with an
  encoder restarts the video half (the encoder is recreated, see §3.3): the
  old run is marked from the request while camera and encoder stop, and the
  new run is marked from its start, so the switch gets the grace even when
  the old camera is slow to close; it is not counted as a watchdog restart
  and the status line stays "connected". Errors of the camera closed for a switch (and
  of its sessions) are logged, not reported as a `VideoFault`; an error of the
  new camera still counts at once. Every restart (start, watchdog, switch)
  opens the camera the streamer chose at its zoom (`CameraSelection`), with
  that camera's stabilization and the live mirror setting, at the newest
  bitrate (already capped by the maximum; a `setBitrate` during the restart
  is applied to the new encoder). Switches, both restarts, start, stop,
  previews and recording hold one pipeline lock, so a switch and a watchdog
  restart run one after the other; nothing under it waits for a thread that
  takes it. Audio and the mute are untouched by a switch.
- **One status line** (screen card, notification, stats "state"), first
  match wins: (1) a video failure ("no video: camera disconnected (in use by
  another app?), restarting"): the picture is frozen and only the streamer
  can free the camera; (2) session recovery (SWIRL-132); (3) the sender
  state. "connected" therefore only shows while fresh video goes out to an
  answering session. Audio problems and the mute follow as a second part
  ("connected · no audio: microphone failed (...), restarting · mic muted ·
  12:34"), so the line can say both. The notification is reposted at once on
  every change of either part. The screen shows the line red while anything
  in it is a problem, and the stats count restarts per half. The live view
  and the dark screen show the same failures as a banner in plain words
  ("No video", "No sound"; `troubleBanner`).

Android audio (SWIRL-17, `media/audio/`):

- **Capture:** `AudioRecord` from `MediaRecorder.AudioSource.CAMCORDER`,
  16-bit PCM, 48 kHz stereo; else 48 kHz mono, 44.1 kHz stereo, 44.1 kHz mono
  (the screen says when a fallback is used). Buffer: the larger of 2 × the
  minimum and 1 s (else 500 or 200 ms if the device refuses), so short system
  stalls do not overrun it. A capture thread at `THREAD_PRIORITY_URGENT_AUDIO`
  does nothing but blocking reads of 1024 frames (one AAC access unit) into a
  pool of 64 preallocated chunks (~1.4 s), timestamps them and hands them to a
  separate encoder thread (`THREAD_PRIORITY_AUDIO`) that drives MediaCodec and
  the sink; it never waits for the encoder and allocates nothing per read. If
  the encoder falls a whole pool behind, the oldest queued chunk is dropped
  and counted ("dropped by us"); chunks keep their own timestamps, so the AAC
  stream has a hole there and stays in sync. Real AudioRecord overruns are
  detected separately from the anchors (below) and counted; the Camera test
  screen shows both. (A 30-min S24 test with one thread doing both lost
  ~13 ms three times under system load.) RECORD_AUDIO is a runtime
  permission; without it, or when the microphone fails (busy, read error),
  video runs alone and recordings are video only. Android 10+ reports a mic
  silenced for another app; the screen shows it.
- **Encode:** MediaCodec `audio/mp4a-latm` AAC-LC (`AACObjectLC`), 128 kbit/s by default
  (96/128/160 setting, read once at each stream start, SWIRL-312),
  same rate and channels, the platform's first encoder for the format (in
  practice the AOSP software encoder `c2.android.aac.encoder`; software is
  fine for audio). The `BUFFER_FLAG_CODEC_CONFIG` buffer (or the output
  format's `csd-0`) is the AudioSpecificConfig → `AUDIO_CONFIG`; every other
  buffer is one raw access unit → `AUDIO` (an ADTS header would be stripped).
- **Capture timestamps** (`AudioTimestamper`): a PCM buffer's timestamp is the
  BOOTTIME capture time of its first sample, from a linear model over the
  running frame count. `AudioRecord.getTimestamp(ts, TIMEBASE_BOOTTIME)` after
  every read gives an anchor (framePosition ↔ BOOTTIME); anchors that put the
  data after the read returned, or more than the AudioRecord buffer + 0.5 s
  (at least 1 s) before, are rejected. Until
  the first valid anchor (at most 500 ms) buffers wait and are then stamped
  retroactively; after that, without anchors, the fallback is "read return
  time − buffered duration" (the earliest over 2 s, which removes scheduling
  jitter but not the input latency, so on its own it is late by the input
  latency; see "Read-time fallback" below for how it is corrected). Every second the
  model is compared with a fresh measurement: the slope follows the measured
  audio clock drift (sample clock vs BOOTTIME, over the longest clean
  baseline), the phase error is slewed out over ~2 s at most 0.5 %
  (5000 ppm), and a measurement more than 10 ms late (lost samples after an
  overrun) steps forward once. Timestamps never go backwards and never jump
  except for that gap. Overruns: the anchors' BOOTTIME of client frame 0
  (`time − framePosition / rate`) only moves with drift until the device
  loses samples, then jumps forward by the lost time; a jump over 3 ms that
  holds for 1 s (and 3 anchors) counts as an overrun (the S24 anchors show
  transient +3 ms excursions of ~0.4 s, which are not losses). On the
  BOOTTIME path one late anchor is not enough for the step (SWIRL-191): the
  S24 now and then delivers an accepted anchor 10–11 ms late without losing
  a sample (SWIRL-104: one in 35 min; later 11 ms two minutes into a clean
  stream), and the old immediate step made audio 10+ ms late for seconds.
  So a measurement more than 10 ms late holds the update: it is retried on
  every read, the first anchor back on the model does it, and a short
  excursion moves nothing. The step happens only when the overrun detector
  confirms the loss (about 1 s after it; the first second after the hole is
  stamped early by the lost time, as it was for up to 1 s before), by the
  model's mean error over the confirming anchors rather than one jittery
  anchor. If the anchors stay more than 10 ms late for 2 s (the detector's
  1 s plus one update interval) without a confirmation, the model steps
  anyway. The switch to the BOOTTIME path, the read-time fallback and
  anchors that move earlier are unchanged (logcat `SwirlAudio`: "step held
  until an overrun confirms it", "gone after N ms, not stepped", "stepped
  forward N ms … (overrun)"). The emulator shows ±2 ppm drift and 11 ms
  input latency.

  **Read-time fallback and path changes** (SWIRL-191). While anchors are
  valid, the timestamper learns the offset between the two models: anchored
  minus read-time, about minus the input latency (averaged over ~1 s of
  reads; not while the anchors jump, and not for 2 s after a confirmed
  overrun, because the 2-s read-time window lags behind a loss). When
  `getTimestamp` fails for 5 s and the fallback takes over, it adds that
  offset: the fallback stays on the anchored timeline instead of jumping
  late by the input latency (before SWIRL-191 that was a step of the full
  latency, e.g. 40 ms, whenever the latency was over 10 ms). Whatever
  difference is left between the model and the new path's measurement, in
  either direction (fallback → BOOTTIME too), is slewed like any phase
  error (5 ms/s at most), never stepped, however large; until the model is
  back within 10 ms of the measurement only an overrun the anchors confirm
  is stepped. Keeping the offset was
  chosen over only slewing the offset change: slewing alone ends up late by
  the whole input latency for as long as the fallback lasts, the kept
  offset is off only by how much the latency changed meanwhile (in the unit
  tests: under 0.2 ms with 40 ms between the models, at 0 and ±80 ppm).
  Drift is only estimated from measurements within 10 ms of the model, so a
  measurement still being slewed to does not bend the slope. With no anchor
  ever, the fallback stays late by the input latency: the platform has no
  reliable latency figure to subtract (`AudioRecord.getMetrics()` with
  `MetricsConstants.LATENCY` exists only from API 28, the app's minSdk is 26,
  and the key is deprecated since API 29; there is no other per-stream input
  latency API), and no per-phone table is used. One info line per path
  change (rate-limited: the first 20, then every 100th) gives the offset
  between the models and what is slewed: "read-time fallback, anchored minus
  read-time model -40.0 ms (kept), model off by 0.0 ms: slewed, not stepped
  (#1)", "BOOTTIME getTimestamp (was READ_TIME_FALLBACK), anchored minus
  read-time model -40.1 ms, model off by … ms".

  **Measured input latency S24 / S21: to be measured (SWIRL-191).**

  **Microphone route changes** (SWIRL-191). `AudioRouteWatcher` registers an
  `AudioRouting.OnRoutingChangedListener` on the `AudioRecord` (API 24; main
  looper). When the routed input device changes (wired or Bluetooth headset
  plugged in or out) it logs the device type only ("audio route changed:
  wired headset", no names or addresses) and the capture thread calls
  `AudioTimestamper.onRouteChanged` before its next read. The new route can
  have another input latency, and the HAL can report its anchors with
  another offset or lose them for a while. For 10 s after the change (long
  enough to lose the anchors for 5 s and run the fallback's first updates):
  a forward jump of the anchors is a loss only as far as the read times
  ("read return − buffered duration", earliest since the jump began vs. the
  earliest of the window before) jumped too. Lost samples move both; a new
  latency report moves only the anchors. That loss is counted as an overrun
  and stepped once confirmed (as above, about 1 s after the change); the
  rest of the jump is a new anchor offset and is slewed to (30 ms take
  ~8.5 s: 1 s overrun check, 5 ms/s, then the 2-s phase horizon's tail).
  Anchors that move earlier are slewed as always. A loss that falls together
  with an earlier anchor shift shows only as far as the anchors still
  moved forward (−30 ms shift with 50 ms lost: 20 ms counted and stepped).
  On the read-time fallback, which cannot tell a loss from a longer
  latency, nothing is stepped in those 10 s. The anchored minus read-time
  offset is learned anew (after 2 s, when the read-time window holds only
  the new route). Logcat `SwirlAudio`: "route change on BOOTTIME_TIMESTAMP,
  anchored minus read-time model was … ms, re-learning (#n)", "audio anchors
  moved … ms at a route change, read times … ms: … ms of samples lost …, the
  rest is slewed", "slewing … ms". A callback that arrives more than ~1 s
  after the anchors jumped is too late: the jump is then judged as a normal
  overrun.

  **Mic delay per external microphone** (SWIRL-197). Some external mics
  deliver their sound later than `getTimestamp` knows: the delay is after
  the point where the anchor is measured (measured: SteelSeries Arctis Nova
  Pro Wireless base station on USB-C, "USB headset", ~50-70 ms, audio late
  vs. picture), so the app cannot see it. A setting holds that delay in ms
  per input device: key = device type + product name ("USB headset / Arctis
  Nova Pro Wireless"; never a serial or address), default 0, 0..500 ms,
  app-private SharedPreferences `swirl_mic_delay`. Only USB and wired
  inputs (`TYPE_USB_HEADSET`, `TYPE_USB_DEVICE`, `TYPE_USB_ACCESSORY`,
  `TYPE_WIRED_HEADSET`) and, since SWIRL-115, Bluetooth (`TYPE_BLUETOOTH_SCO`,
  `TYPE_BLE_HEADSET`, keyed by type only: "Bluetooth SCO", "BLE headset",
  because a Bluetooth name is user-given and never stored or logged) have
  one; the built-in mic and others always run with 0. `MicDelayControl` takes the routed device from
  `AudioRouteWatcher` (at start and at every route change) and requests its
  delay; while capture runs it re-reads the current device's setting every
  250 ms, so an edit on the stream test screen applies within a second.
  `AudioTimestamper` subtracts the delay from its **output** only, never
  from the model: slewing, steps, the step hold and the overrun detector
  see the same anchors as without it. A change takes effect at the first
  frame of the next read (at a route change: the read at which
  `onRouteChanged` re-learns the anchor offset), as one step, not slewed:
  smaller (external mic → phone) steps the output forward (a gap of the
  difference, like an overrun's); larger (phone → external mic) would move
  timestamps back, because the new mic's first frames cover time the old
  mic's last frames already covered, so those buffers are dropped until one
  starts at or after the end of the last stamped buffer (60 ms: 3 chunks of
  21.3 ms dropped, a 4 ms gap). `capture_ts` stays strictly increasing
  without overlap; neither case counts as a model step or a clamp. Logcat
  `SwirlAudio`, one line per route change: "mic delay: 60 ms for USB
  headset / Arctis Nova Pro Wireless", "mic delay: 0 ms (phone, no delay
  setting)", plus the timestamper's "mic delay 60 ms (was 0) from frame …:
  dropping buffers up to the last stamp, not stepped back" / "stepped
  forward 60 ms". The stream test screen's debug controls show "Mic: <type>
  / <product>" (the running capture's route, else the input Android would
  likely use: USB, then wired, then the phone) with a "Mic delay (ms)" field
  and Save for an external mic, or "Mic: phone (no delay setting)". The
  value is found by ear or with the OBS A/V test; there is no measuring aid
  in the app.

  **Measured A/V offset per input** (SWIRL-115/197, S24 Ultra, 2026-12-05,
  sync video on the PC monitor, ingest SRT output, 15–25 s per state, audio
  minus video, + = audio late; the rig's screen jitter adds about ±15 ms):
  phone mic (`CAMCORDER`) about +11 ms, the same with noise reduction on
  (+12 ms) or off; Bluetooth SCO (Arctis Nova Pro Wireless) +43 ms with
  delay 0, +3 to +13 ms with 30 ms set; USB headset (same Arctis, base on
  USB-C) +9 to +26 ms (median +16) with its 60 ms set, so about +75 ms
  without. Suggested start values: Bluetooth SCO 30 ms, this USB headset
  60 ms.

  **Mic choice** (SWIRL-115). A setting (app-private SharedPreferences
  `swirl_mic_choice`, default `AUTO`) picks the input: `AUTO` (as before:
  `CAMCORDER`, Android's routing), phone mic `CAMCORDER`, phone mic
  `UNPROCESSED` (offered only when `PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED`
  is "true"; otherwise `CAMCORDER` with a log line), wired/USB (USB headset,
  USB device, USB accessory, wired headset, in that order) or Bluetooth (SCO
  before LE; API 31+ only). Bluetooth records with source `MIC` for the whole
  run, also after a fallback to the phone mic (the source is fixed when the
  `AudioRecord` is built). It sets the headset as communication device
  (`setCommunicationDevice`, the output of the same type, same address
  first) before recording, and retries at every device or route change while
  that does not hold (refused, or the output not listed yet).
  `clearCommunicationDevice` runs at stop if we set it. After the `AudioRecord`
  is built, `MicChoiceRouting` calls `setPreferredDevice` with the chosen
  input, or null for Android's default when it is absent. A phone choice pins
  a built-in mic only while an external one is attached (`CAMCORDER`: the one
  with address "back" if listed); otherwise null, so the platform keeps its
  back mic or stereo pair. An `AudioDeviceCallback` follows plug/unplug while
  capturing, without restarting the recording. The notice comes from the
  **routed** input (`AudioRouteWatcher`), not from the attached list:
  external choice and the routed type not in the chosen set → `MicNotice`
  "Bluetooth mic not connected, using phone mic" ("disconnected" once the
  chosen mic was routed in this capture; "using USB headset mic" when
  another external mic is routed). That also covers a failed SCO link or a
  refused preference. It shows in the status line (which turns red) and in
  the notification, and clears when the chosen mic is routed again
  (`AudioRouteWatcher` keeps the timestamps continuous across the switch).
  Only the newest `MicChoiceRouting` (a process-wide token) writes or clears
  the notice and the communication device, so an old capture thread that
  stops late after a watchdog restart cannot clear the new run's. The picker
  is on the stream test screen, disabled while live: a change applies at the
  next microphone start. Logcat `SwirlAudio`: "mic choice BLUETOOTH, source
  MIC: preferred Bluetooth SCO" at start, then one line per preference
  change, notice change and communication device attempt (device types only).

  A/V offset per input (measured on S24):

  | Input | A/V offset |
  |---|---|
  | Built-in, `CAMCORDER` | about +11 ms |
  | Built-in, `UNPROCESSED` | not measured yet |
  | USB headset | +9 to +26 ms with delay 60 ms set |
  | Bluetooth SCO | +43 ms with delay 0, +3 to +13 ms with 30 ms set |
- **Encoder delay:** the AAC encoder's decoded output trails its input by
  priming plus look-ahead. Neither the raw protocol stream nor the MP4 carry
  priming info, so decoders (ffmpeg, OBS) play every decoded sample; without
  correction audio would be late by delay / rate (43 ms for 2048 samples at
  48 kHz). `AacDelayCalibration` measures the delay once per encoder and
  format at start: a click at a known sample through the same encoder and an
  AAC decoder; click position minus input position, counted from the first
  sample of the first access unit (the ffmpeg convention: checked with
  ffmpeg on the emulator's dump, both give 2048 for `c2.android.aac.encoder`;
  2048 is also the fallback if the measurement fails). Access unit k then
  presents input frame `1024·k − delay`, and its `capture_ts` is interpolated
  from the recorded input buffers (`AacOutputProcessor`). Encoder output pts
  are not used for the capture time: an encoder that counts samples from its
  first input would drop the drift correction. They are only compared: "encoder
  pts − capture ts" must stay constant (43 ms on the emulator, spread 0).
- **Frames and ordering:** audio frames go to the same sink fan-out
  (`AvFanOut`) as video, serialized by one lock. `AUDIO_CONFIG` precedes the
  first audio frame and a copy (stamped with the keyframe's `capture_ts`) goes
  right before every video `CONFIG`, as in the ingest's fake phone. Video and
  audio encoders have different latencies, so the fan-out is in arrival
  order, not capture order (audio usually arrives first). The SWIRL-18 sender
  feeds it through `CaptureOrderMerger` (§4.5 needs capture order in a mixed
  feed): per-lane queues, release the oldest head once the other lane has
  something queued or has passed that timestamp, video first on ties, at most
  200 ms hold for a stalled lane; it re-places `AUDIO_CONFIG` itself in
  capture order.
- **Recording:** starts at a video `CONFIG`; audio from before it is dropped,
  audio that arrived earlier but was captured after it is kept (1 s
  pre-roll). `video.mp4` has both tracks on one time base (the first video
  frame = 0; MediaMuxer writes audio's later start as an edit list), started
  once both formats are known (video only if no audio config within 2 s).
  `audio.aac` is ADTS for standalone checks; `frames.csv` has audio rows. The
  first audio frame follows the first video frame by 0–21 ms (one access
  unit).
- **A/V sync test:** `scripts/av-sync/` (README): a sync video with a flash
  and a beep every second, filmed from a screen, and an analysis of the
  recording (offset at start/middle/end, mean, stdev, drift).

