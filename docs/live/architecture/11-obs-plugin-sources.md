### 11.3 Source features

- Feed picked from a dropdown (from the StreamWizard account) instead of a
  pasted URL. No stream keys or secrets in URLs.
- Decoding with the libavcodec/libavutil that ship with OBS (SWIRL-27),
  hardware decode with D3D11VA on Windows and NVDEC (CUDA) on Linux
  (SWIRL-439). A per-source **Decoder** setting picks Auto (default; on
  Linux always software, on Windows hardware, falling back to software on
  any hardware error, logged once), Hardware (no fallback, error shown in
  the properties; the only way to NVDEC on Linux) or Software. Video and
  audio go to OBS with timestamp = `capture_ts_us` × 1000 ns on one clock,
  so OBS keeps them aligned. Plugin connections re-stamp `capture_ts` to
  the ingest's release time (SWIRL-26, §5.3); A/V sync within a feed is
  kept. The original capture time comes back through the per-slot
  `CLOCK_MAP` (§4.4, SWIRL-101): per frame the plugin gets the original
  capture time (within 1 ms) and the capture age.
- Presentation (SWIRL-27): `capture_ts` is mapped into OBS's clock
  (`os_gettime_ns`) with one offset per plugin connection, shared by all
  sources and by audio and video, anchored on the first frame's arrival +
  80 ms; since SWIRL-102 the offset follows the drift between the ingest
  clock and OBS's ("Presentation clock follows the drift" below). Since
  SWIRL-190 a source that is late on its own while other sources are on
  the clock (mapped a frame in the last 2 s, no feed reset since) gets
  its own offset on top of the shared one and restarts only its own
  presentation; a source alone on the clock re-anchors the shared clock
  as before. Audio
  went to OBS with these direct timestamps; since SWIRL-175
  it goes on a sample-continuous output timeline resampled onto them
  ("Audio resampled onto its stamps" below). Video is
  unbuffered async: each picture is handed to OBS for the render tick
  nearest the time its audio leaves OBS (mapped time + the audio tick
  phase, once the audio is placed), with a slip hysteresis (`SLIP_BAND_NS`,
  4 ms around the middle between two ticks: within one pass the choice
  changes at most once), so a picture and the audio of its capture time
  leave OBS on the same tick. (SWIRL-27 first handed each picture to OBS
  half a frame before the tick nearest its mapped time; replaced in
  SWIRL-101, see below.) Measured with the 1080p sync fixture through the fake
  phone (2026-11-21, five starts and one mid-recording restart): +0.68 to
  +0.79 ms, stdev ≤ 0.08 ms, drift < 1 ms/10 min, unchanged across
  offline → live. The SRT Media Source from the same stream in the same
  recordings: −20 to −46 ms, stdev 0.08–12.7 ms, drift up to 62 ms/10 min.
  **S24 run (2026-11-21):** HEVC 1080p over Wi-Fi, the S24
  filming the sync video on the monitor, 3 min, 175 flash/beep pairs per
  path in one recording (3 false detections, at the same moments in both
  paths, left out): plugin +20.7 ms, stdev 11.5 ms; SRT Media Source
  +29.2 ms, stdev 7.7 ms; drift +22 ms/10 min on both (the phone's, not
  the path's). The plugin is 8 ms closer to sync on average, with 4 ms
  more spread, both within one frame. The extra spread is probably the
  rounding of the phone's uneven frame times to OBS ticks (the fake
  phone's exact 30 fps gives 0.07 ms); resolved in SWIRL-101 (next
  bullets).
- **Tick rule** (SWIRL-101). Why: analysis of the S24 run of 2026-11-21.
  With a camera off OBS's rate (S24: 30.014 fps) the picture → tick
  rounding sweeps a whole frame interval (uniform quantisation, 9.6 ms
  stdev: the floor for any frame-based path with fixed audio; the SRT
  Media Source has it too). The old rule centred that window on the first
  picture's tick phase, a random −16.7..+16.7 ms per start. In that run 21
  of 168 flashes were one tick later than on the SRT source, which was the
  "4 ms extra spread" (same-tick pairs differ by a constant 4.4 ms;
  corrected, the run would read about +24.7 ms, stdev 7.4, against SRT
  +29.3 / 7.3). Audio cannot follow the picture phase: OBS replaces audio
  timestamps within 70 ms of the expected one (`TS_SMOOTHING_THRESHOLD`)
  and re-places audio on larger jumps, so the picture follows the audio.
  Harness (150 s at 30.014 fps, ±0.5 ms jitter): before, mean +13.7 ms,
  range −2.7..+31.5, 22 collisions and 20 repeats per 2 slips; after, mean
  −0.27, range −17.2..+16.4, 2 collisions, 0 repeats. Live fake phone
  (2026-11-22): exact 30 fps −0.16 ms, stdev 0.08 (unchanged, also across
  offline → live); 30.014 fps ±0.5 ms: new −0.16 ms mean, range
  −16.0..+17.7; old +12.1, range −7.7..+30.7. The S24 confirmation run is
  still to do.
- **No early pictures: back-pressure** (SWIRL-177). Why: decoded pictures
  wait in a pending list until half a frame before their tick, and when
  8 were waiting the oldest went to OBS at once. Unbuffered async video
  shows a picture at the next tick whatever its timestamp, while OBS
  plays audio on its timestamp, so from about 8 frame intervals + the
  half-frame lead of slack (≈ 290 ms at 30 fps, minus the audio tick
  phase) video ran early and A/V went audio-late by ≈ slack − 294 ms.
  Seen on 2026-11-24 with Larix over SRT: slack min 75 → 421 ms in
  11 min (the ingest's SRT input slewing its delay up), plugin A/V +8 →
  +89 ms in 3 min, with the ingest's stamps proven aligned. Our phone
  runs had 68–90 ms with a slow creep, so long streams could get there
  too. Now, while `SWIRL_MAX_PENDING` (8) pictures wait and the oldest is
  not due, video (frames and `VIDEO_CONFIG`s, in order) stays encoded in
  the decode queue; audio and its config are taken past it and go to
  OBS at once. When the oldest picture goes, the next frame is decoded,
  about 8 frames before its own tick, and scheduled by the unchanged
  tick rule. Below 8 frames of slack nothing is held: tick rule, slip
  band, audio phase, re-anchoring and late handling behave as before.
  - Why not a bigger pending list: pending pictures are software copies
    (hardware pictures are downloaded with `av_hwframe_transfer_data`
    first), so they hold no D3D11VA surface, but 3.1 MB each at 1080p
    NV12 (12 MB at 4K): up to the 1.08 s re-anchor window at 60 fps
    that is ~65 pictures, ~200 MB per source. Held encoded frames are
    20–100 KB each, inside the queue's existing caps (2 s of media, 1024
    items, 32 MB; past them the existing overflow: flush, wait for a
    keyframe).
  - Bounds: at most 8 decoded pictures (`pending_max` in the stats).
    Slack up to the re-anchor window (80 ms + 1 s; e.g. a clock step
    just under it): never early, up to ~1 s of video held encoded.
    Beyond it: re-anchored, as before (clock anchors). The pending array
    has 8 more slots for pictures one packet may still produce; only a
    decoder emitting more than that at once forces the oldest out,
    counted as `early_pictures` when OBS then shows it on an earlier tick
    than its own.
  - Slack and the clock-jump check count from when the frame was first
    held, so a hold does not hide the slack (`slack min` stays what the
    feed arrives with). Stats `early_pictures`, `held_pictures`,
    `pending_max`; the 10 s log line shows `late pictures N, early
    pictures N, held pictures N`. Slack above 8 frame intervals for 10 s
    logs one warning per feed start (`picture slack … for 10 s`): sync
    holds, but the feed is later than it needs to be (latency from
    upstream).
  - Tests: `swirl-decode-test` slack cases at 300, 500, 700 and 1050 ms
    and 80 → 700 ms rising (`--slack <start> <end> <s>` for one run): all
    pictures on the tick of their audio (±1 ms), 0 late, 0 early, audio
    reaching OBS ≤ 4 ms after its push, at most 8 pictures waiting, no
    re-anchor, the warning once in the 12 s run. The old code in the same
    harness: 142 of 150 pictures shown 33 / 233 / 433 ms early (audio
    late by that) at 300 / 500 / 700 ms. Model `plugins/obs/tools/plugin-presentation-model.py`
    (before/after side by side, + = audio late): Larix-like slack 302 ms
    rising 0.4 ms/s
    with ramping stamps +41.0 ms mean (up to +103) before, −2.5 ms (the
    stamps' own ramp, as at normal slack) after; 11 min of slack rising
    0.5 ms/s +19.1 (up to +100) before, 0.0 after; constant 500 / 700 /
    1050 ms +200 / +400 / +767 before, 0.0 after.
  - OBS (2026-11-26): Larix feeds no longer produce high slack (SWIRL-165
    "Plugin feed", §5.3: 58–78 ms on an S21, also with the Larix delay
    ramp rebuilt on the SRT input). So the proof used the test-only
    setting below: ffmpeg SRT sender into the Docker test stack, 8 min,
    `fault_present_delay_ms` 0 for 60 s, then +2 ms/s to 600 ms, then
    600. Slack min 30 → 677 ms; 0 early, 0 late pictures, no re-anchor,
    the slack warning once (at 295 ms); plugin A/V −2.2 ms mean (SD
    10.7, −24…+17 ms; the old code would have put audio ~380 ms late at
    the end); no freezes.
  - High slack in OBS without such a feed: a fault-injection build
    (`SWIRL_FAULT_INJECTION`, tests only) takes the source setting
    `fault_present_delay_ms` (0–900, live via obs-websocket
    `SetInputSettings`). It presents that source's audio and pictures that
    many ms later than the presentation clock would, so the slack rises
    by as much; the clock-jump check does not count it, so it never
    re-anchors. Ramp it in small steps (2 ms every second): the audio
    follows by resampling (up to about 3 ms/s; faster, it is re-placed),
    and pictures sit on the tick nearest their audio (within half a
    frame while the delay moves, as for a camera off OBS's rate); at a
    constant delay that offset stays put, 0 when the delay changed by
    whole frames (600 ms = 18 at 30 fps). `swirl-decode-test` ramps it 0 → 600 ms in 20 s and
    300 → 340 ms at 2 ms/s (`--present <start> <end> <ms/s>` for one run).
- **Audio placed at its own timestamp** (SWIRL-184). Why: the reset the
  plugin used before re-placing audio does not do what it was meant to.
  What OBS 32.1.1 does (libobs `obs-source.c`):
  - `source_output_audio_data` (1572–1660): a timestamp within 2 s of
    `os_gettime_ns` is "direct": `timing_adjust = 0, timing_set = true`
    at once. Then, with `next_audio_ts_min` set (the end of the previous
    frame), a timestamp less than 70 ms (`TS_SMOOTHING_THRESHOLD`) off it
    is replaced by it; only from 70 ms on is a frame placed at its own
    timestamp. The same 70 ms decide push-back vs. placement against
    `next_audio_sys_ts_min`, and over 2 s off that one the frame is
    re-anchored on its arrival time.
  - `obs_source_set_async_decoupled(true)` (5620–5632) sets `timing_set =
    false` and calls `reset_audio_data(0)` (1460–1470): buffer,
    `audio_ts` and `next_audio_sys_ts_min` cleared, **not**
    `next_audio_ts_min`. Our timestamps are direct, so `timing_set` is
    back with the next frame and the smoothing runs against the old
    chain: after every presentation restart (feed reset, clock re-anchor,
    another source's re-anchor) and when provisional audio got the first
    picture's tick phase, a shift under 70 ms (re-anchor shift + phase
    change + 21.33 ms per frame dropped while waiting for a phase) was
    swallowed, and audio stayed off by it until the next placement OBS
    honoured. The provisional → placed step (shift = the tick phase,
    ±16.7 ms) was always swallowed.
  - The rule now (`swirl_audio_place_*`, `swirl-media.c`): the plugin
    mirrors `next_audio_ts_min` (the same smoothing on the timestamps it
    hands over). A re-placement (restart, first picture) drops audio
    frames until one is at least 75 ms (70 + 5 ms margin for the mirror)
    off that chain and not behind OBS's play position
    (`obs_source_get_audio_timestamp`: a mix tick ahead of it; right after
    the reset, when it is 0, not before now). That frame goes to OBS right
    after the decoupled reset: both of OBS's 70 ms checks then let it
    through, the buffer is empty and `audio_ts` 0, so OBS places it at its
    own timestamp. Cost: at most ⌈(75 + 70) / 21.33⌉ = 7 frames (149 ms)
    of audio, on top of the buffer the reset clears (the lead, ~90 ms);
    nothing for shifts of 75 ms or more. No audio is ever placed behind
    OBS's position (OBS would add audio buffering, i.e. latency, for every
    source: `obs-audio.c` `add_audio_buffering`). Pictures are not
    touched: their tick rule uses the audio tick phase, which is unchanged
    by dropping, so the picture/audio relation holds from the placed frame
    on. Monitoring and filters see a short gap in the timestamps, no fake
    frames. Not used: `obs_source_set_sync_offset` (the user's setting,
    saved in the scene collection) and dummy frames to move the chain
    (they go through the user's filters and the monitoring delay buffer).
  - Log: one line per re-placement, `source '<name>': audio re-placed
    (<restart|first picture>): shift <±ms> from OBS's audio timeline, late
    <ms>, <n> frames (<ms>) dropped`; stats `audio_replaced`, and the 10 s
    line has `audio re-placed N` after `clock anchors N` (since SWIRL-102
    with `clock slew …` between them).
  - Tests: `swirl-decode-test` stubs drive a model of OBS's audio path
    (`plugins/obs/tests/obs_audio_model.c`: the two smoothing checks,
    placement / push-back, the decoupled reset, the mixer with its
    underrun rule, `discard_if_stopped` and added buffering, with the
    libobs line numbers) that records where each frame is really mixed.
    Restarts with the audio 5, 21, 43, 66, 69, 71 and 150 ms off OBS's
    chain, both ways, and provisional → placed at ±12 ms tick phase: every
    frame after the restart plays within 1 ms of its timestamp, OBS moves
    no timestamp, no buffering added (`swirl-decode-test <fixtures>
    --audio` runs only these). The old code in the same harness: every
    shift under 70 ms played off by exactly the shift (32 of 32 frames),
    ±71 / ±150 right, −150 made OBS add 2 ticks of buffering; provisional
    → placed off by ∓12 ms. Not yet run in real OBS.
- **Late audio re-placed** (SWIRL-103). Why: a stall of the decode or
  client thread, or frames released late, longer than the audio's lead
  (~63–97 ms) made OBS underrun, and audio stayed late by a tick per
  underrun tick. Measured on the S24 with the uplink squeezed to
  400 kbit/s three times: plugin A/V +2 → +22 → +40 → +50 ms, for minutes.
  What OBS 32.1.1 does (`obs-audio.c` `discard_audio`, 223–313): when
  the source's buffer holds less than one mix tick at its tick, `audio_ts
  = ts->end` and the data stays: everything after plays a tick (21.33 ms
  at 48 kHz) later; later frames are appended (`source_output_audio_data`
  push-back, `obs-source.c` 1617–1624, 1651–1652) without a look at their
  timestamps. Each further underrun tick adds one. Two more ticks with no
  new data at all and `discard_if_stopped` (182–219) clears the source;
  the next frame is then placed at its own timestamp, which is in the
  past, so OBS adds audio buffering (`add_audio_buffering`: "adding N
  milliseconds of audio buffering"), i.e. latency for every source, and
  drops what falls into the added ticks. So frames trickling in (the
  squeezed uplink) give the lasting offset; one hard stall gives a
  dropout plus more global latency.
  - The rule: before each audio frame the plugin reads OBS's play
    position for the source (`obs_source_get_audio_timestamp`, plus the
    source's sync offset) and compares it with where OBS will put the
    frame (the mirrored chain, §"Audio placed at its own timestamp").
    Without an underrun the position never passes that place: what OBS
    plays next is always before the end of what it got, however much of
    the lead jitter eats. Past it, the frame is late: dropped, and a
    re-placement starts (reason `late audio`): frames are dropped until
    one is a tick ahead of OBS's position and 75 ms off OBS's chain, which
    goes to OBS after the decoupled reset and is placed at its own
    timestamp. When OBS has no position (it cleared the source), a frame
    before now counts as late. So the offset returns to its value before
    the stall, with a dropout of about the stall − the lead + up to
    75 ms, and OBS never adds buffering for it. Late audio for 500 ms in a
    row (`SWIRL_AUDIO_LATE_REANCHOR_NS`: the feed stays later than the
    clock allows, e.g. audio only, where no late pictures re-anchor it)
    re-anchors the clock (`presentation clock re-anchored ... (audio
    late)`).
  - Log: the re-placement line (`audio re-placed (late audio): shift …,
    late <how far OBS was past>, <n> frames (<ms>) dropped`); stats
    `audio_late` (frames dropped as late, also in `dropped`), and the
    10 s line has `audio re-placed N, audio late N`.
  - Fault injection (tests only): builds with `SWIRL_FAULT_INJECTION`
    (CMake `-DSWIRL_FAULT_INJECTION=ON`; Windows:
    `SWL_CORE_FEATURES=fault-injection scripts/obs-plugin/windows-cross-build.sh`,
    which also turns on the core's) take the source setting
    `fault_decode_stall_ms` (not in the properties; set it with
    obs-websocket `SetInputSettings`, e.g. `{"fault_decode_stall_ms":
    200}`): the source's decode thread stalls once for that long (logged:
    `fault injection: decode thread stalls for 200 ms`); the setting goes
    back to 0, so each set fires once. SWIRL-190 adds
    `fault_decode_delay_ms`: video of that source decoded that long after
    its arrival until set to 0 again (at most 1000 ms; audio passes it),
    for a slow decoder or the two-source run. The load log says the build
    has fault injection.
  - Tests (`swirl-decode-test`, same OBS model): a decode-thread stall of
    150, 200 and 300 ms, a 200 ms fault-injection stall and a half-speed
    release for 300 ms (frames dribbling in, up to 150 ms late): every
    mixed sample afterwards within 1 ms of its timestamp, no buffering
    added, one re-placement; stalls of 40 and 60 ms and a half-speed
    release for 100 ms (up to 50 ms late): no late frame, no
    re-placement. The old code in the same harness: the half-speed release
    left 62 frames +42.7 ms late for good; the hard stalls made OBS clear
    the source and add 3 / 4 / 9 ticks (64 / 85 / 192 ms) of buffering.
    The model also checks itself: a pause of 140 ms plays the rest
    +42.7 ms late, one of 300 ms clears and adds buffering. Not yet run in
    real OBS.
- **Audio resampled onto its stamps** (SWIRL-175). Why: OBS replaces an
  audio timestamp within 70 ms of its own sample-continuous chain and
  re-places audio only on larger jumps, while pictures are shown by their
  timestamps. So whenever the audio stamps run faster or slower than 1 s
  per 48000 samples (the phone's sample clock against the ingest's
  release clock; since SWIRL-102 also the slewing presentation clock), A/V
  drifted by up to 70 ms and then jumped. The ingest hid that with whole
  AAC frames dropped or inserted (§5.3 "Audio stamps", `continuous`):
  audible 21 ms steps, measured in OBS at +500 ppm as a −21 ms A/V step
  every 43 s. Now the plugin does it (`src/swirl-resample.c`, the loop in
  `swirl-media.c`), between the AAC decoder and `obs_source_output_audio`:
  - *Output timeline:* the timestamp handed to OBS is sample-continuous:
    the first frame after a placement at its own stamp (mapped + audio
    tick phase), then the previous + samples handed / rate. OBS never has
    anything to smooth. The placement rule ("Audio placed at its own
    timestamp", "Late audio re-placed", `reset_obs_audio`) works on these
    timestamps unchanged; every (re-)placement starts a new timeline at
    the placed frame's own stamp.
  - *Loop:* error = input stamp of the next sample to be output (the
    frame's stamp minus what the resampler still holds) − the output
    timeline. PI on that error low-passed over 1 s: 0.2 ppm per µs
    (0.2/s), integral 0.01/s² (critically damped), a dead band of 50 µs
    (whole-µs stamps keep the ratio at exactly 0), ratio limited to
    ±3000 ppm (a pitch change of 0.3 % at most; anti-windup at the
    limit). The drift estimate (the integral) carries over a re-placement
    for late audio or a jump; a presentation restart starts it at 0.
  - *Jumps:* an error past 50 ms for 250 ms of audio in a row is not
    followed (the ratio stays at the drift estimate) and then re-places
    the audio at its own stamp (reason `timestamp jump`, logged as `audio
    timestamps <±ms> off the output timeline for <ms> ms: re-placing`).
    Single outliers and ingest silent-fill bursts (frames arriving
    together, stamped one frame apart before the next real frame) do not
    trigger it: only stamps count, not arrival. Errors under 50 ms are
    absorbed (a 40 ms step in about 30 s, at the limit).
  - *Engine:* libswresample, which OBS ships (`swresample-5.dll` in OBS
    32.1.1 for Windows, `libswresample.so.4` on Ubuntu; libobs links it
    itself): same format, layout and rate in and out, `SWR_FLAG_RESAMPLE`,
    the ratio set every frame with `swr_set_compensation(delta, 10^7)`
    (0.1 ppm steps). It is switched in only when the ratio first leaves 0:
    until then frames pass bit-exact, 1024 samples in and out, so
    sample-continuous stamps (SRT input feeds, the ingest's `continuous`
    mode) are not touched. Switched in, it holds 17 samples (0.35 ms, part
    of the error), its filter (32 taps, cutoff 0.97 of Nyquist) changes the
    signal by about −96 dBFS at ratio 0, and it is primed with the last 64
    samples that went out unchanged, so the switch has no transient. It
    stays in until the next placement. No own resampler: libswresample
    meets the limits (0.35 ms latency, 0.1 ppm steps, no glitch at ratio
    changes, tests below); only bit-exact pass-through needed the
    switch-in.
  - Pictures are untouched: `audio_phase_ns`, the tick rule and the slack
    logic are as before.
  - Off switch for A/B measurements: `SWL_PLUGIN_RESAMPLE=0` in OBS's
    environment (read when a source's pipeline is created) hands every
    frame at its own stamp, as before.
  - Stats and log: the 10 s line has `resample <ppm> ppm (mean <ppm>),
    audio ts error <±ms> ms (max <ms>), ts jumps N` after `audio late N`
    (`, pass-through` in the parentheses while libswresample is not in;
    `resample off` with the off switch); jumps also count in `audio
    re-placed`. The load line names the libswresample version.
  - Tests: `swirl-media-test` simulates the loop (ideal resampler, no real
    time, 5–10 min each): ±500 / ±300 / +80 ppm steady state within
    0.12 ms, the ratio at the drift ±0.0 ppm over the last minute, start
    transient 2.05 ms at ±500 ppm; ±2 ms jitter per frame at 0 ppm: ratio
    within ±85 ppm (stdev 18) after the first 30 s (the timeline starts at
    the first frame's jittered stamp: up to ~350 ppm for a few seconds),
    mean error +0.003 ms; a 10 ms step either way, also at 300 ppm: back
    within 2 ms in 6.2 s, at most 1950 ppm, no re-placement; slewed back
    at 5000 ppm (the phone's `AudioTimestamper`, §3.4): within 2 ms after
    1.4 s; slewed back at only 500 ppm (harder): within 3.3 ms, within
    2 ms after 21.5 s; whole-µs sample-continuous stamps: ratio exactly 0,
    every frame 1024 samples, error ≤ 1 µs; ±60 and 200 ms jumps: re-placed once,
    250 ms after the jump, the ratio meanwhile at the drift estimate; a
    10-frame silent fill released 8 ms off: no jump. `swirl-decode-test`
    runs the real libswresample in simulated time (`--resampler` alone):
    whole-µs stamps bit-exact pass-through; +500 / −300 ppm for 5 min:
    error ≤ 0.12 ms after 60 s, a 997 Hz sine at SNR ≥ 83 dB in every
    1024-sample window (also across frame boundaries), its second
    difference never above the sine's own (no click), 9973 Hz ≥ 63 dB;
    switched in after 20 s of pass-through: 83 dB, no transient. End to
    end (real time, the OBS audio model, video at the same drift; `--drift`
    / `--drift-bursts` / `--drift-off <ppm> <s>`), 5 min each: +500 ppm
    the audio OBS plays within 0.14 ms of its stamps after the first
    minute (mean −0.06 ms), ratio +500.6 ppm; −300 ppm with a burst of
    4 audio frames every 10 s within 0.09 ms, ratio −300.7 ppm; both: OBS
    moved no timestamp, placed the audio once, no buffering, no
    re-placement, no jump, every picture within half a frame of its audio.
    The same +500 ppm run with `SWL_PLUGIN_RESAMPLE=0`: the audio drifted
    to 70 ms off its stamps, OBS moved 13780 timestamps onto its chain and
    jumped twice (placed 3). The default suite runs 40 s versions (+500,
    −300 with bursts, +500 off). Not yet run in real OBS or with the
    ingest's `release` mode.
- **Presentation clock follows the drift** (SWIRL-102). Why: with one
  fixed offset the mapping runs at the ingest clock's rate while the
  frames arrive at OBS's, so the slack (mapped − arrival) and the shown
  latency drift by the clocks' rate difference: on the test PC the ingest
  clock is 42–49 ppm fast against Windows QPC, +2.5 ms of latency per
  minute; with the drift the other way the slack shrinks until pictures
  are late for their tick and, 10 in a row, the clock re-anchors (a
  hitch). In production the ingest and OBS run on different machines, so
  some drift is always there. Now the offset follows the arrivals
  (`struct swirl_slew`, `swirl-media.c`; `swirl_clock`, `swirl-decode.c`):
  - *Mapping:* mapped = ts × 1000 + anchor offset + correction(ts), the
    correction piecewise linear in ts (its rate changes once a second).
    It depends only on the stamp, so audio and video of one capture time
    get the same mapping (A/V untouched), and the last rate goes on
    through a gap. One correction per clock (per plugin connection), like
    the offset.
  - *Source: the arrivals, not the clock sync.* Measured per media frame
    at the push (client thread): r = arrival − ts × 1000, the frame's
    release offset on OBS's clock. The core's receiver releases every
    frame at its playout time (§4.5 "Playout clock": minimum delay +
    budget, slewed at most 500 µs/s, holding through queues since
    SWIRL-189; frames that miss it are dropped, never released late), so
    the floor of r is that release clock seen from OBS: the drift plus the
    receiver's own slow moves. Above it only the client thread's
    scheduling (a few ms, a stall). That is the quantity that makes
    pictures late, so following it keeps the slack flat by construction,
    and the latency with it (the capture age comes from the clock sync,
    which sees the same drift). The core's `ClockSync` (§4.8) was the
    other candidate: Rust's `Instant` and `os_gettime_ns` are the same
    clock (QueryPerformanceCounter on Windows, CLOCK_MONOTONIC on Linux),
    and it estimates the ingest clock's offset and drift (WLS over 60 s of
    probe samples, ±1000 ppm cap), but it is a second estimator of the
    same drift beside the receiver's playout clock, which actually times
    the releases: an open loop on its drift would let the slack wander by
    the difference of the two (1 ppm over 30 min: 1.8 ms), its window
    restarts on a clock step (8 inconsistent samples) and holds through
    queues with an uncertainty growing to ~150 ms on a path change, and
    the plugin only gets `clock_synced` / `clock_uncertainty_us` today
    (it would need an FFI change). The arrivals need nothing new.
  - *Controller:* the minimum r of each 1 s bucket of arrival time, from
    2 s after the anchor (the receiver's first second takes new minima at
    once). A bucket minimum more than 10 ms off the line fitted so far
    (before the first fit: off the last accepted one) is not drift (a
    burst, a stall, congestion): not used; drift moves it at most 0.5 ms
    per bucket. After 30 such buckets in a row the level has changed for
    good (a path the receiver slewed to, a source of the lowest floor
    gone): the history restarts at the newest (`rebases`) and the target
    follows it. The line: Theil–Sen over the last 120 accepted minima
    (at most 10 min old), from 10 on. Target: line(ts) − line(anchor),
    with the reference taken at the first fit, so the anchor frame's own
    delay and the receiver's first second are kept and only the drift
    from the anchor on is followed. Rate, once per bucket: the line's
    slope plus error / 20 s, but at most √(2 × 5 ppm/s × |error|) (so the
    extra can be taken back at 5 ppm/s by the time the error is 0: no
    overshoot), limited to ±500 ppm and changing by at most 10 ppm per
    second. Without a fit (the first 12 s, after a rebase) the rate is
    held (0 at the start).
  - *Audio:* the mapped audio stamps move with the correction; the
    resampler follows them (ratio ≈ the rate). Each rate change is fed
    forward into its loop's drift estimate (`swirl_rs_loop_add_drift`), so
    the loop has no error to find; a new timeline starts with the feed's
    own drift estimate + the clock's rate.
  - *What it costs: the tick rounding sweeps* (accepted,
    SWIRL-102: the A/V offset is unchanged
    in the mean over a sweep, not within one). The slewed stamps run at
    the arrivals' rate, which is the source's frame rate on OBS's clock,
    not OBS's tick rate: a feed of exactly 30 fps on an ingest clock
    49 ppm fast is 30.0015 fps for OBS. So OBS gets one frame more than it
    shows every 33.3 ms / 49 ppm ≈ 11 min, and in between each picture's
    tick lies a little further from its mapped time + the audio tick
    phase: the rounding (tick − that) sweeps through a frame interval
    (−16.7..+16.7 ms), then one picture shares a tick. That is the
    SWIRL-101 case of a camera off OBS's rate ("Tick rule": within half a
    frame around the audio, one dropped picture per sweep), and a phone is
    always in it (the S24: 30.014 fps); the exact fake phone now is too,
    at the clocks' drift. With the fixed offset it was not: its stamps
    ran at OBS's tick rate (constant A/V, stdev 0.08 ms), and the latency
    rose instead (+2.5 ms per minute, without bound). A frame more than OBS
    shows has to go somewhere: into latency (fixed offset) or into one
    dropped picture per sweep (slew); with the audio continuous there is
    no third way. So with the slew, on the test PC, the fake phone's A/V
    offset and the shown latency (`latency N ms`, which counts the tick a
    picture is shown on) move in a sawtooth of ±16.7 ms with a period of
    ~11 min, around a value that stays put; the latency without the
    rounding (capture age + slack + phase) and the slack are flat.
  - *Fallbacks:* re-anchor on a jump of more than 1 s
    (`swirl_present_clock_jump`), after 10 late pictures or 500 ms of late
    audio; the slew restarts there with the rate it had (same connection),
    a new connection (`swirl_clock_reset`) starts at 0. Since SWIRL-190
    this moves the shared clock only for a source alone on it; with other
    sources on the clock only the late source's own offset moves (log
    `presentation of source '…' re-anchored on its own (…)`, trace
    `reanchor` with `"own":true`, restart reason `reanchor`), so the
    others keep their mapping, latency and audio, and the slew keeps
    running. Late pictures whose decode backlog (ready − arrival) eats
    the margin are not cured by an anchor on their arrival: a backlog
    that drains (a stalled decode thread catching up) re-anchors nothing;
    one that lasts 1 s without shrinking re-anchors once on the time the
    picture is ready (`decode backlog`). Before, it re-anchored on the
    arrival every 10 pictures, restarting the presentation each time.
  - *Several sources:* all sources of a connection are released by the
    same receiver and its playout clock, so their frames go into the same
    buckets (the floor is the lowest). Checked for SWIRL-190 and kept: a
    source whose floor lies higher (a late one) does not move the clock
    while a lower one runs (two-source test: no rejected bucket, mapping
    of the healthy source unmoved). Open edge case: when the lower one
    stops, the late source's step up is held 30 s, then followed at most
    500 ppm, on top of that source's own offset (its latency rises over
    minutes, A/V stays).
  - *Off switch:* `SWL_PLUGIN_CLOCK_SLEW=0` in OBS's environment, read
    once when the module loads: one fixed offset as before (logged). With
    `SWL_PLUGIN_RESAMPLE=0` the slew is off too (the audio could not follow
    it; logged), and while any source has no resampler the clock holds a
    fixed offset (its correction so far stays in the offset: no step).
  - *Log:* the 10 s line has `clock slew <ppm> ppm (<ms> ms)` (the rate
    against capture_ts and the correction since the anchor, negative when
    the ingest clock is fast) or `clock slew off` after `clock anchors N`;
    the stats also have the rejected buckets and rebases.
  - Tests: `swirl-media-test` simulates it (30 fps + 48 kHz audio,
    whole-µs stamps, the resampler loop with the feed-forward; 30 min
    each): +49 / −49 / +200 ppm: slack within 0.08 / 0.08 / 1.59 ms of the
    margin after the first minute (at ±49 ppm within 2 ms all along; at
    +200 ppm the last 2 ms excursion at 56 s), rate −49.01 / +49.00 /
    −199.96 ppm at the end (expected −49.00 / +49.00 / −199.96), at most
    80 / 80 / 354 ppm while catching up the start; correction −88.2 /
    +88.2 / −359.9 ms; no step (the correction's kink ≤ 0.001 µs, the rate
    ≤ 10 ppm per bucket); the resampler loop within 0.001 ms of the stamps.
    Exact clocks: correction 0. ±2 ms arrival jitter at 0 ppm: correction
    ≤ 0.06 ms, rate within ±0.7 ppm over the last 10 min. 5 s of +150 ms
    extra delay at 0 ppm (also with jitter): 4 buckets rejected,
    correction ≤ 0.06 ms; on +49 ppm the drift is followed through it
    (slack within 0.08 ms). A lasting +20 ms: held 30 s, rebased once,
    then followed: slack within 2 ms 121 s after it, correction +20.0 ms.
    A 1.5 s clock jump either way at 600 s: re-anchored once, the rate
    carried, slack within 0.08 ms. `swirl-decode-test` end to end (real
    time, real libswresample, the OBS audio model; frames on exact stamps
    released as if the ingest clock ran fast, every picture with the same
    capture age; `--clock <ppm> <s>`, `--clock-off` for the fixed offset):
    +200 ppm for 300 s: the latency without the tick rounding within
    1.31 ms of the start after the first minute (−0.21 ms from 90 s on;
    +4.1 ms at most while it catches up the start), picture slack within
    1.53 ms, audio played within 0.05 ms of its stamps, slew −199.9 ppm
    (−60.0 ms), resampler ratio −200.8 ppm, 0 late pictures, 1 anchor,
    OBS moved no timestamp, placed once, no buffering, no re-placement;
    the tick rounding, and with it the plugin's latency windows and the
    A/V error, swept −16.7..+16.7 ms (one sweep per 167 s at 200 ppm).
    −200 ppm for 150 s: the same mirrored (without the rounding within
    1.32 ms after 60 s, slew +201.0 ppm, ratio +201.6 ppm, 0 late). With
    `--clock-off` (+200 ppm, 120 s): latency +23.8 ms in 2 min, A/V
    constant, ratio 0. The default suite runs +200 ppm for 80 s.
    Not yet run in real OBS (the 30 min fake-phone run is to do).
- **Latency display** (SWIRL-101). Per video picture: latency = the
  capture age at the `on_frame` callback + (the OBS render tick the
  picture is shown on − the callback time on the OBS clock). Included:
  both latency budgets, transport, decode queue, decoding and the
  presentation margin. Not included: OBS's render → output/encoder delay
  after the source's tick, and the camera's exposure before the sensor
  timestamp. The properties status line shows `Feed: live · latency
  2.37 s` (mean of the last complete 1 s window; `latency: measuring…`
  until known). The 10 s log line shows `source '<name>': live, latency
  2391.7 ms (min 2391.5 max 2391.9), ...` (mean of the interval; `latency
  -` when unknown) and ends with `clock synced (uncertainty x ms)`. Values
  < 0 or > 60 s are not shown (a warning once per presentation start).
  The latency uses the tick a picture is scheduled for; before SWIRL-177
  a picture forced out of the full pending list was shown earlier than
  that, so at high slack the shown latency was too high by up to slack −
  ~290 ms. Since back-pressure no picture is shown before its tick
  (`early pictures 0`), so the value is the shown tick's. A hold does
  not change it: the picture keeps its tick.
  - Fake-phone check (2026-11-22, portable OBS 32.1.1, budgets 2000 +
    300 ms, margin 80 ms, audio tick phase +9.9 ms): 2391.7–2394.6 ms
    logged against 2389.9 ms expected (the ~2 ms is the first frame's age
    beyond the budgets when it anchored the presentation clock).
  - End-to-end test on loopback with the real `feed-client` (800 + 300 ms
    budgets, phone clock skewed by 2^60 µs): age 1100.6–1102.0 ms; with
    the first two `CLOCK_MAP`s dropped, frames were mapped from frame 137
    through the repeat.
  - Glass-to-glass check against a filmed monitor: §16. The S24 run is
    still to do.
- Fixed in SWIRL-102 (was a known follow-up): the presentation clock was
  one fixed offset, so a rate difference between the ingest clock and the
  OBS host clock moved the latency (measured WSL2 monotonic vs Windows QPC
  +42..+49 ppm: about +2.5 ms per minute, 150–180 ms per hour; the earlier
  "< 1 ms/10 min" was an A/V measurement, where this cancels); "Presentation
  clock follows the drift" above. (A late audio frame left OBS's
  audio one 1024-sample frame (21 ms) late per underrun tick, for good:
  fixed in SWIRL-103, "Late audio re-placed" above.) The
  +22 ms/10 min "phone drift" is not the phone's audio clock: on the S24
  the audio samples and the capture timestamps agree within 0.2 ppm over
  35 min (SWIRL-104, 2026-11-24,
  research note `swirl-104-s24-audio-clock`). What differs is the
  phone's clock against the ingest's: about 80 ppm in that run on the test
  PC (`clock_sync_drift_ppm` −82), whose VM clock rate moves by tens of ppm
  between runs. With per-frame release stamps that drifted the plugin's
  A/V up to 70 ms before OBS snapped it back (fake phone at +80 ppm,
  2026-11-24: 0 → +34 → +67 ms in 14.5 min), and a lost audio frame left
  the audio 21 ms early for good. Since SWIRL-183 the ingest fills such
  holes and holds the audio stamps to the release time with whole frames
  (§5.3 "Audio stamps"), so both are steps of one frame at most. Since
  SWIRL-175 the ingest's default (`SWL_PLUGIN_AUDIO=release`) stamps each
  audio frame at its release time and still fills holes, and the plugin
  resamples its audio onto the stamps ("Audio resampled onto its stamps"
  above), so OBS's audio follows them without steps; `continuous` stays
  for a plugin without the resampler. The rate difference between the
  ingest clock and the OBS host clock is corrected since SWIRL-102
  ("Presentation clock follows the drift" above).
- Metadata inside OBS: exact end-to-end latency (SWIRL-101, above) and link
  health. Timed data (GPS, speed) is planned, not built.
- Outage behavior: none in the plugin (SWIRL-407, 2026-12-06; the outage
  state of SWIRL-232 and the away picture of SWIRL-231 were removed with
  their "Outage after", "Back after" and "When the feed is away"
  settings). Offline, unknown key, a lost connection and a failed client
  flush the pipeline and hold the last picture until new pictures come;
  only a change of the output key clears it. Outages and BRB are the auto
  switcher's job (SWIRL-272, §6).
- The plugin does not switch scenes (decided 2026-11-27, §14; SWIRL-233
  dropped). BRB and back is the auto switcher's job through ws-server
  (SWIRL-272), so the scene has one owner.

